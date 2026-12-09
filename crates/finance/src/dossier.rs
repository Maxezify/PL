use chrono::Utc;
use maxence_immo_domain::{
    fr_num, BorrowerProfile, ChecklistItem, FinancingEnvelope, Listing, PropertyFinancingPlan,
};
use rust_decimal::Decimal;

fn fmt_eur(v: Decimal) -> String {
    format!("{} €", crate::fmt_amount(v))
}

/// Montant signé (« +250 € », « -40 € ») arrondi à l'euro, sans troncature.
fn fmt_eur_signed(v: Decimal) -> String {
    if v > Decimal::ZERO && !crate::fmt_amount(v).starts_with('0') {
        format!("+{}", fmt_eur(v))
    } else {
        fmt_eur(v)
    }
}

/// Durée d'une ligne de prêt (« 25 ans », « 12 ans et 6 mois ») sans troncature des mois.
fn fmt_duration_months(months: u16) -> String {
    let (y, m) = (months / 12, months % 12);
    match (y, m) {
        (_, 0) => format!("{} ans", y),
        (0, _) => format!("{} mois", m),
        _ => format!("{} ans et {} mois", y, m),
    }
}

fn pct(v: Decimal, dp: u32) -> String {
    crate::fmt_pct(v, dp)
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// Génère un dossier HTML imprimable/PDF prêt pour un rendez-vous conseiller La Banque Postale.
pub fn render_feasibility_dossier_html(
    profile: &BorrowerProfile,
    envelopes: &[FinancingEnvelope],
    checklist: &[ChecklistItem],
    property: Option<(&Listing, &PropertyFinancingPlan)>,
) -> String {
    let date_str = Utc::now().format("%d/%m/%Y").to_string();
    let down_payment = (profile.total_savings - profile.safety_cushion).max(Decimal::ZERO);

    let mut env_rows = String::new();
    for env in envelopes {
        let status = if env.eligible {
            "<span class='tag ok'>Éligible</span>"
        } else {
            "<span class='tag warn'>Hors plafond RFR</span>"
        };
        let bank_note = if env.bank_max_purchase_price
            > env.max_purchase_price + rust_decimal_macros::dec!(1000)
        {
            format!(
                "<br><small>Plafond HCSF brut : {}</small>",
                fmt_eur(env.bank_max_purchase_price)
            )
        } else {
            String::new()
        };
        env_rows.push_str(&format!(
            "<tr>
                <td><strong>{}</strong><br><small>{}</small></td>
                <td>{}</td>
                <td class='num'><strong>{}</strong>{}</td>
                <td class='num'>{}</td>
                <td class='num'>{}</td>
                <td class='num'>{} / m<br><small>+ {} ch. proprio</small></td>
                <td class='num'><strong>{} / m</strong><br><small>saut {}</small></td>
                <td class='num'>{} %<br><small>réel {} %</small></td>
            </tr>",
            esc(&env.title),
            esc(&env.subtitle),
            status,
            fmt_eur(env.max_purchase_price),
            bank_note,
            fmt_eur(env.notary_fees),
            fmt_eur(env.ptz_amount),
            fmt_eur(env.monthly_loan_payment + env.estimated_brs_fee),
            fmt_eur(env.estimated_owner_charges_monthly),
            fmt_eur(env.total_monthly_owner_cost),
            fmt_eur_signed(env.saut_de_charge),
            pct(env.debt_ratio_pct, 1),
            pct(env.total_effort_ratio_pct, 1)
        ));
    }

    let property_section = if let Some((listing, plan)) = property {
        let mut lines_html = String::new();
        for l in &plan.loan_lines {
            lines_html.push_str(&format!(
                "<tr><td>{}</td><td class='num'>{}</td><td class='num'>{} %</td><td class='num'>{}</td><td class='num'>{}</td></tr>",
                esc(&l.label),
                fmt_eur(l.principal),
                pct(l.nominal_rate_pct, 2),
                fmt_duration_months(l.duration_months),
                fmt_eur(l.initial_monthly_payment)
            ));
        }
        let brs_note = if plan.monthly_brs_fee > Decimal::ZERO {
            format!(
                "Redevance BRS {} {} · ",
                fmt_eur(plan.monthly_brs_fee),
                if plan.brs_fee_is_estimated {
                    "(est.)"
                } else {
                    "(annonce)"
                }
            )
        } else {
            String::new()
        };
        let energy_note = match (
            listing.annual_energy_cost_min,
            listing.annual_energy_cost_max,
            plan.monthly_energy_cost,
        ) {
            (Some(lo), Some(hi), Some(mo)) => format!(
                " · Facture énergie DPE : {}–{}/an (~{}/mois, total énergie incl. : {}/mois)",
                fmt_eur(lo),
                fmt_eur(hi),
                fmt_eur(mo),
                fmt_eur(plan.total_monthly_with_energy)
            ),
            (_, _, Some(mo)) => format!(
                " · Facture énergie DPE : ~{}/mois (total énergie incl. : {}/mois)",
                fmt_eur(mo),
                fmt_eur(plan.total_monthly_with_energy)
            ),
            _ => String::new(),
        };
        let mut neuf_parts = Vec::new();
        if let Some(ref d) = listing.delivery_date {
            if !d.trim().is_empty() {
                neuf_parts.push(format!("Livraison : {}", esc(d)));
            }
        }
        if let Some(ref st) = listing.construction_stage {
            if !st.trim().is_empty() {
                neuf_parts.push(format!("Avancement : {}", esc(st)));
            }
        }
        if !listing.eligibility_tags.is_empty() {
            neuf_parts.push(format!(
                "Éligibilité : {}",
                listing
                    .eligibility_tags
                    .iter()
                    .map(|t| esc(t))
                    .collect::<Vec<_>>()
                    .join(" · ")
            ));
        }
        let neuf_line = if !neuf_parts.is_empty() {
            format!(
                "<p style='font-size:12px;color:#18794e;margin:-6px 0 10px;'><strong>Programme neuf :</strong> {}</p>",
                neuf_parts.join(" · ")
            )
        } else {
            String::new()
        };
        let principal_taeg_note = if plan.principal_taeg_pct > Decimal::ZERO
            && (plan.principal_taeg_pct - plan.taeg_pct).abs() >= rust_decimal_macros::dec!(0.05)
        {
            format!(" (Prêt LBP seul : {} %)", pct(plan.principal_taeg_pct, 2))
        } else {
            String::new()
        };
        let warnings_html = if !plan.warnings.is_empty() {
            let items: String = plan
                .warnings
                .iter()
                .map(|w| format!("<li>{}</li>", esc(w)))
                .collect();
            format!(
                "<div style='background:#fdf5ef;border-left:3px solid #b54723;padding:8px 12px;border-radius:4px;margin:10px 0;font-size:12px;'><strong>Points d'attention financement :</strong><ul style='margin:4px 0 0;padding-left:18px;'>{}</ul></div>",
                items
            )
        } else {
            String::new()
        };
        format!(
            "<section class='block'>
                <h2>Plan de financement dédié au bien ciblé</h2>
                <p><strong>{}</strong> — {} ({}) · {} m² · DPE {} · {}</p>
                {}
                <div class='kpi-grid'>
                    <div class='kpi'><span>Prix du bien</span><strong>{}</strong></div>
                    <div class='kpi'><span>Frais de notaire</span><strong>{}</strong></div>
                    <div class='kpi'><span>Garantie ({})</span><strong>{}</strong></div>
                    <div class='kpi'><span>Coût total opération</span><strong>{}</strong></div>
                    <div class='kpi'><span>Mensualité crédit{}</span><strong>{} / mois</strong></div>
                    <div class='kpi'><span>Charges propriétaire</span><strong>{} / mois</strong></div>
                    <div class='kpi'><span>Coût mensuel TOUT COMPRIS</span><strong>{} / mois</strong></div>
                    <div class='kpi'><span>HCSF / Effort réel</span><strong>{} % / {} %</strong></div>
                </div>
                <p style='font-size:12px;color:#526275;margin:-8px 0 6px;'>Détail charges mensuelles : {}Taxe foncière {} · Copropriété {} · Assurance habitation MRH {} · Provision entretien {} · Reste à vivre réel : <strong>{} / mois</strong> · Vrai saut de charge vs locataire : <strong>{}/mois</strong>{}.</p>
                <p style='font-size:12px;color:#526275;margin:0 0 12px;'>TAEG global estimé : <strong>{} %</strong>{} ({}) · Économie en délégation d'assurance : <strong>{}</strong> ({}/mois).</p>
                {}
                <table>
                    <thead><tr><th>Ligne de financement</th><th class='num'>Capital</th><th class='num'>Taux</th><th class='num'>Durée</th><th class='num'>Échéance init.</th></tr></thead>
                    <tbody>{}</tbody>
                </table>
            </section>",
            esc(&listing.title),
            esc(&listing.commune),
            esc(&listing.postal_code),
            fr_num(listing.surface_m2, 1),
            esc(listing.dpe_letter.as_deref().unwrap_or("NC")),
            esc(listing
                .geo
                .resolved_address
                .as_deref()
                .unwrap_or("Adresse à confirmer")),
            neuf_line,
            fmt_eur(plan.purchase_price),
            fmt_eur(plan.notary_fees),
            esc(&plan.guarantee_label),
            fmt_eur(plan.guarantee_upfront),
            fmt_eur(plan.total_project_cost),
            if plan.monthly_brs_fee > Decimal::ZERO { " + BRS" } else { "" },
            fmt_eur(plan.monthly_credit_with_insurance + plan.monthly_brs_fee),
            fmt_eur(plan.total_owner_charges_monthly),
            fmt_eur(plan.total_monthly_housing_cost),
            pct(plan.debt_ratio_pct, 1),
            pct(plan.total_effort_ratio_pct, 1),
            brs_note,
            fmt_eur(plan.monthly_property_tax),
            fmt_eur(plan.monthly_copro_charges),
            fmt_eur(plan.monthly_home_insurance),
            fmt_eur(plan.monthly_maintenance),
            fmt_eur(plan.reste_a_vivre),
            fmt_eur_signed(plan.saut_de_charge),
            energy_note,
            pct(plan.taeg_pct, 2),
            principal_taeg_note,
            if plan.usury_ok { "usure OK" } else { "usure dépassée" },
            fmt_eur(plan.delegation_total_savings),
            fmt_eur(plan.delegation_monthly_savings),
            warnings_html,
            lines_html
        )
    } else {
        String::new()
    };

    let mut check_rows = String::new();
    for item in checklist {
        check_rows.push_str(&format!(
            "<tr><td>{}</td><td><strong>{}</strong><br><small>{}</small></td><td>{}</td><td>{}</td></tr>",
            if item.completed { "☑ Prêt" } else { "☐ À fournir" },
            esc(&item.label),
            esc(&item.details),
            esc(&item.stage),
            esc(&item.note)
        ));
    }

    let rfr_label = profile
        .rfr_n_minus_2
        .map(fmt_eur)
        .unwrap_or_else(|| "Non renseigné".to_string());
    let tenant_total = profile.current_rent + profile.current_tenant_insurance_monthly;
    let owner_base_charges = profile.owner_property_tax_monthly
        + profile.owner_copro_charges_monthly
        + profile.owner_home_insurance_monthly
        + profile.owner_maintenance_monthly;

    format!(
        r#"<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="UTF-8">
<title>Dossier Financement La Banque Postale — Maxence-Immo</title>
<style>
  body {{ font-family: 'Segoe UI', -apple-system, sans-serif; color: #132338; background: #fff; margin: 0; padding: 32px; line-height: 1.5; }}
  .sheet {{ max-width: 960px; margin: 0 auto; }}
  header {{ display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #132338; padding-bottom: 16px; margin-bottom: 24px; }}
  h1 {{ font-size: 22px; margin: 0 0 4px 0; letter-spacing: -0.02em; }}
  h2 {{ font-size: 15px; text-transform: uppercase; letter-spacing: 0.06em; color: #132338; border-bottom: 1px solid #e2e6ec; padding-bottom: 6px; margin: 24px 0 12px 0; }}
  .meta {{ text-align: right; font-size: 12px; color: #526275; }}
  .kpi-grid {{ display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin: 12px 0 18px 0; }}
  .kpi {{ background: #f7f6f2; border: 1px solid #e5e2d9; border-radius: 6px; padding: 10px 12px; }}
  .kpi span {{ display: block; font-size: 11px; color: #5a6778; text-transform: uppercase; letter-spacing: 0.04em; }}
  .kpi strong {{ display: block; font-size: 15px; margin-top: 2px; font-variant-numeric: tabular-nums; }}
  table {{ width: 100%; border-collapse: collapse; font-size: 12.5px; margin-bottom: 16px; }}
  th, td {{ padding: 8px 10px; border-bottom: 1px solid #e7eaf0; text-align: left; vertical-align: top; }}
  th {{ background: #f2f4f7; font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: #435368; }}
  .num {{ text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }}
  .tag {{ display: inline-block; padding: 2px 7px; border-radius: 99px; font-size: 11px; font-weight: 600; }}
  .tag.ok {{ background: #e6f4ed; color: #18794e; }}
  .tag.warn {{ background: #fdf1e8; color: #b54723; }}
  .actions {{ margin-bottom: 20px; display: flex; gap: 10px; }}
  .btn {{ background: #132338; color: #fff; border: none; padding: 9px 16px; border-radius: 6px; cursor: pointer; font-weight: 600; font-size: 13px; }}
  ul {{ margin: 8px 0; padding-left: 18px; font-size: 13px; }}
  footer {{ margin-top: 28px; padding-top: 12px; border-top: 1px solid #e2e6ec; font-size: 11px; color: #6b7888; }}
  @media print {{ .actions {{ display: none; }} body {{ padding: 12px; }} }}
</style>
</head>
<body>
<div class="sheet">
  <div class="actions">
    <button class="btn" onclick="window.print()">Imprimer / Enregistrer en PDF</button>
  </div>
  <header>
    <div>
      <h1>Dossier d'Étude de Financement Immobilier — La Banque Postale</h1>
      <div style="font-size:13px;color:#526275;">Emprunteur : <strong>{}</strong> · Primo-accédant · Résidence principale (1 chambre, Est Parisien)</div>
    </div>
    <div class="meta">
      Généré par <strong>Maxence-Immo</strong><br>
      Le {} · Normes HCSF & Barèmes 2026
    </div>
  </header>

  <section>
    <h2>1. Synthèse de la situation emprunteur &amp; charges propriétaire anticipées</h2>
    <div class="kpi-grid">
      <div class="kpi"><span>Revenu net mensuel (avant IR)</span><strong>{}</strong></div>
      <div class="kpi"><span>Coût locataire actuel (CC + MRH)</span><strong>{} / mois</strong></div>
      <div class="kpi"><span>Charges proprio anticipées (ancien)</span><strong>{} / mois</strong></div>
      <div class="kpi"><span>RFR N-2 (PTZ/BRS)</span><strong>{}</strong></div>
      <div class="kpi"><span>Épargne totale</span><strong>{}</strong></div>
      <div class="kpi"><span>Épargne de précaution conservée</span><strong>{}</strong></div>
      <div class="kpi"><span>Apport personnel mobilisable</span><strong>{}</strong></div>
      <div class="kpi"><span>Hypothèse LBP ({} ans)</span><strong>{} % + {} % ass.</strong></div>
    </div>
    <p style="font-size:12px;color:#526275;margin:-6px 0 12px;">Ventilation des charges propriétaire intégrées dans le budget : Taxe foncière {} · Copropriété {} (ancien) · Assurance habitation MRH {} · Provision entretien/travaux {}.</p>
  </section>

  {}

  <section>
    <h2>2. Capacité d'achat par scénario (4 enveloppes primo-accédant)</h2>
    <table>
      <thead>
        <tr>
          <th>Scénario</th>
          <th>Statut</th>
          <th class="num">Prix max prudent</th>
          <th class="num">Notaire</th>
          <th class="num">PTZ 0 %</th>
          <th class="num">Crédit + Ch.</th>
          <th class="num">Total logement</th>
          <th class="num">HCSF / Réel</th>
        </tr>
      </thead>
      <tbody>{}</tbody>
    </table>
  </section>

  <section>
    <h2>3. Points à aborder avec le conseiller La Banque Postale</h2>
    <ul>
      <li>Confirmer le taux proposé pour votre dossier et demander s'il existe une offre pour les primo-accédants ou les moins de 36 ans (d'autres banques en ont : Caisse d'Épargne, Banque Populaire, Crédit Agricole).</li>
      <li>Demander l'<strong>accord de principe</strong> et une <strong>attestation de financement</strong> avant la première offre d'achat (ils n'engagent pas la banque).</li>
      <li>Moins de 37 ans : demander la caution <strong>Crédit Logement Initio</strong>. La commission est prélevée en fin de prêt sur la somme restituée au lieu d'être payée au départ ; la participation au fonds mutuel de garantie, elle, se paie au départ.</li>
      <li>Comparer le contrat groupe <strong>CNP Assurances</strong> avec une <strong>délégation d'assurance</strong>, c'est-à-dire le contrat d'un autre assureur (impact direct sur le TAEG et le coût total).</li>
      <li>Négocier les frais de dossier et la suppression des <strong>IRA</strong> (Indemnités de Remboursement Anticipé) hors rachat concurrent.</li>
    </ul>
  </section>

  <section>
    <h2>4. Checklist des pièces justificatives LBP</h2>
    <table>
      <thead><tr><th>État</th><th>Pièce justificative</th><th>Étape</th><th>Notes</th></tr></thead>
      <tbody>{}</tbody>
    </table>
  </section>

  <footer>
    Document préparatoire généré localement par Maxence-Immo (calculs en arithmétique décimale exacte, barèmes 2026). Simulation indicative non contractuelle ; seule l'offre préalable émise par La Banque Postale fait foi.
  </footer>
</div>
</body>
</html>"#,
        esc(&profile.display_name),
        date_str,
        fmt_eur(profile.monthly_net_before_tax),
        fmt_eur(tenant_total),
        fmt_eur(owner_base_charges),
        rfr_label,
        fmt_eur(profile.total_savings),
        fmt_eur(profile.safety_cushion),
        fmt_eur(down_payment),
        profile.target_duration_years,
        pct(profile.lbp_nominal_rate_pct, 2),
        pct(profile.insurance_rate_pct, 2),
        fmt_eur(profile.owner_property_tax_monthly),
        fmt_eur(profile.owner_copro_charges_monthly),
        fmt_eur(profile.owner_home_insurance_monthly),
        fmt_eur(profile.owner_maintenance_monthly),
        property_section,
        env_rows,
        check_rows
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Points à aborder avec le conseiller : rien qui ne soit sourcé (pas de « bonification < 36 ans » prêtée à
    /// La Banque Postale), le vocabulaire de la feuille de route, et la formule Initio décrite exactement.
    #[test]
    fn advisor_talking_points_are_sourced_and_exact() {
        let html = render_feasibility_dossier_html(&BorrowerProfile::default(), &[], &[], None);
        assert!(
            !html.contains("bonification"),
            "bonification LBP non sourcée"
        );
        assert!(!html.contains("faisabilité financière"));
        assert!(html.contains("attestation de financement"));
        assert!(html.contains("commission est prélevée en fin de prêt sur la somme restituée"));
        assert!(!html.contains("Loi Lemoine"));
        assert!(html.contains("délégation d'assurance"));
    }
}
