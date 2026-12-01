use chrono::{DateTime, NaiveDate, Utc};
use rust_decimal::Decimal;
use rust_decimal_macros::dec;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Coordonnées géographiques WGS84 (EPSG:4326).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct CoordWgs84 {
    pub lat: f64,
    pub lon: f64,
}

/// Tranche d'âge de l'emprunteur (détermine bonification LBP < 36 ans et Crédit Logement Initio < 37 ans).
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AgeBracket {
    #[default]
    Under36,
    Age36,
    Over36,
}

/// Type de garantie bancaire retenue avec La Banque Postale.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum GuaranteeType {
    #[default]
    CreditLogementAuto,
    CreditLogementInitio,
    CreditLogementClassic,
    HypothequePpd,
}

fn default_tenant_insurance() -> Decimal {
    dec!(18)
}
fn default_owner_property_tax() -> Decimal {
    dec!(90)
}
fn default_owner_copro_charges() -> Decimal {
    dec!(150)
}
fn default_owner_home_insurance() -> Decimal {
    dec!(32)
}
fn default_owner_maintenance() -> Decimal {
    dec!(75)
}
fn default_true() -> bool {
    true
}

/// Profil financier local de l'emprunteur (100% privé, stocké dans SQLite local).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BorrowerProfile {
    pub display_name: String,
    /// Revenu mensuel net avant impôt sur le revenu (base légale HCSF 35%).
    pub monthly_net_before_tax: Decimal,
    /// Impôt sur le revenu prélevé à la source (€ / mois). Déduit du reste à vivre réel
    /// (le ratio HCSF 35 %, lui, se calcule réglementairement sur le revenu AVANT impôt).
    #[serde(default)]
    pub monthly_income_tax: Decimal,
    /// Mensualités de crédits déjà en cours.
    pub existing_monthly_debt: Decimal,
    /// Loyer actuel mensuel charges comprises (locataire).
    pub current_rent: Decimal,
    /// Assurance habitation locataire actuelle (€ / mois) pour comparer à coût logement réel équivalent.
    #[serde(default = "default_tenant_insurance")]
    pub current_tenant_insurance_monthly: Decimal,
    /// Taxe foncière mensuelle estimée en tant que propriétaire (€ / mois, lissée sur 12 mois).
    #[serde(default = "default_owner_property_tax")]
    pub owner_property_tax_monthly: Decimal,
    /// Charges de copropriété mensuelles estimées dans l'ancien (€ / mois ; -25 % retenu dans le neuf).
    #[serde(default = "default_owner_copro_charges")]
    pub owner_copro_charges_monthly: Decimal,
    /// Assurance habitation propriétaire occupant MRH (€ / mois).
    #[serde(default = "default_owner_home_insurance")]
    pub owner_home_insurance_monthly: Decimal,
    /// Provision mensuelle entretien & travaux (chaudière, équipements, fonds travaux ALUR ; -50 % dans le neuf décennale).
    #[serde(default = "default_owner_maintenance")]
    pub owner_maintenance_monthly: Decimal,
    /// Si vrai (recommandé), plafonne aussi la capacité d'emprunt pour que Crédit + Charges propriétaire <= 35 % (ou plafond perso).
    #[serde(default = "default_true")]
    pub include_owner_charges_in_capacity: bool,
    /// Plafond mensuel logement TOUT COMPRIS souhaité (€ / mois : crédit + BRS + TF + copro + MRH + entretien). Optionnel.
    #[serde(default)]
    pub max_total_housing_budget_monthly: Option<Decimal>,
    /// Épargne totale mobilisable (Livret A, LDDS, PEL, PEE...).
    pub total_savings: Decimal,
    /// Épargne de précaution à conserver après l'achat.
    pub safety_cushion: Decimal,
    /// Tranche d'âge (bonification jeune primo LBP < 36 ans & Initio < 37 ans).
    pub age_bracket: AgeBracket,
    /// Nombre d'occupants du logement (1 ou 2+).
    pub household_size: u8,
    /// Primo-accédant (toujours vrai par défaut ici, mais modifiable).
    pub is_first_time_buyer: bool,
    /// Revenu Fiscal de Référence N-2 (avis d'imposition — PTZ / TVA 5,5% / BRS).
    pub rfr_n_minus_2: Option<Decimal>,
    /// Salarié du secteur privé dans une entreprise >= 10 salariés (Action Logement 30 k€ à 1%).
    pub private_sector_action_logement: bool,
    /// Durée cible du prêt principal en années (15, 20, 25).
    pub target_duration_years: u16,
    /// Taux nominal annuel estimé ou proposé par le conseiller LBP (en %, ex: 3.35).
    pub lbp_nominal_rate_pct: Decimal,
    /// Taux annuel d'assurance emprunteur (groupe CNP LBP par défaut ~0.34%, ou délégation ~0.12%).
    pub insurance_rate_pct: Decimal,
    /// Taux annuel de délégation d'assurance pour la comparaison Loi Lemoine.
    pub delegation_insurance_rate_pct: Decimal,
    /// Frais de dossier La Banque Postale estimés (€).
    pub lbp_dossier_fees: Decimal,
    /// Type de garantie souhaité.
    pub guarantee_type: GuaranteeType,
    /// Vitesse de marche personnelle en km/h (défaut conservateur : 4.5 km/h).
    pub walking_speed_kmh: f64,
    /// Temps de marche maximal souhaité (minutes, défaut : 10).
    pub max_walk_minutes: u8,
    /// Surface Carrez minimale souhaitée pour le T2 (m²).
    pub min_surface_m2: f64,
    /// Exclure les passoires thermiques F/G du top recommandations.
    pub penalize_dpe_fg: bool,
    pub updated_at: DateTime<Utc>,
}

