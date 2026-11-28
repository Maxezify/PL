use maxence_immo_domain::{
    AddressConfidence, BorrowerProfile, EnvelopeKind, FinancingEnvelope, FloodRiskLevel,
    IngestListingPayload, Listing, ListingScore, PropertyFinancingPlan, ScoringWeights, Station,
    StationHorizon, StationOpportunity,
};
use rust_decimal::prelude::ToPrimitive;
use rust_decimal::Decimal;

/// Génère une empreinte robuste pour dédupliquer le même bien publié dans plusieurs agences.
pub fn compute_dedup_fingerprint(postal_code: &str, surface_m2: f64, rooms: Option<u8>, dpe: Option<&str>) -> String {
    let cp = postal_code.trim();
    let surf_bucket = (surface_m2 / 2.0).round() as i32 * 2;
    let r = rooms.unwrap_or(2);
    let dpe_norm = dpe
        .map(|s| s.trim().to_uppercase())
        .filter(|s| s.len() == 1)
        .unwrap_or_else(|| "X".to_string());
    format!("{}:{}:{}p:{}", cp, surf_bucket, r, dpe_norm)
}

/// Vérifie rigoureusement le critère « 1 chambre » (T2 véritable).
pub fn evaluate_one_bedroom(payload: &IngestListingPayload) -> (bool, String) {
    let text = format!(
        "{} {}",
        payload.title.to_lowercase(),
        payload.description.as_deref().unwrap_or("").to_lowercase()
    );

    if text.contains("viager") {
        return (false, "Exclu : vente en viager détectée.".to_string());
    }
    if text.contains("vendu loué") || text.contains("occupé avec bail") {
        return (
            false,
            "Vigilance : bien vendu loué/occupé (vérifier date de congé pour résidence principale)."
                .to_string(),
        );
    }

    if let Some(beds) = payload.bedrooms {
        if beds == 1 {
            return (true, "1 chambre confirmée dans l'annonce.".to_string());
        }
        if beds == 0 {
            return (false, "0 chambre déclarée (studio / T1).".to_string());
        }
        return (
            false,
            format!("{} chambres déclarées (au-delà du critère 1 chambre).", beds),
        );
    }

    if let Some(rooms) = payload.rooms {
        if rooms == 1 {
            return (false, "1 pièce (studio) — pas de chambre séparée.".to_string());
        }
        if rooms == 2 {
            if text.contains("double séjour") && !text.contains("chambre") {
                return (
                    false,
                    "2 pièces décrit comme double séjour sans chambre mentionnée.".to_string(),
                );
            }
            return (true, "T2 (2 pièces) compatible critère 1 chambre.".to_string());
        }
        if rooms == 3 && text.contains("1 chambre") {
            return (true, "3 pièces configuré avec 1 chambre.".to_string());
        }
    }

    if text.contains("1 chambre") || text.contains("une chambre") || text.contains("t2") || text.contains("f2") {
        (true, "1 chambre / T2 détecté dans la description.".to_string())
    } else if text.contains("studio") || text.contains("t1") {
        (false, "Studio / T1 détecté.".to_string())
    } else {
        (
            true,
            "Nombre de chambres non précisé — à confirmer lors de la lecture complète.".to_string(),
        )
    }
}

