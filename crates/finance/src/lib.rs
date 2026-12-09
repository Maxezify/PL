#![allow(clippy::too_many_arguments)]

pub mod bank_compare;
pub mod dossier;
pub mod vefa;

use maxence_immo_domain::{
    fr_num, AgeBracket, Baremes2026, BorrowerProfile, EnvelopeKind, FinancingEnvelope,
    GuaranteeType, HouseholdComposition, Listing, ListingLot, LoanLineSummary, LotFinancingSummary,
    PaymentStep, PropertyFinancingPlan, PropertyType, YearlyAmortizationPoint,
};
use rust_decimal::prelude::ToPrimitive;
use rust_decimal::{Decimal, RoundingStrategy};
use rust_decimal_macros::dec;

pub fn round2(v: Decimal) -> Decimal {
    v.round_dp_with_strategy(2, RoundingStrategy::MidpointAwayFromZero)
}

/// Arrondi au centime inférieur : à utiliser pour tout plafond (HCSF, reste à vivre, budget)
/// afin qu'une mensualité égale au plafond arrondi ne dépasse jamais la limite exacte.
pub fn floor2(v: Decimal) -> Decimal {
    v.round_dp_with_strategy(2, RoundingStrategy::ToNegativeInfinity)
}

/// Arrondi au centime supérieur.
pub fn ceil2(v: Decimal) -> Decimal {
    v.round_dp_with_strategy(2, RoundingStrategy::ToPositiveInfinity)
}

/// Arrondi au plus proche, demi-unité vers le haut (convention de tout le moteur).
pub fn round_dp_half_up(v: Decimal, dp: u32) -> Decimal {
    v.round_dp_with_strategy(dp, RoundingStrategy::MidpointAwayFromZero)
}

/// Montant arrondi à l'euro, milliers séparés par une espace fine insécable (« 17 430 »).
/// À utiliser dans tous les messages : `format!("{:.0}", decimal)` TRONQUE (1 249,99 → « 1249 »).
pub fn fmt_amount(v: Decimal) -> String {
    let rounded = round_dp_half_up(v, 0).normalize();
    let s = rounded.abs().trunc().to_string();
    let mut out = String::with_capacity(s.len() + s.len() / 3);
    for (i, ch) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push('\u{202F}');
        }
        out.push(ch);
    }
    if rounded.is_sign_negative() && !rounded.is_zero() {
        format!("-{}", out)
    } else {
        out
    }
}

/// Pourcentage arrondi à `dp` décimales (demi vers le haut), virgule décimale française (« 4,07 »).
pub fn fmt_pct(v: Decimal, dp: u32) -> String {
    let rounded = round_dp_half_up(v, dp);
    let mut s = rounded.abs().to_string();
    if dp > 0 {
        let frac_len = s.split('.').nth(1).map(|f| f.len()).unwrap_or(0);
        if frac_len == 0 {
            s.push('.');
        }
        for _ in frac_len..dp as usize {
            s.push('0');
        }
    }
    let s = s.replace('.', ",");
    if rounded.is_sign_negative() && !rounded.is_zero() {
        format!("-{}", s)
    } else {
        s
    }
}

fn to_cents(v: Decimal) -> i64 {
    (floor2(v) * Decimal::ONE_HUNDRED)
        .to_i64()
        .unwrap_or(i64::MAX)
}

fn from_cents(cents: i64) -> Decimal {
    Decimal::new(cents, 2)
}