impl Default for BorrowerProfile {
    fn default() -> Self {
        Self {
            display_name: "Maxence".to_string(),
            monthly_net_before_tax: dec!(3200),
            monthly_income_tax: dec!(0),
            existing_monthly_debt: dec!(0),
            current_rent: dec!(950),
            current_tenant_insurance_monthly: default_tenant_insurance(),
            owner_property_tax_monthly: default_owner_property_tax(),
            owner_copro_charges_monthly: default_owner_copro_charges(),
            owner_home_insurance_monthly: default_owner_home_insurance(),
            owner_maintenance_monthly: default_owner_maintenance(),
            include_owner_charges_in_capacity: true,
            max_total_housing_budget_monthly: None,
            total_savings: dec!(45000),
            safety_cushion: dec!(6000),
            age_bracket: AgeBracket::Under36,
            household_size: 1,
            is_first_time_buyer: true,
            rfr_n_minus_2: Some(dec!(34000)),
            private_sector_action_logement: true,
            target_duration_years: 25,
            lbp_nominal_rate_pct: dec!(3.30),
            insurance_rate_pct: dec!(0.34),
            delegation_insurance_rate_pct: dec!(0.12),
            lbp_dossier_fees: dec!(1000),
            guarantee_type: GuaranteeType::CreditLogementAuto,
            walking_speed_kmh: 4.5,
            max_walk_minutes: 10,
            min_surface_m2: 34.0,
            penalize_dpe_fg: true,
            updated_at: Utc::now(),
        }
    }
}

/// Accumulateur de contrôles de bornes, avec des messages lisibles par l'utilisateur.
struct Checks(Vec<String>);

impl Checks {
    fn range(&mut self, label: &str, v: Decimal, min: Decimal, max: Decimal) {
        if v < min || v > max {
            self.0.push(format!("{} doit être compris entre {} et {} (reçu : {}).", label, min, max, v));
        }
    }
    fn positive_max(&mut self, label: &str, v: Decimal, max: Decimal) {
        if v <= Decimal::ZERO || v > max {
            self.0.push(format!("{} doit être strictement positif et au plus {} (reçu : {}).", label, max, v));
        }
    }
    fn range_f64(&mut self, label: &str, v: f64, min: f64, max: f64) {
        if !v.is_finite() || v < min || v > max {
            self.0.push(format!("{} doit être compris entre {} et {} (reçu : {}).", label, min, max, v));
        }
    }
    fn range_int(&mut self, label: &str, v: i64, min: i64, max: i64) {
        if v < min || v > max {
            self.0.push(format!("{} doit être compris entre {} et {} (reçu : {}).", label, min, max, v));
        }
    }
    fn finish(self) -> Result<(), String> {
        if self.0.is_empty() {
            Ok(())
        } else {
            Err(self.0.join(" "))
        }
    }
}

const MAX_MONTHLY_EUR: Decimal = dec!(1_000_000);
const MAX_STOCK_EUR: Decimal = dec!(100_000_000);

impl BorrowerProfile {
    /// Refuse les profils incohérents (valeurs négatives, taux absurdes…) AVANT tout calcul :
    /// sans ce contrôle, un taux de -5 % produisait des enveloppes « conformes » avec un TAEG de 0 %.
    pub fn validate(&self) -> Result<(), String> {
        let z = Decimal::ZERO;
        let mut c = Checks(Vec::new());
        if self.display_name.chars().count() > 200 {
            c.0.push("Le nom affiché ne doit pas dépasser 200 caractères.".to_string());
        }
        c.range("Le revenu mensuel net avant impôt", self.monthly_net_before_tax, z, MAX_MONTHLY_EUR);
        c.range("L'impôt mensuel prélevé à la source", self.monthly_income_tax, z, self.monthly_net_before_tax.max(z));
        c.range("Les crédits en cours", self.existing_monthly_debt, z, MAX_MONTHLY_EUR);
        c.range("Le loyer actuel", self.current_rent, z, MAX_MONTHLY_EUR);
        c.range("L'assurance habitation locataire", self.current_tenant_insurance_monthly, z, MAX_MONTHLY_EUR);
        c.range("La taxe foncière mensuelle", self.owner_property_tax_monthly, z, MAX_MONTHLY_EUR);
        c.range("Les charges de copropriété", self.owner_copro_charges_monthly, z, MAX_MONTHLY_EUR);
        c.range("L'assurance habitation propriétaire", self.owner_home_insurance_monthly, z, MAX_MONTHLY_EUR);
        c.range("La provision d'entretien", self.owner_maintenance_monthly, z, MAX_MONTHLY_EUR);
        if let Some(b) = self.max_total_housing_budget_monthly {
            c.range("Le budget logement tout compris", b, z, MAX_MONTHLY_EUR);
        }
        c.range("L'épargne totale", self.total_savings, z, MAX_STOCK_EUR);
        c.range("L'épargne de précaution", self.safety_cushion, z, MAX_STOCK_EUR);
        c.range_int("Le nombre d'occupants", self.household_size as i64, 1, 12);
        if let Some(rfr) = self.rfr_n_minus_2 {
            c.range("Le RFR N-2", rfr, z, MAX_STOCK_EUR);
        }
        c.range_int("La durée du prêt (ans)", self.target_duration_years as i64, 10, 25);
        c.positive_max("Le taux nominal LBP (%)", self.lbp_nominal_rate_pct, dec!(20));
        c.range("Le taux d'assurance emprunteur (%)", self.insurance_rate_pct, z, dec!(3));
        c.range("Le taux de délégation d'assurance (%)", self.delegation_insurance_rate_pct, z, dec!(3));
        c.range("Les frais de dossier LBP", self.lbp_dossier_fees, z, dec!(20000));
        c.range_f64("La vitesse de marche (km/h)", self.walking_speed_kmh, 2.0, 8.0);
        c.range_int("Le temps de marche maximal (min)", self.max_walk_minutes as i64, 1, 60);
        c.range_f64("La surface minimale (m²)", self.min_surface_m2, 9.0, 300.0);
        c.finish()
    }
}

