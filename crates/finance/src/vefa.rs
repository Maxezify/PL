//! Simulateur d'achat sur plan (VEFA) : appels de fonds, intérêts intercalaires, assurance emprunteur et
//! loyer, mois par mois, de la réservation à la remise des clés puis aux premières mensualités.
//!
//! Repères réglementaires (vérifiés le 03/12/2026 sur service-public.fr et anil.org) :
//!  - Appels de fonds plafonnés (art. R261-14 du Code de la construction et de l'habitation) : 35 % du prix à
//!    l'achèvement des fondations, 70 % à la mise hors d'eau, 95 % à l'achèvement de l'immeuble ; le solde de
//!    5 % est payé à la livraison et peut être consigné si l'acheteur émet des réserves de conformité
//!    (service-public.fr F39743 et F2956 ; ANIL « Acheter sur plan »).
//!  - Dépôt de garantie du contrat de réservation (art. R261-28 et R261-29) : 5 % au plus si l'acte est signé
//!    dans l'année, 2 % entre 1 et 2 ans, aucun au-delà ; versé sur un compte spécial au nom de l'acheteur
//!    (service-public.fr F2963).
//!  - Intérêts intercalaires : dus dès le premier déblocage des fonds ; ils prennent fin quand le remboursement
//!    du prêt commence (service-public.fr F2956 ; ANIL « Contrat de crédit immobilier »).
//!  - Pénalités de retard de livraison : uniquement si le contrat comporte une clause pénale (F2956).
//!  - Préavis du locataire : 1 mois en zone tendue (F1168).
//!  - Taxe foncière : exonération de 2 ans à partir du 1er janvier qui suit l'achèvement, que la commune peut
//!    réduire par délibération (F59).
//!
//! Le calcul est mensuel : un déblocage est compté dès le début de son mois et porte intérêt tout le mois.
//! La banque, elle, calcule au jour près : les montants sont donc légèrement prudents.

use crate::{
    compute_envelope, compute_property_plan, fmt_amount, fmt_pct, monthly_payment_constant, round2,
};
use chrono::Utc;
use maxence_immo_domain::{
    vefa_month_index, vefa_month_label, AddressConfidence, Baremes2026, BorrowerProfile,
    EnvelopeKind, GeoResolution, Listing, ListingScore, ListingStatus, PropertyFinancingPlan,
    PropertyType, VefaCall, VefaDeferral, VefaDisbursementOrder, VefaInsuranceBase, VefaMonthRow,
    VefaSettings, VefaSimulation, VefaStageAtSigning,
};
use rust_decimal::Decimal;
use rust_decimal_macros::dec;

/// Index des prêts dans les tableaux internes.
const MAIN: usize = 0;
const PTZ: usize = 1;
const AL: usize = 2;

/// Données de financement figées pour toutes les variantes simulées (même prix, mêmes prêts).
#[derive(Debug, Clone)]
struct Inputs {
    price: Decimal,
    fees: Decimal,
    /// Honoraires de courtier compris dans `fees` (nuls hors mode courtier) : nommés dans l'évènement de l'acte.
    broker_fees: Decimal,
    apport: Decimal,
    loans: [Decimal; 3],
    rates: [Decimal; 3],
    months: [u16; 3],
    insurance_rate: Decimal,
    rent: Decimal,
    owner_charges: Decimal,
    monthly_credit: Decimal,
    deposit: Decimal,
}

impl Inputs {
    fn total_loans(&self) -> Decimal {
        self.loans.iter().copied().sum()
    }
}

/// Une échéance de l'échéancier, en mois absolu.
#[derive(Debug, Clone)]
struct Call {
    label: String,
    month: i32,
    cum: Decimal,
}

/// Paramètres qui changent d'une variante à l'autre.
#[derive(Debug, Clone, Copy)]
struct Scenario {
    delay: i32,
    order: VefaDisbursementOrder,
    deferral: VefaDeferral,
}

#[derive(Debug, Clone, Copy)]
struct Timeline {
    reservation: i32,
    acte: i32,
    delivery: i32,
}

#[derive(Debug, Default)]
struct Run {
    rows: Vec<VefaMonthRow>,
    calls: Vec<Call>,
    delivery: i32,
    first_disbursement: Option<i32>,
    interest_paid: Decimal,
    interest_capitalized: [Decimal; 3],
    insurance: Decimal,
    rent_wait: Decimal,
    extra_monthly: Decimal,
    peak_interest_insurance: Decimal,
    /// Mois le plus lourd entre l'acte et la livraison.
    peak_construction: Decimal,
    /// Mois le plus lourd pendant le préavis (loyer + mensualité + charges).
    peak_overlap: Decimal,
    /// Mois le plus lourd de l'acte à la fin de la simulation, et ce mois (le premier à l'atteindre).
    peak_all: Decimal,
    peak_all_month: Option<i32>,
    shortfall: Decimal,
    undisbursed: Decimal,
}

impl Run {
    fn capitalized(&self) -> Decimal {
        self.interest_capitalized.iter().copied().sum()
    }
    /// Intérêts (payés ou capitalisés) et assurance de la phase de préfinancement.
    fn financing_cost(&self) -> Decimal {
        self.interest_paid + self.capitalized() + self.insurance
    }
    /// Coût de l'attente du neuf : loyers de l'acte à la livraison + intérêts et assurance du chantier.
    fn waiting_cost(&self) -> Decimal {
        self.rent_wait + self.financing_cost()
    }
}

/// Pourcentage lisible : « 35 » ou « 37,5 ».
fn pct_label(v: Decimal) -> String {
    let n = v.normalize();
    let dp = n.scale().min(2);
    fmt_pct(n, dp)
}

/// Mois lisible dans les messages (« juin 2029 ») ; `vefa_month_label` garde le format AAAA-MM des données.
fn month_fr(index: i32) -> String {
    const NAMES: [&str; 12] = [
        "janvier",
        "février",
        "mars",
        "avril",
        "mai",
        "juin",
        "juillet",
        "août",
        "septembre",
        "octobre",
        "novembre",
        "décembre",
    ];
    format!(
        "{} {}",
        NAMES[index.rem_euclid(12) as usize],
        index.div_euclid(12)
    )
}

fn eur(v: Decimal) -> String {
    format!("{}\u{a0}€", fmt_amount(v))
}

/// Durée lisible : « 25 ans », « 27 ans et 4 mois », « 1 an », « 8 mois ».
fn years_months_fr(months: u32) -> String {
    let (years, rest) = (months / 12, months % 12);
    let y = format!("{years} an{}", if years > 1 { "s" } else { "" });
    match (years, rest) {
        (0, m) => format!("{m} mois"),
        (_, 0) => y,
        (_, m) => format!("{y} et {m} mois"),
    }
}

/// Plafond légal du dépôt de garantie selon le nombre de mois entre la réservation et l'acte.
pub fn deposit_cap_pct(months_between: i32) -> Decimal {
    if months_between < 12 {
        dec!(5)
    } else if months_between < 24 {
        dec!(2)
    } else {
        Decimal::ZERO
    }
}

