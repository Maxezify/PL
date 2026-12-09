//! Comparateur d'offres de prêt : rester à La Banque Postale, négocier ou changer de banque.
//!
//! Toutes les offres sont comparées à **capital égal** : le PTZ et le prêt Action Logement ne dépendent pas de la
//! banque (mêmes montants partout), seul le prêt principal et ses frais changent. Calcul mois par mois au centime.
//!
//! Règles appliquées (vérifiées le 02/12/2026) :
//! - indemnités de remboursement anticipé : au plus 6 mois d'intérêts au taux moyen du prêt sur le capital
//!   remboursé, dans la limite de 3 % du capital restant dû avant remboursement (C. conso. L313-47 à L313-49,
//!   R313-25) ; nulles si l'offre les supprime en cas de vente. La loi les exclut aussi quand la vente fait suite
//!   à un changement de lieu de travail, à une cessation forcée d'activité ou à un décès (de l'emprunteur ou de
//!   son conjoint) : cas non modélisé, le calcul reste prudent ;
//! - domiciliation des revenus : ne peut plus être imposée depuis la loi PACTE (offres émises depuis le
//!   24/05/2019) ; la banque peut la demander en échange d'un avantage individualisé écrit dans l'offre, pour
//!   10 ans au plus ; les frais de tenue du compte imposé entrent alors dans le TAEG (ANIL, Banque de France) ;
//! - honoraires de courtier : dus seulement après déblocage des fonds, inclus dans le TAEG ;
//! - usure : contrôlée sur le TAEG du prêt principal, tous frais affectés à ce prêt (contrôle prudent).

use crate::{
    compute_taeg_pct, fmt_amount, fmt_pct, monthly_payment_constant, round2, usury_cap_for_years,
};

/// Pourcentage affiché avec son symbole (`fmt_pct` ne renvoie que le nombre).
fn pct(v: Decimal) -> String {
    format!("{} %", fmt_pct(v, 2))
}
use maxence_immo_domain::{
    BankComparison, BankDecision, BankOffer, BankOfferResult, BankOffersBook, BankRecommendation,
    Baremes2026, BorrowerProfile, ClauseStatus, EnvelopeKind, FinancingEnvelope, GuaranteeKind,
    GuaranteeType, InsuranceBasis, MarketRateContext,
};
use rust_decimal::Decimal;
use rust_decimal_macros::dec;

/// Durée de détention par défaut avant revente (années).
pub const DEFAULT_HORIZON_YEARS: u16 = 10;

/// Échéancier d'un prêt amortissable à mensualités constantes, arrondi au centime comme une banque.
#[derive(Debug, Clone, Default)]
struct Schedule {
    /// Échéance hors assurance (capital + intérêts) de chaque mois.
    payment: Vec<Decimal>,
    insurance: Vec<Decimal>,
    interest: Vec<Decimal>,
    /// Capital restant dû après chaque échéance.
    crd_after: Vec<Decimal>,
}

impl Schedule {
    fn months(&self) -> usize {
        self.payment.len()
    }
    fn sum_until(v: &[Decimal], months: usize) -> Decimal {
        v.iter().take(months).copied().sum()
    }
    /// Capital restant dû après `months` échéances (le capital initial si aucune).
    fn crd_at(&self, months: usize, principal: Decimal) -> Decimal {
        if months == 0 {
            principal
        } else {
            self.crd_after
                .get(months - 1)
                .copied()
                .unwrap_or(Decimal::ZERO)
        }
    }
}

fn amortize(
    principal: Decimal,
    rate_pct: Decimal,
    months: u16,
    insurance_rate_pct: Decimal,
    basis: InsuranceBasis,
) -> Schedule {
    let mut s = Schedule::default();
    if principal <= Decimal::ZERO || months == 0 {
        return s;
    }
    let n = months as usize;
    let payment = monthly_payment_constant(principal, rate_pct, months);
    let monthly_rate = rate_pct / dec!(1200);
    let monthly_ins = insurance_rate_pct / dec!(1200);
    let mut crd = principal;
    for k in 0..n {
        let interest = round2(crd * monthly_rate);
        let mut amortization = payment - interest;
        // Dernière échéance (ou arrondi) : solde exact du capital restant
        if k == n - 1 || amortization > crd {
            amortization = crd;
        }
        let amortization = amortization.max(Decimal::ZERO);
        let ins = match basis {
            InsuranceBasis::InitialCapital => round2(principal * monthly_ins),
            InsuranceBasis::RemainingCapital => round2(crd * monthly_ins),
        };
        crd -= amortization;
        s.payment.push(amortization + interest);
        s.insurance.push(ins);
        s.interest.push(interest);
        s.crd_after.push(crd);
    }
    s
}

/// Indemnités de remboursement anticipé : 6 mois d'intérêts sur le capital remboursé, plafonnées à 3 % du CRD.
pub fn early_repayment_penalty(remaining_capital: Decimal, rate_pct: Decimal) -> Decimal {
    if remaining_capital <= Decimal::ZERO || rate_pct <= Decimal::ZERO {
        return Decimal::ZERO;
    }
    let six_months_interest = round2(remaining_capital * rate_pct / dec!(100) / dec!(2));
    let three_pct = round2(remaining_capital * dec!(0.03));
    six_months_interest.min(three_pct)
}

/// Résultats bruts d'une offre, avant comparaison avec la référence.
struct OfferRun {
    result: BankOfferResult,
}