impl Baremes2026 {
    /// Refuse les barèmes hors de toute plausibilité (saisie manuelle, import de sauvegarde ou synchronisation en ligne).
    pub fn validate(&self) -> Result<(), String> {
        let z = Decimal::ZERO;
        let mut c = Checks(Vec::new());
        c.positive_max("Le ratio HCSF", self.hcsf_max_debt_ratio, Decimal::ONE);
        c.positive_max("Le taux DMTO primo-accédant (%)", self.dmto_ancien_primo_pct, dec!(20));
        c.positive_max("Le taux DMTO standard (%)", self.dmto_ancien_standard_pct, dec!(20));
        c.positive_max("La taxe de publicité foncière neuf (%)", self.tpf_neuf_pct, dec!(10));
        c.range("Les débours notariaux", self.notary_debours_eur, z, dec!(50000));
        c.positive_max("Le taux d'usure < 10 ans (%)", self.usury_under_10y_pct, dec!(30));
        c.positive_max("Le taux d'usure 10 à 20 ans (%)", self.usury_10_to_20y_pct, dec!(30));
        c.positive_max("Le taux d'usure ≥ 20 ans (%)", self.usury_20y_plus_pct, dec!(30));
        c.range("Le taux effectif moyen ≥ 20 ans (%)", self.bdf_avg_rate_20y_plus_pct, z, dec!(30));
        for (label, v) in [
            ("Le plafond RFR BRS 1 pers.", self.brs_rfr_cap_1p),
            ("Le plafond RFR BRS 2 pers.", self.brs_rfr_cap_2p),
            ("Le plafond RFR BRS 3 pers.", self.brs_rfr_cap_3p),
            ("Le plafond RFR BRS 4 pers.", self.brs_rfr_cap_4p),
            ("Le plafond RFR BRS 5 pers.", self.brs_rfr_cap_5p),
            ("Le plafond RFR BRS 6 pers.", self.brs_rfr_cap_6p),
            ("Le plafond RFR BRS par personne supplémentaire", self.brs_rfr_cap_extra),
            ("Le plafond RFR TVA 5,5 % 1 pers.", self.tva55_rfr_cap_1p),
            ("Le plafond RFR TVA 5,5 % 2 pers.", self.tva55_rfr_cap_2p),
            ("Le plafond PLI Action Logement 1 pers.", self.action_logement_rfr_cap_1p),
            ("Le plafond PLI Action Logement 2 pers.", self.action_logement_rfr_cap_2p),
            ("Le plafond PLI Action Logement 3 pers.", self.action_logement_rfr_cap_3p),
            ("Le plafond PLI Action Logement 4 pers.", self.action_logement_rfr_cap_4p),
            ("Le plafond PLI Action Logement 5 pers.", self.action_logement_rfr_cap_5p),
            ("Le plafond PLI Action Logement 6 pers.", self.action_logement_rfr_cap_6p),
            ("Le plafond PLI Action Logement par personne supplémentaire", self.action_logement_rfr_cap_extra),
        ] {
            c.range(label, v, z, dec!(1_000_000));
        }
        c.positive_max("Le plafond de prix BRS zone A (€ HT/m²)", self.brs_price_cap_ht_m2_zone_a, dec!(50000));
        c.positive_max("Le plafond de prix BRS zone A bis (€ HT/m²)", self.brs_price_cap_ht_m2_zone_abis, dec!(50000));
        c.range("Le montant max du Prêt Action Logement", self.action_logement_max_eur, z, dec!(200000));
        c.range("Le taux du Prêt Action Logement (%)", self.action_logement_rate_pct, z, dec!(20));
        c.range_int("La durée max du Prêt Action Logement (mois)", self.action_logement_max_months as i64, 12, 300);
        c.range("Le reste à vivre minimal 1 pers.", self.min_reste_a_vivre_1p, z, dec!(100000));
        c.range("Le reste à vivre par personne supplémentaire", self.min_reste_a_vivre_extra_person, z, dec!(100000));
        c.range("Le taux FMG Crédit Logement (%)", self.credit_logement_fmg_rate_pct, z, dec!(5));
        c.range("La part fixe FMG Crédit Logement", self.credit_logement_fmg_fixed_eur, z, dec!(5000));
        c.range("Le taux de restitution du FMG (%)", self.credit_logement_refund_rate_pct, z, dec!(100));
        c.range("La commission Classic (part fixe)", self.credit_logement_classic_commission_fixed_eur, z, dec!(10000));
        c.range("La commission Classic (%)", self.credit_logement_classic_commission_rate_pct, z, dec!(5));
        c.range("Le plafond de commission Classic", self.credit_logement_classic_commission_cap_eur, z, dec!(10000));
        c.range("La commission Initio (part fixe)", self.credit_logement_initio_commission_fixed_eur, z, dec!(10000));
        c.range("La commission Initio (%)", self.credit_logement_initio_commission_rate_pct, z, dec!(5));
        c.range("La part fixe de l'hypothèque", self.hypotheque_fixed_eur, z, dec!(10000));
        c.range("Le taux d'hypothèque ancien (%)", self.hypotheque_ancien_rate_pct, z, dec!(5));
        c.range("Le taux d'hypothèque neuf (%)", self.hypotheque_neuf_rate_pct, z, dec!(5));
        c.finish()
    }
}