/// Échéancier type, aux paliers légaux, réparti sur la durée du chantier : à remplacer par celui du contrat.
fn default_schedule(
    stage: VefaStageAtSigning,
    deposit_pct: Decimal,
    acte: i32,
    delivery: i32,
) -> Vec<Call> {
    let t = (delivery - acte).max(1);
    let at = |share_pct: i32| acte + (t * share_pct + 50) / 100;
    let call = |label: &str, month: i32, cum: Decimal| Call {
        label: label.to_string(),
        month,
        cum,
    };
    let mut v = Vec::new();
    match stage {
        VefaStageAtSigning::NotStarted => {
            if deposit_pct > Decimal::ZERO {
                v.push(call(
                    "Signature de l'acte (dépôt de garantie imputé sur le prix)",
                    acte,
                    deposit_pct,
                ));
            }
            v.push(call(
                "Achèvement des fondations",
                at(20).max(acte + 1),
                dec!(35),
            ));
            v.push(call("Mise hors d'eau (toiture posée)", at(50), dec!(70)));
            v.push(call("Mise hors d'air (fenêtres posées)", at(70), dec!(80)));
        }
        VefaStageAtSigning::Foundations => {
            v.push(call(
                "Signature de l'acte (fondations achevées)",
                acte,
                dec!(35),
            ));
            v.push(call("Mise hors d'eau (toiture posée)", at(40), dec!(70)));
            v.push(call("Mise hors d'air (fenêtres posées)", at(65), dec!(80)));
        }
        VefaStageAtSigning::HorsDEau => {
            v.push(call(
                "Signature de l'acte (immeuble hors d'eau)",
                acte,
                dec!(70),
            ));
            v.push(call("Mise hors d'air (fenêtres posées)", at(40), dec!(80)));
        }
    }
    v.push(call("Achèvement de l'immeuble", delivery - 1, dec!(95)));
    v.push(call("Livraison et remise des clés", delivery, dec!(100)));
    let mut prev = acte;
    for c in v.iter_mut() {
        c.month = c.month.clamp(prev, delivery);
        prev = c.month;
    }
    v
}

/// Échéancier simulé (retard appliqué aux deux dernières échéances : achèvement et livraison) et mois de livraison.
fn build_calls(settings: &VefaSettings, tl: Timeline, delay: i32) -> (Vec<Call>, i32) {
    let mut calls: Vec<Call> = if settings.custom_schedule {
        settings
            .calls
            .iter()
            .filter_map(|c| {
                vefa_month_index(&c.month).map(|m| Call {
                    label: if c.label.trim().is_empty() {
                        "Appel de fonds".to_string()
                    } else {
                        c.label.trim().to_string()
                    },
                    month: m,
                    cum: c.cumulative_pct,
                })
            })
            .collect()
    } else {
        default_schedule(
            settings.stage_at_signing,
            settings.deposit_pct,
            tl.acte,
            tl.delivery,
        )
    };
    if delay > 0 {
        for c in calls.iter_mut().filter(|c| c.cum >= dec!(95)) {
            c.month += delay;
        }
    }
    let delivery = calls.last().map(|c| c.month).unwrap_or(tl.delivery + delay);
    (calls, delivery)
}

/// Répartit `x` entre les prêts au prorata de ce qu'il leur reste à débloquer. Renvoie le montant pris.
fn take_prorata(x: Decimal, rem: &mut [Decimal; 3], out: &mut [Decimal; 3]) -> Decimal {
    let total: Decimal = rem.iter().copied().sum();
    if x <= Decimal::ZERO || total <= Decimal::ZERO {
        return Decimal::ZERO;
    }
    let x = x.min(total);
    let mut shares = [Decimal::ZERO; 3];
    if x == total {
        shares = *rem;
    } else {
        for i in 0..3 {
            shares[i] = round2(x * rem[i] / total).min(rem[i]);
        }
        let mut diff = x - shares.iter().copied().sum::<Decimal>();
        // Résidu d'arrondi (quelques centimes) sur le prêt qui a le plus de marge.
        while diff != Decimal::ZERO {
            let j = if diff > Decimal::ZERO {
                (0..3).max_by_key(|&i| rem[i] - shares[i]).unwrap_or(MAIN)
            } else {
                (0..3).max_by_key(|&i| shares[i]).unwrap_or(MAIN)
            };
            let room = if diff > Decimal::ZERO {
                rem[j] - shares[j]
            } else {
                shares[j]
            };
            if room <= Decimal::ZERO {
                break;
            }
            let step = if diff > Decimal::ZERO {
                diff.min(room)
            } else {
                diff.max(-room)
            };
            shares[j] += step;
            diff -= step;
        }
    }
    for i in 0..3 {
        rem[i] -= shares[i];
        out[i] += shares[i];
    }
    shares.iter().copied().sum()
}

/// Débloque `x` prêt par prêt, dans l'ordre donné. Renvoie le montant pris.
fn take_sequence(
    x: Decimal,
    rem: &mut [Decimal; 3],
    out: &mut [Decimal; 3],
    seq: [usize; 3],
) -> Decimal {
    let mut left = x.max(Decimal::ZERO);
    for i in seq {
        let t = left.min(rem[i]);
        rem[i] -= t;
        out[i] += t;
        left -= t;
    }
    x.max(Decimal::ZERO) - left
}