/// `need` : besoin de financement commun à toutes les offres. Un prêt complémentaire (prêt « jeunes » à 0 %…)
/// en remplace une partie : le prêt principal de l'offre vaut `need` − prêt complémentaire.
fn run_offer(
    offer: &BankOffer,
    need: Decimal,
    horizon_months: u16,
    baremes: &Baremes2026,
    hcsf_cap: Decimal,
) -> OfferRun {
    let n = offer.duration_years.saturating_mul(12);
    let extra_amount = offer
        .extra_loan_amount_eur
        .max(Decimal::ZERO)
        .min(need.max(Decimal::ZERO));
    let principal = (need - extra_amount).max(Decimal::ZERO);
    let main = amortize(
        principal,
        offer.nominal_rate_pct,
        n,
        offer.insurance_rate_pct,
        offer.insurance_basis,
    );
    let extra = if extra_amount > Decimal::ZERO {
        amortize(
            extra_amount,
            offer.extra_loan_rate_pct,
            offer.extra_loan_months,
            offer.insurance_rate_pct,
            offer.insurance_basis,
        )
    } else {
        Schedule::default()
    };
    let months_total = main.months().max(extra.months());

    // Frais de compte pendant la domiciliation (au plus la durée du prêt)
    let fee_months = ((offer.domiciliation_years as usize) * 12).min(months_total);
    let monthly_account_fee = round2(offer.account_fees_annual_eur / dec!(12));
    let fee_at = |k: usize| {
        if k < fee_months {
            monthly_account_fee
        } else {
            Decimal::ZERO
        }
    };

    let upfront =
        round2(offer.dossier_fees_eur + offer.broker_fees_eur + offer.guarantee_upfront_eur);
    let guarantee_net = round2(
        offer.guarantee_upfront_eur - offer.guarantee_refund_eur.min(offer.guarantee_upfront_eur),
    );
    let fixed_costs = round2(offer.dossier_fees_eur + offer.broker_fees_eur + guarantee_net);

    let total_interest = Schedule::sum_until(&main.interest, main.months())
        + Schedule::sum_until(&extra.interest, extra.months());
    let total_insurance = Schedule::sum_until(&main.insurance, main.months())
        + Schedule::sum_until(&extra.insurance, extra.months());
    let account_fees_total: Decimal = (0..fee_months).map(fee_at).sum();
    let total_cost = round2(total_interest + total_insurance + fixed_costs + account_fees_total);

    // Revente à l'horizon : intérêts et assurance payés jusque-là + frais + indemnités sur le capital restant dû
    let h = (horizon_months as usize).min(months_total);
    let paid_interest =
        Schedule::sum_until(&main.interest, h) + Schedule::sum_until(&extra.interest, h);
    let paid_insurance =
        Schedule::sum_until(&main.insurance, h) + Schedule::sum_until(&extra.insurance, h);
    let fees_until_h: Decimal = (0..h.min(fee_months)).map(fee_at).sum();
    let ira = if offer.ira_waived_on_sale {
        Decimal::ZERO
    } else {
        let main_ira = if h < main.months() {
            early_repayment_penalty(main.crd_at(h, principal), offer.nominal_rate_pct)
        } else {
            Decimal::ZERO
        };
        let extra_ira = if h < extra.months() {
            early_repayment_penalty(extra.crd_at(h, extra_amount), offer.extra_loan_rate_pct)
        } else {
            Decimal::ZERO
        };
        main_ira + extra_ira
    };
    let cost_at_horizon = round2(paid_interest + paid_insurance + fixed_costs + fees_until_h + ira);

    // TAEG global (tous prêts de l'offre) et TAEG du prêt principal seul avec tous les frais (usure)
    let flows_all: Vec<Decimal> = (0..months_total)
        .map(|k| {
            main.payment.get(k).copied().unwrap_or_default()
                + main.insurance.get(k).copied().unwrap_or_default()
                + extra.payment.get(k).copied().unwrap_or_default()
                + extra.insurance.get(k).copied().unwrap_or_default()
                + fee_at(k)
        })
        .collect();
    let flows_main: Vec<Decimal> = (0..main.months())
        .map(|k| main.payment[k] + main.insurance[k] + fee_at(k))
        .collect();
    let taeg_pct = compute_taeg_pct(principal + extra_amount, upfront, &flows_all);
    let taeg_main_pct = compute_taeg_pct(principal, upfront, &flows_main);
    let usury_cap_pct = usury_cap_for_years(offer.duration_years, baremes);
    let usury_ok = taeg_main_pct <= usury_cap_pct;

    let monthly_main = main.payment.first().copied().unwrap_or_default();
    let monthly_insurance = main.insurance.first().copied().unwrap_or_default();
    let monthly_extra = extra.payment.first().copied().unwrap_or_default()
        + extra.insurance.first().copied().unwrap_or_default();
    let monthly_total = monthly_main + monthly_insurance + monthly_extra;

    let (flexibility_yes, flexibility_unknown) = flexibility_counts(offer);
    let mut issues = Vec::new();
    let complete = offer.nominal_rate_pct > Decimal::ZERO
        && !(extra_amount > Decimal::ZERO && offer.extra_loan_months == 0);
    if offer.nominal_rate_pct <= Decimal::ZERO {
        issues.push("Saisissez le taux nominal de l'offre écrite pour la comparer.".to_string());
    }
    if !usury_ok {
        issues.push(format!(
            "TAEG du prêt principal {} au-dessus du taux d'usure ({}) : offre non conforme.",
            pct(taeg_main_pct),
            pct(usury_cap_pct)
        ));
    }
    if extra_amount > Decimal::ZERO && offer.extra_loan_months == 0 {
        issues.push("Durée du prêt complémentaire non renseignée.".to_string());
    }

    OfferRun {
        result: BankOfferResult {
            id: offer.id.clone(),
            bank_name: offer.bank_name.clone(),
            is_reference: offer.is_reference,
            main_principal: principal,
            duration_months: n,
            monthly_main,
            monthly_insurance,
            monthly_extra,
            monthly_total,
            total_interest: round2(total_interest),
            total_insurance: round2(total_insurance),
            guarantee_net,
            upfront_fees: upfront,
            account_fees_total: round2(account_fees_total),
            total_cost,
            horizon_months: h as u16,
            cost_at_horizon,
            ira_at_horizon: ira,
            taeg_pct,
            taeg_main_pct,
            usury_cap_pct,
            usury_ok,
            montage_monthly_estimate: Decimal::ZERO,
            hcsf_cap,
            hcsf_ok: true,
            gain_vs_reference: Decimal::ZERO,
            gain_vs_reference_at_horizon: Decimal::ZERO,
            monthly_delta_vs_reference: Decimal::ZERO,
            borrowing_capacity_same_monthly: Decimal::ZERO,
            complete,
            issues,
            flexibility_yes,
            flexibility_unknown,
        },
    }
}