/// Barèmes réglementaires 2026 (éditables depuis l'interface).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Baremes2026 {
    /// Plafond HCSF légal (0.35 = 35%).
    pub hcsf_max_debt_ratio: Decimal,
    /// Taux DMTO total dans l'ancien pour primo-accédant (75/77/93/94) = 4,50 % + 1,20 % + 2,37 % × 4,50 % = 5,80665 %.
    pub dmto_ancien_primo_pct: Decimal,
    /// Taux DMTO total dans l'ancien hors primo-accédant (hausse 2025-2028) = 5,00 % + 1,20 % + 2,37 % × 5,00 % = 6,3185 %.
    pub dmto_ancien_standard_pct: Decimal,
    /// Taxe de publicité foncière neuf VEFA = 0.715%.
    pub tpf_neuf_pct: Decimal,
    /// Débours et formalités notariales forfaitaires (€).
    pub notary_debours_eur: Decimal,
    /// Taux d'usure Banque de France < 10 ans (%).
    pub usury_under_10y_pct: Decimal,
    /// Taux d'usure Banque de France 10 à < 20 ans (%).
    pub usury_10_to_20y_pct: Decimal,
    /// Taux d'usure Banque de France >= 20 ans (%).
    pub usury_20y_plus_pct: Decimal,
    /// Taux effectif moyen pratiqué Banque de France >= 20 ans (%, repère marché officiel).
    pub bdf_avg_rate_20y_plus_pct: Decimal,
    /// Plafonds RFR BRS / PSLA / TVA 5,5 % Zone A / A bis 2026 (Arrêté 24/02/2026 — ANIL).
    pub brs_rfr_cap_1p: Decimal,
    pub brs_rfr_cap_2p: Decimal,
    pub brs_rfr_cap_3p: Decimal,
    pub brs_rfr_cap_4p: Decimal,
    pub brs_rfr_cap_5p: Decimal,
    pub brs_rfr_cap_6p: Decimal,
    pub brs_rfr_cap_extra: Decimal,
    /// Plafonds de prix de vente HT/m² BRS & TVA 5,5 % ANRU (Zone A / Zone A bis, Arrêté 24/02/2026).
    pub brs_price_cap_ht_m2_zone_a: Decimal,
    pub brs_price_cap_ht_m2_zone_abis: Decimal,
    /// Plafond RFR TVA 5.5% ANRU 1 personne Zone A/A bis (€ — aligné PSLA par LFI 2026 art. 95).
    pub tva55_rfr_cap_1p: Decimal,
    /// Plafond RFR TVA 5.5% ANRU 2 personnes Zone A/A bis (€).
    pub tva55_rfr_cap_2p: Decimal,
    /// Montant max Prêt Action Logement (€).
    pub action_logement_max_eur: Decimal,
    /// Taux nominal Action Logement (%).
    pub action_logement_rate_pct: Decimal,
    /// Durée maximale réglementaire Prêt Accession Action Logement (mois — 300 = 25 ans).
    pub action_logement_max_months: u16,
    /// Plafonds de ressources PLI 2026 applicables au Prêt Accession Action Logement (Zone A / A bis).
    pub action_logement_rfr_cap_1p: Decimal,
    pub action_logement_rfr_cap_2p: Decimal,
    pub action_logement_rfr_cap_3p: Decimal,
    pub action_logement_rfr_cap_4p: Decimal,
    pub action_logement_rfr_cap_5p: Decimal,
    pub action_logement_rfr_cap_6p: Decimal,
    pub action_logement_rfr_cap_extra: Decimal,
    /// Reste à vivre minimal indicatif 1 personne Île-de-France (€).
    pub min_reste_a_vivre_1p: Decimal,
    /// Supplément reste à vivre par personne additionnelle (€).
    pub min_reste_a_vivre_extra_person: Decimal,
    /// Garantie Crédit Logement — ESTIMATIONS à ajuster avec l'offre LBP (pas de grille officielle publique).
    /// Participation au FMG = taux × capital + part fixe (≈ 2 010 € pour 200 000 € selon les simulateurs publics).
    pub credit_logement_fmg_rate_pct: Decimal,
    pub credit_logement_fmg_fixed_eur: Decimal,
    /// Part du FMG restituée en fin de prêt (60 à 80 % selon Crédit Logement ; 65 % retenu par prudence).
    pub credit_logement_refund_rate_pct: Decimal,
    /// Commission de caution barème Classic = part fixe + taux × capital, plafonnée.
    pub credit_logement_classic_commission_fixed_eur: Decimal,
    pub credit_logement_classic_commission_rate_pct: Decimal,
    pub credit_logement_classic_commission_cap_eur: Decimal,
    /// Commission de caution barème Initio (18-36 ans), différée et prélevée sur la restitution du FMG.
    pub credit_logement_initio_commission_fixed_eur: Decimal,
    pub credit_logement_initio_commission_rate_pct: Decimal,
    /// Hypothèque (estimation tous frais d'acte) = part fixe + taux × capital (ancien : HLSPD ex-PPD ; neuf : conventionnelle).
    pub hypotheque_fixed_eur: Decimal,
    pub hypotheque_ancien_rate_pct: Decimal,
    pub hypotheque_neuf_rate_pct: Decimal,
}

impl Default for Baremes2026 {
    fn default() -> Self {
        Self {
            hcsf_max_debt_ratio: dec!(0.35),
            dmto_ancien_primo_pct: dec!(5.80665),
            dmto_ancien_standard_pct: dec!(6.3185),
            tpf_neuf_pct: dec!(0.715),
            notary_debours_eur: dec!(1200),
            usury_under_10y_pct: dec!(4.09),
            usury_10_to_20y_pct: dec!(4.68),
            usury_20y_plus_pct: dec!(5.40),
            bdf_avg_rate_20y_plus_pct: dec!(4.05),
            brs_rfr_cap_1p: dec!(38844),
            brs_rfr_cap_2p: dec!(58057),
            brs_rfr_cap_3p: dec!(76105),
            brs_rfr_cap_4p: dec!(90863),
            brs_rfr_cap_5p: dec!(108107),
            brs_rfr_cap_6p: dec!(121650),
            brs_rfr_cap_extra: dec!(13557),
            brs_price_cap_ht_m2_zone_a: dec!(4423),
            brs_price_cap_ht_m2_zone_abis: dec!(5837),
            tva55_rfr_cap_1p: dec!(38844),
            tva55_rfr_cap_2p: dec!(58057),
            action_logement_max_eur: dec!(30000),
            action_logement_rate_pct: dec!(1.00),
            action_logement_max_months: 300,
            action_logement_rfr_cap_1p: dec!(43953),
            action_logement_rfr_cap_2p: dec!(65691),
            action_logement_rfr_cap_3p: dec!(78963),
            action_logement_rfr_cap_4p: dec!(94585),
            action_logement_rfr_cap_5p: dec!(111971),
            action_logement_rfr_cap_6p: dec!(126001),
            action_logement_rfr_cap_extra: dec!(14039),
            min_reste_a_vivre_1p: dec!(950),
            min_reste_a_vivre_extra_person: dec!(400),
            credit_logement_fmg_rate_pct: dec!(1.00),
            credit_logement_fmg_fixed_eur: dec!(10),
            credit_logement_refund_rate_pct: dec!(65),
            credit_logement_classic_commission_fixed_eur: dec!(300),
            credit_logement_classic_commission_rate_pct: dec!(0.175),
            credit_logement_classic_commission_cap_eur: dec!(650),
            credit_logement_initio_commission_fixed_eur: dec!(300),
            credit_logement_initio_commission_rate_pct: dec!(0.22),
            hypotheque_fixed_eur: dec!(450),
            hypotheque_ancien_rate_pct: dec!(0.95),
            hypotheque_neuf_rate_pct: dec!(1.55),
        }
    }
}

/// Pondérations du moteur de scoring (somme normalisée à 100).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScoringWeights {
    pub transit: u8,
    pub finance: u8,
    pub dvf_value: u8,
    pub quality: u8,
    pub risks: u8,
}

impl Default for ScoringWeights {
    fn default() -> Self {
        Self {
            transit: 25,
            finance: 25,
            dvf_value: 20,
            quality: 20,
            risks: 10,
        }
    }
}

