pub mod dossier;

use maxence_immo_domain::{
    AgeBracket, Baremes2026, BorrowerProfile, EnvelopeKind, FinancingEnvelope, GuaranteeType,
    Listing, LoanLineSummary, PaymentStep, PropertyFinancingPlan, PropertyType,
    YearlyAmortizationPoint,
};
use rust_decimal::prelude::ToPrimitive;
use rust_decimal::{Decimal, RoundingStrategy};
use rust_decimal_macros::dec;

pub fn round2(v: Decimal) -> Decimal {
    v.round_dp_with_strategy(2, RoundingStrategy::MidpointAwayFromZero)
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
    let taxes = round2(price * tax_rate_pct / dec!(100));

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

#[derive(Debug, Clone)]
pub struct GuaranteeBreakdown {
    pub upfront: Decimal,
    pub estimated_refund: Decimal,
    pub net_cost: Decimal,
    pub label: String,
}

/// Calcule les frais de garantie La Banque Postale (Crédit Logement Initio < 37 ans / Classic / Hypothèque).
pub fn compute_guarantee(
    borrowed_principal: Decimal,
    age_bracket: AgeBracket,
    guarantee_type: GuaranteeType,
    is_neuf: bool,
) -> GuaranteeBreakdown {
    if borrowed_principal <= Decimal::ZERO {
        return GuaranteeBreakdown {
            upfront: Decimal::ZERO,
            estimated_refund: Decimal::ZERO,
            net_cost: Decimal::ZERO,
            label: "Aucune garantie".to_string(),
        };
    }

    let resolved = match guarantee_type {
        GuaranteeType::CreditLogementAuto => match age_bracket {
            AgeBracket::Under36 | AgeBracket::Age36 => GuaranteeType::CreditLogementInitio,
            AgeBracket::Over36 => GuaranteeType::CreditLogementClassic,
        },
        other => other,
    };

    match resolved {
        GuaranteeType::CreditLogementInitio => {
            // Barème Initio (< 37 ans) : 0 € de commission de caution au départ,
            // versement FMG initial (~0,80% + 200 € forfaitaire), commission prélevée à la fin sur la restitution.
            let fmg = round2(dec!(200) + borrowed_principal * dec!(0.0080));
            let deferred_commission = round2(dec!(300) + borrowed_principal * dec!(0.0022));
            let gross_refund = round2(fmg * dec!(0.70));
            let estimated_refund = (gross_refund - deferred_commission).max(Decimal::ZERO);
            GuaranteeBreakdown {
                upfront: fmg,
                estimated_refund: round2(estimated_refund),
                net_cost: round2(fmg - estimated_refund),
                label: "Crédit Logement Initio (< 37 ans, 0 € commission au départ)".to_string(),
            }
        }
        GuaranteeType::CreditLogementClassic | GuaranteeType::CreditLogementAuto => {
            let commission = round2(dec!(600) + borrowed_principal * dec!(0.0012));
            let fmg = round2(dec!(200) + borrowed_principal * dec!(0.0080));
            let upfront = round2(commission + fmg);
            let estimated_refund = round2(fmg * dec!(0.70));
            GuaranteeBreakdown {
                upfront,
                estimated_refund,
                net_cost: round2(upfront - estimated_refund),
                label: "Crédit Logement Classic (caution mutuelle LBP)".to_string(),
            }
        }
        GuaranteeType::HypothequePpd => {
            let rate = if is_neuf { dec!(0.0155) } else { dec!(0.0095) };
            let upfront = round2(dec!(450) + borrowed_principal * rate);
            GuaranteeBreakdown {
                upfront,
                estimated_refund: Decimal::ZERO,
                net_cost: upfront,
                label: if is_neuf {
                    "Hypothèque conventionnelle (VEFA)".to_string()
                } else {
                    "Hypothèque Légale Spéciale (ex-PPD)".to_string()
                },
            }
        }
    }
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

    let coeff = family_coeff(profile.household_size);
    // Revenu retenu = max(RFR N-2, coût opération / 9) selon règle fiscale anti-optimisation PTZ
    let rfr_retained = rfr.max(round2(purchase_price / dec!(9)));
    let rfr_per_unit = rfr_retained / coeff;

    let (tranche, quotite, deferment_y, repay_y) = if rfr_per_unit <= dec!(25000) {
        (1u8, dec!(0.50), 10u16, 15u16)
    } else if rfr_per_unit <= dec!(31000) {
        (2u8, dec!(0.40), 8u16, 12u16)
    } else if rfr_per_unit <= dec!(37000) {
        (3u8, dec!(0.40), 2u16, 13u16)
    } else if rfr_per_unit <= dec!(49000) {
        (4u8, dec!(0.20), 0u16, 10u16)
    } else {
        return PtzResult {
            eligible: false,
            tranche: None,
            max_amount: Decimal::ZERO,
            deferment_months: 0,
            repayment_months: 0,
            reason: Some(format!(
                "RFR retenu ({:.0} €) supérieur au plafond PTZ Zone A ({:.0} €).",
                rfr_retained,
                dec!(49000) * coeff
            )),
        };
    };

    let op_cap = dec!(150000) * coeff;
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

/// Résout le TAEG réglementaire (Code de la consommation) par Newton-Raphson.
/// Equation: C - F0 = sum_{k=1..n} F_k / (1 + taeg)^(k/12)
pub fn compute_taeg_pct(
    total_borrowed: Decimal,
    upfront_fees: Decimal,
    monthly_cashflows: &[Decimal],
) -> Decimal {
    let net_disbursed = (total_borrowed - upfront_fees).to_f64().unwrap_or(0.0);
    if net_disbursed <= 0.0 || monthly_cashflows.is_empty() {
        return Decimal::ZERO;
    }
    let flows: Vec<f64> = monthly_cashflows
        .iter()
        .map(|d| d.to_f64().unwrap_or(0.0))
        .collect();
    let total_paid: f64 = flows.iter().sum();
    if total_paid <= net_disbursed {
        return Decimal::ZERO;
    }

    // Newton-Raphson sur taux mensuel équivalent m = (1 + taeg)^(1/12) - 1
    let mut m: f64 = 0.003;
    for _ in 0..80 {
        let mut f = -net_disbursed;
        let mut df = 0.0;
        let one_plus_m = 1.0 + m;
        let mut pow = one_plus_m;
        for (idx, &cf) in flows.iter().enumerate() {
            let k = (idx + 1) as f64;
            f += cf / pow;
            df -= k * cf / (pow * one_plus_m);
            pow *= one_plus_m;
        }
        if df.abs() < 1e-12 {
            break;
        }
        let step = f / df;
        m -= step;
        if m <= -0.9 {
            m = 0.0001;
        }
        if step.abs() < 1e-10 {
            break;
        }
    }

    let taeg = ((1.0 + m).powf(12.0) - 1.0) * 100.0;
    if !taeg.is_finite() || taeg < 0.0 {
        Decimal::ZERO
    } else {
        round2(Decimal::from_f64_retain(taeg).unwrap_or(Decimal::ZERO))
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
    total_borrowed: Decimal,
    principal_loan_amount: Decimal,
    monthly_cashflows: Vec<Decimal>,
    max_monthly_credit: Decimal,
    total_interest: Decimal,
    total_insurance: Decimal,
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
    insurance_rate_pct: Decimal,
    brs_monthly_fee: Decimal,
    target_total_monthly: Decimal,
) -> (Decimal, SmoothedSchedule) {
    let i_main = annual_rate_pct / dec!(100) / dec!(12);
    let al_months = duration_months.min(240); // Action Logement max 20 ans (240 mois) en standard
    let al_monthly = monthly_payment_constant(action_logement_amount, action_logement_rate_pct, al_months);
    let ptz_monthly = if ptz_effective > Decimal::ZERO && ptz.repayment_months > 0 {
        round2(ptz_effective / Decimal::from(ptz.repayment_months))
    } else {
        Decimal::ZERO
    };

    let total_borrowed = round2(principal_loan + ptz_effective + action_logement_amount);
    let ins_monthly = round2(total_borrowed * (insurance_rate_pct / dec!(100)) / dec!(12));

    let mut crd_main = principal_loan;
    let mut crd_ptz = ptz_effective;
    let mut crd_al = action_logement_amount;
    let i_al = action_logement_rate_pct / dec!(100) / dec!(12);

    let mut total_interest_main = Decimal::ZERO;
    let mut total_interest_al = Decimal::ZERO;
    let mut total_insurance = Decimal::ZERO;

    let mut monthly_cashflows = Vec::with_capacity(duration_months as usize);
    let mut yearly_amortization = Vec::new();
    let mut steps: Vec<PaymentStep> = Vec::new();
    let mut max_monthly_credit = Decimal::ZERO;

    for m in 1..=duration_months {
        // Paiement PTZ sur le mois m
        let p_ptz = if ptz_effective > Decimal::ZERO
            && m > ptz.deferment_months
            && m <= ptz.deferment_months + ptz.repayment_months
            && crd_ptz > Decimal::ZERO
        {
            ptz_monthly.min(crd_ptz)
        } else {
            Decimal::ZERO
        };
        crd_ptz = (crd_ptz - p_ptz).max(Decimal::ZERO);

        // Paiement Action Logement sur le mois m
        let p_al = if action_logement_amount > Decimal::ZERO && m <= al_months && crd_al > Decimal::ZERO {
            let int_al = round2(crd_al * i_al);
            total_interest_al += int_al;
            let pay = al_monthly.min(crd_al + int_al);
            let amort = (pay - int_al).max(Decimal::ZERO);
            crd_al = (crd_al - amort).max(Decimal::ZERO);
            pay
        } else {
            Decimal::ZERO
        };

        // Mensualité allouée au prêt principal LBP (lissée)
        let int_main = round2(crd_main * i_main);
        let desired_main = (target_total_monthly - p_ptz - p_al - ins_monthly).max(Decimal::ZERO);
        let p_main = if crd_main > Decimal::ZERO {
            let capped = desired_main.min(crd_main + int_main);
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

        total_insurance += ins_monthly;
        let month_credit = round2(p_main + p_ptz + p_al + ins_monthly);
        if month_credit > max_monthly_credit {
            max_monthly_credit = month_credit;
        }
        monthly_cashflows.push(month_credit);

        // Agrégation par paliers
        let step_key_same = steps.last().map_or(false, |last| {
            (last.principal_loan_payment - round2(p_main)).abs() < dec!(1)
                && (last.ptz_payment - round2(p_ptz)).abs() < dec!(1)
                && (last.action_logement_payment - round2(p_al)).abs() < dec!(1)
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
                insurance_payment: ins_monthly,
                brs_ground_rent: brs_monthly_fee,
                total_monthly_outflow: round2(month_credit + brs_monthly_fee),
            });
        }

        if m % 12 == 0 || m == duration_months {
            let rem = round2(crd_main.max(Decimal::ZERO) + crd_ptz + crd_al);
            let cum_int = round2(total_interest_main + total_interest_al);
            yearly_amortization.push(YearlyAmortizationPoint {
                year: (m + 11) / 12,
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
                ptz.deferment_months / 12
            ),
            principal: round2(ptz_effective),
            nominal_rate_pct: Decimal::ZERO,
            duration_months: ptz.deferment_months + ptz.repayment_months,
            deferment_months: ptz.deferment_months,
            initial_monthly_payment: if ptz.deferment_months > 0 {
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

    (
        crd_main,
        SmoothedSchedule {
            total_borrowed,
            principal_loan_amount: round2(principal_loan),
            monthly_cashflows,
            max_monthly_credit,
            total_interest: round2(total_interest_main + total_interest_al),
            total_insurance: round2(total_insurance),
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
    insurance_rate_pct: Decimal,
    target_total_monthly: Decimal,
) -> (Decimal, bool) {
    let i_main = annual_rate_pct / dec!(100) / dec!(12);
    let al_months = duration_months.min(240);
    let al_monthly =
        monthly_payment_constant(action_logement_amount, action_logement_rate_pct, al_months);
    let ptz_monthly = if ptz_effective > Decimal::ZERO && ptz.repayment_months > 0 {
        round2(ptz_effective / Decimal::from(ptz.repayment_months))
    } else {
        Decimal::ZERO
    };

    let total_borrowed = round2(principal_loan + ptz_effective + action_logement_amount);
    let ins_monthly = round2(total_borrowed * (insurance_rate_pct / dec!(100)) / dec!(12));

    let mut crd_main = principal_loan;
    let mut crd_ptz = ptz_effective;
    let mut crd_al = action_logement_amount;
    let i_al = action_logement_rate_pct / dec!(100) / dec!(12);
    let mut negative_amortization = false;

    for m in 1..=duration_months {
        let p_ptz = if ptz_effective > Decimal::ZERO
            && m > ptz.deferment_months
            && m <= ptz.deferment_months + ptz.repayment_months
            && crd_ptz > Decimal::ZERO
        {
            ptz_monthly.min(crd_ptz)
        } else {
            Decimal::ZERO
        };
        crd_ptz = (crd_ptz - p_ptz).max(Decimal::ZERO);

        let p_al = if action_logement_amount > Decimal::ZERO && m <= al_months && crd_al > Decimal::ZERO
        {
            let int_al = round2(crd_al * i_al);
            let pay = al_monthly.min(crd_al + int_al);
            let amort = (pay - int_al).max(Decimal::ZERO);
            crd_al = (crd_al - amort).max(Decimal::ZERO);
            pay
        } else {
            Decimal::ZERO
        };

        if crd_main > Decimal::ZERO {
            let int_main = round2(crd_main * i_main);
            let desired_main =
                (target_total_monthly - p_ptz - p_al - ins_monthly).max(Decimal::ZERO);
            if desired_main <= int_main {
                negative_amortization = true;
                break;
            }
            let capped = desired_main.min(crd_main + int_main);
            crd_main -= capped - int_main;
            if crd_main < dec!(0.01) && crd_main > dec!(-0.01) {
                crd_main = Decimal::ZERO;
            }
        }
    }

    (crd_main, negative_amortization)
}

/// Résout par dichotomie le capital maximal du Prêt Principal LBP amortissable dans le plafond mensuel.
fn solve_max_principal_loan(
    annual_rate_pct: Decimal,
    duration_months: u16,
    ptz: &PtzResult,
    ptz_effective: Decimal,
    action_logement_amount: Decimal,
    action_logement_rate_pct: Decimal,
    insurance_rate_pct: Decimal,
    brs_monthly_fee: Decimal,
    max_monthly_credit: Decimal,
) -> SmoothedSchedule {
    if max_monthly_credit <= Decimal::ZERO {
        return simulate_smoothed_schedule(
            Decimal::ZERO,
            annual_rate_pct,
            duration_months,
            ptz,
            Decimal::ZERO,
            Decimal::ZERO,
            action_logement_rate_pct,
            insurance_rate_pct,
            brs_monthly_fee,
            Decimal::ZERO,
        )
        .1;
    }

    let mut lo = Decimal::ZERO;
    let mut hi = dec!(1_500_000);
    for _ in 0..26 {
        let mid = (lo + hi) / dec!(2);
        let (rem_crd, neg_amort) = simulate_smoothed_fast(
            mid,
            annual_rate_pct,
            duration_months,
            ptz,
            ptz_effective,
            action_logement_amount,
            action_logement_rate_pct,
            insurance_rate_pct,
            max_monthly_credit,
        );
        if rem_crd <= Decimal::ZERO && !neg_amort {
            lo = mid;
        } else {
            hi = mid;
        }
    }

    let (_, best) = simulate_smoothed_schedule(
        round2(lo),
        annual_rate_pct,
        duration_months,
        ptz,
        ptz_effective,
        action_logement_amount,
        action_logement_rate_pct,
        insurance_rate_pct,
        brs_monthly_fee,
        max_monthly_credit,
    );
    best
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
    insurance_rate_pct: Decimal,
    brs_monthly_fee: Decimal,
) -> SmoothedSchedule {
    let mut lo = Decimal::ZERO;
    let mut hi = dec!(25000);
    for _ in 0..26 {
        let mid = (lo + hi) / dec!(2);
        let (rem_crd, neg_amort) = simulate_smoothed_fast(
            principal_loan,
            annual_rate_pct,
            duration_months,
            ptz,
            ptz_effective,
            action_logement_amount,
            action_logement_rate_pct,
            insurance_rate_pct,
            mid,
        );
        if rem_crd <= Decimal::ZERO && !neg_amort {
            hi = mid;
        } else {
            lo = mid;
        }
    }
    simulate_smoothed_schedule(
        principal_loan,
        annual_rate_pct,
        duration_months,
        ptz,
        ptz_effective,
        action_logement_amount,
        action_logement_rate_pct,
        insurance_rate_pct,
        brs_monthly_fee,
        round2(hi),
    )
    .1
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
            "Frais de notaire DMTO maintenus à 5,81 % (exonéré hausse 2025-2028)".to_string(),
            false,
        ),
        EnvelopeKind::NeufVefa => (
            "Neuf VEFA + PTZ".to_string(),
            "Frais réduits (~2,5 %) + PTZ 0 % lissé + Prêt Action Logement".to_string(),
            true,
        ),
        EnvelopeKind::NeufTva55 => (
            "Neuf TVA 5,5 % (ANRU / GPE)".to_string(),
            "Secteurs en renouvellement urbain autour du GPE Est (~12 % de remise TTC)".to_string(),
            true,
        ),
        EnvelopeKind::NeufBrs => (
            "Bail Réel Solidaire (BRS)".to_string(),
            "Murs seuls (-25 à -40 %) + TVA 5,5 % + PTZ · redevance foncière intégrée".to_string(),
            true,
        ),
    };

    // Vérification éligibilité RFR pour TVA 5,5 % et BRS
    let mut eligible = true;
    let mut ineligibility_reason = None;
    let rfr_cap_for_kind = match kind {
        EnvelopeKind::NeufBrs => Some(if profile.household_size <= 1 {
            baremes.brs_rfr_cap_1p
        } else {
            baremes.brs_rfr_cap_2p
        }),
        EnvelopeKind::NeufTva55 => Some(if profile.household_size <= 1 {
            baremes.tva55_rfr_cap_1p
        } else {
            baremes.tva55_rfr_cap_2p
        }),
        _ => None,
    };
    if let Some(cap) = rfr_cap_for_kind {
        match profile.rfr_n_minus_2 {
            Some(rfr) if rfr > cap => {
                eligible = false;
                ineligibility_reason = Some(format!(
                    "RFR N-2 ({:.0} €) au-dessus du plafond Zone A 2026 ({:.0} €).",
                    rfr, cap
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

    let duration_years = profile.target_duration_years.clamp(10, 25);
    let duration_months = duration_years * 12;
    let down_payment = (profile.total_savings - profile.safety_cushion).max(Decimal::ZERO);

    // Redevance foncière BRS estimée (ex: ~2,20 €/m² × 42 m² ≈ 95 €/mois) déduite de la capacité mensuelle
    let estimated_brs_fee = if kind == EnvelopeKind::NeufBrs {
        dec!(95)
    } else {
        Decimal::ZERO
    };

    // Capacité mensuelle HCSF 35% assurance incluse (avec prise en compte prudente de la redevance BRS)
    let hcsf_monthly_limit = round2(
        profile.monthly_net_before_tax * baremes.hcsf_max_debt_ratio
            - profile.existing_monthly_debt
            - estimated_brs_fee,
    )
    .max(Decimal::ZERO);

    // Vérification reste à vivre minimal
    let min_rav = baremes.min_reste_a_vivre_1p
        + baremes.min_reste_a_vivre_extra_person
            * Decimal::from(profile.household_size.saturating_sub(1));
    let rav_monthly_limit = round2(
        profile.monthly_net_before_tax
            - profile.existing_monthly_debt
            - estimated_brs_fee
            - min_rav,
    )
    .max(Decimal::ZERO);

    let max_monthly_credit = hcsf_monthly_limit.min(rav_monthly_limit);

    // Résolution couplée du prix d'achat maximal P par dichotomie :
    // P + notaire(P) + garantie(C) + dossier <= C_max(P) + apport
    let mut lo_p = Decimal::ZERO;
    let mut hi_p = dec!(1_500_000);
    let mut best_sched = None;
    let mut best_ptz = None;
    let mut best_ptz_eff = Decimal::ZERO;
    let mut best_al = Decimal::ZERO;

    for _ in 0..24 {
        let mid_p = round2((lo_p + hi_p) / dec!(2));
        let notary = compute_notary_fees(mid_p, is_neuf, profile.is_first_time_buyer, baremes);
        let ptz = compute_ptz_2026(profile, mid_p, kind);
        let al = if is_neuf && profile.private_sector_action_logement {
            baremes.action_logement_max_eur.min(round2(mid_p * dec!(0.30)))
        } else {
            Decimal::ZERO
        };

        // Le PTZ ne peut pas excéder la somme des autres prêts
        let ptz_candidate = if ptz.eligible { ptz.max_amount } else { Decimal::ZERO };
        let sched = solve_max_principal_loan(
            profile.lbp_nominal_rate_pct,
            duration_months,
            &ptz,
            ptz_candidate,
            al,
            baremes.action_logement_rate_pct,
            profile.insurance_rate_pct,
            estimated_brs_fee,
            max_monthly_credit,
        );
        let other_loans = sched.principal_loan_amount + al;
        let ptz_eff = ptz_candidate.min(other_loans);
        let sched_final = if ptz_eff != ptz_candidate {
            solve_max_principal_loan(
                profile.lbp_nominal_rate_pct,
                duration_months,
                &ptz,
                ptz_eff,
                al,
                baremes.action_logement_rate_pct,
                profile.insurance_rate_pct,
                estimated_brs_fee,
                max_monthly_credit,
            )
        } else {
            sched
        };

        let guar = compute_guarantee(
            sched_final.principal_loan_amount,
            profile.age_bracket,
            profile.guarantee_type,
            is_neuf,
        );
        let total_needs = mid_p + notary.total + guar.upfront + profile.lbp_dossier_fees;
        let total_resources = sched_final.total_borrowed + down_payment;

        if total_needs <= total_resources {
            lo_p = mid_p;
            best_sched = Some(sched_final);
            best_ptz = Some(ptz);
            best_ptz_eff = ptz_eff;
            best_al = al;
        } else {
            hi_p = mid_p;
        }
    }

    let max_purchase_price = round2(lo_p);
    let notary = compute_notary_fees(
        max_purchase_price,
        is_neuf,
        profile.is_first_time_buyer,
        baremes,
    );
    let ptz_final = best_ptz.unwrap_or_else(|| compute_ptz_2026(profile, max_purchase_price, kind));
    let sched = best_sched.unwrap_or_else(|| {
        solve_max_principal_loan(
            profile.lbp_nominal_rate_pct,
            duration_months,
            &ptz_final,
            Decimal::ZERO,
            Decimal::ZERO,
            baremes.action_logement_rate_pct,
            profile.insurance_rate_pct,
            estimated_brs_fee,
            max_monthly_credit,
        )
    });

    let guar = compute_guarantee(
        sched.principal_loan_amount,
        profile.age_bracket,
        profile.guarantee_type,
        is_neuf,
    );
    let upfront_credit_fees = guar.upfront + profile.lbp_dossier_fees;
    let taeg_pct = compute_taeg_pct(
        sched.total_borrowed,
        upfront_credit_fees,
        &sched.monthly_cashflows,
    );
    let usury_cap = usury_cap_for_years(duration_years, baremes);

    let debt_ratio_pct = if profile.monthly_net_before_tax > Decimal::ZERO {
        round2(
            (sched.max_monthly_credit + profile.existing_monthly_debt + estimated_brs_fee)
                / profile.monthly_net_before_tax
                * dec!(100),
        )
    } else {
        Decimal::ZERO
    };
    let reste_a_vivre = round2(
        profile.monthly_net_before_tax
            - sched.max_monthly_credit
            - profile.existing_monthly_debt
            - estimated_brs_fee,
    );
    let saut_de_charge = round2(sched.max_monthly_credit + estimated_brs_fee - profile.current_rent);

    // Économie estimée en délégation d'assurance (Loi Lemoine)
    let deleg_diff_pct = (profile.insurance_rate_pct - profile.delegation_insurance_rate_pct)
        .max(Decimal::ZERO);
    let delegation_total_savings = round2(
        sched.total_borrowed
            * (deleg_diff_pct / dec!(100))
            * Decimal::from(duration_years),
    );

    let mut advisor_notes = Vec::new();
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
            "Délégation d'assurance (Loi Lemoine à {:.2} %) : jusqu'à {:.0} € d'économie sur la durée.",
            profile.delegation_insurance_rate_pct, delegation_total_savings
        ));
    }
    if saut_de_charge > dec!(300) {
        advisor_notes.push(format!(
            "Saut de charge de +{:.0} €/mois vs loyer actuel : mettez en avant votre épargne mensuelle régulière sur vos 3 derniers relevés.",
            saut_de_charge
        ));
    }
    if !is_neuf && profile.is_first_time_buyer {
        advisor_notes.push(
            "Primo-accédant : vous échappez à la hausse DMTO 2025-2028 (5,81 % au lieu de 6,32 % en 75/93/94)."
                .to_string(),
        );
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
        guarantee_upfront: guar.upfront,
        guarantee_estimated_refund: guar.estimated_refund,
        guarantee_label: guar.label,
        dossier_fees: profile.lbp_dossier_fees,
        down_payment_used: down_payment,
        total_borrowed: sched.total_borrowed,
        ptz_amount: best_ptz_eff,
        ptz_tranche: if best_ptz_eff > Decimal::ZERO {
            ptz_final.tranche
        } else {
            None
        },
        action_logement_amount: best_al,
        monthly_loan_payment: sched.max_monthly_credit,
        estimated_brs_fee,
        debt_ratio_pct,
        reste_a_vivre,
        saut_de_charge,
        taeg_pct,
        usury_cap_pct: usury_cap,
        usury_ok: taeg_pct <= usury_cap,
        total_credit_cost: round2(
            sched.total_interest + sched.total_insurance + guar.net_cost + profile.lbp_dossier_fees,
        ),
        delegation_total_savings,
        loan_lines: sched.loan_lines,
        steps: sched.steps,
        yearly_amortization: sched.yearly_amortization,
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

/// Calcule le plan de financement La Banque Postale dédié à un bien spécifique.
pub fn compute_property_plan(
    profile: &BorrowerProfile,
    baremes: &Baremes2026,
    listing: &Listing,
) -> PropertyFinancingPlan {
    let kind = match listing.property_type {
        PropertyType::Ancien => EnvelopeKind::AncienPrimo,
        PropertyType::NeufVefa => EnvelopeKind::NeufVefa,
        PropertyType::NeufTva55 => EnvelopeKind::NeufTva55,
        PropertyType::NeufBrs => EnvelopeKind::NeufBrs,
    };
    let is_neuf = kind != EnvelopeKind::AncienPrimo;
    let duration_years = profile.target_duration_years.clamp(10, 25);
    let duration_months = duration_years * 12;

    let notary = compute_notary_fees(listing.price, is_neuf, profile.is_first_time_buyer, baremes);
    let down_payment_available = (profile.total_savings - profile.safety_cushion).max(Decimal::ZERO);

    // Estimation itérative courte pour couplage garantie ↔ capital emprunté
    let mut guar_upfront = dec!(2200);
    let mut principal_loan = Decimal::ZERO;
    let mut ptz_eff = Decimal::ZERO;
    let mut al_amount = Decimal::ZERO;
    let mut guar = compute_guarantee(dec!(200000), profile.age_bracket, profile.guarantee_type, is_neuf);

    let ptz = compute_ptz_2026(profile, listing.price, kind);
    let al_raw = if is_neuf && profile.private_sector_action_logement {
        baremes.action_logement_max_eur.min(round2(listing.price * dec!(0.30)))
    } else {
        Decimal::ZERO
    };

    for _ in 0..5 {
        let project_cost = listing.price + notary.total + guar_upfront + profile.lbp_dossier_fees;
        let total_borrowed = (project_cost - down_payment_available).max(Decimal::ZERO);
        let ptz_target = if ptz.eligible {
            ptz.max_amount.min(round2(total_borrowed / dec!(2)))
        } else {
            Decimal::ZERO
        };
        al_amount = al_raw.min((total_borrowed - ptz_target).max(Decimal::ZERO));
        principal_loan = (total_borrowed - ptz_target - al_amount).max(Decimal::ZERO);
        ptz_eff = ptz_target.min(principal_loan + al_amount);
        principal_loan = (total_borrowed - ptz_eff - al_amount).max(Decimal::ZERO);
        guar = compute_guarantee(principal_loan, profile.age_bracket, profile.guarantee_type, is_neuf);
        guar_upfront = guar.upfront;
    }

    let total_project_cost =
        round2(listing.price + notary.total + guar.upfront + profile.lbp_dossier_fees);
    let down_payment_used = down_payment_available.min(total_project_cost);
    let monthly_brs_fee = if kind == EnvelopeKind::NeufBrs {
        listing.monthly_brs_fee.unwrap_or(dec!(95))
    } else {
        Decimal::ZERO
    };

    let sched = solve_monthly_for_principal(
        principal_loan,
        profile.lbp_nominal_rate_pct,
        duration_months,
        &ptz,
        ptz_eff,
        al_amount,
        baremes.action_logement_rate_pct,
        profile.insurance_rate_pct,
        monthly_brs_fee,
    );

    let monthly_copro = listing.monthly_copro_charges.unwrap_or(Decimal::ZERO);
    let monthly_tax = listing
        .annual_property_tax
        .map(|t| round2(t / dec!(12)))
        .unwrap_or(Decimal::ZERO);
    let total_monthly_housing =
        round2(sched.max_monthly_credit + monthly_copro + monthly_tax + monthly_brs_fee);

    let debt_ratio_pct = if profile.monthly_net_before_tax > Decimal::ZERO {
        round2(
            (sched.max_monthly_credit + profile.existing_monthly_debt + monthly_brs_fee)
                / profile.monthly_net_before_tax
                * dec!(100),
        )
    } else {
        dec!(100)
    };
    let reste_a_vivre = round2(
        profile.monthly_net_before_tax
            - sched.max_monthly_credit
            - profile.existing_monthly_debt
            - monthly_brs_fee,
    );
    let saut_de_charge = round2(sched.max_monthly_credit + monthly_brs_fee - profile.current_rent);

    let taeg_pct = compute_taeg_pct(
        sched.total_borrowed,
        guar.upfront + profile.lbp_dossier_fees,
        &sched.monthly_cashflows,
    );
    let usury_cap = usury_cap_for_years(duration_years, baremes);
    let usury_ok = taeg_pct <= usury_cap;

    let min_rav = baremes.min_reste_a_vivre_1p
        + baremes.min_reste_a_vivre_extra_person
            * Decimal::from(profile.household_size.saturating_sub(1));

    let mut warnings = Vec::new();
    let hcsf_pct = baremes.hcsf_max_debt_ratio * dec!(100);
    if debt_ratio_pct > hcsf_pct {
        warnings.push(format!(
            "Taux d'endettement ({:.1} %) supérieur au plafond HCSF ({:.0} %).",
            debt_ratio_pct, hcsf_pct
        ));
    }
    if reste_a_vivre < min_rav {
        warnings.push(format!(
            "Reste à vivre ({:.0} €) inférieur au repère bancaire Île-de-France ({:.0} €).",
            reste_a_vivre, min_rav
        ));
    }
    if !usury_ok {
        warnings.push(format!(
            "TAEG estimé ({:.2} %) supérieur au taux d'usure ({:.2} %) : passez en délégation d'assurance.",
            taeg_pct, usury_cap
        ));
    }
    if down_payment_available < notary.total {
        warnings.push(
            "Apport net inférieur aux frais de notaire : la banque exige généralement de couvrir au moins les frais de notaire + garantie."
                .to_string(),
        );
    }

    let financeable = debt_ratio_pct <= hcsf_pct && reste_a_vivre >= min_rav && usury_ok;

    let deleg_diff_pct = (profile.insurance_rate_pct - profile.delegation_insurance_rate_pct)
        .max(Decimal::ZERO);
    let delegation_monthly_savings =
        round2(sched.total_borrowed * (deleg_diff_pct / dec!(100)) / dec!(12));
    let delegation_total_savings = round2(delegation_monthly_savings * Decimal::from(duration_months));

    PropertyFinancingPlan {
        listing_id: listing.id.clone(),
        purchase_price: listing.price,
        envelope_kind: kind,
        financeable,
        notary_fees: notary.total,
        guarantee_upfront: guar.upfront,
        guarantee_label: guar.label,
        dossier_fees: profile.lbp_dossier_fees,
        total_project_cost,
        down_payment_used,
        total_borrowed: sched.total_borrowed,
        ptz_amount: ptz_eff,
        action_logement_amount: al_amount,
        monthly_credit_with_insurance: sched.max_monthly_credit,
        monthly_copro_charges: monthly_copro,
        monthly_property_tax: monthly_tax,
        monthly_brs_fee,
        total_monthly_housing_cost: total_monthly_housing,
        debt_ratio_pct,
        reste_a_vivre,
        saut_de_charge,
        taeg_pct,
        usury_ok,
        delegation_monthly_savings,
        delegation_total_savings,
        loan_lines: sched.loan_lines,
        warnings,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notary_emoluments_match_official_2026_table() {
        let baremes = Baremes2026::default();
        // Vérification exacte contre barème officiel Légifrance 2026 : 300 000 € -> 2 794,25 € HT / 3 353,10 € TTC
        let res = compute_notary_fees(dec!(300000), false, true, &baremes);
        assert_eq!(res.emoluments_ttc, dec!(3353.10));
        // DMTO primo = 5,81 % × 300 000 = 17 430 €
        assert_eq!(res.taxes, dec!(17430.00));
        assert_eq!(res.csi, dec!(300.00));
        // Non-primo subit la hausse à 6,32 %
        let res_non_primo = compute_notary_fees(dec!(300000), false, false, &baremes);
        assert_eq!(res_non_primo.taxes, dec!(18960.00));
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

    #[test]
    fn envelopes_respect_hcsf_and_usury() {
        let profile = BorrowerProfile::default();
        let baremes = Baremes2026::default();
        let envs = compute_all_envelopes(&profile, &baremes);
        assert_eq!(envs.len(), 4);
        for env in &envs {
            assert!(env.debt_ratio_pct <= dec!(35.05), "HCSF dépassé sur {:?}: {}", env.kind, env.debt_ratio_pct);
            assert!(env.max_purchase_price > dec!(100000), "Prix max trop bas sur {:?}", env.kind);
            assert!(env.usury_ok, "TAEG dépasse usure sur {:?}", env.kind);
            if let Some(last) = env.yearly_amortization.last() {
                assert!(last.remaining_principal <= dec!(1.0), "CRD final non nul: {}", last.remaining_principal);
            }
        }
        // Le neuf VEFA avec PTZ + frais réduits doit offrir un budget d'achat supérieur à l'ancien
        assert!(envs[1].max_purchase_price > envs[0].max_purchase_price);
    }
}