/// Clauses de souplesse suivies, avec leur libellé : modulation, report, transfert, indemnités en cas de vente.
fn flexibility_clauses(offer: &BankOffer) -> [(&'static str, ClauseStatus); 4] {
    [
        ("modulation des échéances", offer.modulation),
        ("report d'échéances", offer.payment_deferral),
        (
            "transfert du prêt sur un futur logement",
            offer.transferable,
        ),
        (
            "indemnités de remboursement anticipé supprimées en cas de vente",
            if offer.ira_waived_on_sale {
                ClauseStatus::Yes
            } else {
                ClauseStatus::No
            },
        ),
    ]
}

/// Nombre de clauses obtenues et nombre de clauses encore à vérifier dans l'offre écrite.
pub fn flexibility_counts(offer: &BankOffer) -> (u8, u8) {
    flexibility_clauses(offer)
        .iter()
        .fold((0, 0), |(yes, unknown), (_, status)| match status {
            ClauseStatus::Yes => (yes + 1, unknown),
            ClauseStatus::Unknown => (yes, unknown + 1),
            ClauseStatus::No => (yes, unknown),
        })
}

/// Avertissements quand l'offre retenue est moins souple que la référence (clause perdue ou non vérifiée).
fn flexibility_warnings(best: &BankOffer, reference: &BankOffer) -> Vec<String> {
    let reference_has: Vec<(&str, ClauseStatus)> = flexibility_clauses(reference).to_vec();
    let mut lost = Vec::new();
    let mut unchecked = Vec::new();
    for (i, (label, status)) in flexibility_clauses(best).iter().enumerate() {
        match status {
            ClauseStatus::No if reference_has[i].1 == ClauseStatus::Yes => lost.push(*label),
            ClauseStatus::Unknown => unchecked.push(*label),
            _ => {}
        }
    }
    let mut out = Vec::new();
    if !lost.is_empty() {
        out.push(format!(
            "Souplesse perdue par rapport à {} : {}. Chiffrez ce que ces clauses valent pour vous avant de changer.",
            reference.bank_name,
            lost.join(", ")
        ));
    }
    if !unchecked.is_empty() {
        out.push(format!(
            "À vérifier dans l'offre écrite de {} : {}.",
            best.bank_name,
            unchecked.join(", ")
        ));
    }
    out
}

/// Capital maximal du prêt principal dont l'échéance du 1er mois (assurance comprise) tient dans `budget`.
fn max_principal_for_monthly(offer: &BankOffer, budget: Decimal) -> Decimal {
    if budget <= Decimal::ZERO || offer.duration_years == 0 {
        return Decimal::ZERO;
    }
    let n = offer.duration_years.saturating_mul(12);
    let first_month = |p: Decimal| {
        monthly_payment_constant(p, offer.nominal_rate_pct, n)
            + round2(p * offer.insurance_rate_pct / dec!(1200))
    };
    // Dichotomie au centime (l'échéance croît avec le capital)
    let (mut lo, mut hi) = (0_i64, 1_000_000_000_i64);
    while lo < hi {
        let mid = lo + (hi - lo + 1) / 2;
        if first_month(Decimal::new(mid, 2)) <= budget {
            lo = mid;
        } else {
            hi = mid - 1;
        }
    }
    Decimal::new(lo, 2)
}

/// Enveloppe servant de base : celle choisie, sinon la plus grande enveloppe finançable.
pub fn pick_envelope(
    envelopes: &[FinancingEnvelope],
    kind: Option<EnvelopeKind>,
) -> Option<&FinancingEnvelope> {
    if let Some(k) = kind {
        if let Some(e) = envelopes.iter().find(|e| e.kind == k) {
            return Some(e);
        }
    }
    envelopes
        .iter()
        .filter(|e| e.eligible)
        .max_by(|a, b| a.max_purchase_price.cmp(&b.max_purchase_price))
        .or_else(|| envelopes.first())
}

/// Capital du prêt principal d'une enveloppe (hors PTZ et Action Logement, identiques dans toutes les banques).
pub fn envelope_main_principal(env: &FinancingEnvelope) -> Decimal {
    (env.total_borrowed - env.ptz_amount - env.action_logement_amount).max(Decimal::ZERO)
}

/// Offre de référence préremplie avec le profil (La Banque Postale), les frais de dossier et la garantie de
/// l'enveloppe (frais de dossier : grille officielle LBP ou montant négocié, comme le reste de l'application).
pub fn default_reference_offer(
    profile: &BorrowerProfile,
    baremes: &Baremes2026,
    env: Option<&FinancingEnvelope>,
) -> BankOffer {
    let principal = env.map(envelope_main_principal).unwrap_or_default();
    let dossier_fees_eur = env
        .map(|e| e.dossier_fees)
        .unwrap_or_else(|| crate::lbp_dossier_fees(profile, baremes, principal));
    let guarantee_kind =
        match crate::resolve_guarantee_type(profile.guarantee_type, profile.age_bracket) {
            GuaranteeType::CreditLogementInitio => GuaranteeKind::CreditLogementInitio,
            GuaranteeType::HypothequePpd => GuaranteeKind::Hypotheque,
            GuaranteeType::CreditLogementClassic | GuaranteeType::CreditLogementAuto => {
                GuaranteeKind::CreditLogement
            }
        };
    BankOffer {
        id: "lbp".to_string(),
        bank_name: "La Banque Postale".to_string(),
        is_reference: true,
        nominal_rate_pct: profile.lbp_nominal_rate_pct,
        duration_years: profile.target_duration_years.clamp(5, 30),
        insurance_rate_pct: profile.insurance_rate_pct,
        dossier_fees_eur,
        guarantee_kind,
        // Prêt habitat à taux fixe LBP : modulation sans frais (page produit) et transfert facturé 2 % du capital
        // restant dû (tarifs 2026 et 2027) ; le report d'échéances n'est pas publié.
        modulation: ClauseStatus::Yes,
        transferable: ClauseStatus::Yes,
        guarantee_upfront_eur: env.map(|e| e.guarantee_upfront).unwrap_or_default(),
        guarantee_refund_eur: env
            .map(|e| e.guarantee_estimated_refund)
            .unwrap_or_default(),
        notes: "Préremplie avec votre profil et les tarifs publiés de La Banque Postale (modulation sans frais, transfert possible) : remplacez chaque valeur par celle de l'offre écrite."
            .to_string(),
        ..BankOffer::default()
    }
}

/// Taux le plus élevé (au centième de point) auquel l'offre de référence coûte au plus `target_cost` à l'horizon.
fn break_even_rate(
    reference: &BankOffer,
    target_cost: Decimal,
    principal: Decimal,
    horizon_months: u16,
    baremes: &Baremes2026,
) -> Option<Decimal> {
    let cost_at = |hundredths: i64| {
        let mut o = reference.clone();
        o.nominal_rate_pct = Decimal::new(hundredths, 2);
        run_offer(&o, principal, horizon_months, baremes, Decimal::ZERO)
            .result
            .cost_at_horizon
    };
    let max_h = (reference.nominal_rate_pct * dec!(100))
        .floor()
        .try_into()
        .unwrap_or(0_i64);
    if cost_at(0) > target_cost {
        return None;
    }
    let (mut lo, mut hi) = (0_i64, max_h);
    while lo < hi {
        let mid = lo + (hi - lo + 1) / 2;
        if cost_at(mid) <= target_cost {
            lo = mid;
        } else {
            hi = mid - 1;
        }
    }
    Some(Decimal::new(lo, 2))
}

/// Compare toutes les offres du carnet (ou l'offre de référence préremplie si le carnet est vide).
pub fn compare_bank_offers(
    profile: &BorrowerProfile,
    baremes: &Baremes2026,
    envelopes: &[FinancingEnvelope],
    book: &BankOffersBook,
) -> BankComparison {
    let env = pick_envelope(envelopes, book.envelope_kind);
    let principal = book
        .principal_override_eur
        .filter(|p| *p > Decimal::ZERO)
        .or_else(|| env.map(envelope_main_principal))
        .unwrap_or_default();
    let horizon_years = book
        .horizon_years
        .unwrap_or(DEFAULT_HORIZON_YEARS)
        .clamp(1, 30);
    let horizon_months = horizon_years * 12;
    let offers: Vec<BankOffer> = if book.offers.is_empty() {
        vec![default_reference_offer(profile, baremes, env)]
    } else {
        book.offers.clone()
    };
    let reference_idx = offers.iter().position(|o| o.is_reference).unwrap_or(0);
    let brs_fee = env.map(|e| e.estimated_brs_fee).unwrap_or_default();
    let hcsf_cap = crate::floor2(
        profile.monthly_net_before_tax * baremes.hcsf_max_debt_ratio
            - profile.existing_monthly_debt
            - brs_fee,
    )
    .max(Decimal::ZERO);
    let envelope_monthly = env.map(|e| e.monthly_loan_payment).unwrap_or_default();

    let mut results: Vec<BankOfferResult> = offers
        .iter()
        .map(|o| run_offer(o, principal, horizon_months, baremes, hcsf_cap).result)
        .collect();

    // Écarts avec la référence, plafond HCSF estimé et capacité d'emprunt à mensualité égale
    let reference = results[reference_idx].clone();
    let reference_offer = &offers[reference_idx];
    let main_budget = reference.monthly_main + reference.monthly_insurance;
    for (i, r) in results.iter_mut().enumerate() {
        r.gain_vs_reference = round2(reference.total_cost - r.total_cost);
        r.gain_vs_reference_at_horizon = round2(reference.cost_at_horizon - r.cost_at_horizon);
        r.monthly_delta_vs_reference = round2(r.monthly_total - reference.monthly_total);
        r.montage_monthly_estimate = round2(envelope_monthly + r.monthly_delta_vs_reference);
        r.hcsf_ok = envelope_monthly == Decimal::ZERO || r.montage_monthly_estimate <= hcsf_cap;
        if !r.hcsf_ok {
            r.issues.push(format!(
                "Mensualité du montage estimée à {} € : au-delà du plafond de 35 % ({} €).",
                fmt_amount(r.montage_monthly_estimate),
                fmt_amount(hcsf_cap)
            ));
        }
        let o = &offers[i];
        let capacity_budget = (main_budget - r.monthly_extra).max(Decimal::ZERO);
        r.borrowing_capacity_same_monthly =
            max_principal_for_monthly(o, capacity_budget) + o.extra_loan_amount_eur.min(principal);
        if o.duration_years != reference_offer.duration_years {
            r.issues.push(format!(
                "Durée de {} ans contre {} ans pour la référence : les coûts totaux ne sont pas directement comparables.",
                o.duration_years, reference_offer.duration_years
            ));
        }
    }

    // Meilleure offre : la moins chère à l'horizon parmi les offres complètes et conformes (usure, 35 %),
    // seulement s'il existe au moins une alternative complète à comparer
    let others: Vec<&BankOfferResult> = results.iter().filter(|r| r.id != reference.id).collect();
    let alternatives = if reference.complete {
        others.iter().filter(|r| r.complete).count()
    } else {
        0
    };
    let best = if alternatives > 0 {
        results
            .iter()
            .filter(|r| r.complete && r.usury_ok && r.hcsf_ok)
            .max_by(|a, b| {
                a.gain_vs_reference_at_horizon
                    .cmp(&b.gain_vs_reference_at_horizon)
            })
            .cloned()
    } else {
        None
    };
    let switch_threshold = round2((principal * dec!(0.005)).max(dec!(1000)));

    let market_years = if reference_offer.duration_years >= 23 {
        25
    } else {
        20
    };
    let market_rate = if market_years == 25 {
        baremes.market_rate_25y_pct
    } else {
        baremes.market_rate_20y_pct
    };
    let market = (market_rate > Decimal::ZERO).then(|| MarketRateContext {
        market_rate_pct: market_rate,
        market_duration_years: market_years,
        source: baremes.market_rate_source.clone(),
        reference_rate_pct: reference_offer.nominal_rate_pct,
        reference_gap_pts: reference_offer.nominal_rate_pct - market_rate,
    });

    let ref_name = reference.bank_name.clone();
    let mut break_even = None;
    let recommendation = match (&best, alternatives) {
        (_, 0) => {
            let mut details = Vec::new();
            if !reference.complete {
                details.push(format!(
                    "Saisissez le taux nominal de l'offre de référence ({ref_name})."
                ));
            }
            let pending: Vec<&str> = others
                .iter()
                .filter(|r| !r.complete)
                .map(|r| r.bank_name.as_str())
                .collect();
            if pending.is_empty() {
                details.push("Ajoutez au moins une offre concurrente écrite (banque, courtier ou banque en ligne) : la comparaison se fait sur des offres réelles, pas sur des moyennes.".to_string());
            } else {
                details.push(format!(
                    "Complétez le taux et les conditions de : {}.",
                    pending.join(", ")
                ));
            }
            if let Some(m) = &market {
                details.push(market_sentence(m, &ref_name));
            }
            BankRecommendation {
                decision: BankDecision::Incomplete,
                title: "Comparaison à compléter".to_string(),
                details,
            }
        }
        (Some(b), _) if b.id != reference.id && b.gain_vs_reference_at_horizon > Decimal::ZERO => {
            break_even = break_even_rate(
                reference_offer,
                b.cost_at_horizon,
                principal,
                horizon_months,
                baremes,
            );
            let gain = b.gain_vs_reference_at_horizon;
            let mut details = vec![format!(
                "Sur {} ans de détention, {} coûte {} € de moins que {} (et {} € de moins sur toute la durée du prêt).",
                horizon_years,
                b.bank_name,
                fmt_amount(gain),
                ref_name,
                fmt_amount(b.gain_vs_reference)
            )];
            match break_even {
                Some(rate) => details.push(format!(
                    "Pour égaler cette offre, {} doit proposer {} au plus, à conditions identiques : présentez-lui l'offre écrite.",
                    ref_name,
                    pct(rate)
                )),
                None => details.push(format!(
                    "Même à 0 %, {} ne rattraperait pas cette offre sur le seul taux : l'écart vient des frais ou du prêt complémentaire.",
                    ref_name
                )),
            }
            if let Some(best_offer) = offers.iter().find(|o| o.id == b.id) {
                details.extend(flexibility_warnings(best_offer, reference_offer));
            }
            if gain >= switch_threshold {
                details.push(format!(
                    "Le gain dépasse le seuil retenu ({} €, soit 0,5 % du capital avec un minimum de 1 000 €) : changer de banque vaut l'effort si {} refuse de s'aligner.",
                    fmt_amount(switch_threshold),
                    ref_name
                ));
                BankRecommendation {
                    decision: BankDecision::Switch,
                    title: format!(
                        "Changer pour {} : {} € d'économie sur {} ans",
                        b.bank_name,
                        fmt_amount(gain),
                        horizon_years
                    ),
                    details,
                }
            } else {
                details.push(format!(
                    "Le gain reste sous le seuil retenu ({} €) : utilisez l'offre pour négocier plutôt que de changer de banque.",
                    fmt_amount(switch_threshold)
                ));
                BankRecommendation {
                    decision: BankDecision::Negotiate,
                    title: format!("Négocier avec {} grâce à l'offre {}", ref_name, b.bank_name),
                    details,
                }
            }
        }
        _ => {
            let runner_up = others.iter().filter(|r| r.complete).max_by(|a, b| {
                a.gain_vs_reference_at_horizon
                    .cmp(&b.gain_vs_reference_at_horizon)
            });
            let mut details = Vec::new();
            if let Some(r) = runner_up {
                details.push(format!(
                    "L'offre concurrente la plus proche ({}) coûte {} € de plus sur {} ans.",
                    r.bank_name,
                    fmt_amount(-r.gain_vs_reference_at_horizon),
                    horizon_years
                ));
            }
            details.push("Gardez les offres concurrentes : elles restent un argument pour obtenir des frais de dossier offerts ou une assurance déléguée.".to_string());
            BankRecommendation {
                decision: BankDecision::Stay,
                title: format!("Rester chez {}", ref_name),
                details,
            }
        }
    };

    BankComparison {
        envelope_kind: env.map(|e| e.kind),
        envelope_title: env.map(|e| e.title.clone()).unwrap_or_default(),
        principal,
        ptz_amount: env.map(|e| e.ptz_amount).unwrap_or_default(),
        action_logement_amount: env.map(|e| e.action_logement_amount).unwrap_or_default(),
        horizon_years,
        reference_id: Some(reference.id.clone()),
        best_id: best.map(|b| b.id),
        break_even_reference_rate_pct: break_even,
        switch_threshold_eur: switch_threshold,
        market,
        recommendation,
        results,
    }
}

fn market_sentence(m: &MarketRateContext, ref_name: &str) -> String {
    let gap = m.reference_gap_pts;
    let source = if m.source.trim().is_empty() {
        String::new()
    } else {
        format!(" — source : {}", m.source.trim())
    };
    let base = format!(
        "Taux moyen du marché à {} ans : {}{}. Votre taux {} : {}",
        m.market_duration_years,
        pct(m.market_rate_pct),
        source,
        ref_name,
        pct(m.reference_rate_pct)
    );
    if gap > dec!(0.15) {
        format!("{base}, soit {} point au-dessus : une mise en concurrence a de bonnes chances d'être payante.", fmt_pct(gap, 2))
    } else if gap < dec!(-0.15) {
        format!("{base}, déjà sous la moyenne : visez surtout les frais, l'assurance et un éventuel prêt complémentaire.")
    } else {
        format!("{base}, dans la moyenne : une offre concurrente peut encore faire gagner quelques dixièmes de point.")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn offer(id: &str, rate: Decimal) -> BankOffer {
        BankOffer {
            id: id.to_string(),
            bank_name: id.to_uppercase(),
            nominal_rate_pct: rate,
            duration_years: 25,
            insurance_rate_pct: dec!(0.30),
            dossier_fees_eur: dec!(1000),
            guarantee_upfront_eur: dec!(1500),
            guarantee_refund_eur: dec!(500),
            ..BankOffer::default()
        }
    }

    fn book(offers: Vec<BankOffer>) -> BankOffersBook {
        BankOffersBook {
            principal_override_eur: Some(dec!(150000)),
            horizon_years: Some(10),
            offers,
            ..Default::default()
        }
    }

    #[test]
    fn schedule_repays_exactly_the_principal_and_matches_the_closed_form_interest() {
        for (rate, months) in [
            (dec!(3.30), 300_u16),
            (dec!(0), 180),
            (dec!(4.10), 240),
            (dec!(1.00), 120),
        ] {
            let s = amortize(
                dec!(150000),
                rate,
                months,
                dec!(0.30),
                InsuranceBasis::InitialCapital,
            );
            assert_eq!(s.months(), months as usize);
            assert_eq!(
                s.crd_after.last().copied(),
                Some(Decimal::ZERO),
                "capital soldé à {rate} %"
            );
            let repaid: Decimal =
                s.payment.iter().sum::<Decimal>() - s.interest.iter().sum::<Decimal>();
            assert_eq!(repaid, dec!(150000));
            assert!(s.crd_after.iter().all(|c| *c >= Decimal::ZERO));
        }
        // 150 000 € à 3,30 % sur 25 ans : intérêts théoriques (annuité exacte) ≈ 70 528 €, écart d'arrondi < 5 €
        let s = amortize(
            dec!(150000),
            dec!(3.30),
            300,
            Decimal::ZERO,
            InsuranceBasis::InitialCapital,
        );
        let interest: Decimal = s.interest.iter().sum();
        let p = 150000.0_f64;
        let i = 0.033 / 12.0;
        let theory = p * i / (1.0 - (1.0 + i).powi(-300)) * 300.0 - p;
        assert!(
            (interest.to_string().parse::<f64>().unwrap() - theory).abs() < 5.0,
            "{interest} vs {theory}"
        );
    }

    #[test]
    fn insurance_on_remaining_capital_costs_less_than_on_initial_capital() {
        let a = amortize(
            dec!(150000),
            dec!(3.3),
            300,
            dec!(0.30),
            InsuranceBasis::InitialCapital,
        );
        let b = amortize(
            dec!(150000),
            dec!(3.3),
            300,
            dec!(0.30),
            InsuranceBasis::RemainingCapital,
        );
        assert_eq!(a.insurance[0], dec!(37.50));
        assert_eq!(b.insurance[0], dec!(37.50));
        assert_eq!(a.insurance.iter().sum::<Decimal>(), dec!(11250.00));
        assert!(b.insurance.iter().sum::<Decimal>() < dec!(7000));
    }

    #[test]
    fn early_repayment_penalty_follows_the_legal_cap() {
        // 6 mois d'intérêts (3,30 % : 1,65 % du CRD) < 3 % du CRD
        assert_eq!(
            early_repayment_penalty(dec!(100000), dec!(3.30)),
            dec!(1650.00)
        );
        // Au-delà de 6 % de taux, le plafond de 3 % s'applique
        assert_eq!(
            early_repayment_penalty(dec!(100000), dec!(7.00)),
            dec!(3000.00)
        );
        assert_eq!(
            early_repayment_penalty(dec!(100000), Decimal::ZERO),
            Decimal::ZERO
        );
    }

    #[test]
    fn cheaper_competitor_triggers_switch_with_a_break_even_rate_for_negotiation() {
        let mut lbp = offer("lbp", dec!(3.60));
        lbp.is_reference = true;
        let rival = offer("rival", dec!(3.20));
        let cmp = compare_bank_offers(
            &BorrowerProfile::default(),
            &Baremes2026::default(),
            &[],
            &book(vec![lbp.clone(), rival]),
        );
        assert_eq!(cmp.best_id.as_deref(), Some("rival"));
        assert_eq!(cmp.recommendation.decision, BankDecision::Switch);
        assert!(
            cmp.recommendation
                .details
                .iter()
                .any(|d| d.contains("3,20 % au plus")),
            "le taux à obtenir s'affiche avec son symbole : {:?}",
            cmp.recommendation.details
        );
        let be = cmp.break_even_reference_rate_pct.expect("taux d'équilibre");
        assert_eq!(
            be,
            dec!(3.20),
            "à frais identiques, LBP doit simplement s'aligner sur le taux"
        );
        // À ce taux, la référence coûte au plus autant ; un centième au-dessus, plus cher
        let r = |rate| {
            let mut o = lbp.clone();
            o.nominal_rate_pct = rate;
            run_offer(
                &o,
                dec!(150000),
                120,
                &Baremes2026::default(),
                Decimal::ZERO,
            )
            .result
            .cost_at_horizon
        };
        let best_cost = cmp
            .results
            .iter()
            .find(|x| x.id == "rival")
            .unwrap()
            .cost_at_horizon;
        assert!(r(be) <= best_cost && r(be + dec!(0.01)) > best_cost);
    }

    #[test]
    fn small_gain_means_negotiate_and_dearer_rivals_mean_stay() {
        let mut lbp = offer("lbp", dec!(3.30));
        lbp.is_reference = true;
        let mut close = offer("proche", dec!(3.28));
        close.dossier_fees_eur = dec!(1000);
        let cmp = compare_bank_offers(
            &BorrowerProfile::default(),
            &Baremes2026::default(),
            &[],
            &book(vec![lbp.clone(), close]),
        );
        assert_eq!(
            cmp.recommendation.decision,
            BankDecision::Negotiate,
            "{:?}",
            cmp.recommendation
        );

        let dear = offer("chere", dec!(3.50));
        let cmp = compare_bank_offers(
            &BorrowerProfile::default(),
            &Baremes2026::default(),
            &[],
            &book(vec![lbp, dear]),
        );
        assert_eq!(cmp.recommendation.decision, BankDecision::Stay);
        assert_eq!(cmp.best_id.as_deref(), Some("lbp"));
    }

    #[test]
    fn switching_costs_and_zero_rate_complement_are_counted() {
        let mut lbp = offer("lbp", dec!(3.30));
        lbp.is_reference = true;
        // Même taux, mais domiciliation 10 ans à 120 €/an de frais en plus + courtier 1 500 € : plus cher
        let mut costly = offer("domiciliation", dec!(3.30));
        costly.account_fees_annual_eur = dec!(120);
        costly.domiciliation_years = 10;
        costly.broker_fees_eur = dec!(1500);
        let cmp = compare_bank_offers(
            &BorrowerProfile::default(),
            &Baremes2026::default(),
            &[],
            &book(vec![lbp.clone(), costly]),
        );
        let r = cmp
            .results
            .iter()
            .find(|r| r.id == "domiciliation")
            .unwrap();
        assert_eq!(r.account_fees_total, dec!(1200.00));
        assert_eq!(r.gain_vs_reference_at_horizon, dec!(-2700.00));
        assert!(
            r.taeg_pct > cmp.results[0].taeg_pct,
            "frais de compte imposés et courtier entrent dans le TAEG"
        );

        // Prêt complémentaire de 20 000 € à 0 % sur 15 ans : il REMPLACE 20 000 € du prêt principal (besoin égal)
        let mut primo = offer("primo", dec!(3.30));
        primo.extra_loan_amount_eur = dec!(20000);
        primo.extra_loan_months = 180;
        let cmp = compare_bank_offers(
            &BorrowerProfile::default(),
            &Baremes2026::default(),
            &[],
            &book(vec![lbp, primo]),
        );
        let reference = &cmp.results[0];
        let p = cmp.results.iter().find(|r| r.id == "primo").unwrap();
        assert_eq!(reference.main_principal, dec!(150000));
        assert_eq!(
            p.main_principal,
            dec!(130000),
            "besoin de 150 000 € = 130 000 € principal + 20 000 € à 0 %"
        );
        assert!(p.monthly_extra > Decimal::ZERO);
        assert!(
            p.taeg_pct < p.taeg_main_pct,
            "le prêt à 0 % fait baisser le TAEG global"
        );
        assert!(
            p.total_interest < reference.total_interest - dec!(9000),
            "{} vs {}",
            p.total_interest,
            reference.total_interest
        );
        assert!(p.gain_vs_reference_at_horizon > dec!(3000));
        // Un prêt complémentaire supérieur au besoin est borné au besoin
        let mut huge = offer("enorme", dec!(3.30));
        huge.extra_loan_amount_eur = dec!(200000);
        huge.extra_loan_months = 300;
        let r = run_offer(
            &huge,
            dec!(150000),
            120,
            &Baremes2026::default(),
            Decimal::ZERO,
        )
        .result;
        assert_eq!(r.main_principal, Decimal::ZERO);
        assert_eq!(r.total_interest, Decimal::ZERO);
    }

    #[test]
    fn ira_is_zero_when_waived_or_at_the_end_of_the_loan() {
        let mut o = offer("x", dec!(3.30));
        let base = run_offer(
            &o,
            dec!(150000),
            120,
            &Baremes2026::default(),
            Decimal::ZERO,
        )
        .result;
        assert!(base.ira_at_horizon > dec!(1000));
        o.ira_waived_on_sale = true;
        assert_eq!(
            run_offer(
                &o,
                dec!(150000),
                120,
                &Baremes2026::default(),
                Decimal::ZERO
            )
            .result
            .ira_at_horizon,
            Decimal::ZERO
        );
        o.ira_waived_on_sale = false;
        let full = run_offer(
            &o,
            dec!(150000),
            300,
            &Baremes2026::default(),
            Decimal::ZERO,
        )
        .result;
        assert_eq!(full.ira_at_horizon, Decimal::ZERO);
        assert_eq!(full.cost_at_horizon, full.total_cost);
    }

    #[test]
    fn usury_violation_is_reported() {
        let mut lbp = offer("lbp", dec!(3.30));
        lbp.is_reference = true;
        let usurious = offer("usure", dec!(5.60));
        let cmp = compare_bank_offers(
            &BorrowerProfile::default(),
            &Baremes2026::default(),
            &[],
            &book(vec![lbp, usurious]),
        );
        let u = cmp.results.iter().find(|r| r.id == "usure").unwrap();
        assert!(!u.usury_ok);
        assert!(u.issues.iter().any(|i| i.contains("usure")));
    }

    #[test]
    fn capacity_at_same_monthly_grows_when_the_rate_falls() {
        let mut lbp = offer("lbp", dec!(3.60));
        lbp.is_reference = true;
        let cmp = compare_bank_offers(
            &BorrowerProfile::default(),
            &Baremes2026::default(),
            &[],
            &book(vec![lbp, offer("bas", dec!(3.20))]),
        );
        let reference = &cmp.results[0];
        assert!(
            (reference.borrowing_capacity_same_monthly - dec!(150000)).abs() <= dec!(1),
            "{}",
            reference.borrowing_capacity_same_monthly
        );
        // Référence indépendante (formule fermée) : budget du 1er mois / (facteur d'annuité à 3,20 % + assurance 0,30 %/12)
        let budget: f64 = (reference.monthly_main + reference.monthly_insurance)
            .to_string()
            .parse()
            .unwrap();
        let i: f64 = 0.032 / 12.0;
        let per_euro = i / (1.0 - (1.0 + i).powi(-300)) + 0.003 / 12.0;
        let expected = budget / per_euro;
        let got: f64 = cmp.results[1]
            .borrowing_capacity_same_monthly
            .to_string()
            .parse()
            .unwrap();
        assert!((got - expected).abs() < 2.0, "{got} vs {expected}");
        assert!(got > 156_000.0);
    }

    #[test]
    fn offers_without_a_rate_never_drive_the_verdict() {
        let mut lbp = offer("lbp", dec!(3.30));
        lbp.is_reference = true;
        // Taux non saisi : l'offre paraîtrait gratuite ; elle ne doit ni gagner ni servir de comparaison
        let pending = offer("a-completer", Decimal::ZERO);
        let cmp = compare_bank_offers(
            &BorrowerProfile::default(),
            &Baremes2026::default(),
            &[],
            &book(vec![lbp.clone(), pending]),
        );
        assert_eq!(cmp.recommendation.decision, BankDecision::Incomplete);
        assert!(cmp
            .recommendation
            .details
            .iter()
            .any(|d| d.contains("A-COMPLETER")));
        let market = cmp
            .recommendation
            .details
            .iter()
            .find(|d| d.contains("marché"))
            .expect("phrase de marché");
        assert!(
            market.contains("3,72 %")
                && market.contains("3,30 %")
                && !market.contains("()")
                && !market.contains("))"),
            "{market}"
        );
        assert_eq!(cmp.best_id, None);
        assert!(!cmp.results[1].complete);
        // Une offre complète moins chère à côté d'une incomplète : seule la complète compte
        let rival = offer("rival", dec!(3.10));
        let cmp = compare_bank_offers(
            &BorrowerProfile::default(),
            &Baremes2026::default(),
            &[],
            &book(vec![lbp.clone(), offer("vide", Decimal::ZERO), rival]),
        );
        assert_eq!(cmp.best_id.as_deref(), Some("rival"));
        // Plus chère + incomplète : « rester », et la comparaison cite la concurrente complète
        let cmp = compare_bank_offers(
            &BorrowerProfile::default(),
            &Baremes2026::default(),
            &[],
            &book(vec![
                lbp.clone(),
                offer("vide", Decimal::ZERO),
                offer("chere", dec!(3.60)),
            ]),
        );
        assert_eq!(cmp.recommendation.decision, BankDecision::Stay);
        assert!(
            cmp.recommendation.details[0].contains("CHERE"),
            "{:?}",
            cmp.recommendation.details
        );
        // Référence sans taux : rien n'est conclu
        lbp.nominal_rate_pct = Decimal::ZERO;
        let cmp = compare_bank_offers(
            &BorrowerProfile::default(),
            &Baremes2026::default(),
            &[],
            &book(vec![lbp, offer("rival", dec!(3.10))]),
        );
        assert_eq!(cmp.recommendation.decision, BankDecision::Incomplete);
        assert_eq!(cmp.best_id, None);
    }

    #[test]
    fn empty_book_compares_the_prefilled_reference_only() {
        let cmp = compare_bank_offers(
            &BorrowerProfile::default(),
            &Baremes2026::default(),
            &[],
            &BankOffersBook::default(),
        );
        assert_eq!(cmp.results.len(), 1);
        assert!(cmp.results[0].is_reference);
        assert_eq!(cmp.recommendation.decision, BankDecision::Incomplete);
    }

    #[test]
    fn flexibility_counts_and_warnings_follow_the_clauses() {
        let mut lbp = offer("lbp", dec!(3.60));
        lbp.is_reference = true;
        lbp.modulation = ClauseStatus::Yes;
        lbp.transferable = ClauseStatus::Yes;
        lbp.payment_deferral = ClauseStatus::Yes;
        let mut rival = offer("rival", dec!(3.20));
        rival.modulation = ClauseStatus::No;
        rival.transferable = ClauseStatus::Unknown;
        rival.payment_deferral = ClauseStatus::Yes;
        rival.ira_waived_on_sale = true;
        assert_eq!(flexibility_counts(&lbp), (3, 0));
        assert_eq!(flexibility_counts(&rival), (2, 1));
        let cmp = compare_bank_offers(
            &BorrowerProfile::default(),
            &Baremes2026::default(),
            &[],
            &book(vec![lbp, rival]),
        );
        let r = cmp.results.iter().find(|x| x.id == "rival").unwrap();
        assert_eq!((r.flexibility_yes, r.flexibility_unknown), (2, 1));
        let d = &cmp.recommendation.details;
        assert!(
            d.iter()
                .any(|x| x.contains("Souplesse perdue") && x.contains("modulation des échéances")),
            "{d:?}"
        );
        assert!(
            d.iter()
                .any(|x| x.contains("À vérifier") && x.contains("transfert du prêt")),
            "{d:?}"
        );
        // Le report est présent des deux côtés : il n'est pas signalé comme perdu
        assert!(
            !d.iter()
                .any(|x| x.contains("Souplesse perdue") && x.contains("report")),
            "{d:?}"
        );
    }

    #[test]
    fn offers_saved_before_v0_7_load_with_unknown_clauses() {
        let old = r#"{"id":"ce","bank_name":"Caisse d'Épargne","nominal_rate_pct":"3.2","duration_years":20}"#;
        let o: BankOffer = serde_json::from_str(old).expect("offre v0.6");
        assert_eq!(o.modulation, ClauseStatus::Unknown);
        assert_eq!(o.payment_deferral, ClauseStatus::Unknown);
        assert_eq!(o.transferable, ClauseStatus::Unknown);
        assert_eq!(o.guarantee_kind, GuaranteeKind::Unknown);
        let json = serde_json::to_string(&BankOffer {
            guarantee_kind: GuaranteeKind::CreditLogementInitio,
            modulation: ClauseStatus::Yes,
            ..BankOffer::default()
        })
        .unwrap();
        assert!(
            json.contains(r#""guarantee_kind":"credit_logement_initio""#),
            "{json}"
        );
        assert!(json.contains(r#""modulation":"yes""#), "{json}");
    }

    #[test]
    fn prefilled_reference_takes_the_envelope_fees_and_guarantee() {
        let profile = BorrowerProfile::default();
        let baremes = Baremes2026::default();
        let envelopes = crate::compute_all_envelopes(&profile, &baremes);
        let env = pick_envelope(&envelopes, None).expect("enveloppe");
        let principal = envelope_main_principal(env);
        assert!(
            principal > dec!(50000),
            "prêt principal significatif : {principal}"
        );
        let o = default_reference_offer(&profile, &baremes, Some(env));
        assert_eq!(o.dossier_fees_eur, env.dossier_fees);
        assert_eq!(
            o.dossier_fees_eur,
            crate::lbp_dossier_fees(&profile, &baremes, principal),
            "frais de dossier = grille LBP sur le prêt principal"
        );
        assert_eq!(o.guarantee_upfront_eur, env.guarantee_upfront);
        assert_eq!(o.modulation, ClauseStatus::Yes);
        assert_eq!(o.transferable, ClauseStatus::Yes);
        assert_eq!(o.payment_deferral, ClauseStatus::Unknown);
        // Profil par défaut : moins de 36 ans, garantie automatique → Crédit Logement Initio
        assert_eq!(o.guarantee_kind, GuaranteeKind::CreditLogementInitio);
        let mut older = profile.clone();
        older.age_bracket = maxence_immo_domain::AgeBracket::Over36;
        assert_eq!(
            default_reference_offer(&older, &baremes, None).guarantee_kind,
            GuaranteeKind::CreditLogement
        );
    }
}