/// Catégorie d'enveloppe d'achat (4 scénarios primo-accédant Est parisien).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EnvelopeKind {
    AncienPrimo,
    NeufVefa,
    NeufTva55,
    NeufBrs,
}

/// Ligne de prêt individuel dans un montage multi-lignes lissé.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoanLineSummary {
    pub label: String,
    pub principal: Decimal,
    pub nominal_rate_pct: Decimal,
    pub duration_months: u16,
    pub deferment_months: u16,
    pub initial_monthly_payment: Decimal,
    pub total_interest: Decimal,
}

/// Résumé d'un palier de mensualité dans un montage lissé.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PaymentStep {
    pub from_month: u16,
    pub to_month: u16,
    pub principal_loan_payment: Decimal,
    pub ptz_payment: Decimal,
    pub action_logement_payment: Decimal,
    pub insurance_payment: Decimal,
    pub brs_ground_rent: Decimal,
    pub total_monthly_outflow: Decimal,
}

/// Résultat d'une enveloppe de financement complète.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FinancingEnvelope {
    pub kind: EnvelopeKind,
    pub title: String,
    pub subtitle: String,
    pub eligible: bool,
    pub ineligibility_reason: Option<String>,
    /// Prix d'achat net vendeur / TTC promoteur maximal atteignable.
    pub max_purchase_price: Decimal,
    /// Frais de notaire détaillés.
    pub notary_fees: Decimal,
    pub notary_emoluments_ttc: Decimal,
    pub notary_taxes: Decimal,
    /// Frais de garantie (Crédit Logement Initio/Classic ou Hypothèque).
    pub guarantee_upfront: Decimal,
    pub guarantee_estimated_refund: Decimal,
    pub guarantee_label: String,
    /// Frais de dossier LBP.
    pub dossier_fees: Decimal,
    /// Apport personnel mobilisé (hors épargne de sécurité).
    pub down_payment_used: Decimal,
    /// Capital total emprunté (Prêt principal + PTZ + Action Logement).
    pub total_borrowed: Decimal,
    pub ptz_amount: Decimal,
    pub ptz_tranche: Option<u8>,
    pub action_logement_amount: Decimal,
    /// Mensualité maximale lissée (assurance incluse, hors redevance BRS).
    pub monthly_loan_payment: Decimal,
    /// Redevance foncière mensuelle estimée (uniquement BRS).
    pub estimated_brs_fee: Decimal,
    /// Détail des charges propriétaire récurrentes anticipées pour ce scénario (€ / mois).
    #[serde(default)]
    pub owner_property_tax_monthly: Decimal,
    #[serde(default)]
    pub owner_copro_charges_monthly: Decimal,
    #[serde(default)]
    pub owner_home_insurance_monthly: Decimal,
    #[serde(default)]
    pub owner_maintenance_monthly: Decimal,
    /// Total mensuel des charges propriétaire (TF + Copro + MRH + Entretien).
    #[serde(default)]
    pub estimated_owner_charges_monthly: Decimal,
    /// Coût logement mensuel réel TOUT COMPRIS (crédit + assurance + BRS + charges propriétaire).
    #[serde(default)]
    pub total_monthly_owner_cost: Decimal,
    /// Taux d'endettement bancaire HCSF (% — crédit + crédits en cours + BRS).
    pub debt_ratio_pct: Decimal,
    /// Taux d'effort logement réel tout compris (% — crédit + crédits en cours + BRS + charges propriétaire).
    #[serde(default)]
    pub total_effort_ratio_pct: Decimal,
    /// Reste à vivre mensuel réel après mensualité ET charges propriétaire (€).
    pub reste_a_vivre: Decimal,
    /// Saut de charge réel tout compris vs coût locataire actuel (loyer CC + MRH locataire) (€).
    pub saut_de_charge: Decimal,
    /// Prix maximal théorique au plafond bancaire HCSF pur (avant bridage par les charges propriétaire).
    #[serde(default)]
    pub bank_max_purchase_price: Decimal,
    /// Explication du facteur limitant effectif de cette enveloppe.
    #[serde(default)]
    pub capacity_limiting_factor: String,
    /// TAEG réglementaire global estimé (%).
    pub taeg_pct: Decimal,
    /// TAEG réglementaire du Prêt Principal LBP seul (%, contrôle légal Art. L314-6 Code conso).
    #[serde(default)]
    pub principal_taeg_pct: Decimal,
    /// Plafond taux d'usure applicable (%).
    pub usury_cap_pct: Decimal,
    pub usury_ok: bool,
    /// Coût total du crédit (intérêts + assurance + frais).
    pub total_credit_cost: Decimal,
    /// Économie estimée en passant en délégation d'assurance (Loi Lemoine).
    pub delegation_total_savings: Decimal,
    pub loan_lines: Vec<LoanLineSummary>,
    pub steps: Vec<PaymentStep>,
    pub yearly_amortization: Vec<YearlyAmortizationPoint>,
    pub advisor_notes: Vec<String>,
}

/// Point annuel pour le graphique d'amortissement.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct YearlyAmortizationPoint {
    pub year: u16,
    pub remaining_principal: Decimal,
    pub cumulative_interest: Decimal,
    pub cumulative_principal_paid: Decimal,
}

/// Plan de financement calculé pour un bien immobilier précis.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PropertyFinancingPlan {
    pub listing_id: String,
    pub purchase_price: Decimal,
    pub envelope_kind: EnvelopeKind,
    pub financeable: bool,
    pub notary_fees: Decimal,
    pub guarantee_upfront: Decimal,
    pub guarantee_label: String,
    pub dossier_fees: Decimal,
    pub total_project_cost: Decimal,
    pub down_payment_used: Decimal,
    pub total_borrowed: Decimal,
    pub ptz_amount: Decimal,
    pub action_logement_amount: Decimal,
    pub monthly_credit_with_insurance: Decimal,
    pub monthly_copro_charges: Decimal,
    pub monthly_property_tax: Decimal,
    #[serde(default)]
    pub monthly_home_insurance: Decimal,
    #[serde(default)]
    pub monthly_maintenance: Decimal,
    #[serde(default)]
    pub total_owner_charges_monthly: Decimal,
    #[serde(default)]
    pub copro_is_estimated: bool,
    #[serde(default)]
    pub tax_is_estimated: bool,
    pub monthly_brs_fee: Decimal,
    #[serde(default)]
    pub brs_fee_is_estimated: bool,
    pub total_monthly_housing_cost: Decimal,
    #[serde(default)]
    pub monthly_energy_cost: Option<Decimal>,
    #[serde(default)]
    pub total_monthly_with_energy: Decimal,
    pub debt_ratio_pct: Decimal,
    #[serde(default)]
    pub total_effort_ratio_pct: Decimal,
    #[serde(default = "default_true")]
    pub budget_ok: bool,
    pub reste_a_vivre: Decimal,
    pub saut_de_charge: Decimal,
    pub taeg_pct: Decimal,
    #[serde(default)]
    pub principal_taeg_pct: Decimal,
    pub usury_ok: bool,
    pub delegation_monthly_savings: Decimal,
    pub delegation_total_savings: Decimal,
    pub loan_lines: Vec<LoanLineSummary>,
    pub warnings: Vec<String>,
}