fn run(inputs: &Inputs, settings: &VefaSettings, tl: Timeline, sc: Scenario) -> Run {
    let (calls, delivery) = build_calls(settings, tl, sc.delay);
    let overlap = settings.rent_overlap_months as i32;
    let end = delivery + overlap + 2;
    let total_loans = inputs.total_loans();

    let mut out = Run {
        delivery,
        ..Default::default()
    };
    let mut rem = inputs.loans;
    let mut disbursed = [Decimal::ZERO; 3];
    let mut capitalized = [Decimal::ZERO; 3];
    let mut apport_left = (inputs.apport - inputs.deposit).max(Decimal::ZERO);
    let mut deposit_credit = inputs.deposit;
    let mut prev_cum_amount = Decimal::ZERO;

    for m in tl.reservation..=end {
        let mut row = VefaMonthRow {
            month: vefa_month_label(m),
            phase: if m < tl.acte {
                "reservation"
            } else if m < delivery {
                "chantier"
            } else if m == delivery {
                "livraison"
            } else {
                "remboursement"
            }
            .to_string(),
            ..Default::default()
        };
        let mut disb = [Decimal::ZERO; 3];

        if m == tl.reservation {
            if inputs.deposit > Decimal::ZERO {
                row.from_savings += inputs.deposit;
                row.events.push(format!(
                    "Contrat de réservation : dépôt de garantie de {} ({} % du prix), versé sur un compte spécial à votre nom, jamais au promoteur. Rétractation possible pendant 10 jours.",
                    eur(inputs.deposit),
                    pct_label(settings.deposit_pct)
                ));
            } else {
                row.events.push(
                    "Contrat de réservation : aucun dépôt de garantie. Rétractation possible pendant 10 jours."
                        .to_string(),
                );
            }
        }

        if m == tl.acte {
            let what = if inputs.broker_fees > Decimal::ZERO {
                "frais de notaire, de garantie, de dossier et honoraires du courtier"
            } else {
                "frais de notaire, de garantie et de dossier"
            };
            let from_apport = inputs.fees.min(apport_left);
            apport_left -= from_apport;
            row.from_savings += from_apport;
            let rest = inputs.fees - from_apport;
            let financed = take_prorata(rest, &mut rem, &mut disb);
            if rest - financed > Decimal::ZERO {
                out.shortfall += rest - financed;
                row.from_savings += rest - financed;
            }
            row.events.push(if rest > Decimal::ZERO {
                format!(
                    "Signature de l'acte chez le notaire : {what} ({}), dont {} payés par l'apport et {} par les prêts.",
                    eur(inputs.fees),
                    eur(from_apport),
                    eur(financed)
                )
            } else {
                format!(
                    "Signature de l'acte chez le notaire : {what} ({}) payés par l'apport.",
                    eur(inputs.fees)
                )
            });
        }

        for call in calls.iter().filter(|c| c.month == m) {
            let cum_amount = round2(inputs.price * call.cum / dec!(100));
            let due = (cum_amount - prev_cum_amount).max(Decimal::ZERO);
            prev_cum_amount = prev_cum_amount.max(cum_amount);
            row.called += due;
            let credit = due.min(deposit_credit);
            deposit_credit -= credit;
            let net = due - credit;

            let (from_apport, from_loans) = match sc.order {
                VefaDisbursementOrder::ApportThenProrata => {
                    let a = net.min(apport_left);
                    (a, take_prorata(net - a, &mut rem, &mut disb))
                }
                VefaDisbursementOrder::ApportThenAidedLoans => {
                    let a = net.min(apport_left);
                    (
                        a,
                        take_sequence(net - a, &mut rem, &mut disb, [PTZ, AL, MAIN]),
                    )
                }
                VefaDisbursementOrder::LoansFirst => {
                    let l = take_prorata(net, &mut rem, &mut disb);
                    ((net - l).min(apport_left), l)
                }
            };
            apport_left -= from_apport;
            row.from_savings += from_apport;
            let missing = net - from_apport - from_loans;
            if missing > Decimal::ZERO {
                out.shortfall += missing;
                row.from_savings += missing;
            }

            let mut text = format!(
                "{} : appel de fonds de {} (cumul {} % du prix)",
                call.label,
                eur(due),
                pct_label(call.cum)
            );
            if credit > Decimal::ZERO {
                text.push_str(&format!(
                    ", dont {} couverts par le dépôt de garantie",
                    eur(credit)
                ));
            }
            if net > Decimal::ZERO {
                let mut parts = Vec::new();
                if from_apport > Decimal::ZERO {
                    parts.push(format!("{} par l'apport", eur(from_apport)));
                }
                if from_loans > Decimal::ZERO {
                    parts.push(format!("{} par les prêts", eur(from_loans)));
                }
                if missing > Decimal::ZERO {
                    parts.push(format!("{} à trouver sur l'épargne", eur(missing)));
                }
                text.push_str(&format!(" ; payé : {}", parts.join(", ")));
            }
            text.push('.');
            if call.cum >= dec!(100) {
                text.push_str(" Ce solde de 5 % peut être consigné si vous émettez des réserves de conformité à la livraison.");
            }
            row.events.push(text);
        }

        for i in 0..3 {
            disbursed[i] += disb[i];
        }
        row.disbursed_main = disb[MAIN];
        row.disbursed_ptz = disb[PTZ];
        row.disbursed_al = disb[AL];
        if out.first_disbursement.is_none() && disb.iter().any(|d| *d > Decimal::ZERO) {
            out.first_disbursement = Some(m);
            row.events.push(
                "Premier déblocage des prêts : les intérêts intercalaires et l'assurance emprunteur commencent."
                    .to_string(),
            );
        }

        // Phase de préfinancement : du premier déblocage jusqu'à la livraison incluse.
        if out.first_disbursement.is_some() && m <= delivery {
            for i in [MAIN, AL] {
                let base = disbursed[i] + capitalized[i];
                let interest = round2(base * inputs.rates[i] / dec!(1200));
                match sc.deferral {
                    VefaDeferral::Partial => row.interest_paid += interest,
                    VefaDeferral::Total => {
                        capitalized[i] += interest;
                        row.interest_capitalized += interest;
                    }
                }
            }
            let ins_base = match settings.insurance_base {
                VefaInsuranceBase::TotalBorrowed => total_loans,
                VefaInsuranceBase::Disbursed => disbursed.iter().copied().sum(),
            };
            row.insurance = round2(ins_base * inputs.insurance_rate / dec!(1200));
        }

        if m <= delivery + overlap {
            row.rent = inputs.rent;
        }
        if m >= tl.acte && m < delivery {
            out.rent_wait += inputs.rent;
        }
        if m > delivery {
            if m == delivery + 1 {
                out.extra_monthly = monthly_payment_constant(
                    capitalized[MAIN],
                    inputs.rates[MAIN],
                    inputs.months[MAIN],
                ) + monthly_payment_constant(
                    capitalized[AL],
                    inputs.rates[AL],
                    inputs.months[AL],
                );
                row.events.push(if out.extra_monthly > Decimal::ZERO {
                    format!(
                        "Fin du préfinancement : première mensualité de remboursement ({} dont {} dus aux intérêts capitalisés).",
                        eur(inputs.monthly_credit + out.extra_monthly),
                        eur(out.extra_monthly)
                    )
                } else {
                    format!(
                        "Fin du préfinancement : première mensualité de remboursement ({}, assurance comprise).",
                        eur(inputs.monthly_credit)
                    )
                });
            }
            row.loan_payment = inputs.monthly_credit + out.extra_monthly;
        }
        if m >= delivery {
            row.owner_charges = inputs.owner_charges;
        }
        if m == delivery {
            row.events.push(
                "Visite de livraison avec le promoteur : notez chaque défaut sur le procès-verbal avant de prendre les clés. Les charges de propriétaire commencent."
                    .to_string(),
            );
        }
        if overlap > 0 && m == delivery + overlap {
            row.events
                .push("Dernier mois de loyer (préavis du bail).".to_string());
        }

        row.outstanding = disbursed.iter().copied().sum::<Decimal>()
            + capitalized.iter().copied().sum::<Decimal>();
        row.monthly_outflow =
            row.rent + row.interest_paid + row.insurance + row.loan_payment + row.owner_charges;

        out.interest_paid += row.interest_paid;
        out.insurance += row.insurance;
        if m <= delivery {
            out.peak_interest_insurance = out
                .peak_interest_insurance
                .max(row.interest_paid + row.insurance);
        }
        if m >= tl.acte && m <= delivery {
            out.peak_construction = out.peak_construction.max(row.monthly_outflow);
        } else if m > delivery && m <= delivery + overlap {
            out.peak_overlap = out.peak_overlap.max(row.monthly_outflow);
        }
        if m >= tl.acte && (out.peak_all_month.is_none() || row.monthly_outflow > out.peak_all) {
            out.peak_all = row.monthly_outflow;
            out.peak_all_month = Some(m);
        }
        out.rows.push(row);
    }
    out.interest_capitalized = capitalized;
    out.undisbursed = rem.iter().copied().sum();
    out.calls = calls;
    out
}