/// Plus grande valeur (en centimes) de `[lo, hi]` vérifiant `feasible`, pour un prédicat monotone
/// (faisable jusqu'à un seuil, infaisable au-delà). Précondition : `feasible(lo)`.
/// La valeur renvoyée a été effectivement testée faisable : aucun arrondi a posteriori ne peut la rendre infaisable.
fn bisect_max_feasible_cents(lo: i64, hi: i64, mut feasible: impl FnMut(i64) -> bool) -> i64 {
    if hi <= lo {
        return lo;
    }
    if feasible(hi) {
        return hi;
    }
    let (mut lo, mut hi) = (lo, hi);
    while hi - lo > 1 {
        let mid = lo + (hi - lo) / 2;
        if feasible(mid) {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    lo
}

/// Plus petite valeur (en centimes) de `[lo, hi]` vérifiant `feasible`, pour un prédicat monotone
/// (infaisable jusqu'à un seuil, faisable au-delà). Précondition : `feasible(hi)`.
fn bisect_min_feasible_cents(lo: i64, hi: i64, mut feasible: impl FnMut(i64) -> bool) -> i64 {
    if hi <= lo {
        return hi;
    }
    if feasible(lo) {
        return lo;
    }
    let (mut lo, mut hi) = (lo, hi);
    while hi - lo > 1 {
        let mid = lo + (hi - lo) / 2;
        if feasible(mid) {
            hi = mid;
        } else {
            lo = mid;
        }
    }
    hi
}

#[derive(Debug, Clone)]
pub struct NotaryBreakdown {
    pub total: Decimal,
    pub emoluments_ttc: Decimal,
    pub taxes: Decimal,
    pub csi: Decimal,
    pub debours: Decimal,
}

/// Calcule les frais de notaire réglementaires 2026 (Légifrance jusqu'au 29/02/2028).
pub fn compute_notary_fees(
    price: Decimal,
    is_neuf: bool,
    is_primo: bool,
    baremes: &Baremes2026,
) -> NotaryBreakdown {
    if price <= Decimal::ZERO {
        return NotaryBreakdown {
            total: Decimal::ZERO,
            emoluments_ttc: Decimal::ZERO,
            taxes: Decimal::ZERO,
            csi: Decimal::ZERO,
            debours: Decimal::ZERO,
        };
    }

    let t1 = price.min(dec!(6500)) * dec!(0.03870);
    let t2 = if price > dec!(6500) {
        (price.min(dec!(17000)) - dec!(6500)) * dec!(0.01596)
    } else {
        Decimal::ZERO
    };
    let t3 = if price > dec!(17000) {
        (price.min(dec!(60000)) - dec!(17000)) * dec!(0.01064)
    } else {
        Decimal::ZERO
    };
    let t4 = if price > dec!(60000) {
        (price - dec!(60000)) * dec!(0.00799)
    } else {
        Decimal::ZERO
    };

    let emoluments_ht = t1 + t2 + t3 + t4;
    let emoluments_ttc = round2(emoluments_ht * dec!(1.20));

    let tax_rate_pct = if is_neuf {
        baremes.tpf_neuf_pct
    } else if is_primo {
        baremes.dmto_ancien_primo_pct
    } else {
        baremes.dmto_ancien_standard_pct
    };
    let tax_base = if is_neuf {
        round2(price / dec!(1.20))
    } else {
        price
    };
    let taxes = round2(tax_base * tax_rate_pct / dec!(100));

    let csi = round2((price * dec!(0.001)).max(dec!(15)));
    let debours = baremes.notary_debours_eur;
    let total = round2(emoluments_ttc + taxes + csi + debours);

    NotaryBreakdown {
        total,
        emoluments_ttc,
        taxes,
        csi,
        debours,
    }
}

/// Variante précise par régime (TVA 20 % VEFA vs TVA 5,5 % ANRU/BRS pour l'assiette HT de la TPF 0,715 %).
pub fn compute_notary_fees_for_kind(
    price: Decimal,
    kind: EnvelopeKind,
    is_primo: bool,
    baremes: &Baremes2026,
) -> NotaryBreakdown {
    let is_neuf = kind != EnvelopeKind::AncienPrimo;
    let mut b = compute_notary_fees(price, is_neuf, is_primo, baremes);
    if matches!(kind, EnvelopeKind::NeufTva55 | EnvelopeKind::NeufBrs) && price > Decimal::ZERO {
        let ht_55 = round2(price / dec!(1.055));
        b.taxes = round2(ht_55 * baremes.tpf_neuf_pct / dec!(100));
        b.total = round2(b.emoluments_ttc + b.taxes + b.csi + b.debours);
    }
    b
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GuaranteeBreakdown {
    pub upfront: Decimal,
    pub estimated_refund: Decimal,
    pub net_cost: Decimal,
    pub label: String,
}

fn pct_of(amount: Decimal, rate_pct: Decimal) -> Decimal {
    amount * rate_pct / dec!(100)
}

/// Participation au Fonds Mutuel de Garantie Crédit Logement (estimation paramétrable dans les barèmes).
fn credit_logement_fmg(amount: Decimal, baremes: &Baremes2026) -> Decimal {
    round2(
        baremes.credit_logement_fmg_fixed_eur
            + pct_of(amount, baremes.credit_logement_fmg_rate_pct),
    )
}

pub(crate) fn resolve_guarantee_type(
    guarantee_type: GuaranteeType,
    age_bracket: AgeBracket,
) -> GuaranteeType {
    match guarantee_type {
        // Barème Initio : un des emprunteurs a entre 18 et 36 ans inclus (bascule en Classic au 37e anniversaire)
        GuaranteeType::CreditLogementAuto => match age_bracket {
            AgeBracket::Under36 | AgeBracket::Age36 => GuaranteeType::CreditLogementInitio,
            AgeBracket::Over36 => GuaranteeType::CreditLogementClassic,
        },
        other => other,
    }
}

/// Calcule les frais de garantie La Banque Postale (Crédit Logement Initio < 37 ans / Classic / Hypothèque).
/// Crédit Logement ne publie pas de grille officielle : tous les paramètres sont des ESTIMATIONS éditables
/// dans les barèmes (à remplacer par les montants de l'offre de prêt LBP).
pub fn compute_guarantee(
    borrowed_principal: Decimal,
    age_bracket: AgeBracket,
    guarantee_type: GuaranteeType,
    is_neuf: bool,
    baremes: &Baremes2026,
) -> GuaranteeBreakdown {
    if borrowed_principal <= Decimal::ZERO {
        return GuaranteeBreakdown {
            upfront: Decimal::ZERO,
            estimated_refund: Decimal::ZERO,
            net_cost: Decimal::ZERO,
            label: "Aucune garantie".to_string(),
        };
    }

    let refund_rate = baremes.credit_logement_refund_rate_pct;
    match resolve_guarantee_type(guarantee_type, age_bracket) {
        GuaranteeType::CreditLogementInitio => {
            // Initio : seul le FMG est versé au départ ; la commission (plus élevée qu'en Classic) est prélevée
            // en fin de prêt sur la restitution du FMG.
            let fmg = credit_logement_fmg(borrowed_principal, baremes);
            let deferred_commission = round2(
                baremes.credit_logement_initio_commission_fixed_eur
                    + pct_of(
                        borrowed_principal,
                        baremes.credit_logement_initio_commission_rate_pct,
                    ),
            );
            let gross_refund = round2(pct_of(fmg, refund_rate));
            let estimated_refund = round2((gross_refund - deferred_commission).max(Decimal::ZERO));
            GuaranteeBreakdown {
                upfront: fmg,
                estimated_refund,
                net_cost: round2(fmg - estimated_refund),
                label: "Crédit Logement Initio (< 37 ans, 0 € commission au départ) · estimation"
                    .to_string(),
            }
        }
        GuaranteeType::CreditLogementClassic | GuaranteeType::CreditLogementAuto => {
            let commission = round2(
                (baremes.credit_logement_classic_commission_fixed_eur
                    + pct_of(
                        borrowed_principal,
                        baremes.credit_logement_classic_commission_rate_pct,
                    ))
                .min(baremes.credit_logement_classic_commission_cap_eur),
            );
            let fmg = credit_logement_fmg(borrowed_principal, baremes);
            let upfront = round2(commission + fmg);
            let estimated_refund = round2(pct_of(fmg, refund_rate));
            GuaranteeBreakdown {
                upfront,
                estimated_refund,
                net_cost: round2(upfront - estimated_refund),
                label: "Crédit Logement Classic (caution mutuelle LBP) · estimation".to_string(),
            }
        }
        GuaranteeType::HypothequePpd => {
            let rate = if is_neuf {
                baremes.hypotheque_neuf_rate_pct
            } else {
                baremes.hypotheque_ancien_rate_pct
            };
            let upfront = round2(baremes.hypotheque_fixed_eur + pct_of(borrowed_principal, rate));
            GuaranteeBreakdown {
                upfront,
                estimated_refund: Decimal::ZERO,
                net_cost: upfront,
                label: if is_neuf {
                    "Hypothèque conventionnelle (VEFA) · estimation".to_string()
                } else {
                    "Hypothèque Légale Spéciale (ex-PPD) · estimation".to_string()
                },
            }
        }
    }
}

/// Calcule les frais de garantie complets d'un montage (Prêt Principal LBP + PTZ 0 %, hors Action Logement),
/// et retourne également la part strictement imputable au Prêt Principal pour le contrôle d'usure Art. L314-6.
/// - Crédit Logement (Initio / Classic) : tarification par prêt garanti ; le PTZ bénéficie d'une exonération
///   de commission de caution (seul le versement au FMG est dû, restituable en fin de prêt).
/// - Hypothèque / PPD : acte unique portant sur le cumul Prêt Principal + PTZ (proratisé pour le TAEG principal).
pub fn compute_guarantee_bundle(
    principal_loan: Decimal,
    ptz_amount: Decimal,
    age_bracket: AgeBracket,
    guarantee_type: GuaranteeType,
    is_neuf: bool,
    baremes: &Baremes2026,
) -> (GuaranteeBreakdown, Decimal) {
    let p_pos = principal_loan.max(Decimal::ZERO);
    let ptz_pos = ptz_amount.max(Decimal::ZERO);
    if p_pos <= Decimal::ZERO && ptz_pos <= Decimal::ZERO {
        return (
            compute_guarantee(Decimal::ZERO, age_bracket, guarantee_type, is_neuf, baremes),
            Decimal::ZERO,
        );
    }

    let resolved = resolve_guarantee_type(guarantee_type, age_bracket);
    match resolved {
        GuaranteeType::CreditLogementInitio
        | GuaranteeType::CreditLogementClassic
        | GuaranteeType::CreditLogementAuto => {
            let main_g = compute_guarantee(p_pos, age_bracket, resolved, is_neuf, baremes);
            if ptz_pos <= Decimal::ZERO {
                let p_up = main_g.upfront;
                return (main_g, p_up);
            }
            // PTZ garanti par Crédit Logement : 0 € de commission de caution, FMG seul, restituable
            let ptz_fmg = credit_logement_fmg(ptz_pos, baremes);
            let ptz_refund = round2(pct_of(ptz_fmg, baremes.credit_logement_refund_rate_pct));
            let ptz_net = round2(ptz_fmg - ptz_refund);
            let total_upfront = round2(main_g.upfront + ptz_fmg);
            let total_refund = round2(main_g.estimated_refund + ptz_refund);
            let total_net = round2(main_g.net_cost + ptz_net);
            let label = if p_pos > Decimal::ZERO {
                format!("{} + FMG PTZ", main_g.label)
            } else if resolved == GuaranteeType::CreditLogementInitio {
                "Crédit Logement Initio (PTZ seul) · estimation".to_string()
            } else {
                "Crédit Logement Classic (PTZ seul) · estimation".to_string()
            };
            (
                GuaranteeBreakdown {
                    upfront: total_upfront,
                    estimated_refund: total_refund,
                    net_cost: total_net,
                    label,
                },
                if p_pos > Decimal::ZERO {
                    main_g.upfront
                } else {
                    Decimal::ZERO
                },
            )
        }
        GuaranteeType::HypothequePpd => {
            let total_cap = p_pos + ptz_pos;
            let total_g = compute_guarantee(total_cap, age_bracket, resolved, is_neuf, baremes);
            let p_up = if total_cap > Decimal::ZERO && p_pos > Decimal::ZERO {
                round2(total_g.upfront * (p_pos / total_cap))
            } else {
                Decimal::ZERO
            };
            (total_g, p_up)
        }
    }
}

/// Frais de garantie écrits par la banque de référence (accord de principe ou offre de prêt, notés dans la feuille
/// de route ou saisis dans l'onglet Crédit) : ils remplacent l'estimation des barèmes pour l'ensemble des prêts
/// garantis (prêt principal et PTZ). La restitution reste une estimation (part du fonds mutuel rendue en fin de
/// prêt, selon les barèmes), jamais supérieure au montant payé ; la part du prêt principal, qui entre dans son TAEG
/// et le contrôle d'usure, garde la proportion estimée. Rien sans prêt garanti.
pub fn apply_written_guarantee(
    estimate: (GuaranteeBreakdown, Decimal),
    principal_loan: Decimal,
    ptz_amount: Decimal,
    profile: &BorrowerProfile,
) -> (GuaranteeBreakdown, Decimal) {
    let (est, est_principal_upfront) = estimate;
    let principal = principal_loan.max(Decimal::ZERO);
    let guaranteed = principal + ptz_amount.max(Decimal::ZERO);
    if !profile.guarantee_fees_negotiated || guaranteed <= Decimal::ZERO {
        return (est, est_principal_upfront);
    }
    let written = round2(profile.guarantee_fees_eur.max(Decimal::ZERO));
    let refund = est.estimated_refund.max(Decimal::ZERO).min(written);
    let principal_upfront = if principal <= Decimal::ZERO {
        Decimal::ZERO
    } else if est.upfront > Decimal::ZERO {
        round2(written * est_principal_upfront.max(Decimal::ZERO) / est.upfront).min(written)
    } else {
        written
    };
    let base = est.label.replace(" · estimation", "");
    let label = if refund > Decimal::ZERO {
        format!("{base} · montant écrit (restitution estimée)")
    } else {
        format!("{base} · montant écrit")
    };
    (
        GuaranteeBreakdown {
            upfront: written,
            estimated_refund: refund,
            net_cost: round2(written - refund),
            label,
        },
        principal_upfront,
    )
}

/// Plafond de ressources PLI 2026 (Zone A / A bis) applicable au Prêt Accession Action Logement.
/// Catégorie de ménage des plafonds PSLA / BRS / TVA 5,5 % (ANIL, plafonds 2026) : le nombre d'occupants, une
/// catégorie au-dessus pour un parent isolé (« une pers. seule avec une pers. à charge » = catégorie 3) et la
/// catégorie 3 pour un jeune ménage sans personne à charge.
pub fn psla_household_category(profile: &BorrowerProfile) -> u8 {
    let n = profile.household_size.max(1);
    match profile.household_composition {
        HouseholdComposition::SingleParent if n >= 2 => n.saturating_add(1),
        HouseholdComposition::YoungCouple if n == 2 => 3,
        _ => n,
    }
}

/// Catégorie de ménage des plafonds du logement intermédiaire (Prêt Accession Action Logement) : lignes « personne
/// seule », « couple », puis « personne seule ou couple + k personnes à charge ». Un parent isolé avec k personnes à
/// charge occupe la ligne « + k », soit une catégorie au-dessus du nombre d'occupants ; le jeune ménage n'y existe pas.
pub fn intermediate_housing_household_category(profile: &BorrowerProfile) -> u8 {
    let n = profile.household_size.max(1);
    match profile.household_composition {
        HouseholdComposition::SingleParent if n >= 2 => n.saturating_add(1),
        _ => n,
    }
}

/// Plafond de ressources (RFR N-2) du Prêt Accession Action Logement pour une catégorie de ménage : plafonds du
/// logement intermédiaire en zone A (la zone A bis est plus haute à partir de 3 personnes : on garde la plus prudente).
pub fn action_logement_rfr_cap(household_category: u8, baremes: &Baremes2026) -> Decimal {
    match household_category {
        0 | 1 => baremes.action_logement_rfr_cap_1p,
        2 => baremes.action_logement_rfr_cap_2p,
        3 => baremes.action_logement_rfr_cap_3p,
        4 => baremes.action_logement_rfr_cap_4p,
        5 => baremes.action_logement_rfr_cap_5p,
        6 => baremes.action_logement_rfr_cap_6p,
        n => {
            baremes.action_logement_rfr_cap_6p
                + baremes.action_logement_rfr_cap_extra * Decimal::from(n - 6)
        }
    }
}

/// Calcule le montant maximal éligible du Prêt Accession Action Logement (30 000 €, 40 % max opération hors BRS,
/// taux 1 %, durée max 25 ans / 300 mois, réservé aux salariés du privé primo-accédants sous plafond PLI).
pub fn compute_action_logement_max(
    profile: &BorrowerProfile,
    baremes: &Baremes2026,
    purchase_price: Decimal,
    kind: EnvelopeKind,
) -> (Decimal, Option<String>) {
    let is_neuf = kind != EnvelopeKind::AncienPrimo;
    if !is_neuf || !profile.private_sector_action_logement {
        return (Decimal::ZERO, None);
    }
    // Accord écrit noté dans la feuille de route : le montant accordé remplace l'estimation des barèmes (Action
    // Logement a appliqué ses propres plafonds de ressources et de coût de l'opération).
    if let Some(granted) = profile.action_logement_granted_eur {
        return (granted.max(Decimal::ZERO), None);
    }
    if !profile.is_first_time_buyer {
        return (
            Decimal::ZERO,
            Some("Prêt Action Logement non retenu : il est réservé à un premier achat de résidence principale, ou aux personnes qui n'ont pas été propriétaires de leur résidence principale au cours des 10 dernières années (actionlogement.fr).".to_string()),
        );
    }
    let pli_cap =
        action_logement_rfr_cap(intermediate_housing_household_category(profile), baremes);
    if let Some(rfr) = profile.rfr_n_minus_2 {
        if rfr > pli_cap {
            return (
                Decimal::ZERO,
                Some(format!(
                    "Prêt Action Logement non retenu : RFR N-2 ({} €) supérieur au plafond PLI (logement intermédiaire) zone A 2026 ({} €). Action Logement peut prêter au-dessus de ce plafond, dans la limite de 20 % de ses bénéficiaires (ANIL) : faites quand même la demande.",
                    fmt_amount(rfr),
                    fmt_amount(pli_cap)
                )),
            );
        }
    }
    // Limite de 40 % du coût de l'opération, sauf en Bail Réel Solidaire (et vente HLM) selon Action Logement
    let max_amount = if kind == EnvelopeKind::NeufBrs {
        baremes.action_logement_max_eur
    } else {
        baremes
            .action_logement_max_eur
            .min(round2(purchase_price * dec!(0.40)))
    }
    .max(Decimal::ZERO);
    (max_amount, None)
}

#[derive(Debug, Clone)]
pub struct PtzResult {
    pub eligible: bool,
    pub tranche: Option<u8>,
    pub max_amount: Decimal,
    pub deferment_months: u16,
    pub repayment_months: u16,
    pub reason: Option<String>,
}

/// Coefficient familial du PTZ. Les plafonds de ressources (49 000 € × coefficient en zone A) vont jusqu'à « 8 et
/// plus » (3,3) ; la tranche et le plafond d'opération s'arrêtent à « 5 et plus » (2,4) : appeler avec `n.min(5)`.
fn family_coeff(household_size: u8) -> Decimal {
    match household_size {
        0 | 1 => dec!(1.0),
        2 => dec!(1.5),
        3 => dec!(1.8),
        4 => dec!(2.1),
        5 => dec!(2.4),
        6 => dec!(2.7),
        7 => dec!(3.0),
        _ => dec!(3.3),
    }
}

/// Calcule l'éligibilité et les paramètres exacts du PTZ 2026 en Zone A / A bis (Est parisien).
pub fn compute_ptz_2026(
    profile: &BorrowerProfile,
    purchase_price: Decimal,
    kind: EnvelopeKind,
) -> PtzResult {
    if !profile.is_first_time_buyer {
        return PtzResult {
            eligible: false,
            tranche: None,
            max_amount: Decimal::ZERO,
            deferment_months: 0,
            repayment_months: 0,
            reason: Some("Réservé aux primo-accédants.".to_string()),
        };
    }

    if kind == EnvelopeKind::AncienPrimo {
        return PtzResult {
            eligible: false,
            tranche: None,
            max_amount: Decimal::ZERO,
            deferment_months: 0,
            repayment_months: 0,
            reason: Some(
                "En zone A / A bis (Est parisien), le PTZ ne finance pas l'ancien classique."
                    .to_string(),
            ),
        };
    }

    let Some(rfr) = profile.rfr_n_minus_2 else {
        return PtzResult {
            eligible: false,
            tranche: None,
            max_amount: Decimal::ZERO,
            deferment_months: 0,
            repayment_months: 0,
            reason: Some("Renseignez votre RFR N-2 pour activer le calcul PTZ.".to_string()),
        };
    };

    // Revenu retenu = max(RFR N-2, coût de l'opération / 9) : « revenu plancher » (ANIL, PTZ émis depuis le 1/4/2025).
    // Le coût de l'opération exclut les frais de notaire : c'est le prix du logement.
    let rfr_retained = rfr.max(round2(purchase_price / dec!(9)));
    // Plafond de ressources zone A : 49 000 € × coefficient, de 1 personne à « 8 et plus ».
    let ceiling = dec!(49000) * family_coeff(profile.household_size);
    if rfr_retained > ceiling {
        return PtzResult {
            eligible: false,
            tranche: None,
            max_amount: Decimal::ZERO,
            deferment_months: 0,
            repayment_months: 0,
            reason: Some(format!(
                "RFR retenu ({} €) supérieur au plafond PTZ Zone A ({} €).",
                fmt_amount(rfr_retained),
                fmt_amount(ceiling)
            )),
        };
    }
    // Tranche : ressources ÷ coefficient familial plafonné à « 5 et plus » (2,4). Au-delà de la tranche 3, tout foyer
    // sous son plafond de ressources est en tranche 4 (cas des foyers de 6 personnes et plus).
    let rfr_per_unit = rfr_retained / family_coeff(profile.household_size.min(5));
    let (tranche, quotite, deferment_y, repay_y) = if rfr_per_unit <= dec!(25000) {
        (1u8, dec!(0.50), 10u16, 15u16)
    } else if rfr_per_unit <= dec!(31000) {
        (2u8, dec!(0.40), 8u16, 12u16)
    } else if rfr_per_unit <= dec!(37000) {
        (3u8, dec!(0.40), 2u16, 13u16)
    } else {
        (4u8, dec!(0.20), 0u16, 10u16)
    };

    // Plafond du coût de l'opération (zone A bis / A) : 150 000 € × coefficient familial, BLOQUÉ à 5 personnes
    // et plus (360 000 €) — le coefficient jusqu'à 3,3 ne vaut que pour les plafonds de ressources.
    let op_cap = dec!(150000) * family_coeff(profile.household_size.min(5));
    let eligible_base = purchase_price.min(op_cap);
    let max_amount = round2(eligible_base * quotite);

    PtzResult {
        eligible: max_amount > Decimal::ZERO,
        tranche: Some(tranche),
        max_amount,
        deferment_months: deferment_y * 12,
        repayment_months: repay_y * 12,
        reason: None,
    }
}

/// Mensualité constante (hors assurance) d'un prêt amortissable classique.
pub fn monthly_payment_constant(
    principal: Decimal,
    annual_rate_pct: Decimal,
    months: u16,
) -> Decimal {
    if principal <= Decimal::ZERO || months == 0 {
        return Decimal::ZERO;
    }
    if annual_rate_pct <= Decimal::ZERO {
        return round2(principal / Decimal::from(months));
    }
    let p = principal.to_f64().unwrap_or(0.0);
    let i = (annual_rate_pct.to_f64().unwrap_or(0.0) / 100.0) / 12.0;
    let n = months as f64;
    let factor = i / (1.0 - (1.0 + i).powf(-n));
    round2(Decimal::from_f64_retain(p * factor).unwrap_or(Decimal::ZERO))
}

/// Résout le TAEG réglementaire (Code de la consommation) par Newton-Raphson borné + dichotomie.
/// Equation: C - F0 = sum_{k=1..n} F_k / (1 + taeg)^(k/12)
pub fn compute_taeg_pct(
    total_borrowed: Decimal,
    upfront_fees: Decimal,
    monthly_cashflows: &[Decimal],
) -> Decimal {
    if total_borrowed <= Decimal::ZERO || monthly_cashflows.is_empty() {
        return Decimal::ZERO;
    }
    let net_disbursed = (total_borrowed - upfront_fees).to_f64().unwrap_or(0.0);
    if net_disbursed <= 0.0 {
        return dec!(99.99);
    }
    let flows: Vec<f64> = monthly_cashflows
        .iter()
        .map(|d| d.to_f64().unwrap_or(0.0))
        .collect();
    let total_paid: f64 = flows.iter().sum();
    if total_paid <= net_disbursed {
        return Decimal::ZERO;
    }

    let eval = |m: f64| -> (f64, f64) {
        let inv = 1.0 / (1.0 + m);
        let mut disc = inv;
        let mut f = -net_disbursed;
        let mut df = 0.0;
        for (idx, &cf) in flows.iter().enumerate() {
            f += cf * disc;
            df -= ((idx + 1) as f64) * cf * disc * inv;
            disc *= inv;
        }
        (f, df)
    };

    let mut lo: f64 = 0.0;
    let mut hi: f64 = 0.5;
    while eval(hi).0 > 0.0 && hi < 2.0 {
        hi *= 2.0;
    }
    let mut m: f64 = 0.003_f64.clamp(lo, hi);

    for _ in 0..80 {
        let (f, df) = eval(m);
        if f.abs() < 1e-8 {
            break;
        }
        if f > 0.0 {
            lo = m;
        } else {
            hi = m;
        }
        let next = if df.abs() > 1e-12 {
            let cand = m - f / df;
            if cand > lo && cand < hi && cand.is_finite() {
                cand
            } else {
                0.5 * (lo + hi)
            }
        } else {
            0.5 * (lo + hi)
        };
        if (next - m).abs() < 1e-10 {
            m = next;
            break;
        }
        m = next;
    }

    let taeg = ((1.0 + m).powf(12.0) - 1.0) * 100.0;
    if !taeg.is_finite() || taeg < 0.0 {
        dec!(99.99)
    } else {
        round2(Decimal::from_f64_retain(taeg.min(99.99)).unwrap_or(dec!(99.99)))
    }
}

pub fn usury_cap_for_years(duration_years: u16, baremes: &Baremes2026) -> Decimal {
    if duration_years < 10 {
        baremes.usury_under_10y_pct
    } else if duration_years < 20 {
        baremes.usury_10_to_20y_pct
    } else {
        baremes.usury_20y_plus_pct
    }
}

#[derive(Debug, Clone)]
struct SmoothedSchedule {
    /// Capital restant dû toutes lignes confondues après la dernière échéance (doit valoir exactement 0).
    remaining_after_term: Decimal,
    total_borrowed: Decimal,
    monthly_cashflows: Vec<Decimal>,
    principal_monthly_cashflows: Vec<Decimal>,
    max_monthly_credit: Decimal,
    total_interest: Decimal,
    total_insurance: Decimal,
    delegation_total_savings: Decimal,
    delegation_monthly_savings: Decimal,
    loan_lines: Vec<LoanLineSummary>,
    steps: Vec<PaymentStep>,
    yearly_amortization: Vec<YearlyAmortizationPoint>,
}

/// Simule un montage multi-lignes lissé (Prêt Principal LBP + PTZ différé + Action Logement)
/// pour un capital principal donné et une cible de mensualité globale constante (assurance incluse).
fn simulate_smoothed_schedule(
    principal_loan: Decimal,
    annual_rate_pct: Decimal,
    duration_months: u16,
    ptz: &PtzResult,
    ptz_effective: Decimal,
    action_logement_amount: Decimal,
    action_logement_rate_pct: Decimal,
    action_logement_max_months: u16,
    insurance_rate_pct: Decimal,
    delegation_insurance_rate_pct: Decimal,
    brs_monthly_fee: Decimal,
    target_total_monthly: Decimal,
) -> (Decimal, SmoothedSchedule) {
    let i_main = annual_rate_pct / dec!(100) / dec!(12);
    // Prêt Accession Action Logement : durée libre jusqu'à 25 ans (300 mois)
    let al_cap_months = action_logement_max_months.clamp(12, 300);
    let al_months = if action_logement_amount > Decimal::ZERO {
        duration_months.min(al_cap_months)
    } else {
        0
    };
    let al_monthly =
        monthly_payment_constant(action_logement_amount, action_logement_rate_pct, al_months);
    // Art. D31-10-11 CCH : le différé PTZ ne peut pas dépasser la durée du prêt principal le plus long
    let ptz_defer = if ptz_effective > Decimal::ZERO {
        ptz.deferment_months.min(duration_months)
    } else {
        0
    };
    let ptz_repay = if ptz_effective > Decimal::ZERO {
        ptz.repayment_months
    } else {
        0
    };
    let ptz_total_months = ptz_defer + ptz_repay;
    let total_months = duration_months.max(ptz_total_months).max(al_months);

    let ptz_monthly = if ptz_effective > Decimal::ZERO && ptz_repay > 0 {
        round2(ptz_effective / Decimal::from(ptz_repay))
    } else {
        Decimal::ZERO
    };

    let total_borrowed = round2(principal_loan + ptz_effective + action_logement_amount);
    let ins_rate_monthly = (insurance_rate_pct / dec!(100)) / dec!(12);
    let ins_main = round2(principal_loan * ins_rate_monthly);
    let ins_ptz = round2(ptz_effective * ins_rate_monthly);
    let ins_al = round2(action_logement_amount * ins_rate_monthly);

    let deleg_rate = delegation_insurance_rate_pct
        .min(insurance_rate_pct)
        .max(Decimal::ZERO);
    let deleg_rate_monthly = (deleg_rate / dec!(100)) / dec!(12);
    let deleg_ins_main = round2(principal_loan * deleg_rate_monthly);
    let deleg_ins_ptz = round2(ptz_effective * deleg_rate_monthly);
    let deleg_ins_al = round2(action_logement_amount * deleg_rate_monthly);

    let mut crd_main = principal_loan;
    let mut crd_ptz = ptz_effective;
    let mut crd_al = action_logement_amount;
    let i_al = action_logement_rate_pct / dec!(100) / dec!(12);

    let mut total_interest_main = Decimal::ZERO;
    let mut total_interest_al = Decimal::ZERO;
    let mut total_insurance = Decimal::ZERO;
    let mut total_delegation_insurance = Decimal::ZERO;

    let mut monthly_cashflows = Vec::with_capacity(total_months as usize);
    let mut principal_monthly_cashflows = Vec::with_capacity(duration_months as usize);
    let mut yearly_amortization = Vec::new();
    let mut steps: Vec<PaymentStep> = Vec::new();
    let mut max_monthly_credit = Decimal::ZERO;

    for m in 1..=total_months {
        let mut month_ins = Decimal::ZERO;
        let mut month_deleg_ins = Decimal::ZERO;
        if principal_loan > Decimal::ZERO && m <= duration_months {
            month_ins += ins_main;
            month_deleg_ins += deleg_ins_main;
        }
        if ptz_effective > Decimal::ZERO && m <= ptz_total_months {
            month_ins += ins_ptz;
            month_deleg_ins += deleg_ins_ptz;
        }
        if action_logement_amount > Decimal::ZERO && m <= al_months {
            month_ins += ins_al;
            month_deleg_ins += deleg_ins_al;
        }
        month_ins = round2(month_ins);
        month_deleg_ins = round2(month_deleg_ins);

        // Paiement PTZ sur le mois m (couvre toute la période différé + remboursement même si > duration_months)
        let p_ptz = if ptz_effective > Decimal::ZERO && m > ptz_defer && crd_ptz > Decimal::ZERO {
            if m == ptz_total_months {
                crd_ptz
            } else {
                ptz_monthly.min(crd_ptz)
            }
        } else {
            Decimal::ZERO
        };
        crd_ptz = (crd_ptz - p_ptz).max(Decimal::ZERO);

        // Paiement Action Logement sur le mois m
        let p_al =
            if action_logement_amount > Decimal::ZERO && m <= al_months && crd_al > Decimal::ZERO {
                let int_al = round2(crd_al * i_al);
                total_interest_al += int_al;
                let pay = if m == al_months {
                    crd_al + int_al
                } else {
                    al_monthly.min(crd_al + int_al)
                };
                let amort = (pay - int_al).max(Decimal::ZERO);
                crd_al = (crd_al - amort).max(Decimal::ZERO);
                pay
            } else {
                Decimal::ZERO
            };

        // Mensualité allouée au prêt principal LBP (lissée, limitée à duration_months)
        let p_main = if crd_main > Decimal::ZERO && m <= duration_months {
            let int_main = round2(crd_main * i_main);
            let desired_main = (target_total_monthly - p_ptz - p_al - month_ins).max(Decimal::ZERO);
            let payoff = crd_main + int_main;
            // Jamais au-delà de la mensualité cible : les solveurs fournissent une cible au centime
            // qui solde exactement le prêt (aucune tolérance de dépassement au dernier mois).
            let capped = desired_main.min(payoff);
            total_interest_main += int_main;
            let amort = capped - int_main;
            crd_main -= amort;
            if crd_main < dec!(0.01) && crd_main > dec!(-0.01) {
                crd_main = Decimal::ZERO;
            }
            capped
        } else {
            Decimal::ZERO
        };

        if principal_loan > Decimal::ZERO && m <= duration_months {
            principal_monthly_cashflows.push(round2(p_main + ins_main));
        }

        total_insurance += month_ins;
        total_delegation_insurance += month_deleg_ins;
        let month_credit = round2(p_main + p_ptz + p_al + month_ins);
        if month_credit > max_monthly_credit {
            max_monthly_credit = month_credit;
        }
        monthly_cashflows.push(month_credit);

        // Agrégation par paliers
        let step_key_same = steps.last().is_some_and(|last| {
            (last.principal_loan_payment - round2(p_main)).abs() < dec!(1)
                && (last.ptz_payment - round2(p_ptz)).abs() < dec!(1)
                && (last.action_logement_payment - round2(p_al)).abs() < dec!(1)
                && (last.insurance_payment - month_ins).abs() < dec!(1)
        });
        if step_key_same {
            if let Some(last) = steps.last_mut() {
                last.to_month = m;
            }
        } else {
            steps.push(PaymentStep {
                from_month: m,
                to_month: m,
                principal_loan_payment: round2(p_main),
                ptz_payment: round2(p_ptz),
                action_logement_payment: round2(p_al),
                insurance_payment: month_ins,
                brs_ground_rent: brs_monthly_fee,
                total_monthly_outflow: round2(month_credit + brs_monthly_fee),
            });
        }

        if m % 12 == 0 || m == total_months {
            let rem = round2(crd_main.max(Decimal::ZERO) + crd_ptz + crd_al);
            let cum_int = round2(total_interest_main + total_interest_al);
            yearly_amortization.push(YearlyAmortizationPoint {
                year: m.div_ceil(12),
                remaining_principal: rem,
                cumulative_interest: cum_int,
                cumulative_principal_paid: round2((total_borrowed - rem).max(Decimal::ZERO)),
            });
        }
    }

    let mut loan_lines = Vec::new();
    if principal_loan > Decimal::ZERO {
        loan_lines.push(LoanLineSummary {
            label: "Prêt Habitat LBP (taux fixe lissé)".to_string(),
            principal: round2(principal_loan),
            nominal_rate_pct: annual_rate_pct,
            duration_months,
            deferment_months: 0,
            initial_monthly_payment: steps
                .first()
                .map(|s| s.principal_loan_payment)
                .unwrap_or(Decimal::ZERO),
            total_interest: round2(total_interest_main),
        });
    }
    if ptz_effective > Decimal::ZERO {
        loan_lines.push(LoanLineSummary {
            label: format!(
                "PTZ 2026 (Tranche {} · différé {} ans)",
                ptz.tranche.unwrap_or(0),
                ptz_defer / 12
            ),
            principal: round2(ptz_effective),
            nominal_rate_pct: Decimal::ZERO,
            duration_months: ptz_total_months,
            deferment_months: ptz_defer,
            initial_monthly_payment: if ptz_defer > 0 {
                Decimal::ZERO
            } else {
                ptz_monthly
            },
            total_interest: Decimal::ZERO,
        });
    }
    if action_logement_amount > Decimal::ZERO {
        loan_lines.push(LoanLineSummary {
            label: "Prêt Accession Action Logement".to_string(),
            principal: round2(action_logement_amount),
            nominal_rate_pct: action_logement_rate_pct,
            duration_months: al_months,
            deferment_months: 0,
            initial_monthly_payment: al_monthly,
            total_interest: round2(total_interest_al),
        });
    }

    let delegation_total_savings =
        round2((total_insurance - total_delegation_insurance).max(Decimal::ZERO));
    let delegation_monthly_savings = if total_months > 0 {
        round2(delegation_total_savings / Decimal::from(total_months))
    } else {
        Decimal::ZERO
    };

    (
        crd_main,
        SmoothedSchedule {
            remaining_after_term: round2(crd_main.max(Decimal::ZERO) + crd_ptz + crd_al),
            total_borrowed,
            monthly_cashflows,
            principal_monthly_cashflows,
            max_monthly_credit,
            total_interest: round2(total_interest_main + total_interest_al),
            total_insurance: round2(total_insurance),
            delegation_total_savings,
            delegation_monthly_savings,
            loan_lines,
            steps,
            yearly_amortization,
        },
    )
}

/// Version légère sans allocation (pour les boucles de dichotomie : ~50x plus rapide).
fn simulate_smoothed_fast(
    principal_loan: Decimal,
    annual_rate_pct: Decimal,
    duration_months: u16,
    ptz: &PtzResult,
    ptz_effective: Decimal,
    action_logement_amount: Decimal,
    action_logement_rate_pct: Decimal,
    action_logement_max_months: u16,
    insurance_rate_pct: Decimal,
    target_total_monthly: Decimal,
) -> (Decimal, bool) {
    let i_main = annual_rate_pct / dec!(100) / dec!(12);
    let al_cap_months = action_logement_max_months.clamp(12, 300);
    let al_months = if action_logement_amount > Decimal::ZERO {
        duration_months.min(al_cap_months)
    } else {
        0
    };
    let al_monthly =
        monthly_payment_constant(action_logement_amount, action_logement_rate_pct, al_months);
    let ptz_defer = if ptz_effective > Decimal::ZERO {
        ptz.deferment_months.min(duration_months)
    } else {
        0
    };
    let ptz_repay = if ptz_effective > Decimal::ZERO {
        ptz.repayment_months
    } else {
        0
    };
    let ptz_total_months = ptz_defer + ptz_repay;
    let total_months = duration_months.max(ptz_total_months).max(al_months);

    let ptz_monthly = if ptz_effective > Decimal::ZERO && ptz_repay > 0 {
        round2(ptz_effective / Decimal::from(ptz_repay))
    } else {
        Decimal::ZERO
    };

    let ins_rate_monthly = (insurance_rate_pct / dec!(100)) / dec!(12);
    let ins_main = round2(principal_loan * ins_rate_monthly);
    let ins_ptz = round2(ptz_effective * ins_rate_monthly);
    let ins_al = round2(action_logement_amount * ins_rate_monthly);

    let mut crd_main = principal_loan;
    let mut crd_ptz = ptz_effective;
    let mut crd_al = action_logement_amount;
    let i_al = action_logement_rate_pct / dec!(100) / dec!(12);
    let mut infeasible = false;

    for m in 1..=total_months {
        let mut month_ins = Decimal::ZERO;
        if principal_loan > Decimal::ZERO && m <= duration_months {
            month_ins += ins_main;
        }
        if ptz_effective > Decimal::ZERO && m <= ptz_total_months {
            month_ins += ins_ptz;
        }
        if action_logement_amount > Decimal::ZERO && m <= al_months {
            month_ins += ins_al;
        }
        month_ins = round2(month_ins);

        let p_ptz = if ptz_effective > Decimal::ZERO && m > ptz_defer && crd_ptz > Decimal::ZERO {
            if m == ptz_total_months {
                crd_ptz
            } else {
                ptz_monthly.min(crd_ptz)
            }
        } else {
            Decimal::ZERO
        };
        crd_ptz = (crd_ptz - p_ptz).max(Decimal::ZERO);

        let p_al =
            if action_logement_amount > Decimal::ZERO && m <= al_months && crd_al > Decimal::ZERO {
                let int_al = round2(crd_al * i_al);
                let pay = if m == al_months {
                    crd_al + int_al
                } else {
                    al_monthly.min(crd_al + int_al)
                };
                let amort = (pay - int_al).max(Decimal::ZERO);
                crd_al = (crd_al - amort).max(Decimal::ZERO);
                pay
            } else {
                Decimal::ZERO
            };

        // Contrôle strict au centime près du plafond mensuel même lorsque crd_main == 0
        if p_ptz + p_al + month_ins > target_total_monthly + dec!(0.005) {
            infeasible = true;
            break;
        }

        if crd_main > Decimal::ZERO && m <= duration_months {
            let int_main = round2(crd_main * i_main);
            let desired_main = (target_total_monthly - p_ptz - p_al - month_ins).max(Decimal::ZERO);
            // Interdiction stricte de l'amortissement négatif (intérêts non couverts = anatocisme interdit)
            if desired_main < int_main {
                infeasible = true;
                break;
            }
            let capped = desired_main.min(crd_main + int_main);
            crd_main -= capped - int_main;
            if crd_main < dec!(0.01) && crd_main > dec!(-0.01) {
                crd_main = Decimal::ZERO;
            }
        }
    }

    (crd_main + crd_ptz + crd_al, infeasible)
}

/// Résout par dichotomie la mensualité cible minimale qui amortit exactement un capital principal donné.
fn solve_monthly_for_principal(
    principal_loan: Decimal,
    annual_rate_pct: Decimal,
    duration_months: u16,
    ptz: &PtzResult,
    ptz_effective: Decimal,
    action_logement_amount: Decimal,
    action_logement_rate_pct: Decimal,
    action_logement_max_months: u16,
    insurance_rate_pct: Decimal,
    delegation_insurance_rate_pct: Decimal,
    brs_monthly_fee: Decimal,
) -> SmoothedSchedule {
    let total_cap = principal_loan + ptz_effective + action_logement_amount;
    if total_cap <= Decimal::ZERO {
        return simulate_smoothed_schedule(
            Decimal::ZERO,
            annual_rate_pct,
            duration_months,
            ptz,
            Decimal::ZERO,
            Decimal::ZERO,
            action_logement_rate_pct,
            action_logement_max_months,
            insurance_rate_pct,
            delegation_insurance_rate_pct,
            brs_monthly_fee,
            Decimal::ZERO,
        )
        .1;
    }

    // Mensualité cible minimale exacte au centime : la plus petite valeur testée qui solde intégralement
    // toutes les lignes (pas d'arrondi au plus proche qui pourrait tomber sous le seuil de faisabilité).
    let feasible = |cents: i64| {
        let (rem_crd, infeasible) = simulate_smoothed_fast(
            principal_loan,
            annual_rate_pct,
            duration_months,
            ptz,
            ptz_effective,
            action_logement_amount,
            action_logement_rate_pct,
            action_logement_max_months,
            insurance_rate_pct,
            from_cents(cents),
        );
        rem_crd <= Decimal::ZERO && !infeasible
    };
    let mut hi = to_cents(dec!(25000).max(total_cap / dec!(12) + dec!(5000)));
    // Garde-fou : la borne haute doit être faisable (sinon on l'élargit, la cible sera toujours trouvée)
    while !feasible(hi) && hi < i64::MAX / 4 {
        hi *= 2;
    }
    let target_cents = bisect_min_feasible_cents(0, hi, feasible);

    simulate_smoothed_schedule(
        principal_loan,
        annual_rate_pct,
        duration_months,
        ptz,
        ptz_effective,
        action_logement_amount,
        action_logement_rate_pct,
        action_logement_max_months,
        insurance_rate_pct,
        delegation_insurance_rate_pct,
        brs_monthly_fee,
        from_cents(target_cents),
    )
    .1
}

/// Contexte commun à tous les montages d'un même scénario (profil, barèmes, type de bien).
struct MontageContext<'a> {
    profile: &'a BorrowerProfile,
    baremes: &'a Baremes2026,
    kind: EnvelopeKind,
    is_neuf: bool,
    duration_years: u16,
    duration_months: u16,
    al_max_months: u16,
    down_payment: Decimal,
    brs_fee: Decimal,
}

impl<'a> MontageContext<'a> {
    fn new(
        profile: &'a BorrowerProfile,
        baremes: &'a Baremes2026,
        kind: EnvelopeKind,
        brs_fee: Decimal,
    ) -> Self {
        let duration_years = profile.target_duration_years.clamp(10, 25);
        Self {
            profile,
            baremes,
            kind,
            is_neuf: kind != EnvelopeKind::AncienPrimo,
            duration_years,
            duration_months: duration_years * 12,
            al_max_months: baremes.action_logement_max_months.clamp(12, 300),
            down_payment: (profile.total_savings - profile.safety_cushion).max(Decimal::ZERO),
            brs_fee,
        }
    }
}

/// Répartition du besoin de financement entre les lignes de prêt pour un prix donné.
#[derive(Debug, Clone)]
struct Allocation {
    principal: Decimal,
    ptz_amount: Decimal,
    al_amount: Decimal,
    guarantee: GuaranteeBreakdown,
    principal_guarantee_upfront: Decimal,
    dossier_fees: Decimal,
    /// Honoraires du courtier (0 hors mode courtier).
    broker_fees: Decimal,
    total_project_cost: Decimal,
    down_payment_used: Decimal,
}

/// Montage complet (le seul calcul de financement du moteur : enveloppes ET plans de biens).
#[derive(Debug, Clone)]
struct Montage {
    notary: NotaryBreakdown,
    ptz: PtzResult,
    al_note: Option<String>,
    alloc: Allocation,
    sched: SmoothedSchedule,
    taeg_pct: Decimal,
    principal_taeg_pct: Decimal,
    usury_cap_pct: Decimal,
    usury_ok: bool,
    /// Usure dépassée même sans aucune aide (taux + assurance + frais) : il faut un meilleur taux, une assurance
    /// moins chère, des frais plus bas ou une autre durée ; le montage reste présenté avec une alerte.
    usury_structural: bool,
    /// Mensualité lissée ≤ plafond demandé (toujours vrai sans plafond).
    within_cap: bool,
    /// Aides réduites par rapport au maximum réglementaire pour respecter le plafond ou l'usure.
    ptz_reduced_from: Option<Decimal>,
    al_reduced_from: Option<Decimal>,
}

impl Montage {
    /// Montage présentable : sous le plafond, conforme à l'usure (ou dépassement structurel signalé) et intégralement soldé.
    fn is_valid(&self) -> bool {
        self.within_cap
            && (self.usury_ok || self.usury_structural)
            && self.sched.remaining_after_term == Decimal::ZERO
    }
}

/// Frais de dossier La Banque Postale sur le prêt principal (le PTZ et le prêt Action Logement n'en supportent pas) :
/// montant écrit dans l'offre si le profil l'indique, sinon grille officielle « % du prêt, minimum » des barèmes
/// (tarifs particuliers LBP 2026 et 2027 : 1 %, 500 € minimum). Aucun frais sans prêt principal.
pub fn lbp_dossier_fees(
    profile: &BorrowerProfile,
    baremes: &Baremes2026,
    principal: Decimal,
) -> Decimal {
    if principal <= Decimal::ZERO {
        return Decimal::ZERO;
    }
    if profile.lbp_dossier_fees_negotiated {
        return profile.lbp_dossier_fees.max(Decimal::ZERO);
    }
    let grid = round2(principal * baremes.lbp_dossier_fee_pct.max(Decimal::ZERO) / dec!(100));
    grid.max(baremes.lbp_dossier_fee_min_eur.max(Decimal::ZERO))
}

/// Honoraires du courtier en mode courtier : montant écrit dans le mandat si le profil l'indique, sinon estimation
/// des barèmes « % du montant total emprunté, borné par un minimum et un maximum » (repères publics : environ 1 %
/// du capital, forfaits d'environ 1 000 à 5 000 € ; aucun tarif réglementé). Rien hors mode courtier ni sans prêt :
/// le courtier ne peut rien encaisser avant le versement effectif des fonds prêtés (art. L519-6 CMF).
pub fn broker_fees(profile: &BorrowerProfile, baremes: &Baremes2026, borrowed: Decimal) -> Decimal {
    if !profile.use_broker || borrowed <= Decimal::ZERO {
        return Decimal::ZERO;
    }
    if profile.broker_fees_negotiated {
        return profile.broker_fees_eur.max(Decimal::ZERO);
    }
    let min = baremes.broker_fee_min_eur.max(Decimal::ZERO);
    let max = baremes.broker_fee_max_eur.max(min);
    round2(borrowed * baremes.broker_fee_pct.max(Decimal::ZERO) / dec!(100)).clamp(min, max)
}

/// Part maximale du PTZ dans le total emprunté (service-public F10871, « caractéristiques des autres prêts ») :
/// en tranches 2 à 4, le PTZ ne dépasse pas les autres prêts de plus de 2 ans (PTZ ≤ autres ⇔ PTZ ≤ total / 2) ;
/// en tranche 1, il peut les dépasser de 25 % au plus (PTZ ≤ 1,25 × autres ⇔ PTZ ≤ total × 5 / 9).
fn ptz_max_of_borrowed(borrowed: Decimal, ptz_tranche: Option<u8>) -> Decimal {
    let borrowed = borrowed.max(Decimal::ZERO);
    if ptz_tranche == Some(1) {
        floor2(borrowed * dec!(5) / dec!(9))
    } else {
        floor2(borrowed / dec!(2))
    }
}

/// Répartit le besoin (prix + notaire + garantie + dossier + courtier − apport) entre PTZ, Action Logement et prêt principal,
/// dans la limite des plafonds d'aides donnés. Le PTZ ne dépasse pas les autres prêts de plus de 2 ans (principal + AL),
/// de 25 % au plus en tranche 1 (service-public F10871) : voir `ptz_max_of_borrowed`.
/// Le couplage garantie ↔ capital emprunté est itéré jusqu'à stabilité au centime.
fn allocate(
    ctx: &MontageContext,
    price: Decimal,
    notary_total: Decimal,
    ptz_limit: Decimal,
    ptz_tranche: Option<u8>,
    al_limit: Decimal,
) -> Allocation {
    let profile = ctx.profile;
    let mut guarantee = compute_guarantee(
        Decimal::ZERO,
        profile.age_bracket,
        profile.guarantee_type,
        ctx.is_neuf,
        ctx.baremes,
    );
    let mut principal_guarantee_upfront = Decimal::ZERO;
    let mut dossier_fees = Decimal::ZERO;
    let mut broker = Decimal::ZERO;
    let mut principal = Decimal::ZERO;
    let mut ptz_amount = Decimal::ZERO;
    let mut al_amount = Decimal::ZERO;

    for _ in 0..12 {
        let project_cost = round2(price + notary_total + guarantee.upfront + dossier_fees + broker);
        let borrowed = (project_cost - ctx.down_payment).max(Decimal::ZERO);
        ptz_amount = ptz_limit
            .max(Decimal::ZERO)
            .min(ptz_max_of_borrowed(borrowed, ptz_tranche));
        al_amount = al_limit.max(Decimal::ZERO).min(borrowed - ptz_amount);
        principal = borrowed - ptz_amount - al_amount;
        let next_dossier = lbp_dossier_fees(profile, ctx.baremes, principal);
        let next_broker = broker_fees(profile, ctx.baremes, borrowed);
        let (next_guarantee, next_principal_upfront) = apply_written_guarantee(
            compute_guarantee_bundle(
                principal,
                ptz_amount,
                profile.age_bracket,
                profile.guarantee_type,
                ctx.is_neuf,
                ctx.baremes,
            ),
            principal,
            ptz_amount,
            profile,
        );
        let stable = next_guarantee.upfront == guarantee.upfront
            && next_dossier == dossier_fees
            && next_broker == broker;
        guarantee = next_guarantee;
        principal_guarantee_upfront = next_principal_upfront;
        dossier_fees = next_dossier;
        broker = next_broker;
        if stable {
            break;
        }
    }

    // Besoin = ressources au centime près : aucun sur-emprunt, aucun trou de financement.
    let total_project_cost =
        round2(price + notary_total + guarantee.upfront + dossier_fees + broker);
    let borrowed = principal + ptz_amount + al_amount;
    Allocation {
        principal,
        ptz_amount,
        al_amount,
        guarantee,
        principal_guarantee_upfront,
        dossier_fees,
        broker_fees: broker,
        total_project_cost,
        down_payment_used: (total_project_cost - borrowed).max(Decimal::ZERO),
    }
}

/// La répartition tient-elle sous le plafond mensuel (prêts soldés, sans amortissement négatif) ?
fn allocation_fits_cap(
    ctx: &MontageContext,
    ptz: &PtzResult,
    alloc: &Allocation,
    cap: Decimal,
) -> bool {
    if alloc.principal + alloc.ptz_amount + alloc.al_amount <= Decimal::ZERO {
        return true;
    }
    if cap <= Decimal::ZERO {
        return false;
    }
    let (rem, infeasible) = simulate_smoothed_fast(
        alloc.principal,
        ctx.profile.lbp_nominal_rate_pct,
        ctx.duration_months,
        ptz,
        alloc.ptz_amount,
        alloc.al_amount,
        ctx.baremes.action_logement_rate_pct,
        ctx.al_max_months,
        ctx.profile.insurance_rate_pct,
        cap,
    );
    rem <= Decimal::ZERO && !infeasible
}

/// Échéancier à la mensualité minimale exacte + TAEG global et TAEG du prêt principal seul.
fn evaluate_allocation(
    ctx: &MontageContext,
    ptz: &PtzResult,
    alloc: &Allocation,
) -> (SmoothedSchedule, Decimal, Decimal) {
    let sched = solve_monthly_for_principal(
        alloc.principal,
        ctx.profile.lbp_nominal_rate_pct,
        ctx.duration_months,
        ptz,
        alloc.ptz_amount,
        alloc.al_amount,
        ctx.baremes.action_logement_rate_pct,
        ctx.al_max_months,
        ctx.profile.insurance_rate_pct,
        ctx.profile.delegation_insurance_rate_pct,
        ctx.brs_fee,
    );
    // Honoraires du courtier : « frais payés ou dus à des intermédiaires » inclus dans le TAEG (service-public F2456).
    // Prudence : ils sont imputés en totalité au prêt principal pour le contrôle de l'usure.
    let taeg_pct = compute_taeg_pct(
        sched.total_borrowed,
        alloc.guarantee.upfront + alloc.dossier_fees + alloc.broker_fees,
        &sched.monthly_cashflows,
    );
    let principal_taeg_pct = if alloc.principal > Decimal::ZERO {
        compute_taeg_pct(
            alloc.principal,
            alloc.principal_guarantee_upfront + alloc.dossier_fees + alloc.broker_fees,
            &sched.principal_monthly_cashflows,
        )
    } else {
        Decimal::ZERO
    };
    (sched, taeg_pct, principal_taeg_pct)
}

/// Construit le meilleur montage pour un prix : aides maximales (PTZ puis Action Logement), réduites seulement
/// si nécessaire pour (1) tenir sous le plafond mensuel, (2) respecter le taux d'usure du prêt principal
/// (un prêt principal minuscule ne peut pas absorber ses frais fixes de dossier et de garantie).
fn build_montage(ctx: &MontageContext, price: Decimal, cap: Option<Decimal>) -> Montage {
    let profile = ctx.profile;
    let baremes = ctx.baremes;
    let price = price.max(Decimal::ZERO);
    let notary =
        compute_notary_fees_for_kind(price, ctx.kind, profile.is_first_time_buyer, baremes);
    let ptz = compute_ptz_2026(profile, price, ctx.kind);
    let (al_raw, al_note) = compute_action_logement_max(profile, baremes, price, ctx.kind);
    let ptz_max = if ptz.eligible {
        ptz.max_amount
    } else {
        Decimal::ZERO
    };

    let mut alloc = allocate(ctx, price, notary.total, ptz_max, ptz.tranche, al_raw);
    let greedy_ptz = alloc.ptz_amount;
    let greedy_al = alloc.al_amount;

    // 1. Plafond mensuel : le PTZ remboursé en parallèle (ou seul, après la fin du prêt principal) peut saturer
    //    certains mois. On cherche alors le plus grand PTZ (au centime) qui tient sous le plafond.
    //    L'Action Logement est conservée : à 1 % sur la durée du prêt principal, elle n'est jamais remboursée seule.
    if let Some(c) = cap {
        if alloc.ptz_amount > Decimal::ZERO && !allocation_fits_cap(ctx, &ptz, &alloc, c) {
            let top = alloc.ptz_amount;
            let mut infeasible_above = to_cents(top);
            let mut feasible_at = None;
            for fraction in [dec!(0.75), dec!(0.50), dec!(0.25), Decimal::ZERO] {
                let candidate = floor2(top * fraction);
                let a = allocate(ctx, price, notary.total, candidate, ptz.tranche, al_raw);
                if allocation_fits_cap(ctx, &ptz, &a, c) {
                    feasible_at = Some(to_cents(candidate));
                    break;
                }
                infeasible_above = to_cents(candidate);
            }
            if let Some(lo) = feasible_at {
                let best = bisect_max_feasible_cents(lo, infeasible_above, |cents| {
                    let a = allocate(
                        ctx,
                        price,
                        notary.total,
                        from_cents(cents),
                        ptz.tranche,
                        al_raw,
                    );
                    allocation_fits_cap(ctx, &ptz, &a, c)
                });
                alloc = allocate(
                    ctx,
                    price,
                    notary.total,
                    from_cents(best),
                    ptz.tranche,
                    al_raw,
                );
            }
        }
    }

    let usury_cap_pct = usury_cap_for_years(ctx.duration_years, baremes);
    let (mut sched, mut taeg_pct, mut principal_taeg_pct) = evaluate_allocation(ctx, &ptz, &alloc);
    let mut usury_structural = false;

    // 2. Usure (Art. L314-6) appréciée prêt par prêt : si le prêt principal dépasse le seuil, on transfère
    //    le minimum d'aides vers lui (Action Logement d'abord, puis PTZ) pour diluer ses frais fixes.
    if alloc.principal > Decimal::ZERO && principal_taeg_pct > usury_cap_pct {
        let no_aid = allocate(ctx, price, notary.total, Decimal::ZERO, None, Decimal::ZERO);
        let (_, _, no_aid_principal_taeg) = evaluate_allocation(ctx, &ptz, &no_aid);
        // Seuil visé : l'usure, ou, si même sans aide taux + assurance + frais la dépassent (dépassement structurel,
        // qui ne se corrige que par un meilleur taux, une assurance ou des frais moins chers, ou une autre durée), le meilleur TAEG atteignable
        // + 1 point : les aides sont conservées, mais jamais au prix d'un prêt principal artificiellement minuscule.
        let threshold = if no_aid_principal_taeg > usury_cap_pct {
            usury_structural = true;
            no_aid_principal_taeg + Decimal::ONE
        } else {
            usury_cap_pct
        };
        if principal_taeg_pct > threshold {
            let base_ptz = alloc.ptz_amount;
            let base_al = alloc.al_amount;
            let shifted = |cents: i64| {
                let r = from_cents(cents);
                let al_limit = (base_al - r).max(Decimal::ZERO);
                let ptz_limit = (base_ptz - (r - base_al).max(Decimal::ZERO)).max(Decimal::ZERO);
                allocate(ctx, price, notary.total, ptz_limit, ptz.tranche, al_limit)
            };
            let total_cents = to_cents(base_ptz + base_al);
            let r = bisect_min_feasible_cents(0, total_cents, |cents| {
                let a = shifted(cents);
                let (_, _, pt) = evaluate_allocation(ctx, &ptz, &a);
                pt <= threshold
            });
            alloc = shifted(r);
            let evaluated = evaluate_allocation(ctx, &ptz, &alloc);
            sched = evaluated.0;
            taeg_pct = evaluated.1;
            principal_taeg_pct = evaluated.2;
        }
    }

    let within_cap = cap.is_none_or(|c| sched.max_monthly_credit <= c.max(Decimal::ZERO));
    let usury_ok = taeg_pct <= usury_cap_pct && principal_taeg_pct <= usury_cap_pct;
    Montage {
        ptz_reduced_from: (alloc.ptz_amount < greedy_ptz).then_some(greedy_ptz),
        al_reduced_from: (alloc.al_amount < greedy_al).then_some(greedy_al),
        notary,
        ptz,
        al_note,
        alloc,
        sched,
        taeg_pct,
        principal_taeg_pct,
        usury_cap_pct,
        usury_ok,
        usury_structural,
        within_cap,
    }
}

/// Prix d'achat maximal (au centime) dont le montage est valide sous le plafond mensuel donné.
/// Recherche par dichotomie sur la même fonction de montage que les plans de biens : enveloppe et plan
/// d'un bien au même prix sont donc identiques par construction.
fn solve_max_price(ctx: &MontageContext, cap: Decimal) -> (Decimal, Montage) {
    let cap = cap.max(Decimal::ZERO);
    let upper = dec!(1_500_000)
        .max(ctx.down_payment + cap * Decimal::from(ctx.duration_months) + dec!(200_000));
    let best = bisect_max_feasible_cents(0, to_cents(upper), |cents| {
        build_montage(ctx, from_cents(cents), Some(cap)).is_valid()
    });
    let price = from_cents(best);
    (price, build_montage(ctx, price, Some(cap)))
}

/// Frais d'achat à régler en plus du prix : notaire, garantie versée au départ, frais de dossier, courtier.
fn purchase_fees(m: &Montage) -> Decimal {
    round2(m.notary.total + m.alloc.guarantee.upfront + m.alloc.dossier_fees + m.alloc.broker_fees)
}

/// Prix maximal (au centime) dont le montage est valide sous le plafond ET dont l'apport couvre les frais d'achat,
/// comme l'exigent la plupart des banques. `None` si même le plus petit achat a des frais supérieurs à l'apport
/// (un prix de 0 € n'est pas un achat : sans apport, aucun bien ne convient).
/// Les frais croissent avec le prix et l'apport mobilisé est constant : le prédicat est monotone.
fn max_price_with_fees_covered(ctx: &MontageContext, cap: Decimal) -> Option<Decimal> {
    let ok = |price: Decimal| {
        let m = build_montage(ctx, price, Some(cap.max(Decimal::ZERO)));
        m.is_valid() && m.alloc.down_payment_used >= purchase_fees(&m)
    };
    if !ok(Decimal::ZERO) {
        return None;
    }
    let (upper, _) = solve_max_price(ctx, cap);
    let best = bisect_max_feasible_cents(0, to_cents(upper), |cents| ok(from_cents(cents)));
    (best > 0).then(|| from_cents(best))
}

/// Alerte quand l'apport ne couvre pas les frais d'achat : le prêt dépasse alors le prix du bien. Aucune règle ne
/// l'interdit (ni loi, ni HCSF), mais la plupart des banques demandent un apport au moins égal à ces frais.
/// `price_if_covered` n'est appelé que si l'alerte s'affiche (recherche par dichotomie coûteuse) ; il rend `None` pour
/// le plan d'un bien (prix fixé), `Some(prix)` ou `Some(None)` pour une enveloppe.
fn down_payment_fees_note(
    m: &Montage,
    price_if_covered: impl FnOnce() -> Option<Option<Decimal>>,
) -> Option<String> {
    let fees = purchase_fees(m);
    if m.alloc.down_payment_used >= fees {
        return None;
    }
    let broker = if m.alloc.broker_fees > Decimal::ZERO {
        format!(", courtier {} €", fmt_amount(m.alloc.broker_fees))
    } else {
        String::new()
    };
    let mut note = format!(
        "Votre apport ({} €) ne couvre pas les frais d'achat ({} € : notaire {} €, garantie {} €, dossier {} €{}) : ce montage suppose que la banque prête aussi {} € de frais, soit plus que le prix du bien. Aucune loi ne l'interdit, mais la plupart des banques demandent un apport au moins égal à ces frais.",
        fmt_amount(m.alloc.down_payment_used),
        fmt_amount(fees),
        fmt_amount(m.notary.total),
        fmt_amount(m.alloc.guarantee.upfront),
        fmt_amount(m.alloc.dossier_fees),
        broker,
        fmt_amount(fees - m.alloc.down_payment_used)
    );
    match price_if_covered() {
        Some(Some(p)) => note.push_str(&format!(
            " Si votre banque l'exige, votre prix maximal descend à {} €.",
            fmt_amount(p)
        )),
        Some(None) => note.push_str(
            " Avec votre apport actuel, aucun achat n'a des frais assez bas : constituez d'abord cet apport.",
        ),
        None => note.push_str(&format!(
            " Il vous manque {} € d'apport pour ce bien.",
            fmt_amount(fees - m.alloc.down_payment_used)
        )),
    }
    Some(note)
}

/// Frais fixes du prêt principal (dossier, garantie, honoraires du courtier) quand ils pèsent au moins 5 % du prêt :
/// un petit prêt ne peut pas les absorber et son TAEG dépasse l'usure, ce qu'une délégation d'assurance ne corrige
/// pas. Même règle pour les enveloppes et pour le plan d'un bien, avec les pistes qui agissent sur ces frais.
struct SmallLoanFees {
    fixed: Decimal,
    what: &'static str,
    tip: &'static str,
}

impl SmallLoanFees {
    fn of(alloc: &Allocation) -> Option<Self> {
        let fixed =
            round2(alloc.dossier_fees + alloc.principal_guarantee_upfront + alloc.broker_fees);
        if alloc.principal <= Decimal::ZERO || fixed * dec!(100) < alloc.principal * dec!(5) {
            return None;
        }
        Some(if alloc.broker_fees > Decimal::ZERO {
            Self {
                fixed,
                what: "dossier, garantie, courtier",
                tip: "négocier les honoraires du courtier ou la suppression du minimum de frais de dossier, quitter le mode courtier, ou un achat sans prêt",
            }
        } else {
            Self {
                fixed,
                what: "dossier, garantie",
                tip:
                    "négocier la suppression du minimum de frais de dossier, ou un achat sans prêt",
            }
        })
    }
}

/// Explication du mode courtier : montant retenu, son origine (mandat ou estimation) et la règle de paiement.
fn broker_note(profile: &BorrowerProfile, baremes: &Baremes2026, fee: Decimal) -> Option<String> {
    if !profile.use_broker || fee <= Decimal::ZERO {
        return None;
    }
    let origin = if profile.broker_fees_negotiated {
        "montant de votre mandat".to_string()
    } else {
        format!(
            "estimation : {} % du montant emprunté, minimum {} €, maximum {} € — remplacez-la par le montant de votre mandat dans le profil",
            fmt_pct(baremes.broker_fee_pct, 2),
            fmt_amount(baremes.broker_fee_min_eur),
            fmt_amount(baremes.broker_fee_max_eur.max(baremes.broker_fee_min_eur))
        )
    };
    Some(format!(
        "Mode courtier : {} € d'honoraires ({}) s'ajoutent au coût du projet et au TAEG. Le courtier ne peut rien encaisser avant le versement effectif des fonds prêtés (art. L519-6 du Code monétaire et financier).",
        fmt_amount(fee),
        origin
    ))
}

/// Notes d'explication communes (aides réduites, usure structurelle, contrôle d'intégrité).
fn montage_notes(m: &Montage) -> Vec<String> {
    let mut notes = Vec::new();
    if m.sched.remaining_after_term != Decimal::ZERO {
        notes.push(format!(
            "Contrôle d'intégrité : l'échéancier laisse {} € de capital non remboursé en fin de prêt — montage à vérifier.",
            m.sched.remaining_after_term
        ));
    }
    if let Some(from) = m.ptz_reduced_from {
        notes.push(format!(
            "PTZ limité à {} € (au lieu de {} €) pour que le montage lissé reste sous votre plafond mensuel et conforme au taux d'usure.",
            fmt_amount(m.alloc.ptz_amount),
            fmt_amount(from)
        ));
    }
    if let Some(from) = m.al_reduced_from {
        notes.push(format!(
            "Prêt Action Logement limité à {} € (au lieu de {} €) : le Prêt Principal LBP doit rester assez important pour absorber ses frais fixes sous le taux d'usure.",
            fmt_amount(m.alloc.al_amount),
            fmt_amount(from)
        ));
    }
    if m.usury_structural {
        notes.push(format!(
            "Usure structurelle : même sans PTZ ni Action Logement, le TAEG du Prêt Principal dépasse le seuil de {} % — pour revenir sous le seuil, il faut un meilleur taux nominal, une assurance moins chère (délégation d'assurance), des frais de dossier ou de garantie plus bas, ou une autre durée.",
            fmt_pct(m.usury_cap_pct, 2)
        ));
    }
    notes
}

/// Plafond RFR Zone A / A bis 2026 pour BRS / TVA 5,5 % ANRU (barème officiel PSLA — Arrêté 24/02/2026).
///
/// `household_category` : catégorie de ménage (voir [`psla_household_category`]), égale au nombre d'occupants
/// sauf pour un jeune ménage ou un parent isolé.
pub fn rfr_cap_for_envelope(
    kind: EnvelopeKind,
    household_category: u8,
    baremes: &Baremes2026,
) -> Option<Decimal> {
    if !matches!(kind, EnvelopeKind::NeufBrs | EnvelopeKind::NeufTva55) {
        return None;
    }
    let (cap_1p, cap_2p) = match kind {
        EnvelopeKind::NeufBrs => (baremes.brs_rfr_cap_1p, baremes.brs_rfr_cap_2p),
        EnvelopeKind::NeufTva55 => (baremes.tva55_rfr_cap_1p, baremes.tva55_rfr_cap_2p),
        _ => return None,
    };
    // Si l'utilisateur a ajusté manuellement tva55_rfr_cap_2p différemment du barème BRS officiel, on met à l'échelle 3p+
    let scale_3p_plus = if kind == EnvelopeKind::NeufTva55
        && baremes.brs_rfr_cap_2p > Decimal::ZERO
        && baremes.tva55_rfr_cap_2p != baremes.brs_rfr_cap_2p
    {
        baremes.tva55_rfr_cap_2p / baremes.brs_rfr_cap_2p
    } else {
        Decimal::ONE
    };
    let cap = match household_category {
        0 | 1 => cap_1p,
        2 => cap_2p,
        3 => round2(baremes.brs_rfr_cap_3p * scale_3p_plus),
        4 => round2(baremes.brs_rfr_cap_4p * scale_3p_plus),
        5 => round2(baremes.brs_rfr_cap_5p * scale_3p_plus),
        6 => round2(baremes.brs_rfr_cap_6p * scale_3p_plus),
        n => round2(
            (baremes.brs_rfr_cap_6p + baremes.brs_rfr_cap_extra * Decimal::from(n - 6))
                * scale_3p_plus,
        ),
    };
    Some(cap)
}

/// Plafonds de ressources (revenu fiscal de référence N-2, zone A / A bis) des aides à l'accession, pour la
/// composition du foyer décrite dans le profil : ceux que le moteur applique, réunis pour les afficher à côté de
/// votre revenu (onglet Crédit, feuille de route).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct ResourceCaps {
    /// Nombre d'occupants du logement (coefficient familial du PTZ).
    pub household_size: u8,
    /// Catégorie de ménage PSLA / BRS / TVA 5,5 % (voir [`psla_household_category`]).
    pub psla_category: u8,
    /// Catégorie de ménage du logement intermédiaire, pour le prêt Action Logement.
    pub intermediate_category: u8,
    /// PTZ : 49 000 € × coefficient familial ; le revenu comparé est le plus élevé entre le RFR et le prix ÷ 9.
    pub ptz_cap: Decimal,
    /// Bail réel solidaire (et PSLA).
    pub brs_cap: Decimal,
    /// TVA à 5,5 % en quartier prioritaire (ANRU).
    pub tva55_cap: Decimal,
    /// Prêt Accession Action Logement (plafonds du logement intermédiaire, zone A).
    pub action_logement_cap: Decimal,
}

/// Plafonds de ressources du foyer décrit dans le profil (mêmes règles que les enveloppes).
pub fn resource_caps(profile: &BorrowerProfile, baremes: &Baremes2026) -> ResourceCaps {
    let psla = psla_household_category(profile);
    let intermediate = intermediate_housing_household_category(profile);
    ResourceCaps {
        household_size: profile.household_size.max(1),
        psla_category: psla,
        intermediate_category: intermediate,
        ptz_cap: dec!(49000) * family_coeff(profile.household_size),
        brs_cap: rfr_cap_for_envelope(EnvelopeKind::NeufBrs, psla, baremes).unwrap_or_default(),
        tva55_cap: rfr_cap_for_envelope(EnvelopeKind::NeufTva55, psla, baremes).unwrap_or_default(),
        action_logement_cap: action_logement_rfr_cap(intermediate, baremes),
    }
}

/// Calcule une enveloppe d'achat complète (Ancien, Neuf VEFA, Neuf TVA 5,5%, BRS).
pub fn compute_envelope(
    profile: &BorrowerProfile,
    baremes: &Baremes2026,
    kind: EnvelopeKind,
) -> FinancingEnvelope {
    let (title, subtitle, is_neuf) = match kind {
        EnvelopeKind::AncienPrimo => (
            "Ancien (Primo-accédant)".to_string(),
            format!(
                "Frais de notaire DMTO maintenus à {} % (exonéré hausse 2025-2028)",
                fmt_pct(baremes.dmto_ancien_primo_pct, 2)
            ),
            false,
        ),
        EnvelopeKind::NeufVefa => (
            "Neuf VEFA + PTZ".to_string(),
            "Frais réduits (~2,5 %) + PTZ 0 % lissé + Prêt Action Logement".to_string(),
            true,
        ),
        EnvelopeKind::NeufTva55 => (
            "Neuf TVA 5,5 % (quartier prioritaire)".to_string(),
            "Dans un quartier prioritaire ou à moins de 300 m (500 m pour certains quartiers en rénovation urbaine) · environ 12 % de moins qu'à 20 %".to_string(),
            true,
        ),
        EnvelopeKind::NeufBrs => (
            "Bail Réel Solidaire (BRS)".to_string(),
            "Murs seuls, 30 à 50 % sous le prix du marché (ANIL) + TVA 5,5 % + PTZ · redevance foncière intégrée".to_string(),
            true,
        ),
    };

    // Vérification éligibilité RFR pour TVA 5,5 % et BRS
    let mut eligible = true;
    let mut ineligibility_reason = None;
    if let Some(cap) = rfr_cap_for_envelope(kind, psla_household_category(profile), baremes) {
        match profile.rfr_n_minus_2 {
            Some(rfr) if rfr > cap => {
                eligible = false;
                ineligibility_reason = Some(format!(
                    "RFR N-2 ({} €) au-dessus du plafond Zone A 2026 ({} €).",
                    fmt_amount(rfr),
                    fmt_amount(cap)
                ));
            }
            None => {
                ineligibility_reason = Some(
                    "RFR N-2 non renseigné : vérifiez votre avis d'imposition pour confirmer l'éligibilité."
                        .to_string(),
                );
            }
            _ => {}
        }
    }

    compute_envelope_inner(
        profile,
        baremes,
        kind,
        title,
        subtitle,
        is_neuf,
        eligible,
        ineligibility_reason,
    )
}

#[derive(Debug, Clone)]
pub struct OwnerChargesBreakdown {
    pub property_tax: Decimal,
    pub copro: Decimal,
    pub home_insurance: Decimal,
    pub maintenance: Decimal,
    pub total: Decimal,
}

/// Estime les charges récurrentes mensuelles d'un propriétaire occupant (hors crédit et BRS).
/// - Taxe foncière : retenue à 100 % en rythme de croisière même dans le neuf (l'exonération de 2 ans s'arrête en année 3).
/// - Copropriété : abattement prudent de 25 % dans le neuf (RE2020, équipements récents).
/// - Assurance habitation propriétaire (MRH) : 100 %.
/// - Provision entretien & travaux (ALUR, équipements, ravalement) : abattement de 50 % dans le neuf (garantie décennale sur le gros œuvre).
pub fn estimate_owner_charges_for_kind(
    profile: &BorrowerProfile,
    is_neuf: bool,
) -> OwnerChargesBreakdown {
    let property_tax = round2(profile.owner_property_tax_monthly.max(Decimal::ZERO));
    let copro_base = profile.owner_copro_charges_monthly.max(Decimal::ZERO);
    let copro = if is_neuf {
        round2(copro_base * dec!(0.75))
    } else {
        round2(copro_base)
    };
    let home_insurance = round2(profile.owner_home_insurance_monthly.max(Decimal::ZERO));
    let maint_base = profile.owner_maintenance_monthly.max(Decimal::ZERO);
    let maintenance = if is_neuf {
        round2(maint_base * dec!(0.50))
    } else {
        round2(maint_base)
    };
    let total = round2(property_tax + copro + home_insurance + maintenance);
    OwnerChargesBreakdown {
        property_tax,
        copro,
        home_insurance,
        maintenance,
        total,
    }
}

/// Zonage ABC : le moteur applique les paramètres PTZ / BRS / TVA 5,5 % de la zone A / A bis.
/// C'est certain pour Paris et la petite couronne dense ; ailleurs (Seine-et-Marne, Plateau briard…),
/// le zonage doit être vérifié commune par commune (zone B1 : tranches, plafonds et quotités PTZ différents).
pub fn zoning_check_warning(postal_code: &str, commune: &str) -> Option<String> {
    let cp = postal_code.trim();
    let dept = cp.get(0..2).unwrap_or("");
    let plateau_briard = matches!(cp, "94440" | "94490" | "94510" | "94520" | "94880");
    let dense_core = cp.len() == 5
        && cp.chars().all(|c| c.is_ascii_digit())
        && matches!(dept, "75" | "92" | "93" | "94")
        && !plateau_briard;
    if dense_core {
        None
    } else {
        Some(format!(
            "Zonage ABC à vérifier pour {} ({}) : PTZ et plafonds BRS / TVA 5,5 % sont calculés avec les paramètres de la zone A / A bis — confirmez la zone sur le simulateur officiel de service-public.fr.",
            if commune.trim().is_empty() { "cette commune" } else { commune.trim() },
            if cp.is_empty() { "code postal inconnu" } else { cp }
        ))
    }
}

/// Estime la redevance foncière mensuelle BRS (OFS Île-de-France / Zone A ≈ 2,00 €/m²/mois)
/// lorsque l'annonce BRS ne précise pas encore le montant exact.
pub fn estimate_monthly_brs_fee(surface_m2: f64) -> Decimal {
    let surf = if surface_m2.is_finite() && surface_m2 >= 18.0 {
        surface_m2
    } else {
        42.0
    };
    let raw = (surf * 2.0).round().clamp(45.0, 250.0) as i64;
    Decimal::from(raw)
}

/// Plafonds mensuels de crédit (assurance incluse) communs aux enveloppes et aux plans de biens.
/// Tous sont arrondis au centime INFÉRIEUR : une mensualité égale au plafond ne dépasse jamais la limite exacte.
struct MonthlyCaps {
    hcsf: Decimal,
    reste_a_vivre: Decimal,
    bank: Decimal,
    owner_budget: Decimal,
    /// Plafond effectif = min(banque, budget propriétaire).
    effective: Decimal,
    min_reste_a_vivre: Decimal,
    custom_budget: Option<Decimal>,
}

fn monthly_caps(
    profile: &BorrowerProfile,
    baremes: &Baremes2026,
    brs_fee: Decimal,
    owner_charges_total: Decimal,
) -> MonthlyCaps {
    // 1. Plafond bancaire légal HCSF (35 % du revenu net AVANT impôt, assurance emprunteur incluse + BRS)
    let hcsf = floor2(
        profile.monthly_net_before_tax * baremes.hcsf_max_debt_ratio
            - profile.existing_monthly_debt
            - brs_fee,
    )
    .max(Decimal::ZERO);

    // 2. Plafond reste à vivre RÉEL : revenu APRÈS impôt − crédits − BRS − charges propriétaire − minimum vital
    let min_reste_a_vivre = baremes.min_reste_a_vivre_1p
        + baremes.min_reste_a_vivre_extra_person
            * Decimal::from(profile.household_size.saturating_sub(1));
    let reste_a_vivre = floor2(
        profile.monthly_net_before_tax
            - profile.monthly_income_tax.max(Decimal::ZERO)
            - profile.existing_monthly_debt
            - brs_fee
            - owner_charges_total
            - min_reste_a_vivre,
    )
    .max(Decimal::ZERO);

    let bank = hcsf.min(reste_a_vivre);

    // 3. Plafond budgétaire propriétaire (taux d'effort réel tout compris ou plafond mensuel personnalisé)
    let custom_budget = profile
        .max_total_housing_budget_monthly
        .filter(|b| *b > Decimal::ZERO);
    let owner_budget = if let Some(max_b) = custom_budget {
        floor2(max_b - brs_fee - owner_charges_total).max(Decimal::ZERO)
    } else if profile.include_owner_charges_in_capacity {
        floor2(
            profile.monthly_net_before_tax * baremes.hcsf_max_debt_ratio
                - profile.existing_monthly_debt
                - brs_fee
                - owner_charges_total,
        )
        .max(Decimal::ZERO)
    } else {
        bank
    };

    MonthlyCaps {
        hcsf,
        reste_a_vivre,
        bank,
        owner_budget,
        effective: bank.min(owner_budget),
        min_reste_a_vivre,
        custom_budget,
    }
}

fn compute_envelope_inner(
    profile: &BorrowerProfile,
    baremes: &Baremes2026,
    kind: EnvelopeKind,
    title: String,
    subtitle: String,
    is_neuf: bool,
    eligible: bool,
    ineligibility_reason: Option<String>,
) -> FinancingEnvelope {
    // Redevance foncière BRS estimée proportionnellement à la surface cible (~2,00 €/m²/mois en Zone A IDF)
    let estimated_brs_fee = if kind == EnvelopeKind::NeufBrs {
        estimate_monthly_brs_fee(profile.min_surface_m2.max(38.0))
    } else {
        Decimal::ZERO
    };

    // Charges récurrentes de propriétaire (TF + Copro + MRH + Entretien)
    let owner = estimate_owner_charges_for_kind(profile, is_neuf);
    let caps = monthly_caps(profile, baremes, estimated_brs_fee, owner.total);
    let max_monthly_credit = caps.effective;

    let capacity_limiting_factor =
        if max_monthly_credit == caps.owner_budget && caps.owner_budget < caps.bank {
            if let Some(max_b) = caps.custom_budget {
                format!(
                    "Budget logement tout compris ({} €/m dont {} €/m de charges propriétaire)",
                    fmt_amount(max_b),
                    fmt_amount(owner.total)
                )
            } else {
                format!(
                    "Effort réel propriétaire ≤ {} % ({} €/m de charges propriétaire déduites)",
                    fmt_pct(baremes.hcsf_max_debt_ratio * dec!(100), 0),
                    fmt_amount(owner.total)
                )
            }
        } else if caps.reste_a_vivre < caps.hcsf {
            format!(
                "Reste à vivre réel minimal IDF ({} €/m après impôt et charges propriétaire)",
                fmt_amount(caps.min_reste_a_vivre)
            )
        } else {
            format!(
                "Plafond bancaire HCSF {} %",
                fmt_pct(baremes.hcsf_max_debt_ratio * dec!(100), 0)
            )
        };

    // Prix maximal = dichotomie sur LE montage (identique au plan de financement d'un bien au même prix)
    let ctx = MontageContext::new(profile, baremes, kind, estimated_brs_fee);
    let (max_purchase_price, montage) = solve_max_price(&ctx, max_monthly_credit);
    let bank_max_purchase_price = if caps.bank > max_monthly_credit {
        solve_max_price(&ctx, caps.bank).0
    } else {
        max_purchase_price
    };

    let usury_cap = montage.usury_cap_pct;
    let taeg_pct = montage.taeg_pct;
    let principal_taeg_pct = montage.principal_taeg_pct;
    let usury_ok = montage.usury_ok;
    let notary = &montage.notary;
    let alloc = &montage.alloc;
    let sched = &montage.sched;

    // Un prêt dont le TAEG dépasse l'usure ne peut pas être accordé (art. L314-6) : l'enveloppe n'est pas finançable,
    // comme le plan d'un bien dans le même cas. Le motif dit quoi changer.
    let (eligible, ineligibility_reason) = if eligible
        && !usury_ok
        && alloc.principal > Decimal::ZERO
    {
        let reason = if let Some(fees) = SmallLoanFees::of(alloc) {
            format!(
                "Prêt non accordable : {} € de frais fixes ({}) sur un prêt de {} € portent son TAEG à {} %, au-delà du taux d'usure ({} %). Pistes : {}.",
                fmt_amount(fees.fixed),
                fees.what,
                fmt_amount(alloc.principal),
                fmt_pct(principal_taeg_pct, 2),
                fmt_pct(usury_cap, 2),
                fees.tip
            )
        } else {
            format!(
                "Prêt non accordable : TAEG du prêt principal {} % au-delà du taux d'usure ({} %). Pistes : meilleur taux nominal, assurance moins chère (délégation d'assurance), frais de dossier ou de garantie plus bas, ou une autre durée.",
                fmt_pct(principal_taeg_pct, 2),
                fmt_pct(usury_cap, 2)
            )
        };
        (false, Some(reason))
    } else {
        (eligible, ineligibility_reason)
    };

    let total_monthly_owner_cost =
        round2(sched.max_monthly_credit + estimated_brs_fee + owner.total);
    let current_tenant_cost = round2(
        profile.current_rent.max(Decimal::ZERO)
            + profile.current_tenant_insurance_monthly.max(Decimal::ZERO),
    );

    let debt_ratio_pct = if profile.monthly_net_before_tax > Decimal::ZERO {
        round2(
            (sched.max_monthly_credit + profile.existing_monthly_debt + estimated_brs_fee)
                / profile.monthly_net_before_tax
                * dec!(100),
        )
    } else {
        Decimal::ZERO
    };
    let total_effort_ratio_pct = if profile.monthly_net_before_tax > Decimal::ZERO {
        round2(
            (total_monthly_owner_cost + profile.existing_monthly_debt)
                / profile.monthly_net_before_tax
                * dec!(100),
        )
    } else {
        Decimal::ZERO
    };
    let reste_a_vivre = round2(
        profile.monthly_net_before_tax
            - profile.monthly_income_tax.max(Decimal::ZERO)
            - total_monthly_owner_cost
            - profile.existing_monthly_debt,
    );
    let saut_de_charge = round2(total_monthly_owner_cost - current_tenant_cost);

    // Économie exacte en délégation d'assurance calculée ligne par ligne sur les durées réelles
    let delegation_total_savings = sched.delegation_total_savings;

    let mut advisor_notes = montage_notes(&montage);
    if let Some(note) = broker_note(profile, baremes, montage.alloc.broker_fees) {
        advisor_notes.push(note);
    }
    if let Some(note) = down_payment_fees_note(&montage, || {
        Some(max_price_with_fees_covered(&ctx, max_monthly_credit))
    }) {
        advisor_notes.push(note);
    }
    advisor_notes.push(format!(
        "Charges propriétaire anticipées : {} €/mois (Taxe foncière {} € + Copro {} € + MRH {} € + Entretien {} €) → Coût logement réel : {} €/mois ({} % effort global vs {} % HCSF banque).",
        fmt_amount(owner.total),
        fmt_amount(owner.property_tax),
        fmt_amount(owner.copro),
        fmt_amount(owner.home_insurance),
        fmt_amount(owner.maintenance),
        fmt_amount(total_monthly_owner_cost),
        fmt_pct(total_effort_ratio_pct, 1),
        fmt_pct(debt_ratio_pct, 1)
    ));
    if profile.monthly_income_tax <= Decimal::ZERO {
        advisor_notes.push(
            "Renseignez votre impôt mensuel (prélèvement à la source) dans votre profil : le reste à vivre réel se calcule après impôt."
                .to_string(),
        );
    }
    if let Some(note) = montage.al_note.clone() {
        advisor_notes.push(note);
    }
    if principal_taeg_pct > usury_cap {
        advisor_notes.push(format!(
            "Alerte usure (Art. L314-6) : le TAEG du Prêt Principal LBP seul ({} %) dépasse le seuil Banque de France ({} %), même si le PTZ abaisse le TAEG global ({} %). Pour revenir sous le seuil : meilleur taux nominal, assurance moins chère (délégation d'assurance), frais de dossier ou de garantie plus bas, ou une autre durée.",
            fmt_pct(principal_taeg_pct, 2),
            fmt_pct(usury_cap, 2),
            fmt_pct(taeg_pct, 2)
        ));
    }
    if bank_max_purchase_price > max_purchase_price + dec!(1000) {
        advisor_notes.push(format!(
            "Capacité bancaire HCSF brute : {} € — ramenée à {} € en intégrant vos {} €/mois de charges propriétaire ({}).",
            fmt_amount(bank_max_purchase_price),
            fmt_amount(max_purchase_price),
            fmt_amount(owner.total),
            capacity_limiting_factor
        ));
    }
    if saut_de_charge > dec!(250) {
        advisor_notes.push(format!(
            "Vrai saut de charge tout compris : +{} €/mois par rapport à votre coût locataire actuel ({} €/mois loyer CC + MRH). Mettez en avant votre capacité d'épargne mensuelle régulière sur vos 3 derniers relevés.",
            fmt_amount(saut_de_charge),
            fmt_amount(current_tenant_cost)
        ));
    } else if saut_de_charge <= Decimal::ZERO {
        advisor_notes.push(format!(
            "Coût logement propriétaire tout compris ({} €/mois) inférieur ou égal à votre budget locataire actuel ({} €/mois) : dossier très rassurant pour LBP.",
            fmt_amount(total_monthly_owner_cost),
            fmt_amount(current_tenant_cost)
        ));
    }
    if profile.age_bracket == AgeBracket::Under36 {
        advisor_notes.push(
            "Demandez au conseiller LBP la grille bonifiée « Jeune primo-accédant (< 36 ans) »."
                .to_string(),
        );
    }
    if matches!(profile.age_bracket, AgeBracket::Under36 | AgeBracket::Age36) {
        advisor_notes.push(
            "Demandez la garantie Crédit Logement « Initio » (< 37 ans) : 0 € de commission à avancer."
                .to_string(),
        );
    }
    if delegation_total_savings > dec!(2000) {
        advisor_notes.push(format!(
            "Délégation d'assurance (à {} %) : jusqu'à {} € d'économie réelle sur les durées effectives des prêts.",
            fmt_pct(profile.delegation_insurance_rate_pct, 2),
            fmt_amount(delegation_total_savings)
        ));
    }
    if !is_neuf && profile.is_first_time_buyer {
        advisor_notes.push(format!(
            "Primo-accédant : vous échappez à la hausse DMTO 2025-2028 ({} % au lieu de {} % en 75/77/93/94).",
            fmt_pct(baremes.dmto_ancien_primo_pct, 2),
            fmt_pct(baremes.dmto_ancien_standard_pct, 2)
        ));
    }

    FinancingEnvelope {
        kind,
        title,
        subtitle,
        eligible,
        ineligibility_reason,
        max_purchase_price,
        notary_fees: notary.total,
        notary_emoluments_ttc: notary.emoluments_ttc,
        notary_taxes: notary.taxes,
        guarantee_upfront: alloc.guarantee.upfront,
        guarantee_estimated_refund: alloc.guarantee.estimated_refund,
        guarantee_label: alloc.guarantee.label.clone(),
        dossier_fees: alloc.dossier_fees,
        broker_fees: alloc.broker_fees,
        down_payment_used: alloc.down_payment_used,
        total_borrowed: sched.total_borrowed,
        ptz_amount: alloc.ptz_amount,
        ptz_tranche: if alloc.ptz_amount > Decimal::ZERO {
            montage.ptz.tranche
        } else {
            None
        },
        action_logement_amount: alloc.al_amount,
        monthly_loan_payment: sched.max_monthly_credit,
        estimated_brs_fee,
        owner_property_tax_monthly: owner.property_tax,
        owner_copro_charges_monthly: owner.copro,
        owner_home_insurance_monthly: owner.home_insurance,
        owner_maintenance_monthly: owner.maintenance,
        estimated_owner_charges_monthly: owner.total,
        total_monthly_owner_cost,
        debt_ratio_pct,
        total_effort_ratio_pct,
        reste_a_vivre,
        saut_de_charge,
        bank_max_purchase_price,
        capacity_limiting_factor,
        taeg_pct,
        principal_taeg_pct,
        usury_cap_pct: usury_cap,
        usury_ok,
        total_credit_cost: round2(
            sched.total_interest
                + sched.total_insurance
                + alloc.guarantee.net_cost
                + alloc.dossier_fees
                + alloc.broker_fees,
        ),
        delegation_total_savings,
        loan_lines: sched.loan_lines.clone(),
        steps: sched.steps.clone(),
        yearly_amortization: sched.yearly_amortization.clone(),
        advisor_notes,
    }
}

/// Calcule les 4 enveloppes primo-accédant en parallèle.
pub fn compute_all_envelopes(
    profile: &BorrowerProfile,
    baremes: &Baremes2026,
) -> Vec<FinancingEnvelope> {
    vec![
        compute_envelope(profile, baremes, EnvelopeKind::AncienPrimo),
        compute_envelope(profile, baremes, EnvelopeKind::NeufVefa),
        compute_envelope(profile, baremes, EnvelopeKind::NeufTva55),
        compute_envelope(profile, baremes, EnvelopeKind::NeufBrs),
    ]
}

/// Financement d'un lot d'un programme : même moteur que l'annonce, au prix et à la surface du lot.
///
/// Les charges de copropriété, la taxe foncière et la redevance BRS publiées pour l'annonce (celles du lot le moins
/// cher) sont rapportées à la surface du lot ; absentes, le moteur les estime comme pour l'annonce.
pub fn compute_lot_financing(
    profile: &BorrowerProfile,
    baremes: &Baremes2026,
    listing: &Listing,
    lot: &ListingLot,
) -> LotFinancingSummary {
    let mut synth = listing.clone();
    synth.lots = Vec::new();
    let ratio = if listing.surface_m2 > 0.0 && lot.surface_m2 > 0.0 {
        lot.surface_m2 / listing.surface_m2
    } else {
        1.0
    };
    let same_surface = (ratio - 1.0).abs() < 1e-9;
    let ratio_dec = Decimal::from_f64_retain(ratio).unwrap_or(Decimal::ONE);
    let prorate = |v: Option<Decimal>| -> Option<Decimal> {
        if same_surface {
            v
        } else {
            v.map(|x| round2(x * ratio_dec))
        }
    };
    let charges_prorated = !same_surface
        && (listing.monthly_copro_charges.is_some()
            || listing.annual_property_tax.is_some()
            || listing.monthly_brs_fee.is_some());
    synth.price = lot.price;
    synth.surface_m2 = lot.surface_m2;
    synth.monthly_copro_charges = prorate(listing.monthly_copro_charges);
    synth.annual_property_tax = prorate(listing.annual_property_tax);
    synth.monthly_brs_fee = prorate(listing.monthly_brs_fee);
    let plan = compute_property_plan(profile, baremes, &synth);
    LotFinancingSummary {
        envelope_kind: plan.envelope_kind,
        financeable: plan.financeable,
        budget_ok: plan.budget_ok,
        total_project_cost: plan.total_project_cost,
        monthly_credit_with_insurance: plan.monthly_credit_with_insurance,
        total_monthly_housing_cost: plan.total_monthly_housing_cost,
        debt_ratio_pct: plan.debt_ratio_pct,
        reste_a_vivre: plan.reste_a_vivre,
        charges_prorated,
    }
}

/// Calcule le plan de financement La Banque Postale dédié à un bien spécifique.
pub fn compute_property_plan(
    profile: &BorrowerProfile,
    baremes: &Baremes2026,
    listing: &Listing,
) -> PropertyFinancingPlan {
    compute_property_plan_with_schedule(profile, baremes, listing).0
}

/// Variante interne exposant aussi l'échéancier lissé (contrôles d'invariants dans les tests).
fn compute_property_plan_with_schedule(
    profile: &BorrowerProfile,
    baremes: &Baremes2026,
    listing: &Listing,
) -> (PropertyFinancingPlan, SmoothedSchedule) {
    let kind = match listing.property_type {
        PropertyType::Ancien => EnvelopeKind::AncienPrimo,
        PropertyType::NeufVefa => EnvelopeKind::NeufVefa,
        PropertyType::NeufTva55 => EnvelopeKind::NeufTva55,
        PropertyType::NeufBrs => EnvelopeKind::NeufBrs,
    };
    let is_neuf = kind != EnvelopeKind::AncienPrimo;
    let down_payment_available =
        (profile.total_savings - profile.safety_cushion).max(Decimal::ZERO);

    let (monthly_brs_fee, brs_fee_is_estimated) = if kind == EnvelopeKind::NeufBrs {
        match listing.monthly_brs_fee {
            Some(v) if v > Decimal::ZERO => (round2(v), false),
            _ => (estimate_monthly_brs_fee(listing.surface_m2), true),
        }
    } else if let Some(v) = listing.monthly_brs_fee.filter(|v| *v > Decimal::ZERO) {
        (round2(v), false)
    } else {
        (Decimal::ZERO, false)
    };

    // Charges propriétaire réelles (priorité aux chiffres connus du bien, sinon estimations prudentes du profil)
    let owner_defaults = estimate_owner_charges_for_kind(profile, is_neuf);
    let (monthly_copro, copro_is_estimated) = match listing.monthly_copro_charges {
        Some(c) if c > Decimal::ZERO => (round2(c), false),
        _ => (owner_defaults.copro, true),
    };
    let (monthly_tax, tax_is_estimated) = match listing.annual_property_tax {
        Some(t) if t > Decimal::ZERO => (
            round2(t / dec!(12)),
            listing.annual_property_tax_is_estimated,
        ),
        _ => (owner_defaults.property_tax, true),
    };
    let monthly_home_insurance = owner_defaults.home_insurance;
    let monthly_maintenance = owner_defaults.maintenance;
    let total_owner_charges_monthly =
        round2(monthly_copro + monthly_tax + monthly_home_insurance + monthly_maintenance);

    // Même montage que les enveloppes, sous les mêmes plafonds (calculés avec les charges réelles du bien) :
    // les aides ne sont réduites que si nécessaire pour tenir le plafond ou l'usure.
    let caps = monthly_caps(
        profile,
        baremes,
        monthly_brs_fee,
        total_owner_charges_monthly,
    );
    let ctx = MontageContext::new(profile, baremes, kind, monthly_brs_fee);
    let montage = build_montage(&ctx, listing.price, Some(caps.effective));
    let notary = montage.notary.clone();
    let guar = montage.alloc.guarantee.clone();
    let dossier_fees_eff = montage.alloc.dossier_fees;
    let broker_fees_eff = montage.alloc.broker_fees;
    let total_project_cost = montage.alloc.total_project_cost;
    let down_payment_used = montage.alloc.down_payment_used;
    let ptz_eff = montage.alloc.ptz_amount;
    let al_amount = montage.alloc.al_amount;
    let al_note = montage.al_note.clone();
    let taeg_pct = montage.taeg_pct;
    let principal_taeg_pct = montage.principal_taeg_pct;
    let usury_cap = montage.usury_cap_pct;
    let usury_ok = montage.usury_ok;
    let small_loan_fees = SmallLoanFees::of(&montage.alloc);
    let principal_amount = montage.alloc.principal;
    let mut montage_warnings = montage_notes(&montage);
    if let Some(note) = down_payment_fees_note(&montage, || None) {
        montage_warnings.push(note);
    }
    let sched = montage.sched;

    let total_monthly_housing =
        round2(sched.max_monthly_credit + monthly_brs_fee + total_owner_charges_monthly);
    let current_tenant_cost = round2(
        profile.current_rent.max(Decimal::ZERO)
            + profile.current_tenant_insurance_monthly.max(Decimal::ZERO),
    );

    let debt_ratio_pct = if profile.monthly_net_before_tax > Decimal::ZERO {
        round2(
            (sched.max_monthly_credit + profile.existing_monthly_debt + monthly_brs_fee)
                / profile.monthly_net_before_tax
                * dec!(100),
        )
    } else {
        dec!(100)
    };
    let total_effort_ratio_pct = if profile.monthly_net_before_tax > Decimal::ZERO {
        round2(
            (total_monthly_housing + profile.existing_monthly_debt)
                / profile.monthly_net_before_tax
                * dec!(100),
        )
    } else {
        dec!(100)
    };
    let reste_a_vivre = round2(
        profile.monthly_net_before_tax
            - profile.monthly_income_tax.max(Decimal::ZERO)
            - total_monthly_housing
            - profile.existing_monthly_debt,
    );
    let saut_de_charge = round2(total_monthly_housing - current_tenant_cost);
    let min_rav = caps.min_reste_a_vivre;

    let mut warnings = montage_warnings;
    if is_neuf {
        if let Some(w) = zoning_check_warning(&listing.postal_code, &listing.commune) {
            warnings.push(w);
        }
    }
    if let Some(note) = al_note {
        warnings.push(note);
    }
    let mut rfr_eligible = true;
    if let Some(cap) = rfr_cap_for_envelope(kind, psla_household_category(profile), baremes) {
        match profile.rfr_n_minus_2 {
            Some(rfr) if rfr > cap => {
                rfr_eligible = false;
                let label = if kind == EnvelopeKind::NeufBrs {
                    "BRS"
                } else {
                    "TVA 5,5 % (quartier prioritaire)"
                };
                warnings.push(format!(
                    "Non éligible {} : votre RFR N-2 ({} €) dépasse le plafond réglementaire Zone A 2026 ({} €).",
                    label,
                    fmt_amount(rfr),
                    fmt_amount(cap)
                ));
            }
            None => {
                warnings.push(
                    "RFR N-2 non renseigné : vérifiez votre avis d'imposition pour confirmer l'éligibilité BRS / TVA 5,5 %."
                        .to_string(),
                );
            }
            _ => {}
        }
    }

    // Vérification du plafond légal de prix HT/m² BRS / TVA 5,5 % (Arrêté 24/02/2026 : 4 423 € Zone A / 5 837 € Zone A bis)
    if matches!(kind, EnvelopeKind::NeufBrs | EnvelopeKind::NeufTva55)
        && listing.surface_m2 >= 12.0
        && listing.price > Decimal::ZERO
    {
        if let Some(surf_dec) = Decimal::from_f64_retain(listing.surface_m2) {
            let price_ht_m2 = round2((listing.price / dec!(1.055)) / surf_dec);
            if price_ht_m2 > baremes.brs_price_cap_ht_m2_zone_abis {
                warnings.push(format!(
                    "Prix HT/m² ({} €/m²) supérieur au plafond réglementaire Zone A bis ({} € HT/m²) : vérifiez si annexes/parking majorent la surface utile.",
                    fmt_amount(price_ht_m2),
                    fmt_amount(baremes.brs_price_cap_ht_m2_zone_abis)
                ));
            } else if price_ht_m2 > baremes.brs_price_cap_ht_m2_zone_a {
                warnings.push(format!(
                    "Prix HT/m² ({} €/m²) supérieur au plafond Zone A ({} € HT/m², OK uniquement si commune en Zone A bis ≤ {} € HT/m² ou surfaces annexes).",
                    fmt_amount(price_ht_m2),
                    fmt_amount(baremes.brs_price_cap_ht_m2_zone_a),
                    fmt_amount(baremes.brs_price_cap_ht_m2_zone_abis)
                ));
            }
        }
    }

    let hcsf_pct = baremes.hcsf_max_debt_ratio * dec!(100);
    // Comparaisons HCSF exactes sur les montants (et non sur un ratio arrondi à 2 décimales,
    // qui laisserait passer jusqu'à ~0,16 € de dépassement sur 3 200 €/mois).
    let hcsf_limit_exact = profile.monthly_net_before_tax * baremes.hcsf_max_debt_ratio;
    let hcsf_ok = profile.monthly_net_before_tax > Decimal::ZERO
        && sched.max_monthly_credit + profile.existing_monthly_debt + monthly_brs_fee
            <= hcsf_limit_exact;
    let total_effort_ok = profile.monthly_net_before_tax > Decimal::ZERO
        && total_monthly_housing + profile.existing_monthly_debt <= hcsf_limit_exact;
    if !hcsf_ok {
        warnings.push(format!(
            "Taux d'endettement bancaire HCSF ({} %) supérieur au plafond légal ({} %).",
            fmt_pct(debt_ratio_pct, 2),
            fmt_pct(hcsf_pct, 0)
        ));
    }

    // Contrôle du budget propriétaire tout compris (crédit + BRS + copro + TF + MRH + entretien)
    let custom_budget = profile
        .max_total_housing_budget_monthly
        .filter(|b| *b > Decimal::ZERO);
    let budget_ok = if let Some(max_b) = custom_budget {
        if total_monthly_housing > max_b {
            warnings.push(format!(
                "Coût réel propriétaire ({} €/mois dont {} € de charges) supérieur à votre budget logement tout compris ({} €/mois).",
                fmt_amount(total_monthly_housing),
                fmt_amount(total_owner_charges_monthly),
                fmt_amount(max_b)
            ));
            false
        } else {
            true
        }
    } else if profile.include_owner_charges_in_capacity {
        if !total_effort_ok {
            warnings.push(format!(
                "Accepté HCSF banque ({} %), MAIS effort réel propriétaire tout compris = {} % ({} €/mois dont {} € de charges TF/copro/MRH/entretien > seuil prudent {} %).",
                fmt_pct(debt_ratio_pct, 1),
                fmt_pct(total_effort_ratio_pct, 2),
                fmt_amount(total_monthly_housing),
                fmt_amount(total_owner_charges_monthly),
                fmt_pct(hcsf_pct, 0)
            ));
            false
        } else {
            true
        }
    } else {
        if total_effort_ratio_pct > dec!(42) {
            warnings.push(format!(
                "Attention : effort logement réel tout compris élevé ({} %, soit {} €/mois avec {} € de charges propriétaire).",
                fmt_pct(total_effort_ratio_pct, 1),
                fmt_amount(total_monthly_housing),
                fmt_amount(total_owner_charges_monthly)
            ));
        }
        true
    };

    if reste_a_vivre < min_rav {
        warnings.push(format!(
            "Reste à vivre réel après impôt et charges propriétaire ({} €) inférieur au repère Île-de-France ({} €).",
            fmt_amount(reste_a_vivre),
            fmt_amount(min_rav)
        ));
    }
    if saut_de_charge > dec!(300) {
        warnings.push(format!(
            "Saut de charge réel élevé : +{} €/mois tout compris par rapport à votre budget locataire actuel ({} €/mois).",
            fmt_amount(saut_de_charge),
            fmt_amount(current_tenant_cost)
        ));
    }
    if !usury_ok {
        if let Some(fees) = &small_loan_fees {
            warnings.push(format!(
                "TAEG du prêt principal ({} %) supérieur au taux d'usure ({} %, art. L314-6) : {} € de frais fixes ({}) sur un prêt de {} €, ce qu'une délégation d'assurance ne compense pas. Pistes : {}.",
                fmt_pct(principal_taeg_pct, 2),
                fmt_pct(usury_cap, 2),
                fmt_amount(fees.fixed),
                fees.what,
                fmt_amount(principal_amount),
                fees.tip
            ));
        } else if principal_taeg_pct > usury_cap && taeg_pct <= usury_cap {
            warnings.push(format!(
                "TAEG du Prêt Principal LBP seul ({} %) supérieur au taux d'usure ({} %, Art. L314-6) malgré un TAEG global de {} % : passez en délégation d'assurance.",
                fmt_pct(principal_taeg_pct, 2),
                fmt_pct(usury_cap, 2),
                fmt_pct(taeg_pct, 2)
            ));
        } else {
            warnings.push(format!(
                "TAEG estimé ({} %) supérieur au taux d'usure ({} %) : passez en délégation d'assurance.",
                fmt_pct(taeg_pct.max(principal_taeg_pct), 2),
                fmt_pct(usury_cap, 2)
            ));
        }
    }
    if down_payment_available < notary.total {
        warnings.push(
            "Apport net inférieur aux frais de notaire : la banque exige généralement de couvrir au moins les frais de notaire + garantie."
                .to_string(),
        );
    }
    if brs_fee_is_estimated && monthly_brs_fee > Decimal::ZERO {
        warnings.push(format!(
            "Redevance foncière BRS estimée à {} €/mois (~2 €/m²/mois × {} m²) : confirmez le barème OFS exact.",
            fmt_amount(monthly_brs_fee),
            fr_num(listing.surface_m2, 0)
        ));
    }

    let monthly_energy_cost = match (
        listing.annual_energy_cost_min,
        listing.annual_energy_cost_max,
    ) {
        (Some(lo), Some(hi)) if lo > Decimal::ZERO && hi >= lo => {
            Some(round2(((lo + hi) / dec!(2)) / dec!(12)))
        }
        (Some(lo), _) if lo > Decimal::ZERO => Some(round2(lo / dec!(12))),
        (_, Some(hi)) if hi > Decimal::ZERO => Some(round2(hi / dec!(12))),
        _ => None,
    };
    let total_monthly_with_energy =
        round2(total_monthly_housing + monthly_energy_cost.unwrap_or(Decimal::ZERO));
    if let Some(mo_en) = monthly_energy_cost {
        if mo_en >= dec!(108) {
            warnings.push(format!(
                "Facture énergétique DPE élevée (~{} €/mois, soit ~{} €/an) : vérifier si le chauffage est collectif (inclus dans la copro) ou individuel.",
                fmt_amount(mo_en),
                fmt_amount(mo_en * dec!(12))
            ));
        }
    }

    let schedule_ok = sched.remaining_after_term == Decimal::ZERO;

    let financeable =
        rfr_eligible && hcsf_ok && reste_a_vivre >= min_rav && usury_ok && budget_ok && schedule_ok;

    let delegation_monthly_savings = sched.delegation_monthly_savings;
    let delegation_total_savings = sched.delegation_total_savings;
    let loan_lines = sched.loan_lines.clone();

    let plan = PropertyFinancingPlan {
        listing_id: listing.id.clone(),
        purchase_price: listing.price,
        envelope_kind: kind,
        financeable,
        notary_fees: notary.total,
        guarantee_upfront: guar.upfront,
        guarantee_label: guar.label,
        dossier_fees: dossier_fees_eff,
        broker_fees: broker_fees_eff,
        total_project_cost,
        down_payment_used,
        total_borrowed: sched.total_borrowed,
        ptz_amount: ptz_eff,
        action_logement_amount: al_amount,
        monthly_credit_with_insurance: sched.max_monthly_credit,
        monthly_copro_charges: monthly_copro,
        monthly_property_tax: monthly_tax,
        monthly_home_insurance,
        monthly_maintenance,
        total_owner_charges_monthly,
        copro_is_estimated,
        tax_is_estimated,
        monthly_brs_fee,
        brs_fee_is_estimated,
        total_monthly_housing_cost: total_monthly_housing,
        monthly_energy_cost,
        total_monthly_with_energy,
        debt_ratio_pct,
        total_effort_ratio_pct,
        budget_ok,
        reste_a_vivre,
        saut_de_charge,
        taeg_pct,
        principal_taeg_pct,
        usury_ok,
        delegation_monthly_savings,
        delegation_total_savings,
        loan_lines,
        warnings,
    };
    (plan, sched)
}

#[cfg(test)]
#[allow(clippy::field_reassign_with_default)]
mod tests {
    use super::*;

    #[test]
    fn notary_emoluments_match_official_2026_table() {
        let baremes = Baremes2026::default();
        // Vérification exacte contre barème officiel Légifrance 2026 : 300 000 € -> 2 794,25 € HT / 3 353,10 € TTC
        let res = compute_notary_fees(dec!(300000), false, true, &baremes);
        assert_eq!(res.emoluments_ttc, dec!(3353.10));
        // DMTO primo = 4,50 % (département) + 1,20 % (commune) + 2,37 % × 4,50 % (frais d'assiette) = 5,80665 %
        assert_eq!(res.taxes, dec!(17419.95));
        assert_eq!(res.csi, dec!(300.00));
        // Non-primo subit la hausse : 5,00 % + 1,20 % + 2,37 % × 5,00 % = 6,3185 %
        let res_non_primo = compute_notary_fees(dec!(300000), false, false, &baremes);
        assert_eq!(res_non_primo.taxes, dec!(18955.50));
        assert!(res.total < res_non_primo.total);
    }

    #[test]
    fn ptz_2026_zone_a_tranches_exact() {
        let mut p = BorrowerProfile::default();
        p.household_size = 1;
        p.is_first_time_buyer = true;
        // Tranche 1 <= 25k -> 50% de 150k = 75k, différé 10 ans
        p.rfr_n_minus_2 = Some(dec!(24000));
        let ptz1 = compute_ptz_2026(&p, dec!(220000), EnvelopeKind::NeufVefa);
        assert!(ptz1.eligible);
        assert_eq!(ptz1.tranche, Some(1));
        assert_eq!(ptz1.max_amount, dec!(75000.00));
        assert_eq!(ptz1.deferment_months, 120);

        // Ancien en zone A -> non éligible PTZ
        let ptz_ancien = compute_ptz_2026(&p, dec!(220000), EnvelopeKind::AncienPrimo);
        assert!(!ptz_ancien.eligible);

        // Tranche 4 (37k..49k) -> 20% de 150k = 30k, 0 différé
        p.rfr_n_minus_2 = Some(dec!(42000));
        let ptz4 = compute_ptz_2026(&p, dec!(260000), EnvelopeKind::NeufVefa);
        assert!(ptz4.eligible);
        assert_eq!(ptz4.tranche, Some(4));
        assert_eq!(ptz4.max_amount, dec!(30000.00));
        assert_eq!(ptz4.deferment_months, 0);
    }

    /// F5 (audit) : le coût d'opération PTZ est plafonné à 360 000 € dès 5 personnes (PTZ max 180 000 € en tranche 1).
    #[test]
    fn ptz_operation_cost_cap_stops_at_five_persons() {
        let mut p = BorrowerProfile::default();
        p.rfr_n_minus_2 = Some(dec!(20000));
        // Prix choisis au-dessus du plafond d'opération mais sous le seuil « coût / 9 » de la tranche 1
        for (household, price, expected_max) in [
            (1u8, dec!(220000), dec!(75000.00)),
            (4, dec!(450000), dec!(157500.00)),
            (5, dec!(450000), dec!(180000.00)),
            (6, dec!(500000), dec!(180000.00)),
            (8, dec!(500000), dec!(180000.00)),
        ] {
            p.household_size = household;
            let r = compute_ptz_2026(&p, price, EnvelopeKind::NeufVefa);
            assert_eq!(r.tranche, Some(1), "{} personnes", household);
            assert_eq!(r.max_amount, expected_max, "{} personnes", household);
        }
    }

    #[test]
    fn display_helpers_round_instead_of_truncating() {
        assert_eq!(fmt_amount(dec!(1249.99)), "1\u{202F}250");
        assert_eq!(fmt_amount(dec!(2.5)), "3");
        assert_eq!(fmt_amount(dec!(-40.4)), "-40");
        assert_eq!(fmt_amount(dec!(999.4)), "999");
        assert_eq!(fmt_pct(dec!(35.06), 1), "35,1");
        assert_eq!(fmt_pct(dec!(5.4), 2), "5,40");
        assert_eq!(fmt_pct(dec!(35), 0), "35");
        assert_eq!(fmt_pct(dec!(5.80665), 2), "5,81");
    }

    #[test]
    fn envelopes_respect_hcsf_and_usury() {
        let profile = BorrowerProfile::default();
        let baremes = Baremes2026::default();
        let envs = compute_all_envelopes(&profile, &baremes);
        assert_eq!(envs.len(), 4);
        for env in &envs {
            assert!(
                env.debt_ratio_pct <= dec!(35.00),
                "HCSF dépassé sur {:?}: {}",
                env.kind,
                env.debt_ratio_pct
            );
            assert!(
                env.total_effort_ratio_pct <= dec!(35.00),
                "Effort réel dépassé sur {:?}: {}",
                env.kind,
                env.total_effort_ratio_pct
            );
            assert!(
                env.max_purchase_price > dec!(100000),
                "Prix max trop bas sur {:?}",
                env.kind
            );
            assert!(env.usury_ok, "TAEG dépasse usure sur {:?}", env.kind);
            if let Some(last) = env.yearly_amortization.last() {
                assert_eq!(
                    last.remaining_principal,
                    Decimal::ZERO,
                    "CRD final non nul sur {:?}",
                    env.kind
                );
            }
        }
        // Le neuf VEFA avec PTZ + frais réduits doit offrir un budget d'achat supérieur à l'ancien
        assert!(envs[1].max_purchase_price > envs[0].max_purchase_price);
    }

    #[test]
    fn owner_charges_reduce_borrowing_capacity_and_compute_real_saut_de_charge() {
        let mut p = BorrowerProfile::default();
        let baremes = Baremes2026::default();

        // Mode prudent par défaut : charges propriétaire déduites (90 + 150 + 32 + 75 = 347 €/m)
        let env_prudent = compute_envelope(&p, &baremes, EnvelopeKind::AncienPrimo);
        assert_eq!(env_prudent.estimated_owner_charges_monthly, dec!(347.00));
        assert!(
            env_prudent.max_purchase_price < env_prudent.bank_max_purchase_price,
            "La capacité prudente ({}) doit être inférieure à la capacité bancaire brute ({})",
            env_prudent.max_purchase_price,
            env_prudent.bank_max_purchase_price
        );
        // Vrai reste à vivre = revenu - total coût propriétaire - crédits en cours
        assert_eq!(
            env_prudent.reste_a_vivre,
            round2(
                p.monthly_net_before_tax
                    - env_prudent.total_monthly_owner_cost
                    - p.existing_monthly_debt
            )
        );
        // Vrai saut de charge = coût total propriétaire - (loyer CC + MRH locataire)
        assert_eq!(
            env_prudent.saut_de_charge,
            round2(
                env_prudent.total_monthly_owner_cost
                    - (p.current_rent + p.current_tenant_insurance_monthly)
            )
        );

        // Mode plafond personnel tout compris = 1 250 €/mois (entre 35 % tout compris et plafond HCSF pur)
        p.max_total_housing_budget_monthly = Some(dec!(1250));
        let env_custom = compute_envelope(&p, &baremes, EnvelopeKind::AncienPrimo);
        assert!(env_custom.total_monthly_owner_cost <= dec!(1250.00));
        assert!(env_custom.max_purchase_price > env_prudent.max_purchase_price);
        assert!(env_custom.max_purchase_price < env_prudent.bank_max_purchase_price);

        // Mode bancaire HCSF pur : prix max = bank_max_purchase_price mais effort réel > 35 %
        p.max_total_housing_budget_monthly = None;
        p.include_owner_charges_in_capacity = false;
        let env_bank = compute_envelope(&p, &baremes, EnvelopeKind::AncienPrimo);
        assert_eq!(
            env_bank.max_purchase_price,
            env_prudent.bank_max_purchase_price
        );
        assert!(env_bank.total_effort_ratio_pct > dec!(40));
    }

    #[test]
    fn ptz_on_15y_fully_amortizes_and_tight_hcsf_never_exceeds_35_pct() {
        let baremes = Baremes2026::default();

        // 1. Emprunt 15 ans + PTZ Tranche 1 (25 ans) : aucun capital PTZ ne doit disparaître et TAEG > 0
        let mut p15 = BorrowerProfile::default();
        p15.target_duration_years = 15;
        p15.rfr_n_minus_2 = Some(dec!(24000));
        let env15 = compute_envelope(&p15, &baremes, EnvelopeKind::NeufVefa);
        assert!(env15.ptz_amount > Decimal::ZERO);
        assert!(
            env15.taeg_pct > dec!(1.0),
            "TAEG 15 ans + PTZ doit être réaliste, obtenu {}",
            env15.taeg_pct
        );
        let final_crd = env15
            .yearly_amortization
            .last()
            .map(|y| y.remaining_principal)
            .unwrap_or(dec!(999));
        assert_eq!(
            final_crd,
            Decimal::ZERO,
            "CRD final PTZ 15 ans doit être exactement 0"
        );

        // 2. Capacité HCSF très serrée (2 000 € revenu, 550 € crédits en cours -> plafond 150 €/m)
        let mut p_tight = BorrowerProfile::default();
        p_tight.monthly_net_before_tax = dec!(2000);
        p_tight.existing_monthly_debt = dec!(550);
        p_tight.rfr_n_minus_2 = Some(dec!(22000));
        p_tight.include_owner_charges_in_capacity = false;
        let env_tight = compute_envelope(&p_tight, &baremes, EnvelopeKind::NeufVefa);
        assert!(
            env_tight.debt_ratio_pct <= dec!(35.00),
            "HCSF dépassé sur profil serré : {} %",
            env_tight.debt_ratio_pct
        );
    }

    #[test]
    fn brs_redevance_scales_with_surface_and_impacts_hcsf_and_monthly_cost() {
        use chrono::Utc;
        use maxence_immo_domain::{AddressConfidence, GeoResolution, ListingScore, ListingStatus};
        let baremes = Baremes2026::default();
        let mut profile = BorrowerProfile::default();
        profile.rfr_n_minus_2 = Some(dec!(30000));

        assert_eq!(estimate_monthly_brs_fee(55.0), dec!(110));
        assert_eq!(estimate_monthly_brs_fee(36.0), dec!(72));

        let now = Utc::now();
        let mut listing = Listing {
            lots: Vec::new(),
            program_name: None,
            id: "brs-1".to_string(),
            fingerprint: "fp".to_string(),
            title: "T3 BRS 55 m²".to_string(),
            url: None,
            source_portal: "SeLoger".to_string(),
            property_type: PropertyType::NeufBrs,
            price: dec!(185000),
            surface_m2: 55.0,
            rooms: Some(3),
            bedrooms: Some(2),
            is_valid_one_bedroom: true,
            one_bedroom_note: String::new(),
            commune: "Montreuil".to_string(),
            postal_code: "93100".to_string(),
            raw_address: None,
            dpe_letter: Some("B".to_string()),
            dpe_kwh: Some(80.0),
            ges_letter: None,
            ges_kg: None,
            dpe_number: None,
            dpe_date: None,
            floor: None,
            construction_year: Some(2027),
            heating_type: None,
            property_condition: None,
            delivery_date: None,
            construction_stage: None,
            eligibility_tags: Vec::new(),
            has_balcony_or_terrace: true,
            has_elevator: Some(true),
            has_parking: false,
            monthly_copro_charges: Some(dec!(120)),
            annual_property_tax: Some(dec!(960)),
            annual_property_tax_is_estimated: false,
            monthly_brs_fee: None,
            annual_energy_cost_min: None,
            annual_energy_cost_max: None,
            description: None,
            image_url: None,
            status: ListingStatus::Nouveau,
            user_notes: String::new(),
            price_history: Vec::new(),
            alternate_urls: Vec::new(),
            dvf_local_median_m2: None,
            dvf_diff_pct: None,
            geo: GeoResolution {
                confidence: AddressConfidence::Approximate,
                confidence_label: String::new(),
                resolved_address: None,
                coord: None,
                nearest_station_id: None,
                nearest_station_name: None,
                nearest_station_lines: Vec::new(),
                walk_minutes: None,
                walk_distance_m: None,
                walk_minutes_min: None,
                walk_minutes_max: None,
                within_10_min: None,
                route_geojson: None,
                ademe_candidates: Vec::new(),
                georisques_flood_alert: false,
                georisques_summary: None,
            },
            financing: None,
            score: ListingScore {
                total: 0,
                transit_score: 0,
                finance_score: 0,
                dvf_score: 0,
                quality_score: 0,
                risk_score: 0,
                verdict: String::new(),
                strengths: Vec::new(),
                warnings: Vec::new(),
                phone_questions: Vec::new(),
            },
            created_at: now,
            updated_at: now,
        };

        let plan_est = compute_property_plan(&profile, &baremes, &listing);
        assert_eq!(plan_est.monthly_brs_fee, dec!(110));
        assert!(plan_est.brs_fee_is_estimated);

        listing.monthly_brs_fee = Some(dec!(145));
        let plan_real = compute_property_plan(&profile, &baremes, &listing);
        assert_eq!(plan_real.monthly_brs_fee, dec!(145));
        assert!(!plan_real.brs_fee_is_estimated);
        assert_eq!(
            plan_real.total_monthly_housing_cost - plan_est.total_monthly_housing_cost,
            dec!(35)
        );
        assert!(plan_real.debt_ratio_pct > plan_est.debt_ratio_pct);
    }

    #[test]
    fn action_logement_2026_respects_pli_caps_25y_duration_and_primo_rule() {
        let baremes = Baremes2026::default();
        let mut p = BorrowerProfile::default();
        p.household_size = 1;
        p.target_duration_years = 25;
        p.rfr_n_minus_2 = Some(dec!(34000)); // <= 44 344 € PLI 1p (2026)

        let (al_ok, note_ok) =
            compute_action_logement_max(&p, &baremes, dec!(220000), EnvelopeKind::NeufVefa);
        assert_eq!(al_ok, dec!(30000));
        assert!(note_ok.is_none());

        // Sur 25 ans, la ligne Action Logement doit utiliser 300 mois (25 ans) et non 240
        let env_25 = compute_envelope(&p, &baremes, EnvelopeKind::NeufVefa);
        let al_line = env_25
            .loan_lines
            .iter()
            .find(|l| l.label.contains("Action Logement"))
            .expect("Ligne Action Logement attendue");
        assert_eq!(al_line.duration_months, 300);

        // RFR 45 000 € (> 44 344 € PLI 1p 2026, même si <= 49 000 € PTZ Tranche 4) -> Action Logement = 0 € !
        p.rfr_n_minus_2 = Some(dec!(45000));
        let (al_over_pli, note_over) =
            compute_action_logement_max(&p, &baremes, dec!(220000), EnvelopeKind::NeufVefa);
        assert_eq!(al_over_pli, Decimal::ZERO);
        assert!(note_over.as_deref().is_some_and(|n| n.contains("PLI")));
        let env_over = compute_envelope(&p, &baremes, EnvelopeKind::NeufVefa);
        assert_eq!(env_over.action_logement_amount, Decimal::ZERO);
        assert!(
            env_over.ptz_amount > Decimal::ZERO,
            "PTZ T4 reste éligible jusqu'à 49 000 €"
        );

        // Non primo-accédant -> Action Logement = 0 €
        p.rfr_n_minus_2 = Some(dec!(30000));
        p.is_first_time_buyer = false;
        assert_eq!(
            compute_action_logement_max(&p, &baremes, dec!(220000), EnvelopeKind::NeufVefa).0,
            Decimal::ZERO
        );
    }

    #[test]
    fn the_granted_action_logement_amount_replaces_the_barème_estimate() {
        let baremes = Baremes2026::default();
        let mut p = BorrowerProfile {
            rfr_n_minus_2: Some(dec!(34000)),
            ..BorrowerProfile::default()
        };
        let plan = compute_envelope(&p, &baremes, EnvelopeKind::NeufVefa);
        assert_eq!(plan.action_logement_amount, dec!(30000));
        // Accordé : 20 000 € -> les budgets retiennent 20 000 €, le prix maximal baisse
        p.action_logement_granted_eur = Some(dec!(20000));
        assert_eq!(
            compute_action_logement_max(&p, &baremes, dec!(220000), EnvelopeKind::NeufVefa),
            (dec!(20000), None)
        );
        let granted = compute_envelope(&p, &baremes, EnvelopeKind::NeufVefa);
        assert_eq!(granted.action_logement_amount, dec!(20000));
        assert!(granted.max_purchase_price < plan.max_purchase_price);
        // Accordé au-dessus du plafond de ressources des barèmes : l'accord écrit fait foi
        p.rfr_n_minus_2 = Some(dec!(45000));
        assert_eq!(
            compute_action_logement_max(&p, &baremes, dec!(220000), EnvelopeKind::NeufVefa).0,
            dec!(20000)
        );
        // Test d'éligibilité « non éligible » (case décochée) : rien n'est retenu
        p.private_sector_action_logement = false;
        assert_eq!(
            compute_action_logement_max(&p, &baremes, dec!(220000), EnvelopeKind::NeufVefa).0,
            Decimal::ZERO
        );
        // Jamais dans l'ancien
        p.private_sector_action_logement = true;
        assert_eq!(
            compute_action_logement_max(&p, &baremes, dec!(220000), EnvelopeKind::AncienPrimo).0,
            Decimal::ZERO
        );
    }

    /// Audit du 08/12/2026 : plafonds du logement intermédiaire 2026, zone A (service-public.fr, bail conclu en 2026 ;
    /// fiche PLI Action Logement de mars 2026) : 44 344 / 66 276 / 79 666 / 95 427 / 112 968 / 127 122 € + 14 164 €.
    #[test]
    fn action_logement_uses_2026_intermediate_housing_caps() {
        let baremes = Baremes2026::default();
        let mut p = BorrowerProfile::default();
        for (household, cap) in [
            (1u8, dec!(44344)),
            (2, dec!(66276)),
            (3, dec!(79666)),
            (4, dec!(95427)),
            (5, dec!(112968)),
            (6, dec!(127122)),
            (8, dec!(155450)),
        ] {
            p.household_size = household;
            assert_eq!(
                action_logement_rfr_cap(household, &baremes),
                cap,
                "{household} pers."
            );
            p.rfr_n_minus_2 = Some(cap);
            let at_cap =
                compute_action_logement_max(&p, &baremes, dec!(250000), EnvelopeKind::NeufVefa);
            assert_eq!(at_cap.0, dec!(30000), "{household} pers. au plafond");
            p.rfr_n_minus_2 = Some(cap + Decimal::ONE);
            let above =
                compute_action_logement_max(&p, &baremes, dec!(250000), EnvelopeKind::NeufVefa);
            assert_eq!(above.0, Decimal::ZERO, "{household} pers. au-dessus");
            // Action Logement peut admettre jusqu'à 20 % de bénéficiaires au-dessus du plafond (ANIL) : la note le dit.
            assert!(above.1.as_deref().is_some_and(|n| n.contains("20 %")));
        }
        // Le cas trouvé par le recalcul indépendant : 1 personne, RFR 44 000 € → prêt de 30 000 € et budget plus élevé.
        p.household_size = 1;
        p.rfr_n_minus_2 = Some(dec!(44000));
        let env = compute_envelope(&p, &baremes, EnvelopeKind::NeufVefa);
        assert_eq!(env.action_logement_amount, dec!(30000));
    }

    /// Audit du 08/12/2026 : la tranche du PTZ se lit avec un coefficient familial plafonné à « 5 et plus » = 2,4
    /// (ANIL, PTZ émis depuis le 1/4/2025), alors que le plafond d'éligibilité continue jusqu'à 8 personnes
    /// (49 000 € × 3,3 = 161 700 € en zone A).
    #[test]
    fn ptz_tranche_uses_family_coefficient_capped_at_five_persons() {
        let mut p = BorrowerProfile::default();
        p.household_size = 6;
        // 64 000 / 2,4 = 26 667 € → tranche 2 (40 %, différé 8 ans), et non tranche 1 (64 000 / 2,7 = 23 704 €).
        p.rfr_n_minus_2 = Some(dec!(64000));
        let r = compute_ptz_2026(&p, dec!(500000), EnvelopeKind::NeufVefa);
        assert_eq!(r.tranche, Some(2));
        assert_eq!(r.max_amount, dec!(144000.00));
        assert_eq!(r.deferment_months, 96);
        // 7 personnes, 80 000 € : 80 000 / 2,4 = 33 333 € → tranche 3.
        p.household_size = 7;
        p.rfr_n_minus_2 = Some(dec!(80000));
        assert_eq!(
            compute_ptz_2026(&p, dec!(500000), EnvelopeKind::NeufVefa).tranche,
            Some(3)
        );
        // 6 personnes, 125 000 € : sous le plafond de 132 300 € → éligible, en tranche 4 (125 000 / 2,4 > 37 000 €).
        p.household_size = 6;
        p.rfr_n_minus_2 = Some(dec!(125000));
        let r = compute_ptz_2026(&p, dec!(600000), EnvelopeKind::NeufVefa);
        assert!(r.eligible);
        assert_eq!(r.tranche, Some(4));
        assert_eq!(r.max_amount, dec!(72000.00));
        // Au-dessus du plafond de 6 personnes : plus de PTZ.
        p.rfr_n_minus_2 = Some(dec!(132301));
        assert!(!compute_ptz_2026(&p, dec!(600000), EnvelopeKind::NeufVefa).eligible);
        // 8 personnes et plus : plafond 161 700 €.
        p.household_size = 9;
        p.rfr_n_minus_2 = Some(dec!(161700));
        assert!(compute_ptz_2026(&p, dec!(600000), EnvelopeKind::NeufVefa).eligible);
        p.rfr_n_minus_2 = Some(dec!(161701));
        assert!(!compute_ptz_2026(&p, dec!(600000), EnvelopeKind::NeufVefa).eligible);
    }

    /// Audit du 08/12/2026 : catégories de ménage. Jeune ménage (couple sans personne à charge, somme des âges ≤ 55 ans)
    /// et parent isolé passent dans la catégorie supérieure des plafonds PSLA / BRS / TVA 5,5 % ; le parent isolé
    /// aussi pour le logement intermédiaire (Action Logement). Le PTZ ne change pas.
    #[test]
    fn young_couple_and_single_parent_use_the_next_household_category() {
        let baremes = Baremes2026::default();
        let mut p = BorrowerProfile::default();
        p.household_size = 2;
        p.monthly_net_before_tax = dec!(6000);
        p.rfr_n_minus_2 = Some(dec!(70000)); // > 58 057 € (2 pers.), ≤ 76 105 € (catégorie 3)
        let brs = |p: &BorrowerProfile| compute_envelope(p, &baremes, EnvelopeKind::NeufBrs);

        p.household_composition = HouseholdComposition::Standard;
        assert!(
            !brs(&p).eligible,
            "couple standard au-dessus du plafond 2 pers."
        );
        assert_eq!(
            compute_action_logement_max(&p, &baremes, dec!(300000), EnvelopeKind::NeufVefa).0,
            dec!(0),
            "couple : plafond logement intermédiaire 66 276 €"
        );

        p.household_composition = HouseholdComposition::YoungCouple;
        assert!(brs(&p).eligible, "jeune ménage : catégorie 3 (76 105 €)");
        assert!(compute_envelope(&p, &baremes, EnvelopeKind::NeufTva55).eligible);
        assert_eq!(
            compute_action_logement_max(&p, &baremes, dec!(300000), EnvelopeKind::NeufVefa).0,
            dec!(0),
            "le jeune ménage n'existe pas dans le logement intermédiaire"
        );

        p.household_composition = HouseholdComposition::SingleParent;
        assert!(brs(&p).eligible, "parent isolé avec 1 enfant : catégorie 3");
        assert_eq!(
            compute_action_logement_max(&p, &baremes, dec!(300000), EnvelopeKind::NeufVefa).0,
            dec!(30000),
            "parent isolé + 1 à charge : 79 666 €"
        );
        // Le PTZ reste calculé sur 2 occupants (73 500 € de plafond) quelle que soit la composition.
        let ptz_single_parent = compute_ptz_2026(&p, dec!(300000), EnvelopeKind::NeufVefa);
        p.household_composition = HouseholdComposition::Standard;
        let ptz_standard = compute_ptz_2026(&p, dec!(300000), EnvelopeKind::NeufVefa);
        assert_eq!(ptz_single_parent.tranche, ptz_standard.tranche);
        assert_eq!(ptz_single_parent.max_amount, ptz_standard.max_amount);
    }

    /// Audit du 08/12/2026 : un apport qui ne couvre pas les frais (notaire, garantie, dossier) suppose que la banque
    /// prête plus que le prix du bien. Aucune loi ne l'interdit, mais la plupart des banques l'exigent : on le signale
    /// et on donne le prix maximal si l'apport doit couvrir ces frais.
    #[test]
    fn down_payment_below_fees_is_flagged_with_the_price_when_fees_are_covered() {
        let baremes = Baremes2026::default();
        let mut p = BorrowerProfile::default();
        let note_of = |e: &FinancingEnvelope| {
            e.advisor_notes
                .iter()
                .find(|n| n.contains("ne couvre pas les frais"))
                .cloned()
        };
        // Profil par défaut : 39 000 € d'apport couvrent largement les frais → pas d'alerte.
        for env in compute_all_envelopes(&p, &baremes) {
            assert!(note_of(&env).is_none(), "{:?}", env.kind);
        }
        // 10 000 € d'épargne − 6 000 € de précaution = 4 000 € d'apport : moins que les frais de l'ancien.
        p.total_savings = dec!(10000);
        let env = compute_envelope(&p, &baremes, EnvelopeKind::AncienPrimo);
        let fees = env.notary_fees + env.guarantee_upfront + env.dossier_fees;
        assert!(env.down_payment_used < fees);
        let note = note_of(&env).expect("alerte apport < frais attendue");
        assert!(note.contains(&fmt_amount(fees)), "{note}");
        // Prix si l'apport doit couvrir les frais : cherché sur le même montage, frais couverts au centime près.
        let ctx = MontageContext::new(&p, &baremes, EnvelopeKind::AncienPrimo, Decimal::ZERO);
        let covered = max_price_with_fees_covered(&ctx, env.monthly_loan_payment)
            .expect("un prix existe où 4 000 € couvrent les frais");
        assert!(covered < env.max_purchase_price);
        assert!(note.contains(&fmt_amount(covered)), "{note}");
        let m = build_montage(&ctx, covered, Some(env.monthly_loan_payment));
        assert!(m.is_valid());
        assert!(
            m.alloc.down_payment_used
                >= m.notary.total + m.alloc.guarantee.upfront + m.alloc.dossier_fees
        );
        let above = build_montage(&ctx, covered + dec!(1), Some(env.monthly_loan_payment));
        assert!(
            above.alloc.down_payment_used
                < above.notary.total + above.alloc.guarantee.upfront + above.alloc.dossier_fees
        );
        // Sans aucun apport, aucun prix ne couvre les frais : l'alerte le dit sans prix.
        p.total_savings = dec!(0);
        for env0 in compute_all_envelopes(&p, &baremes) {
            let note0 = note_of(&env0).expect("alerte apport nul attendue");
            assert!(
                note0.contains("constituez d'abord cet apport") && !note0.contains("descend à"),
                "{:?} : {note0}",
                env0.kind
            );
        }
        // Même alerte dans le plan d'un bien.
        let listing = test_listing(dec!(200000), 40.0, PropertyType::Ancien);
        p.total_savings = dec!(10000);
        let plan = compute_property_plan(&p, &baremes, &listing);
        assert!(plan
            .warnings
            .iter()
            .any(|w| w.contains("ne couvre pas les frais")));
    }

    #[test]
    fn zoning_is_flagged_outside_paris_and_dense_inner_suburbs() {
        assert!(zoning_check_warning("75020", "Paris 20e").is_none());
        assert!(zoning_check_warning("93100", "Montreuil").is_none());
        assert!(zoning_check_warning("94300", "Vincennes").is_none());
        assert!(zoning_check_warning("77600", "Bussy-Saint-Georges").is_some());
        assert!(zoning_check_warning("94440", "Santeny").is_some());
        assert!(zoning_check_warning("", "").is_some());
    }

    #[test]
    fn action_logement_40pct_cap_does_not_apply_to_brs() {
        let baremes = Baremes2026::default();
        let p = BorrowerProfile::default();
        // 60 000 € : 40 % = 24 000 € en VEFA, mais 30 000 € en BRS
        let (vefa, _) =
            compute_action_logement_max(&p, &baremes, dec!(60000), EnvelopeKind::NeufVefa);
        let (brs, _) =
            compute_action_logement_max(&p, &baremes, dec!(60000), EnvelopeKind::NeufBrs);
        assert_eq!(vefa, dec!(24000.00));
        assert_eq!(brs, dec!(30000));
    }

    #[test]
    fn brs_and_tva55_2026_rfr_caps_exact_for_1_to_7_persons() {
        let baremes = Baremes2026::default();
        assert_eq!(
            rfr_cap_for_envelope(EnvelopeKind::NeufBrs, 1, &baremes),
            Some(dec!(38844))
        );
        assert_eq!(
            rfr_cap_for_envelope(EnvelopeKind::NeufBrs, 2, &baremes),
            Some(dec!(58057))
        );
        assert_eq!(
            rfr_cap_for_envelope(EnvelopeKind::NeufBrs, 3, &baremes),
            Some(dec!(76105))
        );
        assert_eq!(
            rfr_cap_for_envelope(EnvelopeKind::NeufBrs, 4, &baremes),
            Some(dec!(90863))
        );
        assert_eq!(
            rfr_cap_for_envelope(EnvelopeKind::NeufBrs, 5, &baremes),
            Some(dec!(108107))
        );
        assert_eq!(
            rfr_cap_for_envelope(EnvelopeKind::NeufBrs, 6, &baremes),
            Some(dec!(121650))
        );
        assert_eq!(
            rfr_cap_for_envelope(EnvelopeKind::NeufBrs, 7, &baremes),
            Some(dec!(135207))
        );
        assert_eq!(
            rfr_cap_for_envelope(EnvelopeKind::NeufTva55, 3, &baremes),
            Some(dec!(76105))
        );
        assert_eq!(
            rfr_cap_for_envelope(EnvelopeKind::AncienPrimo, 1, &baremes),
            None
        );
    }

    #[test]
    fn principal_loan_taeg_catches_hidden_usury_breach_behind_ptz() {
        let baremes = Baremes2026::default(); // usure >= 20 ans = 5.40%
        let mut p = BorrowerProfile::default();
        p.rfr_n_minus_2 = Some(dec!(24000)); // Gros PTZ Tranche 1 (50%)
        p.lbp_nominal_rate_pct = dec!(4.75);
        p.insurance_rate_pct = dec!(0.50);
        p.target_duration_years = 25;

        let env = compute_envelope(&p, &baremes, EnvelopeKind::NeufVefa);
        assert!(env.ptz_amount > dec!(40000));
        assert!(
            env.taeg_pct <= env.usury_cap_pct,
            "Le PTZ 0 % abaisse le TAEG global ({}) sous l'usure ({})",
            env.taeg_pct,
            env.usury_cap_pct
        );
        assert!(
            env.principal_taeg_pct > env.usury_cap_pct,
            "Le TAEG du Prêt Principal LBP seul ({}) doit dépasser l'usure ({})",
            env.principal_taeg_pct,
            env.usury_cap_pct
        );
        assert!(
            !env.usury_ok,
            "Art. L314-6 : usury_ok doit être false si le prêt principal dépasse l'usure"
        );
    }

    #[test]
    fn cash_buyer_pays_zero_dossier_fees_and_zero_guarantee() {
        use chrono::Utc;
        use maxence_immo_domain::{AddressConfidence, GeoResolution, ListingScore, ListingStatus};
        let baremes = Baremes2026::default();
        let mut p = BorrowerProfile::default();
        p.total_savings = dec!(300000);
        p.safety_cushion = dec!(10000);
        p.lbp_dossier_fees = dec!(1000);

        let now = Utc::now();
        let listing = Listing {
            lots: Vec::new(),
            program_name: None,
            id: "cash-1".to_string(),
            fingerprint: "fp".to_string(),
            title: "T2 Comptant".to_string(),
            url: None,
            source_portal: "SeLoger".to_string(),
            property_type: PropertyType::Ancien,
            price: dec!(200000),
            surface_m2: 40.0,
            rooms: Some(2),
            bedrooms: Some(1),
            is_valid_one_bedroom: true,
            one_bedroom_note: String::new(),
            commune: "Montreuil".to_string(),
            postal_code: "93100".to_string(),
            raw_address: None,
            dpe_letter: Some("C".to_string()),
            dpe_kwh: Some(140.0),
            ges_letter: None,
            ges_kg: None,
            dpe_number: None,
            dpe_date: None,
            floor: None,
            construction_year: None,
            heating_type: None,
            property_condition: None,
            delivery_date: None,
            construction_stage: None,
            eligibility_tags: Vec::new(),
            has_balcony_or_terrace: false,
            has_elevator: None,
            has_parking: false,
            monthly_copro_charges: Some(dec!(120)),
            annual_property_tax: Some(dec!(900)),
            annual_property_tax_is_estimated: false,
            monthly_brs_fee: None,
            annual_energy_cost_min: None,
            annual_energy_cost_max: None,
            description: None,
            image_url: None,
            status: ListingStatus::Nouveau,
            user_notes: String::new(),
            price_history: Vec::new(),
            alternate_urls: Vec::new(),
            dvf_local_median_m2: None,
            dvf_diff_pct: None,
            geo: GeoResolution {
                confidence: AddressConfidence::Approximate,
                confidence_label: String::new(),
                resolved_address: None,
                coord: None,
                nearest_station_id: None,
                nearest_station_name: None,
                nearest_station_lines: Vec::new(),
                walk_minutes: None,
                walk_distance_m: None,
                walk_minutes_min: None,
                walk_minutes_max: None,
                within_10_min: None,
                route_geojson: None,
                ademe_candidates: Vec::new(),
                georisques_flood_alert: false,
                georisques_summary: None,
            },
            financing: None,
            score: ListingScore {
                total: 0,
                transit_score: 0,
                finance_score: 0,
                dvf_score: 0,
                quality_score: 0,
                risk_score: 0,
                verdict: String::new(),
                strengths: Vec::new(),
                warnings: Vec::new(),
                phone_questions: Vec::new(),
            },
            created_at: now,
            updated_at: now,
        };

        let plan = compute_property_plan(&p, &baremes, &listing);
        assert_eq!(plan.total_borrowed, Decimal::ZERO);
        assert_eq!(plan.guarantee_upfront, Decimal::ZERO);
        assert_eq!(plan.dossier_fees, Decimal::ZERO);
        assert_eq!(plan.taeg_pct, Decimal::ZERO);
        assert_eq!(plan.principal_taeg_pct, Decimal::ZERO);
        assert_eq!(plan.total_project_cost, listing.price + plan.notary_fees);
    }

    #[test]
    fn delegation_savings_uses_actual_line_durations_not_flat_25y() {
        let baremes = Baremes2026::default();
        let mut p = BorrowerProfile::default();
        p.rfr_n_minus_2 = Some(dec!(42000)); // PTZ Tranche 4 : durée 10 ans seulement !
        p.target_duration_years = 25;
        p.insurance_rate_pct = dec!(0.34);
        p.delegation_insurance_rate_pct = dec!(0.12);

        let env = compute_envelope(&p, &baremes, EnvelopeKind::NeufVefa);
        assert!(env.ptz_amount > Decimal::ZERO);
        let naive_flat_25y = round2(env.total_borrowed * dec!(0.0022) * dec!(25));
        assert!(
            env.delegation_total_savings < naive_flat_25y - dec!(500),
            "L'économie en délégation d'assurance ({}) doit refléter la durée réelle 10 ans du PTZ T4 (et non le naïf 25 ans = {})",
            env.delegation_total_savings,
            naive_flat_25y
        );
    }

    fn test_listing(price: Decimal, surface_m2: f64, property_type: PropertyType) -> Listing {
        use chrono::Utc;
        use maxence_immo_domain::{AddressConfidence, GeoResolution, ListingScore, ListingStatus};
        let now = Utc::now();
        Listing {
            lots: Vec::new(),
            program_name: None,
            id: "test".to_string(),
            fingerprint: "fp".to_string(),
            title: "Test".to_string(),
            url: None,
            source_portal: "Test".to_string(),
            property_type,
            price,
            surface_m2,
            rooms: Some(2),
            bedrooms: Some(1),
            is_valid_one_bedroom: true,
            one_bedroom_note: String::new(),
            commune: "Montreuil".to_string(),
            postal_code: "93100".to_string(),
            raw_address: None,
            dpe_letter: None,
            dpe_kwh: None,
            ges_letter: None,
            ges_kg: None,
            dpe_number: None,
            dpe_date: None,
            floor: None,
            construction_year: None,
            heating_type: None,
            property_condition: None,
            delivery_date: None,
            construction_stage: None,
            eligibility_tags: Vec::new(),
            has_balcony_or_terrace: false,
            has_elevator: None,
            has_parking: false,
            monthly_copro_charges: None,
            annual_property_tax: None,
            annual_property_tax_is_estimated: false,
            monthly_brs_fee: None,
            annual_energy_cost_min: None,
            annual_energy_cost_max: None,
            description: None,
            image_url: None,
            status: ListingStatus::Nouveau,
            user_notes: String::new(),
            price_history: Vec::new(),
            alternate_urls: Vec::new(),
            dvf_local_median_m2: None,
            dvf_diff_pct: None,
            geo: GeoResolution {
                confidence: AddressConfidence::Approximate,
                confidence_label: String::new(),
                resolved_address: None,
                coord: None,
                nearest_station_id: None,
                nearest_station_name: None,
                nearest_station_lines: Vec::new(),
                walk_minutes: None,
                walk_distance_m: None,
                walk_minutes_min: None,
                walk_minutes_max: None,
                within_10_min: None,
                route_geojson: None,
                ademe_candidates: Vec::new(),
                georisques_flood_alert: false,
                georisques_summary: None,
            },
            financing: None,
            score: ListingScore {
                total: 0,
                transit_score: 0,
                finance_score: 0,
                dvf_score: 0,
                quality_score: 0,
                risk_score: 0,
                verdict: String::new(),
                strengths: Vec::new(),
                warnings: Vec::new(),
                phone_questions: Vec::new(),
            },
            created_at: now,
            updated_at: now,
        }
    }

    fn profile_for(
        income: Decimal,
        rate: Decimal,
        years: u16,
        rfr: Decimal,
        owner_charges_in_capacity: bool,
    ) -> BorrowerProfile {
        let mut p = BorrowerProfile::default();
        p.monthly_net_before_tax = income;
        p.lbp_nominal_rate_pct = rate;
        p.target_duration_years = years;
        p.rfr_n_minus_2 = Some(rfr);
        p.include_owner_charges_in_capacity = owner_charges_in_capacity;
        p
    }

    /// Profils qui, avant correction des arrondis (audit du 30/11/2026), laissaient un capital non remboursé
    /// ou affichaient un taux HCSF au-dessus de 35,00 %.
    #[test]
    fn envelopes_are_exact_to_the_cent_on_audit_regression_profiles() {
        let baremes = Baremes2026::default();
        let cases = [
            // HCSF affiché 35,04 % (mensualité 694,89 € pour un plafond de 694,00 €)
            (
                dec!(2200),
                dec!(3.30),
                15u16,
                dec!(22000),
                false,
                EnvelopeKind::NeufBrs,
            ),
            // 1,08 € de capital non remboursé
            (
                dec!(2200),
                dec!(3.30),
                25u16,
                dec!(30000),
                false,
                EnvelopeKind::NeufVefa,
            ),
            // 2,42 € de capital non remboursé
            (
                dec!(2600),
                dec!(2.85),
                20u16,
                dec!(36000),
                false,
                EnvelopeKind::NeufBrs,
            ),
        ];
        for (income, rate, years, rfr, incl, kind) in cases {
            let p = profile_for(income, rate, years, rfr, incl);
            let env = compute_envelope(&p, &baremes, kind);
            let exact_cap = income * baremes.hcsf_max_debt_ratio - env.estimated_brs_fee;
            assert!(
                env.monthly_loan_payment <= exact_cap,
                "{:?} : mensualité {} au-dessus du plafond HCSF exact {}",
                kind,
                env.monthly_loan_payment,
                exact_cap
            );
            assert!(
                env.debt_ratio_pct <= dec!(35.00),
                "{:?} : {} %",
                kind,
                env.debt_ratio_pct
            );
            let last = env.yearly_amortization.last().expect("échéancier attendu");
            assert_eq!(
                last.remaining_principal,
                Decimal::ZERO,
                "{:?} : capital non soldé",
                kind
            );
            assert!(
                !env.advisor_notes
                    .iter()
                    .any(|n| n.contains("Contrôle d'intégrité")),
                "{:?} : {:?}",
                kind,
                env.advisor_notes
            );
        }
    }

    fn envelope_caps(p: &BorrowerProfile, b: &Baremes2026, env: &FinancingEnvelope) -> MonthlyCaps {
        let owner = estimate_owner_charges_for_kind(p, env.kind != EnvelopeKind::AncienPrimo);
        monthly_caps(p, b, env.estimated_brs_fee, owner.total)
    }

    /// Le prix maximal est exact au centime : montage valide au prix retenu, invalide 1 centime au-dessus,
    /// malgré les marches créées par l'assurance arrondie au centime (cas réel : 86 347,05 € soldé, 86 347,06 € non).
    #[test]
    fn max_price_is_exact_to_the_cent_across_insurance_rounding_steps() {
        let baremes = Baremes2026::default();
        let checks = [
            (
                profile_for(dec!(2200), dec!(3.30), 25, dec!(30000), false),
                EnvelopeKind::NeufVefa,
            ),
            (BorrowerProfile::default(), EnvelopeKind::AncienPrimo),
            (BorrowerProfile::default(), EnvelopeKind::NeufBrs),
        ];
        for (p, kind) in checks {
            let env = compute_envelope(&p, &baremes, kind);
            let caps = envelope_caps(&p, &baremes, &env);
            let ctx = MontageContext::new(&p, &baremes, kind, env.estimated_brs_fee);
            let at = build_montage(&ctx, env.max_purchase_price, Some(caps.effective));
            assert!(at.is_valid(), "{:?} : montage invalide au prix max", kind);
            assert_eq!(at.alloc.principal, round2(at.alloc.principal));
            let above = build_montage(
                &ctx,
                env.max_purchase_price + dec!(0.01),
                Some(caps.effective),
            );
            assert!(
                !above.is_valid(),
                "{:?} : le prix max n'est pas le maximum au centime",
                kind
            );
        }
    }

    /// F2 (audit) : un prêt principal minuscule portant 1 000 € de frais de dossier affichait un TAEG de 68 %
    /// (BRS, 2 200 €/mois, 20 ans, RFR 36 000 €). Les aides sont désormais réduites juste assez pour respecter l'usure.
    #[test]
    fn envelope_never_proposes_a_principal_loan_above_usury() {
        let baremes = Baremes2026::default();
        let cases = [
            (
                dec!(2200),
                dec!(3.30),
                20u16,
                dec!(36000),
                true,
                EnvelopeKind::NeufBrs,
            ),
            (
                dec!(2200),
                dec!(2.85),
                15u16,
                dec!(22000),
                true,
                EnvelopeKind::NeufVefa,
            ),
        ];
        for (income, rate, years, rfr, incl, kind) in cases {
            let p = profile_for(income, rate, years, rfr, incl);
            let env = compute_envelope(&p, &baremes, kind);
            assert!(
                env.usury_ok,
                "{:?} : TAEG principal {} % > usure {} %",
                kind, env.principal_taeg_pct, env.usury_cap_pct
            );
            assert!(env.principal_taeg_pct <= env.usury_cap_pct);
            assert!(env.max_purchase_price > dec!(50000));
        }
    }

    /// F3 (audit) : au seuil de tranche PTZ (prix = 9 × 25 000 €), l'enveloppe empruntait 6 712 € de trop
    /// et affichait 848 €/mois au lieu de 812,93 €. Besoins et ressources doivent être égaux au centime.
    #[test]
    fn envelope_borrows_exactly_what_the_max_price_needs() {
        let baremes = Baremes2026::default();
        for rfr in [dec!(22000), dec!(34000)] {
            let mut p = BorrowerProfile::default();
            p.rfr_n_minus_2 = Some(rfr);
            for kind in [
                EnvelopeKind::AncienPrimo,
                EnvelopeKind::NeufVefa,
                EnvelopeKind::NeufBrs,
            ] {
                let env = compute_envelope(&p, &baremes, kind);
                let needs = env.max_purchase_price
                    + env.notary_fees
                    + env.guarantee_upfront
                    + env.dossier_fees;
                assert_eq!(
                    needs,
                    env.total_borrowed + env.down_payment_used,
                    "{:?} RFR {} : besoins ≠ ressources",
                    kind,
                    rfr
                );
            }
        }
    }

    /// Audit v0.6 : un petit revenu avec beaucoup d'épargne donnait un prêt de 3 221 € portant 1 042 € de frais fixes
    /// (TAEG 10,13 % > usure 4,68 %) présenté comme finançable.
    #[test]
    fn envelope_with_a_loan_above_usury_is_not_financeable() {
        let baremes = Baremes2026::default();
        let mut p = BorrowerProfile::default();
        p.monthly_net_before_tax = dec!(1900);
        p.lbp_nominal_rate_pct = dec!(2.90);
        p.target_duration_years = 15;
        p.household_size = 2;
        p.rfr_n_minus_2 = Some(dec!(45000));
        p.total_savings = dec!(45000);
        p.existing_monthly_debt = dec!(180);
        let env = compute_envelope(&p, &baremes, EnvelopeKind::AncienPrimo);
        assert!(!env.usury_ok);
        assert!(
            !env.eligible,
            "un prêt au-dessus de l'usure ne peut pas être présenté comme finançable"
        );
        let reason = env.ineligibility_reason.expect("motif");
        assert!(
            reason.contains("frais fixes") && reason.contains("usure"),
            "{reason}"
        );
        assert!(
            reason.contains("6,45 %") && reason.contains("4,68 %"),
            "{reason}"
        );
    }

    /// Mode courtier (v0.9.0) : estimation « 1 % du montant total emprunté, minimum 1 500 €, maximum 5 000 € »
    /// tant que le mandat n'est pas signé, montant du mandat ensuite ; rien hors mode courtier ni sans prêt.
    #[test]
    fn broker_fees_follow_the_estimate_unless_the_mandate_amount_is_set() {
        let baremes = Baremes2026::default();
        let mut p = BorrowerProfile::default();
        assert_eq!(broker_fees(&p, &baremes, dec!(200000)), Decimal::ZERO);
        p.use_broker = true;
        assert_eq!(broker_fees(&p, &baremes, Decimal::ZERO), Decimal::ZERO);
        assert_eq!(broker_fees(&p, &baremes, dec!(100000)), dec!(1500));
        assert_eq!(broker_fees(&p, &baremes, dec!(200000)), dec!(2000));
        assert_eq!(broker_fees(&p, &baremes, dec!(187654.32)), dec!(1876.54));
        assert_eq!(broker_fees(&p, &baremes, dec!(800000)), dec!(5000));
        p.broker_fees_negotiated = true;
        p.broker_fees_eur = dec!(2400);
        assert_eq!(broker_fees(&p, &baremes, dec!(200000)), dec!(2400));
        assert_eq!(broker_fees(&p, &baremes, Decimal::ZERO), Decimal::ZERO);
        p.broker_fees_eur = Decimal::ZERO;
        assert_eq!(broker_fees(&p, &baremes, dec!(200000)), Decimal::ZERO);
        // Barèmes incohérents (maximum < minimum) : le minimum l'emporte, jamais de panique
        let mut odd = baremes.clone();
        odd.broker_fee_max_eur = dec!(100);
        p.broker_fees_negotiated = false;
        assert_eq!(broker_fees(&p, &odd, dec!(200000)), dec!(1500));
    }

    /// Mode courtier : les honoraires s'ajoutent aux emplois (financés par l'apport puis le prêt), au TAEG global ET
    /// à celui du prêt principal (contrôle de l'usure), au coût du crédit et aux frais d'achat ; le prix maximal baisse.
    #[test]
    fn broker_mode_adds_the_fee_to_costs_taeg_and_lowers_the_envelopes() {
        let baremes = Baremes2026::default();
        let base = BorrowerProfile::default();
        let mut broker = base.clone();
        broker.use_broker = true;
        let without = compute_all_envelopes(&base, &baremes);
        let with = compute_all_envelopes(&broker, &baremes);
        assert_eq!(without.len(), with.len());
        let mut compared = 0;
        for (a, b) in without.iter().zip(with.iter()) {
            assert_eq!(a.kind, b.kind);
            assert_eq!(
                a.broker_fees,
                Decimal::ZERO,
                "{:?} : aucun courtier",
                a.kind
            );
            assert_eq!(
                b.broker_fees,
                broker_fees(&broker, &baremes, b.total_borrowed),
                "{:?} : honoraires = estimation sur le montant total emprunté",
                b.kind
            );
            assert_eq!(
                b.max_purchase_price
                    + b.notary_fees
                    + b.guarantee_upfront
                    + b.dossier_fees
                    + b.broker_fees,
                b.total_borrowed + b.down_payment_used,
                "{:?} : emplois = ressources, honoraires compris",
                b.kind
            );
            if a.eligible && b.eligible && b.total_borrowed > Decimal::ZERO {
                compared += 1;
                assert!(b.broker_fees >= dec!(1500), "{:?}", b.kind);
                assert!(
                    b.max_purchase_price < a.max_purchase_price,
                    "{:?} : le courtier coûte, le prix maximal doit baisser ({} ≥ {})",
                    b.kind,
                    b.max_purchase_price,
                    a.max_purchase_price
                );
                assert!(
                    b.advisor_notes
                        .iter()
                        .any(|n| n.contains("courtier") && n.contains("L519-6")),
                    "{:?} : note d'explication du mode courtier attendue",
                    b.kind
                );
            }
        }
        assert!(compared >= 2, "au moins deux enveloppes comparées");

        // Même bien, même prix : coût du projet, TAEG (global et prêt principal) et coût du crédit augmentent
        let listing = test_listing(dec!(200000), 40.0, PropertyType::Ancien);
        let plan_a = compute_property_plan(&base, &baremes, &listing);
        let plan_b = compute_property_plan(&broker, &baremes, &listing);
        assert_eq!(plan_a.broker_fees, Decimal::ZERO);
        assert_eq!(
            plan_b.broker_fees,
            broker_fees(&broker, &baremes, plan_b.total_borrowed)
        );
        assert!(plan_b.broker_fees > Decimal::ZERO);
        assert_eq!(
            plan_b.total_project_cost,
            plan_b.purchase_price
                + plan_b.notary_fees
                + plan_b.guarantee_upfront
                + plan_b.dossier_fees
                + plan_b.broker_fees
        );
        assert!(plan_b.total_project_cost > plan_a.total_project_cost);
        assert!(
            plan_b.taeg_pct > plan_a.taeg_pct,
            "{} > {}",
            plan_b.taeg_pct,
            plan_a.taeg_pct
        );
        assert!(plan_b.principal_taeg_pct > plan_a.principal_taeg_pct);

        // Montant du mandat saisi : il remplace l'estimation, au centime
        let mut signed = broker.clone();
        signed.broker_fees_negotiated = true;
        signed.broker_fees_eur = dec!(990);
        let plan_c = compute_property_plan(&signed, &baremes, &listing);
        assert_eq!(plan_c.broker_fees, dec!(990));
    }

    /// Mode courtier : l'apport doit aussi couvrir les honoraires pour que la banque ne prête pas plus que le prix.
    #[test]
    fn broker_fee_counts_in_the_purchase_fees_the_down_payment_should_cover() {
        let baremes = Baremes2026::default();
        let mut p = BorrowerProfile::default();
        p.use_broker = true;
        p.total_savings = p.safety_cushion + dec!(1000);
        let listing = test_listing(dec!(150000), 35.0, PropertyType::Ancien);
        let plan = compute_property_plan(&p, &baremes, &listing);
        assert!(plan.broker_fees > Decimal::ZERO);
        assert!(
            plan.warnings
                .iter()
                .any(|w| w.contains("ne couvre pas les frais d'achat") && w.contains("courtier")),
            "{:?}",
            plan.warnings
        );
    }

    /// Audit du mode courtier (v0.9.1) : sur un petit prêt, les frais fixes (dossier, garantie, honoraires minimum)
    /// font dépasser l'usure. Le plan du bien doit le dire et proposer les bonnes pistes (honoraires, mode courtier),
    /// pas seulement une délégation d'assurance qui ne suffit pas.
    #[test]
    fn small_loan_plan_blames_fixed_fees_and_the_broker_for_the_usury_breach() {
        let baremes = Baremes2026::default();
        let mut p = BorrowerProfile::default();
        p.use_broker = true;
        p.is_first_time_buyer = false;
        let listing = test_listing(dec!(160000), 40.0, PropertyType::Ancien);
        // Apport presque égal au coût du projet : prêt principal d'environ 8 000 €
        p.total_savings = p.safety_cushion + dec!(160000) + dec!(4000);
        let plan = compute_property_plan(&p, &baremes, &listing);
        assert!(
            plan.total_borrowed > Decimal::ZERO && plan.total_borrowed < dec!(20000),
            "{}",
            plan.total_borrowed
        );
        assert_eq!(plan.broker_fees, dec!(1500), "minimum d'honoraires");
        assert!(
            !plan.usury_ok,
            "TAEG du prêt principal {} %",
            plan.principal_taeg_pct
        );
        let usury = plan
            .warnings
            .iter()
            .find(|w| w.contains("usure"))
            .unwrap_or_else(|| panic!("alerte d'usure attendue : {:?}", plan.warnings));
        assert!(
            usury.contains("frais fixes") && usury.contains("courtier"),
            "{usury}"
        );
        assert!(
            usury.contains("honoraires du courtier"),
            "piste : négocier les honoraires : {usury}"
        );
        assert!(
            !usury.ends_with("passez en délégation d'assurance."),
            "{usury}"
        );

        // Sans courtier, même bien : l'alerte nomme les frais de dossier et de garantie, sans parler de courtier
        p.use_broker = false;
        let plan = compute_property_plan(&p, &baremes, &listing);
        if let Some(w) = plan.warnings.iter().find(|w| w.contains("usure")) {
            assert!(!w.contains("courtier"), "{w}");
        }
    }

    /// Tarifs particuliers LBP 2026 et 2027 : frais de dossier du prêt amortissable 1 %, minimum 500 €.
    #[test]
    fn lbp_dossier_fees_follow_the_official_grid_unless_negotiated() {
        let baremes = Baremes2026::default();
        let mut p = BorrowerProfile::default();
        assert!(!p.lbp_dossier_fees_negotiated);
        assert_eq!(lbp_dossier_fees(&p, &baremes, Decimal::ZERO), Decimal::ZERO);
        assert_eq!(lbp_dossier_fees(&p, &baremes, dec!(30000)), dec!(500));
        assert_eq!(lbp_dossier_fees(&p, &baremes, dec!(50000)), dec!(500));
        assert_eq!(lbp_dossier_fees(&p, &baremes, dec!(200000)), dec!(2000));
        assert_eq!(
            lbp_dossier_fees(&p, &baremes, dec!(187654.32)),
            dec!(1876.54)
        );
        p.lbp_dossier_fees_negotiated = true;
        p.lbp_dossier_fees = dec!(0);
        assert_eq!(lbp_dossier_fees(&p, &baremes, dec!(200000)), dec!(0));
        p.lbp_dossier_fees = dec!(750);
        assert_eq!(lbp_dossier_fees(&p, &baremes, dec!(200000)), dec!(750));
        assert_eq!(lbp_dossier_fees(&p, &baremes, Decimal::ZERO), Decimal::ZERO);
        // Profil enregistré avant la v0.7 (champ absent) : grille officielle
        let mut v = serde_json::to_value(BorrowerProfile::default()).unwrap();
        v.as_object_mut()
            .unwrap()
            .remove("lbp_dossier_fees_negotiated");
        let old: BorrowerProfile = serde_json::from_value(v).unwrap();
        assert!(!old.lbp_dossier_fees_negotiated);
    }

    /// Montant de garantie écrit par la banque : il remplace l'estimation des barèmes partout (coût du projet,
    /// besoin de financement), la restitution reste estimée et plafonnée au montant payé.
    #[test]
    fn written_guarantee_fees_replace_the_estimate() {
        let baremes = Baremes2026::default();
        let mut p = BorrowerProfile::default();
        p.age_bracket = AgeBracket::Over36;
        p.guarantee_type = GuaranteeType::CreditLogementClassic;
        // Exemple public Classic : 200 000 € → commission 650 € + participation FMG 2 010 €
        let est = compute_guarantee_bundle(
            dec!(200000),
            Decimal::ZERO,
            p.age_bracket,
            p.guarantee_type,
            false,
            &baremes,
        );
        assert_eq!(est.0.upfront, dec!(2660));
        assert_eq!(est.0.estimated_refund, dec!(1306.50));
        // Sans montant écrit : l'estimation, inchangée
        let same = apply_written_guarantee(est.clone(), dec!(200000), Decimal::ZERO, &p);
        assert_eq!(same.0, est.0);
        p.guarantee_fees_negotiated = true;
        p.guarantee_fees_eur = dec!(2702.40);
        let (g, main) = apply_written_guarantee(est.clone(), dec!(200000), Decimal::ZERO, &p);
        assert_eq!(g.upfront, dec!(2702.40));
        assert_eq!(g.estimated_refund, dec!(1306.50));
        assert_eq!(g.net_cost, dec!(1395.90));
        assert_eq!(main, dec!(2702.40));
        assert!(g.label.contains("montant écrit"), "{}", g.label);
        assert!(!g.label.contains("estimation"), "{}", g.label);
        // Restitution jamais supérieure à ce qui est payé
        p.guarantee_fees_eur = dec!(1000);
        let (g, _) = apply_written_guarantee(est.clone(), dec!(200000), Decimal::ZERO, &p);
        assert_eq!(g.estimated_refund, dec!(1000));
        assert_eq!(g.net_cost, Decimal::ZERO);
        // Garantie gratuite écrite
        p.guarantee_fees_eur = Decimal::ZERO;
        let (g, main) = apply_written_guarantee(est, dec!(200000), Decimal::ZERO, &p);
        assert_eq!(
            (g.upfront, g.estimated_refund, main),
            (Decimal::ZERO, Decimal::ZERO, Decimal::ZERO)
        );
        // Avec un PTZ : la part du prêt principal garde la proportion estimée (2 660 € sur 3 170 €)
        p.guarantee_fees_eur = dec!(3200);
        let est = compute_guarantee_bundle(
            dec!(200000),
            dec!(50000),
            p.age_bracket,
            p.guarantee_type,
            false,
            &baremes,
        );
        assert_eq!((est.0.upfront, est.1), (dec!(3170), dec!(2660)));
        let (g, main) = apply_written_guarantee(est, dec!(200000), dec!(50000), &p);
        assert_eq!(g.upfront, dec!(3200));
        assert_eq!(main, dec!(2685.17));
        // Rien à garantir : aucun frais, même écrit
        let none = compute_guarantee_bundle(
            Decimal::ZERO,
            Decimal::ZERO,
            p.age_bracket,
            p.guarantee_type,
            false,
            &baremes,
        );
        let (g, main) = apply_written_guarantee(none, Decimal::ZERO, Decimal::ZERO, &p);
        assert_eq!((g.upfront, main), (Decimal::ZERO, Decimal::ZERO));
        // Toutes les enveloppes prennent le montant écrit
        p.guarantee_fees_eur = dec!(2702.40);
        for env in compute_all_envelopes(&p, &baremes) {
            if env.total_borrowed > Decimal::ZERO {
                assert_eq!(env.guarantee_upfront, dec!(2702.40), "{:?}", env.kind);
                assert!(
                    env.guarantee_estimated_refund <= dec!(2702.40),
                    "{:?}",
                    env.kind
                );
            }
        }
        // Profil enregistré avant la v0.11 (champs absents) : estimation des barèmes
        let mut v = serde_json::to_value(BorrowerProfile::default()).unwrap();
        let o = v.as_object_mut().unwrap();
        o.remove("guarantee_fees_eur");
        o.remove("guarantee_fees_negotiated");
        let old: BorrowerProfile = serde_json::from_value(v).unwrap();
        assert!(!old.guarantee_fees_negotiated);
        assert_eq!(old.guarantee_fees_eur, Decimal::ZERO);
    }

    /// Plafonds affichés à côté du revenu : exactement ceux que le moteur applique, selon la composition du foyer.
    #[test]
    fn resource_caps_follow_the_household() {
        let baremes = Baremes2026::default();
        let p = BorrowerProfile::default();
        let c = resource_caps(&p, &baremes);
        assert_eq!(
            (c.household_size, c.psla_category, c.intermediate_category),
            (1, 1, 1)
        );
        assert_eq!(c.ptz_cap, dec!(49000));
        assert_eq!(c.brs_cap, dec!(38844));
        assert_eq!(c.tva55_cap, dec!(38844));
        assert_eq!(c.action_logement_cap, dec!(44344));
        // Parent isolé avec un enfant : une catégorie au-dessus (3) pour PSLA / BRS et le logement intermédiaire
        let mut sp = p.clone();
        sp.household_size = 2;
        sp.household_composition = HouseholdComposition::SingleParent;
        let c = resource_caps(&sp, &baremes);
        assert_eq!((c.psla_category, c.intermediate_category), (3, 3));
        assert_eq!(c.ptz_cap, dec!(73500));
        assert_eq!(c.brs_cap, dec!(76105));
        assert_eq!(c.action_logement_cap, dec!(79666));
        // Jeune ménage : catégorie 3 en PSLA / BRS, ligne « couple » pour Action Logement
        let mut yc = p.clone();
        yc.household_size = 2;
        yc.household_composition = HouseholdComposition::YoungCouple;
        let c = resource_caps(&yc, &baremes);
        assert_eq!((c.psla_category, c.intermediate_category), (3, 2));
        assert_eq!(c.brs_cap, dec!(76105));
        assert_eq!(c.action_logement_cap, dec!(66276));
        // Mêmes plafonds que ceux des enveloppes
        for kind in [EnvelopeKind::NeufBrs, EnvelopeKind::NeufTva55] {
            let cap = rfr_cap_for_envelope(kind, psla_household_category(&yc), &baremes).unwrap();
            assert!(cap == c.brs_cap || cap == c.tva55_cap);
        }
    }

    #[test]
    fn envelopes_charge_the_grid_dossier_fees_on_the_main_loan_only() {
        let baremes = Baremes2026::default();
        let p = BorrowerProfile::default();
        for env in compute_all_envelopes(&p, &baremes) {
            let principal = (env.total_borrowed - env.ptz_amount - env.action_logement_amount)
                .max(Decimal::ZERO);
            assert_eq!(
                env.dossier_fees,
                lbp_dossier_fees(&p, &baremes, principal),
                "{:?} : frais de dossier = 1 % du prêt principal, minimum 500 €",
                env.kind
            );
        }
    }

    /// Audit v0.6 : balayage permanent des invariants sur une grille de profils et les 4 enveloppes.
    #[test]
    fn invariants_hold_across_a_grid_of_profiles() {
        let baremes = Baremes2026::default();
        let mut checked = 0;
        // 72 profils : revenus modeste / médian / élevé, taux bas / haut, les 3 tranches d'usure, foyer 1 ou 2,
        // épargne faible sans dette ou forte avec dette (cas où le reste à vivre réduit le prêt à presque rien)
        for income in [dec!(1900), dec!(3200), dec!(4500)] {
            for rate in [dec!(2.90), dec!(3.90)] {
                for years in [15u16, 20, 25] {
                    for (household, rfr) in [(1u8, dec!(26000)), (2, dec!(45000))] {
                        for (savings, debt) in [(dec!(12000), dec!(0)), (dec!(45000), dec!(180))] {
                            let mut p = BorrowerProfile::default();
                            p.monthly_net_before_tax = income;
                            p.lbp_nominal_rate_pct = rate;
                            p.target_duration_years = years;
                            p.household_size = household;
                            p.rfr_n_minus_2 = Some(rfr);
                            p.total_savings = savings;
                            p.existing_monthly_debt = debt;
                            for env in compute_all_envelopes(&p, &baremes) {
                                let ctx = format!("{:?} revenu {income} taux {rate} {years} ans foyer {household} épargne {savings} dette {debt}", env.kind);
                                for (label, v) in [
                                    ("prix", env.max_purchase_price),
                                    ("notaire", env.notary_fees),
                                    ("garantie", env.guarantee_upfront),
                                    ("emprunt", env.total_borrowed),
                                    ("apport", env.down_payment_used),
                                    ("PTZ", env.ptz_amount),
                                    ("Action Logement", env.action_logement_amount),
                                    ("mensualité", env.monthly_loan_payment),
                                ] {
                                    assert!(v >= Decimal::ZERO, "{label} négatif : {ctx}");
                                }
                                if !env.eligible {
                                    continue;
                                }
                                checked += 1;
                                // Emplois = ressources, au centime
                                assert_eq!(
                                    env.max_purchase_price
                                        + env.notary_fees
                                        + env.guarantee_upfront
                                        + env.dossier_fees
                                        + env.broker_fees,
                                    env.total_borrowed + env.down_payment_used,
                                    "besoins ≠ ressources : {ctx}"
                                );
                                // L'apport utilisé ne dépasse jamais l'épargne disponible hors matelas
                                assert!(
                                    env.down_payment_used
                                        <= (savings - p.safety_cushion).max(Decimal::ZERO),
                                    "apport > épargne : {ctx}"
                                );
                                // 35 % : la mensualité (assurance comprise, + redevance BRS) tient dans le plafond HCSF
                                let cap = income * baremes.hcsf_max_debt_ratio
                                    - debt
                                    - env.estimated_brs_fee;
                                assert!(
                                    env.monthly_loan_payment <= cap,
                                    "HCSF dépassé ({} > {cap}) : {ctx}",
                                    env.monthly_loan_payment
                                );
                                // Usure : TAEG du prêt principal sous le seuil de sa durée
                                assert!(
                                    env.principal_taeg_pct <= usury_cap_for_years(years, &baremes),
                                    "usure ({} %) : {ctx}",
                                    env.principal_taeg_pct
                                );
                                // Le PTZ ne dépasse pas les autres prêts réunis (de 25 % au plus en tranche 1)
                                let others = env.total_borrowed - env.ptz_amount;
                                let ratio = if env.ptz_tranche == Some(1) {
                                    dec!(1.25)
                                } else {
                                    Decimal::ONE
                                };
                                assert!(
                                    env.ptz_amount <= others * ratio,
                                    "PTZ > autres prêts : {ctx}"
                                );
                            }
                        }
                    }
                }
            }
        }
        assert!(
            checked > 150,
            "trop peu d'enveloppes finançables vérifiées : {checked}"
        );
    }

    /// F4 (audit) : enveloppe et plan d'un bien au même prix utilisent le même montage (montants identiques).
    #[test]
    fn envelope_and_property_plan_share_the_same_montage() {
        let baremes = Baremes2026::default();
        for (incl, rfr, years) in [
            (true, dec!(22000), 25u16),
            (true, dec!(34000), 20),
            (false, dec!(30000), 15),
        ] {
            let mut p = BorrowerProfile::default();
            p.include_owner_charges_in_capacity = incl;
            p.rfr_n_minus_2 = Some(rfr);
            p.target_duration_years = years;
            for (kind, pt) in [
                (EnvelopeKind::AncienPrimo, PropertyType::Ancien),
                (EnvelopeKind::NeufVefa, PropertyType::NeufVefa),
                (EnvelopeKind::NeufBrs, PropertyType::NeufBrs),
            ] {
                let env = compute_envelope(&p, &baremes, kind);
                let listing = test_listing(env.max_purchase_price, p.min_surface_m2.max(38.0), pt);
                let plan = compute_property_plan(&p, &baremes, &listing);
                assert_eq!(
                    plan.monthly_credit_with_insurance, env.monthly_loan_payment,
                    "{:?}",
                    kind
                );
                assert_eq!(plan.total_borrowed, env.total_borrowed, "{:?}", kind);
                assert_eq!(plan.ptz_amount, env.ptz_amount, "{:?}", kind);
                assert_eq!(
                    plan.action_logement_amount, env.action_logement_amount,
                    "{:?}",
                    kind
                );
                assert!(plan.financeable, "{:?} : {:?}", kind, plan.warnings);
            }
        }
    }

    /// F6 (audit) : quand PTZ + Action Logement ne tenaient pas sous le plafond (ou sous l'usure),
    /// TOUTES les aides étaient supprimées. Désormais elles sont réduites au centime près, et signalées.
    #[test]
    fn aids_are_reduced_not_dropped_when_they_do_not_fit() {
        let baremes = Baremes2026::default();
        let p = profile_for(dec!(1500), dec!(3.30), 15, dec!(26000), false);
        let env = compute_envelope(&p, &baremes, EnvelopeKind::NeufVefa);
        let caps = envelope_caps(&p, &baremes, &env);
        assert!(
            env.ptz_amount > Decimal::ZERO,
            "le PTZ ne doit pas être supprimé"
        );
        assert!(env.monthly_loan_payment <= caps.effective);
        assert!(env.usury_ok);
        assert!(
            env.advisor_notes
                .iter()
                .any(|n| n.starts_with("PTZ limité")),
            "{:?}",
            env.advisor_notes
        );
    }

    /// Plans de biens : l'échéancier solde exactement chaque ligne et la mensualité est la plus petite au centime.
    #[test]
    fn property_plans_fully_amortize_with_the_minimal_cent_payment() {
        let baremes = Baremes2026::default();
        for (years, rfr) in [(15u16, dec!(22000)), (25u16, dec!(34000))] {
            let p = profile_for(dec!(3200), dec!(3.30), years, rfr, true);
            for (pt, kind) in [
                (PropertyType::Ancien, EnvelopeKind::AncienPrimo),
                (PropertyType::NeufVefa, EnvelopeKind::NeufVefa),
                (PropertyType::NeufBrs, EnvelopeKind::NeufBrs),
            ] {
                let mut price = dec!(140000);
                while price <= dec!(400000) {
                    let listing = test_listing(price, 40.0, pt);
                    let (plan, sched) = compute_property_plan_with_schedule(&p, &baremes, &listing);
                    assert_eq!(
                        sched.remaining_after_term,
                        Decimal::ZERO,
                        "{:?} {} € sur {} ans : capital non soldé",
                        kind,
                        price,
                        years
                    );
                    let principal =
                        plan.total_borrowed - plan.ptz_amount - plan.action_logement_amount;
                    if principal > Decimal::ZERO {
                        let ptz = compute_ptz_2026(&p, price, kind);
                        let (rem, infeasible) = simulate_smoothed_fast(
                            principal,
                            p.lbp_nominal_rate_pct,
                            years * 12,
                            &ptz,
                            plan.ptz_amount,
                            plan.action_logement_amount,
                            baremes.action_logement_rate_pct,
                            baremes.action_logement_max_months,
                            p.insurance_rate_pct,
                            plan.monthly_credit_with_insurance - dec!(0.01),
                        );
                        assert!(
                            rem > Decimal::ZERO || infeasible,
                            "{:?} {} € : une mensualité inférieure d'un centime suffirait",
                            kind,
                            price
                        );
                    }
                    price += dec!(37123.45);
                }
            }
        }
    }

    /// Avant correction : enveloppe à 215 860,63 € / 848,00 €/mois, mais plan du même bien à 848,67 €/mois → « non finançable ».
    #[test]
    fn envelope_max_price_is_financeable_by_the_property_plan() {
        let baremes = Baremes2026::default();
        let mut p = BorrowerProfile::default();
        p.rfr_n_minus_2 = Some(dec!(34000));
        let env = compute_envelope(&p, &baremes, EnvelopeKind::NeufVefa);
        let listing = test_listing(env.max_purchase_price, 38.0, PropertyType::NeufVefa);
        let plan = compute_property_plan(&p, &baremes, &listing);
        assert!(
            plan.monthly_credit_with_insurance <= env.monthly_loan_payment,
            "plan {} > enveloppe {}",
            plan.monthly_credit_with_insurance,
            env.monthly_loan_payment
        );
        assert!(plan.financeable, "{:?}", plan.warnings);
    }

    /// Le contrôle HCSF du plan compare les montants exacts : un dépassement de quelques centimes,
    /// invisible sur le ratio arrondi (35,00 %), rend le bien non finançable.
    #[test]
    fn property_plan_hcsf_check_is_exact_not_on_rounded_ratio() {
        let baremes = Baremes2026::default();
        let mut p = BorrowerProfile::default();
        p.include_owner_charges_in_capacity = false;
        let listing = test_listing(dec!(200000), 40.0, PropertyType::Ancien);
        let monthly = compute_property_plan(&p, &baremes, &listing).monthly_credit_with_insurance;

        // Revenu juste insuffisant : 35 % du revenu < mensualité, mais ratio arrondi = 35,00 %
        p.monthly_net_before_tax = floor2(monthly / baremes.hcsf_max_debt_ratio) - dec!(0.01);
        let over = compute_property_plan(&p, &baremes, &listing);
        assert_eq!(over.debt_ratio_pct, dec!(35.00));
        assert!(
            !over.financeable,
            "dépassement HCSF masqué par l'arrondi du ratio"
        );
        assert!(over.warnings.iter().any(|w| w.contains("HCSF")));

        // Revenu suffisant au centime près
        p.monthly_net_before_tax = ceil2(monthly / baremes.hcsf_max_debt_ratio);
        let ok = compute_property_plan(&p, &baremes, &listing);
        assert!(ok.financeable, "{:?}", ok.warnings);
    }

    /// Passe totale v0.11.3 : chaque texte affiché par le moteur dit exactement la règle officielle.
    #[test]
    fn engine_texts_state_official_rules_exactly() {
        let baremes = Baremes2026::default();
        let p = BorrowerProfile::default();

        // TVA 5,5 % : la règle tient au quartier prioritaire (300 m, 500 m en renouvellement urbain), pas au GPE
        let tva = compute_envelope(&p, &baremes, EnvelopeKind::NeufTva55);
        let tva_text = format!("{} {}", tva.title, tva.subtitle);
        assert!(!tva_text.contains("GPE"), "{tva_text}");
        assert!(tva_text.contains("quartier prioritaire"), "{tva_text}");
        assert!(
            tva_text.contains("300 m") && tva_text.contains("500 m"),
            "{tva_text}"
        );

        // BRS : 30 à 50 % sous le prix du marché (ANIL)
        let brs = compute_envelope(&p, &baremes, EnvelopeKind::NeufBrs);
        assert!(brs.subtitle.contains("30 à 50 %"), "{}", brs.subtitle);
        assert!(!brs.subtitle.contains("-25 à -40 %"), "{}", brs.subtitle);

        // Action Logement : condition des 10 ans, et 20 % des bénéficiaires (pas « 20 % de ses prêts »)
        let mut owner = p.clone();
        owner.is_first_time_buyer = false;
        let (_, note) =
            compute_action_logement_max(&owner, &baremes, dec!(250000), EnvelopeKind::NeufVefa);
        let note = note.expect("note Action Logement");
        assert!(note.contains("10 dernières années"), "{note}");
        assert!(!note.contains("peut le réserver"), "{note}");
        let mut rich = p.clone();
        rich.rfr_n_minus_2 = Some(dec!(90000));
        let (_, note) =
            compute_action_logement_max(&rich, &baremes, dec!(250000), EnvelopeKind::NeufVefa);
        let note = note.expect("note Action Logement");
        assert!(note.contains("20 % de ses bénéficiaires"), "{note}");
        assert!(!note.contains("20 % de ses prêts"), "{note}");

        // Usure structurelle : plusieurs leviers, pas « seule une délégation »
        let mut dear = p.clone();
        dear.lbp_nominal_rate_pct = dec!(5.35);
        dear.insurance_rate_pct = dec!(0.60);
        dear.delegation_insurance_rate_pct = dec!(0.60);
        let listing = test_listing(dec!(200000), 45.0, PropertyType::Ancien);
        let plan = compute_property_plan(&dear, &baremes, &listing);
        let notes = plan.warnings.join(" ");
        assert!(notes.contains("Usure structurelle"), "{notes}");
        assert!(!notes.contains("seule une délégation"), "{notes}");
        assert!(
            notes.contains("frais de dossier") && notes.contains("garantie"),
            "{notes}"
        );
    }

    /// service-public F10871 : en tranche 1, le PTZ peut dépasser de 25 % au plus les autres prêts de plus de 2 ans ;
    /// en tranches 2 à 4, il ne les dépasse pas. Avec un gros apport, la règle de la tranche 1 laisse plus de PTZ.
    #[test]
    fn ptz_tranche_1_may_exceed_other_loans_by_25_pct_but_not_more() {
        let baremes = Baremes2026::default();
        let mut p = BorrowerProfile::default();
        p.household_size = 1;
        p.rfr_n_minus_2 = Some(dec!(18000));
        p.private_sector_action_logement = false;
        p.total_savings = dec!(126000);
        p.safety_cushion = dec!(6000);
        let listing = test_listing(dec!(200000), 45.0, PropertyType::NeufVefa);
        let plan = compute_property_plan(&p, &baremes, &listing);
        let tranche =
            |p: &BorrowerProfile| compute_ptz_2026(p, dec!(200000), EnvelopeKind::NeufVefa).tranche;
        assert_eq!(tranche(&p), Some(1));
        let others = plan.total_borrowed - plan.ptz_amount;
        assert!(
            plan.ptz_amount > others,
            "tranche 1 : le PTZ ({}) doit pouvoir dépasser les autres prêts ({others})",
            plan.ptz_amount
        );
        assert!(
            plan.ptz_amount <= others * dec!(1.25),
            "tranche 1 : PTZ ({}) > 125 % des autres prêts ({others})",
            plan.ptz_amount
        );
        assert_eq!(
            plan.ptz_amount,
            floor2(plan.total_borrowed * dec!(5) / dec!(9))
        );

        // Tranche 2 : le PTZ reste au plus égal aux autres prêts
        p.rfr_n_minus_2 = Some(dec!(28000));
        let plan2 = compute_property_plan(&p, &baremes, &listing);
        assert_eq!(tranche(&p), Some(2));
        assert!(plan2.ptz_amount <= plan2.total_borrowed - plan2.ptz_amount);
    }

    #[test]
    fn guarantee_bundle_includes_ptz_fmg_without_inflating_principal_taeg() {
        let baremes = Baremes2026::default();
        let (g_only, p_only) = compute_guarantee_bundle(
            dec!(120000),
            Decimal::ZERO,
            AgeBracket::Under36,
            GuaranteeType::CreditLogementInitio,
            true,
            &baremes,
        );
        let (g_with_ptz, p_with_ptz) = compute_guarantee_bundle(
            dec!(120000),
            dec!(60000),
            AgeBracket::Under36,
            GuaranteeType::CreditLogementInitio,
            true,
            &baremes,
        );
        // PTZ FMG = 10 € + 1,00 % × 60 000 = 610 € (barème estimatif par défaut)
        assert_eq!(g_with_ptz.upfront - g_only.upfront, dec!(610.00));
        // Part imputable au Prêt Principal inchangée (Art. L314-6)
        assert_eq!(p_with_ptz, p_only);
        assert!(g_with_ptz.label.contains("FMG PTZ"));
        assert!(g_with_ptz.label.contains("estimation"));
    }

    /// Estimations par défaut de l'application pour Crédit Logement (Classic, 200 000 €), non publiées par
    /// Crédit Logement (pas de grille de tarifs, simulateur sur creditlogement.fr) : commission 650 € + FMG 2 010 € = 2 660 €.
    #[test]
    fn credit_logement_classic_estimate_matches_public_200k_example() {
        let baremes = Baremes2026::default();
        let g = compute_guarantee(
            dec!(200000),
            AgeBracket::Over36,
            GuaranteeType::CreditLogementAuto,
            false,
            &baremes,
        );
        assert_eq!(g.upfront, dec!(2660.00));
        // Restitution prudente : 65 % du FMG (2 010 €) = 1 306,50 €
        assert_eq!(g.estimated_refund, dec!(1306.50));
    }

    #[test]
    fn each_lot_of_a_programme_is_financed_at_its_own_price_and_surface() {
        let profile = BorrowerProfile::default();
        let baremes = Baremes2026::default();
        let mut listing = test_listing(dec!(176900), 43.9, PropertyType::NeufBrs);
        listing.monthly_brs_fee = Some(dec!(87.80));
        let cheapest = ListingLot {
            reference: Some("A03".to_string()),
            rooms: Some(2),
            price: dec!(176900),
            surface_m2: 43.9,
            floor: None,
            source_portal: None,
            financing: None,
        };
        let bigger = ListingLot {
            reference: Some("B12".to_string()),
            rooms: Some(2),
            price: dec!(198000),
            surface_m2: 52.68,
            floor: Some("2".to_string()),
            source_portal: None,
            financing: None,
        };
        // Lot identique à l'annonce : exactement le plan de l'annonce, sans prorata
        let plan = compute_property_plan(&profile, &baremes, &listing);
        let same = compute_lot_financing(&profile, &baremes, &listing, &cheapest);
        assert_eq!(same.envelope_kind, EnvelopeKind::NeufBrs);
        assert_eq!(same.financeable, plan.financeable);
        assert_eq!(same.total_project_cost, plan.total_project_cost);
        assert_eq!(
            same.monthly_credit_with_insurance,
            plan.monthly_credit_with_insurance
        );
        assert!(!same.charges_prorated);
        // Lot plus cher et plus grand : coût et mensualité plus élevés, redevance BRS rapportée à sa surface (× 1,2)
        let big = compute_lot_financing(&profile, &baremes, &listing, &bigger);
        assert!(big.charges_prorated);
        assert!(big.total_project_cost > same.total_project_cost);
        assert!(big.monthly_credit_with_insurance > same.monthly_credit_with_insurance);
        let mut manual = listing.clone();
        manual.price = dec!(198000);
        manual.surface_m2 = 52.68;
        manual.monthly_brs_fee = Some(round2(
            dec!(87.80) * Decimal::from_f64_retain(52.68 / 43.9).unwrap(),
        ));
        let expected = compute_property_plan(&profile, &baremes, &manual);
        assert_eq!(
            big.total_monthly_housing_cost,
            expected.total_monthly_housing_cost
        );
        assert_eq!(big.debt_ratio_pct, expected.debt_ratio_pct);
        assert_eq!(big.financeable, expected.financeable);
        assert_eq!(big.budget_ok, expected.budget_ok);
    }

    /// Les tests JavaScript de la recherche et des annonces (scripts/tests/search.test.mjs, listings.test.mjs)
    /// travaillent sur une copie figée des enveloppes du profil par défaut. Cette copie doit rester celle que le
    /// moteur calcule réellement, sinon les plafonds testés côté interface ne seraient plus ceux de l'application.
    #[test]
    fn js_search_fixture_matches_the_engine_envelopes() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../scripts/tests/fixtures/search-envelopes.json"
        ))
        .expect("fixture JSON valide");
        let expected = fixture["envelopes"].as_array().expect("tableau envelopes");
        let actual = serde_json::to_value(compute_all_envelopes(
            &BorrowerProfile::default(),
            &Baremes2026::default(),
        ))
        .expect("enveloppes sérialisables");
        let actual = actual.as_array().expect("tableau d'enveloppes");
        assert_eq!(actual.len(), expected.len(), "nombre de formules");
        let num = |v: &serde_json::Value| -> f64 {
            match v {
                serde_json::Value::Number(n) => n.as_f64().unwrap(),
                serde_json::Value::String(s) => s.parse().unwrap(),
                other => panic!("valeur numérique attendue, reçu {other}"),
            }
        };
        for exp in expected {
            let kind = exp["kind"].as_str().unwrap();
            let got = actual
                .iter()
                .find(|e| e["kind"] == exp["kind"])
                .unwrap_or_else(|| panic!("formule {kind} absente du moteur"));
            assert_eq!(got["eligible"], exp["eligible"], "{kind} : eligible");
            assert_eq!(
                got["ineligibility_reason"], exp["ineligibility_reason"],
                "{kind} : ineligibility_reason"
            );
            assert_eq!(
                got["ptz_tranche"], exp["ptz_tranche"],
                "{kind} : ptz_tranche"
            );
            for field in [
                "max_purchase_price",
                "notary_fees",
                "ptz_amount",
                "estimated_brs_fee",
            ] {
                let (g, e) = (num(&got[field]), num(&exp[field]));
                assert!(
                    (g - e).abs() < 0.005,
                    "{kind} : {field} = {g} dans le moteur, {e} dans la fixture JS — régénérer scripts/tests/fixtures/search-envelopes.json"
                );
            }
        }
    }
}