/// Horizon de mise en service d'une gare.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum StationHorizon {
    EnService,
    Automne2027,
    Horizon2028_2029,
    Horizon2031,
}

/// Niveau de risque inondation PPRI Marne/Seine de la zone gare.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum FloodRiskLevel {
    Faible,
    Modere,
    EleveMarneSeine,
}

/// Gare du référentiel Est & Sud parisien (RER A, métros M1/M7/M8/M9/M11/M14, GPE M15 Sud / M15 Est).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Station {
    pub id: String,
    pub name: String,
    pub commune: String,
    #[serde(default)]
    pub commune_slug: String,
    #[serde(default)]
    pub seloger_location_ids: Vec<String>,
    pub department: String,
    pub postal_code: String,
    pub coord: CoordWgs84,
    pub lines: Vec<String>,
    pub has_rer_a: bool,
    pub has_gpe: bool,
    pub is_interchange_rer_a_gpe: bool,
    pub has_existing_rail_today: bool,
    pub existing_connections: Vec<String>,
    pub horizon: StationHorizon,
    pub horizon_label: String,
    /// Temps de trajet estimé vers Paris Centre (Châtelet / Nation) en minutes.
    pub minutes_to_paris_center: u16,
    /// Prix médian (€/m²) des ventes de T2 anciens DVF 2024-2025 dans le rayon `dvf_radius_m` autour de la gare.
    pub median_t2_price_per_m2: Decimal,
    /// 1er quartile (€/m²) de ces ventes : un quart des T2 se sont vendus moins cher.
    #[serde(default)]
    pub dvf_t2_q1_price_per_m2: Decimal,
    /// 3e quartile (€/m²) de ces ventes : un quart des T2 se sont vendus plus cher.
    #[serde(default)]
    pub dvf_t2_q3_price_per_m2: Decimal,
    /// Nombre de ventes de T2 anciens DVF 2024-2025 dans le rayon (liquidité du marché, sur 2 ans).
    pub dvf_t2_sample_count: u32,
    /// Rayon de l'échantillon DVF en mètres (1 000 m, élargi à 1 500 puis 2 000 m si moins de 20 ventes).
    #[serde(default)]
    pub dvf_radius_m: u32,
    /// Point de vigilance hors inondation (bruit aérien, absence de logements, prix hors budget…). Vide si aucun.
    #[serde(default)]
    pub vigilance_note: String,
    pub flood_risk: FloodRiskLevel,
    pub flood_note: String,
    /// Présence fréquente de programmes neufs TVA 5,5 % / BRS à proximité.
    pub has_anru_tva55_or_brs: bool,
    /// Polygone GeoJSON de l'isochrone 10 min à pied (IGN BD TOPO mis en cache).
    pub isochrone_10m_geojson: Option<serde_json::Value>,
    pub isochrone_source: String,
}

/// Classement stratégique d'une gare croisée avec le budget de l'utilisateur.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StationOpportunity {
    pub station: Station,
    pub score: u8,
    pub buyable_m2_ancien: f64,
    pub buyable_m2_neuf: f64,
    pub buyable_m2_brs: Option<f64>,
    pub accessible_ancien: bool,
    pub accessible_neuf: bool,
    pub accessible_brs: bool,
    pub highlights: Vec<String>,
    pub cautions: Vec<String>,
}

/// Type de bien / programme.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PropertyType {
    #[default]
    Ancien,
    NeufVefa,
    NeufTva55,
    NeufBrs,
}

/// Niveau de certitude géographique d'une annonce (pipeline à 4 niveaux).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AddressConfidence {
    Exact,
    AdemeResolved,
    MultipleCandidates,
    Approximate,
}

/// Candidat d'adresse issu du croisement ADEME DPE.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AdemeCandidate {
    pub numero_dpe: String,
    pub address_ban: String,
    pub postal_code: String,
    pub coord: CoordWgs84,
    pub surface_m2: f64,
    pub dpe_letter: String,
    #[serde(default)]
    pub ges_letter: Option<String>,
    pub conso_kwh: Option<f64>,
    pub ges_kg: Option<f64>,
    pub date_dpe: Option<String>,
    pub floor: Option<String>,
    #[serde(default)]
    pub construction_year: Option<u16>,
    #[serde(default)]
    pub construction_period: Option<String>,
    #[serde(default)]
    pub heating_energy: Option<String>,
    #[serde(default)]
    pub heating_mode: Option<String>,
    #[serde(default)]
    pub match_reasons: Vec<String>,
    pub match_score_pct: u8,
    pub walk_minutes_nearest: Option<f64>,
    pub nearest_station_name: Option<String>,
}

/// Résultat complet d'enrichissement géospatial d'une annonce.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GeoResolution {
    pub confidence: AddressConfidence,
    pub confidence_label: String,
    pub resolved_address: Option<String>,
    pub coord: Option<CoordWgs84>,
    pub nearest_station_id: Option<String>,
    pub nearest_station_name: Option<String>,
    pub nearest_station_lines: Vec<String>,
    pub walk_minutes: Option<f64>,
    pub walk_distance_m: Option<u32>,
    pub walk_minutes_min: Option<f64>,
    pub walk_minutes_max: Option<f64>,
    pub within_10_min: Option<bool>,
    pub route_geojson: Option<serde_json::Value>,
    pub ademe_candidates: Vec<AdemeCandidate>,
    pub georisques_flood_alert: bool,
    pub georisques_summary: Option<String>,
}