/// Annonce fictive au prix simulé : permet de réutiliser le montage exact de l'onglet Finances.
fn synthetic_listing(price: Decimal, surface_m2: f64, property_type: PropertyType) -> Listing {
    let now = Utc::now();
    Listing {
        lots: Vec::new(),
        program_name: None,
        id: "simulation-vefa".to_string(),
        fingerprint: "simulation-vefa".to_string(),
        title: "Simulation VEFA".to_string(),
        url: None,
        source_portal: "Simulation".to_string(),
        property_type,
        price,
        surface_m2,
        rooms: Some(2),
        bedrooms: Some(1),
        is_valid_one_bedroom: true,
        one_bedroom_note: String::new(),
        commune: "Petite couronne".to_string(),
        postal_code: "94000".to_string(),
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

/// Prix simulé par défaut : le prix maximal de l'enveloppe « neuf » du profil, arrondi au millier inférieur.
pub fn default_vefa_price(
    profile: &BorrowerProfile,
    baremes: &Baremes2026,
    reduced_vat: bool,
) -> Decimal {
    let kind = if reduced_vat {
        EnvelopeKind::NeufTva55
    } else {
        EnvelopeKind::NeufVefa
    };
    let max = compute_envelope(profile, baremes, kind).max_purchase_price;
    ((max / dec!(1000)).floor() * dec!(1000)).max(Decimal::ZERO)
}

fn inputs_from_plan(
    profile: &BorrowerProfile,
    baremes: &Baremes2026,
    settings: &VefaSettings,
    plan: &PropertyFinancingPlan,
    price: Decimal,
) -> Inputs {
    let main_line = plan
        .loan_lines
        .iter()
        .find(|l| l.label.starts_with("Prêt Habitat"));
    let al_line = plan
        .loan_lines
        .iter()
        .find(|l| l.label.contains("Action Logement"));
    let ptz_line = plan.loan_lines.iter().find(|l| l.label.starts_with("PTZ"));
    let ptz = plan.ptz_amount.max(Decimal::ZERO);
    let al = plan.action_logement_amount.max(Decimal::ZERO);
    let main = (plan.total_borrowed - ptz - al).max(Decimal::ZERO);
    // Frais réglés à l'acte : notaire, garantie, dossier et, en mode courtier, ses honoraires (payables au
    // versement des fonds, art. L519-6 CMF).
    let fees =
        round2(plan.notary_fees + plan.guarantee_upfront + plan.dossier_fees + plan.broker_fees);
    let apport = (price + fees - plan.total_borrowed).max(Decimal::ZERO);
    Inputs {
        price,
        fees,
        broker_fees: plan.broker_fees.max(Decimal::ZERO),
        apport,
        loans: [main, ptz, al],
        rates: [
            main_line
                .map(|l| l.nominal_rate_pct)
                .unwrap_or(profile.lbp_nominal_rate_pct),
            Decimal::ZERO,
            al_line
                .map(|l| l.nominal_rate_pct)
                .unwrap_or(baremes.action_logement_rate_pct),
        ],
        months: [
            main_line
                .map(|l| l.duration_months)
                .unwrap_or(profile.target_duration_years * 12),
            ptz_line.map(|l| l.duration_months).unwrap_or(0),
            al_line.map(|l| l.duration_months).unwrap_or(0),
        ],
        insurance_rate: profile.insurance_rate_pct.max(Decimal::ZERO),
        rent: settings
            .rent_override
            .unwrap_or(profile.current_rent + profile.current_tenant_insurance_monthly)
            .max(Decimal::ZERO),
        owner_charges: plan.total_owner_charges_monthly,
        monthly_credit: plan.monthly_credit_with_insurance,
        deposit: round2(price * settings.deposit_pct / dec!(100)),
    }
}

fn unavailable(reason: String) -> VefaSimulation {
    VefaSimulation {
        available: false,
        warnings: vec![reason],
        ..Default::default()
    }
}

/// Simule l'achat sur plan avec le montage bancaire du profil (mêmes prêts, frais et mensualité que l'onglet Finances).
pub fn simulate_vefa(
    profile: &BorrowerProfile,
    baremes: &Baremes2026,
    settings: &VefaSettings,
) -> VefaSimulation {
    if let Err(e) = settings.validate() {
        return unavailable(e);
    }
    let (Some(reservation), Some(acte), Some(delivery)) = (
        vefa_month_index(&settings.reservation_month),
        vefa_month_index(&settings.acte_month),
        vefa_month_index(&settings.delivery_month),
    ) else {
        return unavailable(
            "Renseignez les mois de réservation, d'acte et de livraison.".to_string(),
        );
    };
    let tl = Timeline {
        reservation,
        acte,
        delivery,
    };

    let price = if settings.price > Decimal::ZERO {
        settings.price
    } else {
        default_vefa_price(profile, baremes, settings.reduced_vat)
    };
    if price <= Decimal::ZERO {
        return unavailable(
            "Aucun prix finançable avec le profil actuel : complétez vos revenus et votre épargne dans l'onglet Profil."
                .to_string(),
        );
    }
    let property_type = if settings.reduced_vat {
        PropertyType::NeufTva55
    } else {
        PropertyType::NeufVefa
    };
    let listing = synthetic_listing(price, profile.min_surface_m2, property_type);
    let plan = compute_property_plan(profile, baremes, &listing);
    let inputs = inputs_from_plan(profile, baremes, settings, &plan, price);

    let sc = Scenario {
        delay: settings.delay_months as i32,
        order: settings.disbursement_order,
        deferral: settings.deferral,
    };
    let main = run(&inputs, settings, tl, sc);

    // Variantes pour chiffrer chaque levier (mêmes prêts, même échéancier).
    let with = |f: &dyn Fn(&mut Scenario)| {
        let mut s = sc;
        f(&mut s);
        run(&inputs, settings, tl, s)
    };
    let delayed = with(&|s| s.delay += 1);
    let loans_first = with(&|s| s.order = VefaDisbursementOrder::LoansFirst);
    let apport_prorata = with(&|s| s.order = VefaDisbursementOrder::ApportThenProrata);
    let aided_first = with(&|s| s.order = VefaDisbursementOrder::ApportThenAidedLoans);
    let partial = with(&|s| s.deferral = VefaDeferral::Partial);
    let total = with(&|s| s.deferral = VefaDeferral::Total);

    let cost_per_month_of_delay =
        round2((delayed.waiting_cost() - main.waiting_cost()).max(Decimal::ZERO));
    let savings_from_apport_first =
        round2((loans_first.financing_cost() - apport_prorata.financing_cost()).max(Decimal::ZERO));
    let savings_from_aided_loans_first =
        round2((apport_prorata.financing_cost() - aided_first.financing_cost()).max(Decimal::ZERO));
    let total_repaid_cap = monthly_payment_constant(
        total.interest_capitalized[MAIN],
        inputs.rates[MAIN],
        inputs.months[MAIN],
    ) * Decimal::from(inputs.months[MAIN])
        + monthly_payment_constant(
            total.interest_capitalized[AL],
            inputs.rates[AL],
            inputs.months[AL],
        ) * Decimal::from(inputs.months[AL]);
    let extra_cost_of_total_deferral =
        round2((total_repaid_cap - partial.interest_paid).max(Decimal::ZERO));

    let prefinancing_months = main
        .first_disbursement
        .map(|f| (main.delivery - f + 1).max(0) as u16)
        .unwrap_or(0);
    let total_loans = inputs.total_loans();
    let mut payment_if_prefinancing_exceeded = Decimal::ZERO;

    let mut warnings = Vec::new();
    let mut notes = Vec::new();

    if !plan.financeable {
        warnings.push(format!(
            "À {}, le montage n'est pas finançable avec votre profil (détail dans « Hypothèses et détail du montage ») : la simulation reste indicative. Laissez le prix vide pour simuler le prix maximal de votre enveloppe.",
            eur(price)
        ));
    }
    let gap = acte - reservation;
    let deposit_cap = deposit_cap_pct(gap);
    if settings.deposit_pct > deposit_cap {
        if gap == 12 || gap == 24 {
            notes.push(format!(
                "Réservation et acte à {gap} mois d'écart : le plafond du dépôt de garantie dépend du délai au jour près ({} % si l'acte est signé en moins de {} an{}, {} % au-delà). Vérifiez les dates exactes du contrat.",
                if gap == 12 { "5" } else { "2" },
                gap / 12,
                if gap == 24 { "s" } else { "" },
                if gap == 12 { "2" } else { "0" }
            ));
        } else {
            warnings.push(format!(
                "Dépôt de garantie de {} % : au-delà du plafond légal de {} % pour {} mois entre la réservation et l'acte (art. R261-28 du Code de la construction). Le promoteur ne peut pas l'exiger.",
                pct_label(settings.deposit_pct),
                pct_label(deposit_cap),
                gap
            ));
        }
    }
    if inputs.deposit > inputs.apport {
        warnings.push(format!(
            "Le dépôt de garantie ({}) dépasse l'apport prévu par le montage ({}) : la différence sera prise sur votre épargne de précaution jusqu'à l'acte.",
            eur(inputs.deposit),
            eur(inputs.apport)
        ));
    }
    if prefinancing_months > settings.max_prefinancing_months as u16 {
        if let Some(f) = main.first_disbursement {
            let switch = f + settings.max_prefinancing_months as i32;
            let outstanding = main
                .rows
                .iter()
                .find(|r| vefa_month_index(&r.month) == Some(switch))
                .map(|r| r.outstanding)
                .unwrap_or(total_loans);
            if total_loans > Decimal::ZERO {
                payment_if_prefinancing_exceeded =
                    round2(inputs.monthly_credit * outstanding / total_loans);
            }
            warnings.push(format!(
                "Préfinancement de {} mois, au-delà des {} mois prévus dans votre hypothèse d'offre de prêt. Si l'offre fixe cette limite, le remboursement commencerait vers {} alors que le logement n'est pas livré : environ {} par mois au prorata des {} déjà débloqués, en plus du loyer. Demandez à la banque une durée de préfinancement couvrant le retard possible.",
                prefinancing_months,
                settings.max_prefinancing_months,
                month_fr(switch),
                eur(payment_if_prefinancing_exceeded),
                eur(outstanding)
            ));
        }
    }
    // Norme HCSF : 25 ans de remboursement, plus un différé de 2 ans au plus quand l'entrée dans le logement
    // suit l'octroi du crédit (achat sur plan), soit 27 ans au total.
    let total_term_months = u32::from(inputs.months[MAIN]) + u32::from(prefinancing_months);
    if inputs.loans[MAIN] > Decimal::ZERO && prefinancing_months > 24 && total_term_months > 27 * 12
    {
        warnings.push(format!(
            "Préfinancement de {} mois suivi de {} de remboursement : le crédit durerait {} au total, au-delà des 27 ans admis par le Haut Conseil de stabilité financière (25 ans de remboursement et 2 ans de différé au plus pour un achat sur plan). La banque ne peut l'accorder que sur sa marge de dérogation (20 % de ses nouveaux crédits) : faites confirmer ce point par écrit, ou raccourcissez la durée du prêt.",
            prefinancing_months,
            years_months_fr(u32::from(inputs.months[MAIN])),
            years_months_fr(total_term_months)
        ));
    }
    let after_delivery_outflow = inputs.monthly_credit + main.extra_monthly + inputs.owner_charges;
    if main.peak_construction > after_delivery_outflow {
        warnings.push(format!(
            "Pendant le chantier, vos dépenses mensuelles montent jusqu'à {} (loyer, intérêts intercalaires, assurance et, le mois de la livraison, charges de propriétaire), contre {} par mois une fois installé. Gardez une épargne de précaution pour cette période.",
            eur(main.peak_construction),
            eur(after_delivery_outflow)
        ));
    }
    if main.peak_overlap > Decimal::ZERO {
        warnings.push(format!(
            "Double charge pendant le préavis ({} mois) : loyer + mensualité + charges = {} par mois. En zone tendue, le préavis d'un logement loué vide est d'un mois si vous le précisez dans la lettre de congé (sinon 3 mois) : envoyez-la dès que la date de livraison est confirmée.",
            settings.rent_overlap_months,
            eur(main.peak_overlap)
        ));
    }
    if main.shortfall > dec!(0.05) {
        warnings.push(format!(
            "{} des appels de fonds ne sont couverts ni par l'apport ni par les prêts : ils devraient être payés sur votre épargne.",
            eur(main.shortfall)
        ));
    }
    if main.undisbursed > dec!(0.05) {
        notes.push(format!(
            "{} de prêts ne seraient pas débloqués (dépôt pris sur l'épargne au-delà de l'apport) : le montant emprunté pourrait être réduit d'autant.",
            eur(main.undisbursed)
        ));
    }
    if settings.delay_months > 0 {
        notes.push(format!(
            "Retard simulé de {} mois : l'achèvement et la livraison sont décalés. Des pénalités de retard ne sont dues que si le contrat comporte une clause pénale, et le contrat peut prévoir des causes légitimes de report (intempéries, défaillance d'une entreprise…). En dehors de ces causes, vous pouvez demander réparation du préjudice au promoteur : service-public.fr cite notamment les frais de relogement (loyers), le garde-meubles, les intérêts intercalaires et les cotisations d'assurance payés inutilement pendant le retard.",
            settings.delay_months
        ));
    }
    if !settings.custom_schedule {
        notes.push(
            "Échéancier type : paliers légaux (35 % fondations, 70 % hors d'eau, 95 % achèvement) et un palier hors d'air à 80 %, répartis sur la durée du chantier. Remplacez-le par l'échéancier de votre contrat de réservation dès que vous l'avez."
                .to_string(),
        );
    } else if let Some(last) = main.calls.last() {
        // Ce qui est exigé dès la signature ne peut dépasser le plafond du stade atteint (art. R261-14).
        let (cap, stage_txt) = match settings.stage_at_signing {
            VefaStageAtSigning::NotStarted => (dec!(35), "les fondations ne sont pas achevées"),
            VefaStageAtSigning::Foundations => (dec!(35), "l'immeuble n'est pas hors d'eau"),
            VefaStageAtSigning::HorsDEau => (dec!(70), "l'immeuble n'est pas achevé"),
        };
        let at_signing = main
            .calls
            .iter()
            .filter(|c| c.month <= acte)
            .map(|c| c.cum)
            .max()
            .unwrap_or(Decimal::ZERO);
        if at_signing > cap {
            warnings.push(format!(
                "L'échéancier saisi demande {} % du prix à la signature de l'acte, alors que {} d'après l'avancement indiqué : la loi limite alors les paiements à {} % du prix (art. R261-14 du Code de la construction). Vérifiez l'échéancier du contrat ou l'avancement du chantier.",
                pct_label(at_signing),
                stage_txt,
                pct_label(cap)
            ));
        }
        let expected = delivery + settings.delay_months as i32;
        if last.month != expected {
            notes.push(format!(
                "La dernière échéance saisie ({}) ne tombe pas le mois de livraison indiqué ({}) : la simulation retient l'échéancier saisi.",
                month_fr(last.month),
                month_fr(expected)
            ));
        }
    }
    notes.push(
        "Les frais de notaire, de garantie et de dossier sont payés à l'acte par l'apport d'abord, quel que soit l'ordre de déblocage choisi."
            .to_string(),
    );
    notes.push(
        "Calcul au mois : chaque déblocage porte intérêt dès le début de son mois. La banque calcule au jour près à partir de chaque versement réel : les montants affichés sont légèrement prudents."
            .to_string(),
    );
    if inputs.loans[PTZ] > Decimal::ZERO {
        notes.push(format!(
            "Le PTZ ({}) ne porte pas d'intérêts : débloqué tôt, il ne coûte que l'assurance.",
            eur(inputs.loans[PTZ])
        ));
    }
    notes.push(format!(
        "Charges de propriétaire comptées dès la livraison ({} par mois, taxe foncière comprise). Dans le neuf, la taxe foncière est exonérée 2 ans à partir du 1er janvier qui suit l'achèvement, à condition de déclarer le logement dans les 90 jours (déclaration H2) et sauf si la commune a réduit cette exonération : le simulateur ne la déduit pas.",
        eur(inputs.owner_charges)
    ));
    for w in &plan.warnings {
        notes.push(format!("Montage bancaire : {w}"));
    }

    VefaSimulation {
        available: true,
        financeable: plan.financeable,
        price,
        notary_fees: plan.notary_fees,
        guarantee_fees: plan.guarantee_upfront,
        dossier_fees: plan.dossier_fees,
        broker_fees: plan.broker_fees,
        deposit_amount: inputs.deposit,
        deposit_cap_pct: deposit_cap,
        apport_used: inputs.apport,
        ptz_amount: inputs.loans[PTZ],
        al_amount: inputs.loans[AL],
        main_loan_amount: inputs.loans[MAIN],
        main_rate_pct: inputs.rates[MAIN],
        al_rate_pct: inputs.rates[AL],
        insurance_rate_pct: inputs.insurance_rate,
        rent_monthly: inputs.rent,
        calls: main
            .calls
            .iter()
            .map(|c| VefaCall {
                label: c.label.clone(),
                month: vefa_month_label(c.month),
                cumulative_pct: c.cum,
            })
            .collect(),
        schedule_is_default: !settings.custom_schedule,
        first_disbursement_month: main.first_disbursement.map(vefa_month_label),
        delivery_month_effective: vefa_month_label(main.delivery),
        prefinancing_months,
        total_interest_paid: round2(main.interest_paid),
        total_interest_capitalized: round2(main.capitalized()),
        total_insurance: round2(main.insurance),
        total_rent: round2(main.rent_wait),
        construction_cost: round2(main.waiting_cost()),
        payment_if_prefinancing_exceeded,
        monthly_net_income: profile.monthly_net_before_tax,
        peak_monthly_interest_and_insurance: round2(main.peak_interest_insurance),
        peak_monthly_with_rent: round2(main.peak_all),
        peak_month: main
            .peak_all_month
            .map(vefa_month_label)
            .unwrap_or_default(),
        monthly_payment_after_delivery: round2(inputs.monthly_credit + main.extra_monthly),
        extra_monthly_from_capitalization: main.extra_monthly,
        owner_charges_monthly: inputs.owner_charges,
        cost_per_month_of_delay,
        savings_from_apport_first,
        savings_from_aided_loans_first,
        extra_cost_of_total_deferral,
        rows: main.rows,
        warnings,
        notes,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use maxence_immo_domain::{Baremes2026, BorrowerProfile};

    fn base_settings() -> VefaSettings {
        VefaSettings {
            price: dec!(250000),
            reservation_month: "2027-01".into(),
            acte_month: "2027-04".into(),
            delivery_month: "2028-10".into(),
            ..Default::default()
        }
    }

    fn sim(settings: &VefaSettings) -> VefaSimulation {
        simulate_vefa(
            &BorrowerProfile::default(),
            &Baremes2026::default(),
            settings,
        )
    }

    fn sum(rows: &[VefaMonthRow], f: impl Fn(&VefaMonthRow) -> Decimal) -> Decimal {
        rows.iter().map(f).sum()
    }

    #[test]
    fn deposit_cap_follows_article_r261_28() {
        assert_eq!(deposit_cap_pct(0), dec!(5));
        assert_eq!(deposit_cap_pct(11), dec!(5));
        assert_eq!(deposit_cap_pct(12), dec!(2));
        assert_eq!(deposit_cap_pct(23), dec!(2));
        assert_eq!(deposit_cap_pct(24), Decimal::ZERO);
        assert_eq!(deposit_cap_pct(36), Decimal::ZERO);
    }

    #[test]
    fn default_schedules_respect_legal_ceilings_and_dates() {
        let acte = vefa_month_index("2027-04").unwrap();
        for delivery_gap in [1, 2, 6, 18, 30] {
            let delivery = acte + delivery_gap;
            for stage in [
                VefaStageAtSigning::NotStarted,
                VefaStageAtSigning::Foundations,
                VefaStageAtSigning::HorsDEau,
            ] {
                let calls = default_schedule(stage, dec!(5), acte, delivery);
                let last = calls.last().unwrap();
                assert_eq!(last.cum, dec!(100));
                assert_eq!(last.month, delivery, "livraison au mois prévu");
                let mut prev = (acte, Decimal::ZERO);
                for (i, c) in calls.iter().enumerate() {
                    assert!(c.month >= prev.0 && c.month >= acte && c.month <= delivery);
                    assert!(c.cum >= prev.1);
                    if i + 1 < calls.len() {
                        assert!(c.cum <= dec!(95), "au plus 95 % avant la livraison");
                    }
                    prev = (c.month, c.cum);
                }
                // Plafonds de l'art. R261-14 : 35 % aux fondations, 70 % hors d'eau.
                for c in &calls {
                    if c.label.starts_with("Achèvement des fondations") {
                        assert!(c.cum <= dec!(35));
                    }
                    if c.label.starts_with("Mise hors d'eau") {
                        assert!(c.cum <= dec!(70));
                    }
                }
            }
        }
    }

    #[test]
    fn every_euro_of_price_and_fees_is_paid_exactly_once() {
        let broker = BorrowerProfile {
            use_broker: true,
            ..Default::default()
        };
        for (profile, order) in [
            (
                BorrowerProfile::default(),
                VefaDisbursementOrder::ApportThenProrata,
            ),
            (
                BorrowerProfile::default(),
                VefaDisbursementOrder::ApportThenAidedLoans,
            ),
            (
                BorrowerProfile::default(),
                VefaDisbursementOrder::LoansFirst,
            ),
            (broker.clone(), VefaDisbursementOrder::ApportThenProrata),
            (broker, VefaDisbursementOrder::LoansFirst),
        ] {
            let mut s = base_settings();
            s.disbursement_order = order;
            let r = simulate_vefa(&profile, &Baremes2026::default(), &s);
            assert!(r.available);
            assert_eq!(
                r.broker_fees > Decimal::ZERO,
                profile.use_broker,
                "{order:?}"
            );
            // L'évènement de l'acte nomme les honoraires du courtier seulement en mode courtier
            let named = r
                .rows
                .iter()
                .flat_map(|x| x.events.iter())
                .any(|e| e.contains("honoraires du courtier"));
            assert_eq!(named, profile.use_broker, "{order:?}");
            let fees = r.notary_fees + r.guarantee_fees + r.dossier_fees + r.broker_fees;
            assert_eq!(sum(&r.rows, |x| x.called), r.price, "{order:?}");
            let from_savings = sum(&r.rows, |x| x.from_savings);
            let main = sum(&r.rows, |x| x.disbursed_main);
            let ptz = sum(&r.rows, |x| x.disbursed_ptz);
            let al = sum(&r.rows, |x| x.disbursed_al);
            assert_eq!(from_savings, r.apport_used, "{order:?}");
            assert_eq!(main, r.main_loan_amount, "{order:?}");
            assert_eq!(ptz, r.ptz_amount, "{order:?}");
            assert_eq!(al, r.al_amount, "{order:?}");
            assert_eq!(from_savings + main + ptz + al, r.price + fees, "{order:?}");
            let last = r.rows.iter().rfind(|x| x.phase == "livraison").unwrap();
            assert_eq!(
                last.outstanding,
                r.main_loan_amount + r.ptz_amount + r.al_amount
            );
        }
    }

    #[test]
    fn intercalary_interest_and_insurance_match_a_hand_calculation() {
        let mut s = base_settings();
        s.custom_schedule = true;
        s.deposit_pct = Decimal::ZERO;
        s.calls = vec![
            VefaCall {
                label: "Acte".into(),
                month: "2027-04".into(),
                cumulative_pct: dec!(35),
            },
            VefaCall {
                label: "Achèvement".into(),
                month: "2028-09".into(),
                cumulative_pct: dec!(95),
            },
            VefaCall {
                label: "Livraison".into(),
                month: "2028-10".into(),
                cumulative_pct: dec!(100),
            },
        ];
        let r = sim(&s);
        assert!(r.available, "{:?}", r.warnings);
        // 35 % de 250 000 € = 87 500 € ; l'apport paie d'abord les frais puis l'appel, les prêts le reste au prorata.
        let may = r.rows.iter().find(|x| x.month == "2027-05").unwrap();
        let k_main: Decimal = sum(&r.rows[..4], |x| x.disbursed_main);
        let k_al: Decimal = sum(&r.rows[..4], |x| x.disbursed_al);
        let expected = round2(k_main * r.main_rate_pct / dec!(1200))
            + round2(k_al * r.al_rate_pct / dec!(1200));
        assert_eq!(may.interest_paid, expected);
        let borrowed = r.main_loan_amount + r.ptz_amount + r.al_amount;
        assert_eq!(
            may.insurance,
            round2(borrowed * r.insurance_rate_pct / dec!(1200))
        );
        assert_eq!(r.first_disbursement_month.as_deref(), Some("2027-04"));
        // De l'acte (avril 2027) à la livraison (octobre 2028) incluse : 19 mois de préfinancement.
        assert_eq!(r.prefinancing_months, 19);
        // Loyers de l'acte au mois précédant la livraison : 18 mois.
        assert_eq!(r.total_rent, r.rent_monthly * dec!(18));
        assert_eq!(
            r.construction_cost,
            r.total_rent + r.total_interest_paid + r.total_insurance
        );
    }

    #[test]
    fn paying_calls_with_the_apport_first_and_aided_loans_first_saves_interest() {
        let r = sim(&base_settings());
        assert!(r.savings_from_apport_first > Decimal::ZERO);
        assert!(r.savings_from_aided_loans_first > Decimal::ZERO);
        let mut loans_first = base_settings();
        loans_first.disbursement_order = VefaDisbursementOrder::LoansFirst;
        let lf = sim(&loans_first);
        let cost = |x: &VefaSimulation| x.total_interest_paid + x.total_insurance;
        assert_eq!(cost(&lf) - cost(&r), r.savings_from_apport_first);
        let mut aided = base_settings();
        aided.disbursement_order = VefaDisbursementOrder::ApportThenAidedLoans;
        let ad = sim(&aided);
        assert_eq!(cost(&r) - cost(&ad), r.savings_from_aided_loans_first);
    }

    #[test]
    fn total_deferral_capitalizes_interest_and_costs_more_overall() {
        let partial = sim(&base_settings());
        let mut s = base_settings();
        s.deferral = VefaDeferral::Total;
        let total = sim(&s);
        assert_eq!(total.total_interest_paid, Decimal::ZERO);
        // Les intérêts capitalisés produisent des intérêts : plus que les intérêts payés en différé partiel.
        assert!(total.total_interest_capitalized > partial.total_interest_paid);
        assert!(total.extra_monthly_from_capitalization > Decimal::ZERO);
        assert_eq!(
            total.monthly_payment_after_delivery,
            partial.monthly_payment_after_delivery + total.extra_monthly_from_capitalization
        );
        assert!(partial.extra_cost_of_total_deferral > Decimal::ZERO);
        assert_eq!(
            partial.extra_cost_of_total_deferral,
            total.extra_cost_of_total_deferral
        );
        // Pendant le chantier, le différé total ne laisse que l'assurance à payer.
        let chantier = total.rows.iter().filter(|x| x.phase == "chantier");
        for row in chantier {
            assert_eq!(row.monthly_outflow, row.rent + row.insurance);
        }
    }

    #[test]
    fn each_month_of_delay_costs_at_least_one_rent() {
        let r = sim(&base_settings());
        assert!(r.cost_per_month_of_delay >= r.rent_monthly);
        let mut s = base_settings();
        s.delay_months = 4;
        let late = sim(&s);
        assert_eq!(late.delivery_month_effective, "2029-02");
        assert!(
            late.construction_cost > r.construction_cost + r.rent_monthly * dec!(4) - dec!(0.01)
        );
        assert!(late.notes.iter().any(|n| n.contains("clause pénale")));
    }

    #[test]
    fn excessive_deposit_and_long_prefinancing_are_flagged() {
        let mut s = base_settings();
        s.reservation_month = "2026-12".into();
        s.acte_month = "2028-03".into(); // 15 mois : plafond 2 %
        s.delivery_month = "2030-03".into();
        s.max_prefinancing_months = 12;
        let r = sim(&s);
        assert_eq!(r.deposit_cap_pct, dec!(2));
        assert!(r.warnings.iter().any(|w| w.contains("R261-28")));
        assert!(r.prefinancing_months > 12);
        assert!(r.payment_if_prefinancing_exceeded > Decimal::ZERO);
        assert!(r.warnings.iter().any(|w| w.contains("Préfinancement de")));
    }

    #[test]
    fn les_durees_se_lisent_en_ans_et_mois() {
        assert_eq!(years_months_fr(8), "8 mois");
        assert_eq!(years_months_fr(12), "1 an");
        assert_eq!(years_months_fr(300), "25 ans");
        assert_eq!(years_months_fr(328), "27 ans et 4 mois");
        assert_eq!(years_months_fr(13), "1 an et 1 mois");
    }

    #[test]
    fn un_prefinancement_de_plus_de_deux_ans_sort_des_27_ans_du_hcsf() {
        let hcsf = |r: &VefaSimulation| r.warnings.iter().any(|w| w.contains("27 ans"));
        // Chantier court (19 mois de préfinancement) : 25 ans + 19 mois restent dans la norme
        assert!(!hcsf(&sim(&base_settings())));

        let mut long = base_settings();
        long.delivery_month = "2030-02".into(); // apport versé d'abord : le prêt part plus tard que l'acte
        long.max_prefinancing_months = 48;
        let r = sim(&long);
        assert!(r.prefinancing_months > 24, "{}", r.prefinancing_months);
        assert!(hcsf(&r), "{:?}", r.warnings);
        // Une alerte distincte de celle de la durée de préfinancement prévue dans l'offre (48 mois, non dépassée)
        assert!(!r.warnings.iter().any(|w| w.contains("au-delà des 48 mois")));

        // Prêt sur 20 ans : 20 ans + plus de 2 ans de préfinancement restent sous les 27 ans
        let p = BorrowerProfile {
            target_duration_years: 20,
            ..Default::default()
        };
        let short_loan = simulate_vefa(&p, &Baremes2026::default(), &long);
        assert!(!hcsf(&short_loan), "{:?}", short_loan.warnings);
    }

    #[test]
    fn rent_stops_after_the_notice_and_repayment_starts_after_delivery() {
        let mut s = base_settings();
        s.rent_overlap_months = 2;
        let r = sim(&s);
        let idx = r.rows.iter().position(|x| x.phase == "livraison").unwrap();
        assert_eq!(r.rows[idx].loan_payment, Decimal::ZERO);
        assert!(r.rows[idx].interest_paid > Decimal::ZERO);
        assert_eq!(r.rows[idx + 1].interest_paid, Decimal::ZERO);
        assert_eq!(
            r.rows[idx + 1].loan_payment,
            r.monthly_payment_after_delivery
        );
        assert_eq!(r.rows[idx + 2].rent, r.rent_monthly);
        assert_eq!(r.rows[idx + 3].rent, Decimal::ZERO);
        assert!(r.warnings.iter().any(|w| w.contains("préavis (2 mois)")));
    }

    #[test]
    fn invalid_or_incomplete_settings_are_reported_not_simulated() {
        let mut s = base_settings();
        s.delivery_month = String::new();
        assert!(!sim(&s).available);

        let mut s = base_settings();
        s.custom_schedule = true;
        s.calls = vec![
            VefaCall {
                label: "Hors d'air".into(),
                month: "2028-05".into(),
                cumulative_pct: dec!(97),
            },
            VefaCall {
                label: "Livraison".into(),
                month: "2028-10".into(),
                cumulative_pct: dec!(100),
            },
        ];
        let r = sim(&s);
        assert!(!r.available);
        assert!(r.warnings[0].contains("R261-14"));

        let mut s = base_settings();
        s.custom_schedule = true;
        s.calls = vec![VefaCall {
            label: "Trop tôt".into(),
            month: "2027-02".into(),
            cumulative_pct: dec!(100),
        }];
        assert!(sim(&s).warnings[0].contains("précède l'acte"));
    }

    #[test]
    fn zero_price_uses_the_new_build_envelope() {
        let mut s = base_settings();
        s.price = Decimal::ZERO;
        let r = sim(&s);
        let expected =
            default_vefa_price(&BorrowerProfile::default(), &Baremes2026::default(), false);
        assert!(expected > Decimal::ZERO);
        assert_eq!(r.price, expected);
        assert_eq!(r.price % dec!(1000), Decimal::ZERO);
        // Le prix proposé par défaut tient dans la capacité d'emprunt (même montage que l'onglet Finances).
        assert!(r.financeable, "{:?}", r.notes);
        assert!(!r.warnings.iter().any(|w| w.contains("pas finançable")));
    }

    #[test]
    fn heaviest_month_is_dated_and_covers_the_months_after_the_keys() {
        // Loyer faible et aucun mois de préavis : le mois le plus lourd est une mensualité après les clés.
        for (rent, overlap) in [
            (dec!(300), 0u8),
            (dec!(968), 1),
            (dec!(1500), 2),
            (Decimal::ZERO, 0),
        ] {
            let r = sim(&VefaSettings {
                rent_override: Some(rent),
                rent_overlap_months: overlap,
                ..base_settings()
            });
            let acte = vefa_month_index("2027-04").unwrap();
            let window: Vec<&VefaMonthRow> = r
                .rows
                .iter()
                .filter(|row| vefa_month_index(&row.month).unwrap() >= acte)
                .collect();
            let max = window.iter().map(|row| row.monthly_outflow).max().unwrap();
            assert_eq!(
                r.peak_monthly_with_rent, max,
                "loyer {rent}, préavis {overlap}"
            );
            let first = window
                .iter()
                .find(|row| row.monthly_outflow == max)
                .unwrap();
            assert_eq!(r.peak_month, first.month);
            // Jamais en dessous de ce qui sort chaque mois une fois installé
            assert!(
                r.peak_monthly_with_rent
                    >= r.monthly_payment_after_delivery + r.owner_charges_monthly
            );
        }
    }

    #[test]
    fn custom_schedule_above_the_legal_ceiling_at_signing_is_flagged() {
        let calls = |at_acte: Decimal| {
            vec![
                VefaCall {
                    label: "Signature".into(),
                    month: "2027-04".into(),
                    cumulative_pct: at_acte,
                },
                VefaCall {
                    label: "Livraison".into(),
                    month: "2028-10".into(),
                    cumulative_pct: dec!(100),
                },
            ]
        };
        let flagged = |stage, at_acte| {
            sim(&VefaSettings {
                custom_schedule: true,
                stage_at_signing: stage,
                calls: calls(at_acte),
                ..base_settings()
            })
            .warnings
            .iter()
            .any(|w| w.contains("R261-14"))
        };
        assert!(flagged(VefaStageAtSigning::NotStarted, dec!(50)));
        assert!(!flagged(VefaStageAtSigning::NotStarted, dec!(35)));
        assert!(flagged(VefaStageAtSigning::Foundations, dec!(40)));
        assert!(!flagged(VefaStageAtSigning::HorsDEau, dec!(70)));
        assert!(flagged(VefaStageAtSigning::HorsDEau, dec!(80)));
    }

    #[test]
    fn messages_name_months_in_french() {
        assert_eq!(month_fr(2029 * 12 + 5), "juin 2029");
        assert_eq!(month_fr(2028 * 12), "janvier 2028");
        assert_eq!(month_fr(2027 * 12 + 11), "décembre 2027");
        // Préfinancement dépassé et dernière échéance hors du mois de livraison : deux messages datés.
        let r = sim(&VefaSettings {
            custom_schedule: true,
            max_prefinancing_months: 6,
            calls: vec![
                VefaCall {
                    label: "Fondations".into(),
                    month: "2027-08".into(),
                    cumulative_pct: dec!(35),
                },
                VefaCall {
                    label: "Livraison".into(),
                    month: "2029-06".into(),
                    cumulative_pct: dec!(100),
                },
            ],
            ..base_settings()
        });
        let texts: Vec<&String> = r.warnings.iter().chain(r.notes.iter()).collect();
        assert!(texts.iter().any(|t| t.contains("Préfinancement de")));
        assert!(texts.iter().any(|t| t.contains("(juin 2029)")));
        let iso_month = |t: &str| {
            t.as_bytes().windows(7).any(|w| {
                w[..4].iter().all(u8::is_ascii_digit)
                    && w[4] == b'-'
                    && w[5..].iter().all(u8::is_ascii_digit)
            })
        };
        for t in texts {
            assert!(!iso_month(t), "mois au format AAAA-MM dans : {t}");
        }
    }
}