/// Mode A : Classe stratégiquement les 44 gares de l'Est parisien face aux 4 enveloppes LBP de l'utilisateur.
pub fn rank_stations_for_profile(
    stations: &[Station],
    envelopes: &[FinancingEnvelope],
    profile: &BorrowerProfile,
) -> Vec<StationOpportunity> {
    let budget_ancien = envelopes
        .iter()
        .find(|e| e.kind == EnvelopeKind::AncienPrimo)
        .map(|e| e.max_purchase_price.to_f64().unwrap_or(0.0))
        .unwrap_or(0.0);
    let budget_neuf = envelopes
        .iter()
        .find(|e| e.kind == EnvelopeKind::NeufVefa)
        .map(|e| e.max_purchase_price.to_f64().unwrap_or(0.0))
        .unwrap_or(0.0);
    let budget_tva55 = envelopes
        .iter()
        .find(|e| e.kind == EnvelopeKind::NeufTva55 && e.eligible)
        .map(|e| e.max_purchase_price.to_f64().unwrap_or(0.0));
    let budget_brs = envelopes
        .iter()
        .find(|e| e.kind == EnvelopeKind::NeufBrs && e.eligible)
        .map(|e| e.max_purchase_price.to_f64().unwrap_or(0.0));

    let min_m2 = profile.min_surface_m2.max(28.0);
    let mut out = Vec::with_capacity(stations.len());

    for st in stations {
        let m2_price = st.median_t2_price_per_m2.to_f64().unwrap_or(5000.0).max(1500.0);
        // Le neuf classique coûte en moyenne ~12 % de plus que l'ancien local ; la TVA 5,5 % efface cet écart ; le BRS offre ~30 % de décote.
        let neuf_m2_price = if st.has_anru_tva55_or_brs && budget_tva55.is_some() {
            m2_price * 0.98
        } else {
            m2_price * 1.12
        };
        let brs_m2_price = m2_price * 0.72;

        let buyable_ancien = (budget_ancien / m2_price * 10.0).round() / 10.0;
        let effective_neuf_budget = if st.has_anru_tva55_or_brs {
            budget_tva55.unwrap_or(budget_neuf).max(budget_neuf)
        } else {
            budget_neuf
        };
        let buyable_neuf = (effective_neuf_budget / neuf_m2_price * 10.0).round() / 10.0;
        let buyable_brs = if st.has_anru_tva55_or_brs {
            budget_brs.map(|b| (b / brs_m2_price * 10.0).round() / 10.0)
        } else {
            None
        };

        let acc_ancien = buyable_ancien >= min_m2;
        let acc_neuf = buyable_neuf >= min_m2;
        let acc_brs = buyable_brs.map_or(false, |m| m >= min_m2);

        let best_m2 = buyable_ancien
            .max(buyable_neuf)
            .max(buyable_brs.unwrap_or(0.0));

        // Score stratégique /100
        // 1. Pouvoir d'achat en m² (40 pts)
        let power_pts: f64 = if best_m2 >= 50.0 {
            40.0
        } else if best_m2 >= 42.0 {
            34.0
        } else if best_m2 >= min_m2 {
            26.0
        } else if best_m2 >= min_m2 - 5.0 {
            14.0
        } else {
            4.0
        };

        // 2. Qualité transport & horizon (35 pts)
        let has_metro_est = st
            .lines
            .iter()
            .any(|l| l == "M1" || l == "M8" || l == "M9" || l == "M11");
        let mut transit_pts: f64 = if st.is_interchange_rer_a_gpe {
            35.0
        } else if has_metro_est && st.has_gpe {
            33.0
        } else if st.has_rer_a {
            29.0
        } else if has_metro_est {
            28.0
        } else if st.horizon == StationHorizon::Automne2027 && st.has_existing_rail_today {
            28.0
        } else if st.horizon == StationHorizon::Automne2027 {
            24.0
        } else if st.has_existing_rail_today {
            22.0
        } else if st.horizon == StationHorizon::Horizon2028_2029 {
            17.0
        } else {
            14.0
        };
        if st.minutes_to_paris_center <= 20 {
            transit_pts = (transit_pts + 4.0).min(35.0);
        } else if st.minutes_to_paris_center > 34 {
            transit_pts = (transit_pts - 4.0).max(8.0);
        }

        // 3. Liquidité DVF & leviers neuf/BRS (15 pts)
        let mut market_pts: f64 = if st.dvf_t2_sample_count >= 140 {
            11.0
        } else if st.dvf_t2_sample_count >= 100 {
            9.0
        } else {
            6.0
        };
        if st.has_anru_tva55_or_brs && (acc_neuf || acc_brs) {
            market_pts = (market_pts + 4.0).min(15.0);
        }

        // 4. Risque inondation PPRI (10 pts)
        let risk_pts: f64 = match st.flood_risk {
            FloodRiskLevel::Faible => 10.0,
            FloodRiskLevel::Modere => 7.0,
            FloodRiskLevel::EleveMarneSeine => 4.0,
        };

        let score = (power_pts + transit_pts + market_pts + risk_pts)
            .round()
            .clamp(0.0, 100.0) as u8;

        let mut highlights = Vec::new();
        if st.is_interchange_rer_a_gpe {
            highlights.push("Pôle d'interconnexion RER A + Grand Paris Express".to_string());
        } else if has_metro_est && st.has_gpe {
            highlights.push(format!(
                "Interconnexion {} opérationnel + futur Grand Paris Express",
                st.lines
                    .iter()
                    .filter(|l| *l == "M1" || *l == "M8" || *l == "M9" || *l == "M11")
                    .cloned()
                    .collect::<Vec<_>>()
                    .join(" / ")
            ));
        } else if st.has_rer_a {
            highlights.push(format!(
                "RER A opérationnel ({} min de Paris centre)",
                st.minutes_to_paris_center
            ));
        } else if has_metro_est {
            highlights.push(format!(
                "Métro {} opérationnel ({} min de Paris centre)",
                st.lines.join(" / "),
                st.minutes_to_paris_center
            ));
        } else if st.has_existing_rail_today {
            highlights.push(format!(
                "Déjà desservie ({}) + futur GPE",
                st.existing_connections.join(" / ")
            ));
        }
        if acc_ancien {
            highlights.push(format!("~{:.0} m² achetables dans l'ancien", buyable_ancien));
        }
        if acc_neuf {
            highlights.push(format!("~{:.0} m² achetables dans le neuf + PTZ", buyable_neuf));
        }
        if let Some(m_brs) = buyable_brs.filter(|&m| m >= min_m2) {
            highlights.push(format!("~{:.0} m² accessibles en BRS", m_brs));
        }

        let mut cautions = Vec::new();
        if !acc_ancien && !acc_neuf && !acc_brs {
            cautions.push(format!(
                "Marché tendu pour le budget actuel (surface médiane estimée {:.0} m² < {:.0} m²).",
                best_m2, min_m2
            ));
        }
        if st.flood_risk == FloodRiskLevel::EleveMarneSeine {
            cautions.push(st.flood_note.clone());
        }
        if !st.has_existing_rail_today {
            cautions.push(format!("Transport lourd attendu à {}", st.horizon_label));
        }

        out.push(StationOpportunity {
            station: st.clone(),
            score,
            buyable_m2_ancien: buyable_ancien,
            buyable_m2_neuf: buyable_neuf,
            buyable_m2_brs: buyable_brs,
            accessible_ancien: acc_ancien,
            accessible_neuf: acc_neuf,
            accessible_brs: acc_brs,
            highlights,
            cautions,
        });
    }

    out.sort_by(|a, b| b.score.cmp(&a.score));
    out
}