/// Détail du score /100 d'une annonce.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ListingScore {
    pub total: u8,
    pub transit_score: u8,
    pub finance_score: u8,
    pub dvf_score: u8,
    pub quality_score: u8,
    pub risk_score: u8,
    pub verdict: String,
    pub strengths: Vec<String>,
    pub warnings: Vec<String>,
    pub phone_questions: Vec<String>,
}

/// Statut utilisateur de suivi d'une annonce.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ListingStatus {
    #[default]
    Nouveau,
    AAppeler,
    Visite,
    Favori,
    Ecarte,
}

/// Entrée d'historique de prix pour détecter les baisses.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PriceHistoryEntry {
    pub price: Decimal,
    pub observed_at: DateTime<Utc>,
    pub source: String,
}

/// Annonce immobilière complète stockée et enrichie.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Listing {
    pub id: String,
    pub fingerprint: String,
    pub title: String,
    pub url: Option<String>,
    pub source_portal: String,
    pub property_type: PropertyType,
    pub price: Decimal,
    pub surface_m2: f64,
    pub rooms: Option<u8>,
    pub bedrooms: Option<u8>,
    pub is_valid_one_bedroom: bool,
    pub one_bedroom_note: String,
    pub commune: String,
    pub postal_code: String,
    pub raw_address: Option<String>,
    pub dpe_letter: Option<String>,
    pub dpe_kwh: Option<f64>,
    pub ges_letter: Option<String>,
    pub ges_kg: Option<f64>,
    pub dpe_number: Option<String>,
    pub dpe_date: Option<String>,
    pub floor: Option<String>,
    pub construction_year: Option<u16>,
    #[serde(default)]
    pub heating_type: Option<String>,
    #[serde(default)]
    pub property_condition: Option<String>,
    #[serde(default)]
    pub delivery_date: Option<String>,
    #[serde(default)]
    pub construction_stage: Option<String>,
    #[serde(default)]
    pub eligibility_tags: Vec<String>,
    pub has_balcony_or_terrace: bool,
    pub has_elevator: Option<bool>,
    pub has_parking: bool,
    pub monthly_copro_charges: Option<Decimal>,
    pub annual_property_tax: Option<Decimal>,
    /// Vrai lorsque `annual_property_tax` provient d'une estimation automatique DGFiP (et non d'une valeur réelle de l'annonce ou saisie).
    #[serde(default)]
    pub annual_property_tax_is_estimated: bool,
    pub monthly_brs_fee: Option<Decimal>,
    #[serde(default)]
    pub annual_energy_cost_min: Option<Decimal>,
    #[serde(default)]
    pub annual_energy_cost_max: Option<Decimal>,
    pub description: Option<String>,
    pub image_url: Option<String>,
    pub status: ListingStatus,
    pub user_notes: String,
    pub price_history: Vec<PriceHistoryEntry>,
    pub alternate_urls: Vec<String>,
    pub dvf_local_median_m2: Option<Decimal>,
    pub dvf_diff_pct: Option<f64>,
    pub geo: GeoResolution,
    pub financing: Option<PropertyFinancingPlan>,
    pub score: ListingScore,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// Charge utile envoyée par l'extension Web Chrome ou le formulaire manuel.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IngestListingPayload {
    pub title: String,
    pub url: Option<String>,
    pub source_portal: String,
    #[serde(default)]
    pub property_type: PropertyType,
    pub price: Decimal,
    pub surface_m2: f64,
    pub rooms: Option<u8>,
    pub bedrooms: Option<u8>,
    pub commune: String,
    pub postal_code: String,
    pub raw_address: Option<String>,
    pub coord: Option<CoordWgs84>,
    /// Vrai uniquement si `coord` correspond à une adresse exacte vérifiée (et non au cercle approximatif Leboncoin/SeLoger).
    #[serde(default)]
    pub coord_is_exact: bool,
    pub dpe_letter: Option<String>,
    pub dpe_kwh: Option<f64>,
    pub ges_letter: Option<String>,
    pub ges_kg: Option<f64>,
    pub dpe_number: Option<String>,
    pub dpe_date: Option<String>,
    pub floor: Option<String>,
    pub construction_year: Option<u16>,
    #[serde(default)]
    pub heating_type: Option<String>,
    #[serde(default)]
    pub property_condition: Option<String>,
    #[serde(default)]
    pub delivery_date: Option<String>,
    #[serde(default)]
    pub construction_stage: Option<String>,
    #[serde(default)]
    pub eligibility_tags: Vec<String>,
    #[serde(default)]
    pub has_balcony_or_terrace: bool,
    pub has_elevator: Option<bool>,
    #[serde(default)]
    pub has_parking: bool,
    pub monthly_copro_charges: Option<Decimal>,
    pub annual_property_tax: Option<Decimal>,
    pub monthly_brs_fee: Option<Decimal>,
    #[serde(default)]
    pub annual_energy_cost_min: Option<Decimal>,
    #[serde(default)]
    pub annual_energy_cost_max: Option<Decimal>,
    pub description: Option<String>,
    pub image_url: Option<String>,
}

/// Pièce justificative de la checklist La Banque Postale.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChecklistItem {
    pub id: String,
    pub category: String,
    pub label: String,
    pub details: String,
    pub stage: String,
    pub completed: bool,
    pub note: String,
}

/// État d'une étape de la feuille de route.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct RoadmapStepState {
    #[serde(default)]
    pub done: bool,
    /// Date de réalisation (AAAA-MM-JJ), renseignée par l'interface.
    #[serde(default)]
    pub done_at: Option<String>,
    #[serde(default)]
    pub note: String,
}

/// Avancement de la feuille de route personnelle (onglet « Feuille de route »).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct RoadmapProgress {
    /// Date de démarrage de la feuille de route (AAAA-MM-JJ) : point d'ancrage fixe des premières échéances,
    /// pour qu'elles ne glissent pas jour après jour.
    #[serde(default)]
    pub start_date: Option<String>,
    /// Date cible de signature de l'acte authentique (AAAA-MM-JJ) ; vide = calculée par l'interface.
    #[serde(default)]
    pub target_date: Option<String>,
    /// Piste suivie : `auto`, `ancien`, `neuf` ou `brs`.
    #[serde(default)]
    pub route: Option<String>,
    /// État de chaque étape, par identifiant stable.
    #[serde(default)]
    pub steps: BTreeMap<String, RoadmapStepState>,
    #[serde(default)]
    pub updated_at: Option<DateTime<Utc>>,
}

impl RoadmapProgress {
    pub const MAX_STEPS: usize = 200;
    pub const MAX_NOTE_CHARS: usize = 4000;

    /// Refuse toute donnée hors format (identifiants, dates, tailles) avant enregistrement.
    pub fn validate(&self) -> Result<(), String> {
        fn check_date(raw: &str, what: &str) -> Result<(), String> {
            let d = NaiveDate::parse_from_str(raw, "%Y-%m-%d")
                .map_err(|_| format!("{what} invalide : « {raw} » (format attendu AAAA-MM-JJ)."))?;
            let min = NaiveDate::from_ymd_opt(2024, 1, 1).expect("date fixe");
            let max = NaiveDate::from_ymd_opt(2040, 12, 31).expect("date fixe");
            if d < min || d > max {
                return Err(format!("{what} hors limites : {raw}."));
            }
            Ok(())
        }
        if let Some(t) = self.target_date.as_deref().filter(|t| !t.is_empty()) {
            check_date(t, "Date cible")?;
        }
        if let Some(s) = self.start_date.as_deref().filter(|s| !s.is_empty()) {
            check_date(s, "Date de départ")?;
        }
        if let Some(r) = self.route.as_deref() {
            if !matches!(r, "auto" | "ancien" | "neuf" | "brs") {
                return Err(format!("Piste inconnue : « {r} »."));
            }
        }
        if self.steps.len() > Self::MAX_STEPS {
            return Err(format!(
                "Trop d'étapes ({} > {}).",
                self.steps.len(),
                Self::MAX_STEPS
            ));
        }
        for (id, step) in &self.steps {
            let id_ok = !id.is_empty()
                && id.len() <= 48
                && id
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
            if !id_ok {
                return Err(format!("Identifiant d'étape invalide : « {id} »."));
            }
            if step.note.chars().count() > Self::MAX_NOTE_CHARS {
                return Err(format!(
                    "Note trop longue pour l'étape {id} (max {} caractères).",
                    Self::MAX_NOTE_CHARS
                ));
            }
            if let Some(d) = step.done_at.as_deref().filter(|d| !d.is_empty()) {
                check_date(d, "Date de réalisation")?;
            }
        }
        Ok(())
    }
}

/// Fichier de sauvegarde complet exportable / réimportable (versionné).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupBundle {
    pub schema_version: u32,
    pub app_name: String,
    pub exported_at: DateTime<Utc>,
    pub profile: BorrowerProfile,
    pub baremes: Baremes2026,
    pub weights: ScoringWeights,
    pub listings: Vec<Listing>,
    pub checklist: Vec<ChecklistItem>,
    pub cached_isochrones: Vec<CachedStationIsochrone>,
    /// Avancement de la feuille de route (absent des sauvegardes antérieures à v0.5 : vide par défaut).
    #[serde(default)]
    pub roadmap: RoadmapProgress,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CachedStationIsochrone {
    pub station_id: String,
    pub isochrone_10m_geojson: serde_json::Value,
    pub source: String,
    pub updated_at: DateTime<Utc>,
}

#[cfg(test)]
#[allow(clippy::field_reassign_with_default)]
mod tests {
    use super::*;

    #[test]
    fn roadmap_progress_validation_rejects_malformed_input() {
        let mut ok = RoadmapProgress {
            target_date: Some("2027-06-30".into()),
            route: Some("brs".into()),
            ..Default::default()
        };
        ok.steps
            .insert("compromis-conditions".into(), RoadmapStepState::default());
        assert!(ok.validate().is_ok());

        let mut bad = ok.clone();
        bad.target_date = Some("30/06/2027".into());
        assert!(bad.validate().is_err());
        bad.target_date = Some("1999-01-01".into());
        assert!(bad.validate().is_err());

        let mut bad = ok.clone();
        bad.start_date = Some("2026-13-01".into());
        assert!(bad.validate().is_err());

        let mut bad = ok.clone();
        bad.route = Some("viager".into());
        assert!(bad.validate().is_err());

        let mut bad = ok.clone();
        bad.steps
            .insert("<script>".into(), RoadmapStepState::default());
        assert!(bad.validate().is_err());

        let mut bad = ok.clone();
        bad.steps.insert(
            "note-longue".into(),
            RoadmapStepState {
                note: "x".repeat(RoadmapProgress::MAX_NOTE_CHARS + 1),
                ..Default::default()
            },
        );
        assert!(bad.validate().is_err());

        let mut bad = ok.clone();
        for i in 0..=RoadmapProgress::MAX_STEPS {
            bad.steps
                .insert(format!("e{i}"), RoadmapStepState::default());
        }
        assert!(bad.validate().is_err());
    }

    #[test]
    fn default_profile_and_baremes_are_valid() {
        assert!(BorrowerProfile::default().validate().is_ok());
        assert!(Baremes2026::default().validate().is_ok());
    }

    #[test]
    fn absurd_profiles_are_rejected_with_readable_messages() {
        let mut p = BorrowerProfile::default();
        p.lbp_nominal_rate_pct = dec!(-5);
        p.insurance_rate_pct = dec!(-1);
        p.target_duration_years = 0;
        p.household_size = 0;
        let err = p.validate().unwrap_err();
        assert!(err.contains("taux nominal"));
        assert!(err.contains("assurance emprunteur"));
        assert!(err.contains("durée du prêt"));
        assert!(err.contains("occupants"));

        let mut p = BorrowerProfile::default();
        p.monthly_income_tax = p.monthly_net_before_tax + dec!(1);
        assert!(p.validate().is_err(), "impôt supérieur au revenu");
    }

    #[test]
    fn absurd_baremes_are_rejected() {
        let mut b = Baremes2026::default();
        b.hcsf_max_debt_ratio = dec!(2);
        assert!(b.validate().unwrap_err().contains("ratio HCSF"));
        let mut b = Baremes2026::default();
        b.usury_20y_plus_pct = Decimal::ZERO;
        assert!(b.validate().is_err());
        let mut b = Baremes2026::default();
        b.action_logement_max_months = 600;
        assert!(b.validate().is_err());
    }
}