/// Mode B : Calcule le score /100 transparent d'une annonce immobilière + questions téléphoniques ciblées.
pub fn score_listing(
    listing: &Listing,
    plan: Option<&PropertyFinancingPlan>,
    profile: &BorrowerProfile,
    weights: &ScoringWeights,
) -> ListingScore {
    let mut strengths = Vec::new();
    let mut warnings = Vec::new();
    let mut phone_questions = Vec::new();

    // 1. Score Accessibilité Transport (0..100)
    let transit_raw: f64 = match listing.geo.walk_minutes {
        Some(mins) => {
            if mins <= 5.0 {
                strengths.push(format!(
                    "À {:.0} min à pied réels de {}",
                    mins,
                    listing.geo.nearest_station_name.as_deref().unwrap_or("la gare")
                ));
                98.0
            } else if mins <= 8.0 {
                strengths.push(format!(
                    "À {:.0} min à pied de {}",
                    mins,
                    listing.geo.nearest_station_name.as_deref().unwrap_or("la gare")
                ));
                88.0
            } else if mins <= profile.max_walk_minutes as f64 {
                strengths.push(format!(
                    "Dans la limite des {} min ({:.0} min à pied)",
                    profile.max_walk_minutes, mins
                ));
                76.0
            } else if mins <= (profile.max_walk_minutes as f64) + 3.0 {
                warnings.push(format!(
                    "Légèrement au-delà des {} min ({:.1} min à pied estimés).",
                    profile.max_walk_minutes, mins
                ));
                45.0
            } else {
                warnings.push(format!(
                    "Hors critère ≤ {} min ({:.0} min à pied de la gare la plus proche).",
                    profile.max_walk_minutes, mins
                ));
                15.0
            }
        }
        None => {
            warnings.push("Temps de marche exact non confirmé (adresse masquée dans l'annonce).".to_string());
            phone_questions.push(
                "Quelle est la rue exacte (ou le numéro DPE à 13 chiffres) pour vérifier le temps de marche réel ?".to_string()
            );
            55.0
        }
    };

    // 2. Score Faisabilité Financière LBP & Budget propriétaire réel (0..100)
    let finance_raw: f64 = match plan {
        Some(p) => {
            let hcsf = p.debt_ratio_pct.to_f64().unwrap_or(40.0);
            let effort = p.total_effort_ratio_pct.to_f64().unwrap_or(hcsf);
            if p.financeable && effort <= 32.0 {
                strengths.push(format!(
                    "Confortablement finançable (HCSF {:.1} % · tout compris {:.0} €/mois soit {:.1} %)",
                    hcsf, p.total_monthly_housing_cost, effort
                ));
                96.0
            } else if p.financeable && effort <= 35.5 {
                strengths.push(format!(
                    "Finançable LBP & budget propriétaire respecté ({:.0} €/mois tout compris · reste à vivre réel {:.0} €)",
                    p.total_monthly_housing_cost, p.reste_a_vivre
                ));
                85.0
            } else if p.financeable {
                warnings.push(format!(
                    "Finançable HCSF ({:.1} %), mais effort logement réel élevé ({:.1} % · {:.0} €/mois tout compris).",
                    hcsf, effort, p.total_monthly_housing_cost
                ));
                68.0
            } else if hcsf <= 35.0 && !p.budget_ok {
                warnings.push(format!(
                    "OK banque HCSF ({:.1} %), MAIS hors budget propriétaire tout compris ({:.0} €/mois dont {:.0} € de charges TF/copro/MRH/entretien).",
                    hcsf, p.total_monthly_housing_cost, p.total_owner_charges_monthly
                ));
                44.0
            } else if hcsf <= 37.0 {
                warnings.push(format!(
                    "Légèrement hors capacité HCSF ({:.1} % · {:.0} €/mois tout compris) : négociable ou apport à ajuster.",
                    hcsf, p.total_monthly_housing_cost
                ));
                34.0
            } else {
                warnings.push(format!(
                    "Hors capacité HCSF ({:.1} % banque · {:.1} % tout compris).",
                    hcsf, effort
                ));
                12.0
            }
        }
        None => 50.0,
    };

    // 3. Score Positionnement Prix vs DVF local (0..100)
    let dvf_raw: f64 = match listing.dvf_diff_pct {
        Some(diff) => {
            if diff <= -10.0 {
                strengths.push(format!("Décote attractive : {:.1} % sous le prix médian DVF local", diff));
                96.0
            } else if diff <= -3.0 {
                strengths.push(format!("Bien positionné : {:.1} % sous la médiane DVF locale", diff));
                85.0
            } else if diff <= 6.0 {
                72.0
            } else if diff <= 15.0 {
                warnings.push(format!("Prix affiché +{:.1} % au-dessus du DVF local : marge de négociation à tester.", diff));
                50.0
            } else {
                warnings.push(format!("Bien nettement surcoté (+{:.1} % vs DVF local).", diff));
                22.0
            }
        }
        None => 65.0,
    };

    // 4. Score Qualité intrinsèque du bien (0..100)
    let mut quality_raw: f64 = 68.0;
    if !listing.is_valid_one_bedroom {
        quality_raw -= 35.0;
        warnings.push(listing.one_bedroom_note.clone());
    }
    if listing.surface_m2 >= 42.0 {
        quality_raw += 14.0;
        strengths.push(format!("Belle surface T2 ({:.0} m²)", listing.surface_m2));
    } else if listing.surface_m2 >= profile.min_surface_m2 {
        quality_raw += 6.0;
    } else {
        quality_raw -= 18.0;
        warnings.push(format!(
            "Surface ({:.0} m²) inférieure à votre cible ({:.0} m²).",
            listing.surface_m2, profile.min_surface_m2
        ));
    }
    if listing.has_balcony_or_terrace {
        quality_raw += 8.0;
        strengths.push("Extérieur (balcon / terrasse)".to_string());
    }
    if listing.has_parking {
        quality_raw += 5.0;
    }
    match listing.dpe_letter.as_deref() {
        Some("A") | Some("B") | Some("C") => {
            quality_raw += 10.0;
            strengths.push(format!("Bon DPE ({})", listing.dpe_letter.as_deref().unwrap_or("")));
        }
        Some("D") => quality_raw += 3.0,
        Some("E") => {
            quality_raw -= 6.0;
            warnings.push("DPE E : anticiper le budget chauffage / isolation.".to_string());
        }
        Some("F") | Some("G") => {
            quality_raw -= if profile.penalize_dpe_fg { 26.0 } else { 12.0 };
            warnings.push("Passoire thermique (DPE F/G) : travaux énergétiques à chiffrer et négocier.".to_string());
        }
        _ => {
            phone_questions.push("Quelle est l'étiquette DPE officielle et sa date de réalisation ?".to_string());
        }
    }
    let quality_raw = quality_raw.clamp(0.0, 100.0);

    // 5. Score Risques & Certitude (0..100)
    let mut risk_raw: f64 = 90.0;
    if listing.geo.georisques_flood_alert {
        risk_raw -= 35.0;
        warnings.push("Vigilance PPRI inondation (Marne/Seine) détectée sur le secteur.".to_string());
        phone_questions.push("L'immeuble ou la cave sont-ils situés en zone inondable PPRI ?".to_string());
    }
    match listing.geo.confidence {
        AddressConfidence::Exact => {}
        AddressConfidence::AdemeResolved => risk_raw -= 5.0,
        AddressConfidence::MultipleCandidates => risk_raw -= 18.0,
        AddressConfidence::Approximate => risk_raw -= 25.0,
    }
    if listing.monthly_copro_charges.is_none() {
        phone_questions.push("Quel est le montant exact des charges mensuelles de copropriété et que comprennent-elles (chauffage/eau) ?".to_string());
    }
    if listing.annual_property_tax.is_none() {
        phone_questions.push("Quel est le montant de la dernière taxe foncière ?".to_string());
    }
    phone_questions.push("Y a-t-il des travaux importants votés ou prévus en AG (ravalement, toiture, ascenseur) ?".to_string());
    let risk_raw = risk_raw.clamp(0.0, 100.0);

    let total_w = (weights.transit as f64
        + weights.finance as f64
        + weights.dvf_value as f64
        + weights.quality as f64
        + weights.risks as f64)
        .max(1.0);

    let weighted = (transit_raw * (weights.transit as f64)
        + finance_raw * (weights.finance as f64)
        + dvf_raw * (weights.dvf_value as f64)
        + quality_raw * (weights.quality as f64)
        + risk_raw * (weights.risks as f64))
        / total_w;

    let total = weighted.round().clamp(0.0, 100.0) as u8;

    let verdict = if total >= 80 && plan.map_or(true, |p| p.financeable) {
        "Excellente piste — à contacter en priorité".to_string()
    } else if total >= 65 {
        "Bonne piste — quelques points à vérifier au téléphone".to_string()
    } else if total >= 48 {
        "Piste moyenne — compromis sur prix, DPE ou distance".to_string()
    } else {
        "Peu aligné avec vos critères ou votre budget LBP".to_string()
    };

    ListingScore {
        total,
        transit_score: transit_raw.round() as u8,
        finance_score: finance_raw.round() as u8,
        dvf_score: dvf_raw.round() as u8,
        quality_score: quality_raw.round() as u8,
        risk_score: risk_raw.round() as u8,
        verdict,
        strengths,
        warnings,
        phone_questions,
    }
}

/// Calcule l'écart en % entre le prix au m² de l'annonce et la médiane DVF locale.
pub fn compute_dvf_diff_pct(price: Decimal, surface_m2: f64, local_median_m2: Decimal) -> Option<f64> {
    if surface_m2 <= 5.0 || local_median_m2 <= Decimal::ZERO {
        return None;
    }
    let price_m2 = price.to_f64()? / surface_m2;
    let med = local_median_m2.to_f64()?;
    Some(((price_m2 - med) / med * 1000.0).round() / 10.0)
}
