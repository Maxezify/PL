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

/// Composition du foyer : fixe la « catégorie de ménage » des plafonds de ressources PSLA / BRS / TVA 5,5 %
/// (arrêté du 29/07/1987, ANIL 2026) et du logement intermédiaire (plafonds du Prêt Accession Action Logement).
/// Le PTZ, lui, ne compte que le nombre d'occupants.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum HouseholdComposition {
    /// Personne seule, couple, ou couple avec enfants : catégorie = nombre d'occupants.
    #[default]
    Standard,
    /// Personne seule avec une ou plusieurs personnes à charge : une catégorie au-dessus du nombre d'occupants
    /// (PSLA / BRS / TVA 5,5 % et logement intermédiaire).
    SingleParent,
    /// Jeune ménage : couple (marié, pacsé ou en concubinage) sans personne à charge dont la somme des âges est
    /// de 55 ans au plus. Catégorie 3 pour PSLA / BRS / TVA 5,5 % ; ligne « couple » pour le logement intermédiaire.
    YoungCouple,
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
    /// Adresse e-mail de contact (facultative), reprise dans la signature des courriers types de la feuille de
    /// route. Reste sur votre PC comme le reste du profil.
    #[serde(default)]
    pub contact_email: String,
    /// Téléphone de contact (facultatif), même usage ; mis en forme par [`normalize_phone`].
    #[serde(default)]
    pub contact_phone: String,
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
    /// Composition du foyer (jeune ménage, parent isolé) pour les catégories de ménage des plafonds de ressources.
    #[serde(default)]
    pub household_composition: HouseholdComposition,
    /// Primo-accédant (toujours vrai par défaut ici, mais modifiable).
    pub is_first_time_buyer: bool,
    /// Revenu Fiscal de Référence N-2 (avis d'imposition — PTZ / TVA 5,5% / BRS).
    pub rfr_n_minus_2: Option<Decimal>,
    /// Salarié du secteur privé dans une entreprise >= 10 salariés (Action Logement 30 k€ à 1%).
    pub private_sector_action_logement: bool,
    /// Montant du prêt Action Logement accordé par écrit, noté dans la feuille de route : il remplace le plafond
    /// estimé par les barèmes dans tous les calculs. Aucun champ de l'onglet Crédit ne le modifie : il suit
    /// l'information recueillie (vide tant qu'aucun accord n'est noté, ou si elle est effacée).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action_logement_granted_eur: Option<Decimal>,
    /// Durée cible du prêt principal en années (15, 20, 25).
    pub target_duration_years: u16,
    /// Taux nominal annuel estimé ou proposé par le conseiller LBP (en %, ex: 3.35).
    pub lbp_nominal_rate_pct: Decimal,
    /// Taux annuel d'assurance emprunteur (groupe CNP LBP par défaut ~0.34%, ou délégation ~0.12%).
    pub insurance_rate_pct: Decimal,
    /// Taux annuel d'une assurance déléguée (autre assureur que celui de la banque, art. L313-30 du Code de la consommation).
    pub delegation_insurance_rate_pct: Decimal,
    /// Frais de dossier La Banque Postale négociés ou écrits dans l'offre (€), utilisés seulement si
    /// `lbp_dossier_fees_negotiated` ; sinon la grille officielle s'applique (barèmes : 1 %, 500 € minimum).
    pub lbp_dossier_fees: Decimal,
    /// Vrai : `lbp_dossier_fees` est un montant obtenu par écrit. Faux (défaut) : grille tarifaire officielle.
    #[serde(default)]
    pub lbp_dossier_fees_negotiated: bool,
    /// Frais de garantie écrits par la banque de référence (accord de principe ou offre de prêt), payés à la
    /// signature : commission de caution et participation au fonds mutuel (Crédit Logement), ou frais d'hypothèque.
    /// Utilisés seulement si `guarantee_fees_negotiated` ; sinon l'estimation des barèmes s'applique.
    #[serde(default)]
    pub guarantee_fees_eur: Decimal,
    /// Vrai : `guarantee_fees_eur` est un montant écrit. Faux (défaut) : estimation des barèmes.
    #[serde(default)]
    pub guarantee_fees_negotiated: bool,
    /// Mode courtier : un courtier (intermédiaire en opérations de banque inscrit à l'ORIAS) consulte les banques
    /// pour vous. Ses honoraires s'ajoutent au coût du projet et entrent dans le TAEG ; ils ne peuvent être
    /// encaissés qu'après le versement effectif des fonds prêtés (art. L519-6 du Code monétaire et financier).
    #[serde(default)]
    pub use_broker: bool,
    /// Honoraires écrits dans le mandat de courtage (€), utilisés seulement si `broker_fees_negotiated` ;
    /// sinon estimation des barèmes (% du montant emprunté, avec minimum et maximum).
    #[serde(default)]
    pub broker_fees_eur: Decimal,
    /// Vrai : `broker_fees_eur` est le montant du mandat signé. Faux (défaut) : estimation des barèmes.
    #[serde(default)]
    pub broker_fees_negotiated: bool,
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
            contact_email: String::new(),
            contact_phone: String::new(),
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
            household_composition: HouseholdComposition::Standard,
            is_first_time_buyer: true,
            rfr_n_minus_2: Some(dec!(34000)),
            private_sector_action_logement: true,
            action_logement_granted_eur: None,
            target_duration_years: 25,
            lbp_nominal_rate_pct: dec!(3.30),
            insurance_rate_pct: dec!(0.34),
            delegation_insurance_rate_pct: dec!(0.12),
            lbp_dossier_fees: dec!(1000),
            lbp_dossier_fees_negotiated: false,
            guarantee_fees_eur: Decimal::ZERO,
            guarantee_fees_negotiated: false,
            use_broker: false,
            broker_fees_eur: Decimal::ZERO,
            broker_fees_negotiated: false,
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
            self.0.push(format!(
                "{} doit être compris entre {} et {} (reçu : {}).",
                label, min, max, v
            ));
        }
    }
    fn positive_max(&mut self, label: &str, v: Decimal, max: Decimal) {
        if v <= Decimal::ZERO || v > max {
            self.0.push(format!(
                "{} doit être strictement positif et au plus {} (reçu : {}).",
                label, max, v
            ));
        }
    }
    fn range_f64(&mut self, label: &str, v: f64, min: f64, max: f64) {
        if !v.is_finite() || v < min || v > max {
            self.0.push(format!(
                "{} doit être compris entre {} et {} (reçu : {}).",
                label, min, max, v
            ));
        }
    }
    fn range_int(&mut self, label: &str, v: i64, min: i64, max: i64) {
        if v < min || v > max {
            self.0.push(format!(
                "{} doit être compris entre {} et {} (reçu : {}).",
                label, min, max, v
            ));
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

/// Nombre au format français pour l'affichage : virgule décimale, espace insécable entre les milliers.
pub fn fr_num(value: f64, decimals: usize) -> String {
    if !value.is_finite() {
        return "—".to_string();
    }
    let s = format!("{:.*}", decimals, value.abs());
    let (int_part, frac) = match s.split_once('.') {
        Some((i, f)) => (i.to_string(), Some(f.to_string())),
        None => (s.clone(), None),
    };
    let mut grouped = String::new();
    let len = int_part.len();
    for (i, ch) in int_part.chars().enumerate() {
        if i > 0 && (len - i) % 3 == 0 {
            grouped.push('\u{a0}');
        }
        grouped.push(ch);
    }
    let is_zero = s.chars().all(|c| c == '0' || c == '.');
    let sign = if value < 0.0 && !is_zero { "-" } else { "" };
    match frac {
        Some(f) => format!("{sign}{grouped},{f}"),
        None => format!("{sign}{grouped}"),
    }
}

/// Montant `Decimal` au format français, arrondi à la demi-unité supérieure (comme les montants du moteur).
pub fn fr_dec(value: Decimal, decimals: u32) -> String {
    let rounded = value.round_dp_with_strategy(
        decimals,
        rust_decimal::RoundingStrategy::MidpointAwayFromZero,
    );
    fr_num(
        rounded.to_string().parse::<f64>().unwrap_or(0.0),
        decimals as usize,
    )
}

/// Vrai si le texte contient un caractère de contrôle (octet nul, échappements…) ou un caractère de mise en forme
/// bidirectionnelle (U+202A–U+202E, U+2066–U+2069) qui pourrait maquiller un nom dans le dossier remis à la banque.
/// Les retours à la ligne et tabulations sont admis seulement si `multiline`.
pub fn has_forbidden_text_chars(text: &str, multiline: bool) -> bool {
    text.chars().any(|c| {
        let allowed_ws = multiline && matches!(c, '\n' | '\r' | '\t');
        (c.is_control() && !allowed_ws)
            || matches!(c, '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}' | '\u{200E}' | '\u{200F}')
    })
}
const MAX_STOCK_EUR: Decimal = dec!(100_000_000);

/// Adresse e-mail au format accepté par les formulaires web (règle du standard HTML, caractères ASCII), avec en
/// plus un domaine à au moins deux niveaux (« exemple.fr ») : c'est l'adresse à laquelle la banque vous répondra.
pub fn is_valid_email(email: &str) -> bool {
    if email.len() > 254 || has_forbidden_text_chars(email, false) {
        return false;
    }
    let Some((local, domain)) = email.split_once('@') else {
        return false;
    };
    let local_ok = !local.is_empty()
        && local.len() <= 64
        && !local.starts_with('.')
        && !local.ends_with('.')
        && !local.contains("..")
        && local
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || ".!#$%&'*+/=?^_`{|}~-".contains(c));
    let labels: Vec<&str> = domain.split('.').collect();
    let domain_ok = labels.len() >= 2
        && labels.iter().all(|l| {
            !l.is_empty()
                && l.len() <= 63
                && !l.starts_with('-')
                && !l.ends_with('-')
                && l.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        });
    local_ok && domain_ok
}

/// Chiffres d'un numéro, sans les séparateurs usuels (espaces, points, tirets, parenthèses).
fn phone_compact(raw: &str) -> String {
    raw.chars()
        .filter(|c| !matches!(c, ' ' | '.' | '-' | '(' | ')' | '\u{a0}' | '\u{202f}'))
        .collect()
}

/// Les 9 chiffres d'un numéro français après le 0 (« 0X XX XX XX XX », « +33 X… », « +33 (0)X… », « 0033 X… »).
fn french_phone_digits(compact: &str) -> Option<&str> {
    let rest = if let Some(r) = compact.strip_prefix("+33") {
        r.strip_prefix('0').unwrap_or(r)
    } else if let Some(r) = compact.strip_prefix("0033") {
        r.strip_prefix('0').unwrap_or(r)
    } else {
        compact.strip_prefix('0')?
    };
    let ok = rest.len() == 9 && rest.chars().all(|c| c.is_ascii_digit()) && !rest.starts_with('0');
    ok.then_some(rest)
}

/// Met en forme un numéro de téléphone saisi : numéro français écrit par paires (« 06 12 34 56 78 »), numéro
/// français saisi en international écrit « +33 6 12 34 56 78 » ; un autre numéro garde sa saisie, espaces
/// superflus retirés, son indicatif « 00 » éventuel écrit « + ». Une saisie illisible est rendue telle quelle
/// (la validation la refuse).
pub fn normalize_phone(raw: &str) -> String {
    let trimmed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if trimmed.is_empty() {
        return String::new();
    }
    let compact = phone_compact(&trimmed);
    let pairs = |d: &str| {
        d.as_bytes()
            .chunks(2)
            .map(|c| String::from_utf8_lossy(c).into_owned())
            .collect::<Vec<_>>()
            .join(" ")
    };
    match french_phone_digits(&compact) {
        Some(d) if compact.starts_with('+') || compact.starts_with("00") => {
            format!("+33 {} {}", &d[..1], pairs(&d[1..]))
        }
        Some(d) => format!("0{} {}", &d[..1], pairs(&d[1..])),
        // Numéro étranger avec l'indicatif écrit « 00 » (« 0041 22… ») : « + » à la place, le reste tel quel
        None if compact.starts_with("00") && !compact.starts_with("000") => {
            // « (0) » (zéro à omettre depuis l'étranger) et parenthèses autour de l'indicatif retirés
            let cleaned: String = trimmed
                .replace("(0)", "")
                .chars()
                .filter(|c| !matches!(c, '(' | ')'))
                .collect();
            let after_zeros = cleaned
                .char_indices()
                .filter(|(_, c)| c.is_ascii_digit())
                .nth(1)
                .map_or(cleaned.len(), |(i, c)| i + c.len_utf8());
            let rest =
                cleaned[after_zeros..].trim_start_matches([' ', '.', '-', '\u{a0}', '\u{202f}']);
            let rest = rest.split_whitespace().collect::<Vec<_>>().join(" ");
            format!("+{rest}")
        }
        None => trimmed,
    }
}

/// Numéro français (10 chiffres commençant par 0, ou +33 suivi de 9 chiffres) ou numéro international
/// (« + » puis 8 à 15 chiffres, norme E.164).
pub fn is_valid_phone(phone: &str) -> bool {
    if phone.chars().count() > 30 || has_forbidden_text_chars(phone, false) {
        return false;
    }
    let compact = phone_compact(phone);
    if french_phone_digits(&compact).is_some() {
        return true;
    }
    if compact.starts_with("+33") || compact.starts_with("0033") || !compact.starts_with('+') {
        return false;
    }
    let digits = &compact[1..];
    (8..=15).contains(&digits.len()) && digits.chars().all(|c| c.is_ascii_digit())
}

impl BorrowerProfile {
    /// Met en forme les coordonnées saisies (espaces superflus, numéro écrit par paires) avant validation.
    pub fn normalize_contact(&mut self) {
        self.contact_email = self.contact_email.trim().to_string();
        self.contact_phone = normalize_phone(&self.contact_phone);
    }

    /// Refuse les profils incohérents (valeurs négatives, taux absurdes…) AVANT tout calcul :
    /// sans ce contrôle, un taux de -5 % produisait des enveloppes « conformes » avec un TAEG de 0 %.
    pub fn validate(&self) -> Result<(), String> {
        let z = Decimal::ZERO;
        let mut c = Checks(Vec::new());
        if self.display_name.chars().count() > 200 {
            c.0.push("Le nom affiché ne doit pas dépasser 200 caractères.".to_string());
        }
        if has_forbidden_text_chars(&self.display_name, false) {
            c.0.push("Le nom affiché contient des caractères de contrôle ou d'inversion du sens d'écriture.".to_string());
        }
        if !self.contact_email.is_empty() && !is_valid_email(&self.contact_email) {
            c.0.push(
                "L'adresse e-mail n'est pas valide (exemple : prenom.nom@exemple.fr).".to_string(),
            );
        }
        if !self.contact_phone.is_empty() && !is_valid_phone(&self.contact_phone) {
            c.0.push("Le numéro de téléphone n'est pas valide (exemple : 06 12 34 56 78, ou +33 6 12 34 56 78 depuis l'étranger).".to_string());
        }
        c.range(
            "Le revenu mensuel net avant impôt",
            self.monthly_net_before_tax,
            z,
            MAX_MONTHLY_EUR,
        );
        c.range(
            "L'impôt mensuel prélevé à la source",
            self.monthly_income_tax,
            z,
            self.monthly_net_before_tax.max(z),
        );
        c.range(
            "Les crédits en cours",
            self.existing_monthly_debt,
            z,
            MAX_MONTHLY_EUR,
        );
        c.range("Le loyer actuel", self.current_rent, z, MAX_MONTHLY_EUR);
        c.range(
            "L'assurance habitation locataire",
            self.current_tenant_insurance_monthly,
            z,
            MAX_MONTHLY_EUR,
        );
        c.range(
            "La taxe foncière mensuelle",
            self.owner_property_tax_monthly,
            z,
            MAX_MONTHLY_EUR,
        );
        c.range(
            "Les charges de copropriété",
            self.owner_copro_charges_monthly,
            z,
            MAX_MONTHLY_EUR,
        );
        c.range(
            "L'assurance habitation propriétaire",
            self.owner_home_insurance_monthly,
            z,
            MAX_MONTHLY_EUR,
        );
        c.range(
            "La provision d'entretien",
            self.owner_maintenance_monthly,
            z,
            MAX_MONTHLY_EUR,
        );
        if let Some(b) = self.max_total_housing_budget_monthly {
            c.range("Le budget logement tout compris", b, z, MAX_MONTHLY_EUR);
        }
        c.range("L'épargne totale", self.total_savings, z, MAX_STOCK_EUR);
        c.range(
            "L'épargne de précaution",
            self.safety_cushion,
            z,
            MAX_STOCK_EUR,
        );
        c.range_int("Le nombre d'occupants", self.household_size as i64, 1, 12);
        match self.household_composition {
            HouseholdComposition::SingleParent if self.household_size < 2 => c.0.push(
                "Un parent isolé occupe le logement avec au moins une personne à charge : indiquez 2 occupants ou plus."
                    .to_string(),
            ),
            HouseholdComposition::YoungCouple if self.household_size != 2 => c.0.push(
                "Un jeune ménage (couple sans personne à charge) compte exactement 2 occupants."
                    .to_string(),
            ),
            _ => {}
        }
        if let Some(rfr) = self.rfr_n_minus_2 {
            c.range("Le RFR N-2", rfr, z, MAX_STOCK_EUR);
        }
        if let Some(granted) = self.action_logement_granted_eur {
            c.range("Le prêt Action Logement accordé", granted, z, MAX_STOCK_EUR);
        }
        c.range_int(
            "La durée du prêt (ans)",
            self.target_duration_years as i64,
            10,
            25,
        );
        c.positive_max(
            "Le taux nominal LBP (%)",
            self.lbp_nominal_rate_pct,
            dec!(20),
        );
        c.range(
            "Le taux d'assurance emprunteur (%)",
            self.insurance_rate_pct,
            z,
            dec!(3),
        );
        c.range(
            "Le taux de délégation d'assurance (%)",
            self.delegation_insurance_rate_pct,
            z,
            dec!(3),
        );
        c.range(
            "Les frais de dossier LBP",
            self.lbp_dossier_fees,
            z,
            dec!(20000),
        );
        c.range(
            "Les frais de garantie écrits",
            self.guarantee_fees_eur,
            z,
            dec!(20000),
        );
        c.range(
            "Les honoraires du courtier",
            self.broker_fees_eur,
            z,
            dec!(20000),
        );
        c.range_f64(
            "La vitesse de marche (km/h)",
            self.walking_speed_kmh,
            2.0,
            8.0,
        );
        c.range_int(
            "Le temps de marche maximal (min)",
            self.max_walk_minutes as i64,
            1,
            60,
        );
        c.range_f64("La surface minimale (m²)", self.min_surface_m2, 9.0, 300.0);
        c.finish()
    }
}

impl Baremes2026 {
    /// Remplace les valeurs par défaut d'une version précédente, corrigées depuis, quand elles sont restées telles
    /// quelles dans les barèmes enregistrés. Sans cela, une correction livrée dans une mise à jour n'atteint que les
    /// nouvelles installations : les barèmes déjà enregistrés gardent l'erreur jusqu'à la prochaine synchronisation
    /// réussie (une fois par semaine au plus, jamais hors ligne). Une valeur saisie à la main, différente de
    /// l'ancienne valeur par défaut, n'est jamais modifiée. Renvoie les champs mis à jour.
    pub fn upgrade_superseded_defaults(&mut self) -> Vec<&'static str> {
        let current = Self::default();
        let mut upgraded = Vec::new();
        let mut upgrade =
            |name: &'static str, field: &mut Decimal, new: Decimal, old: &[Decimal]| {
                if *field != new && old.contains(field) {
                    *field = new;
                    upgraded.push(name);
                }
            };
        // v0.8.10 : plafonds du logement intermédiaire 2025 repris par erreur pour 2026
        // (fiche Action Logement de mars 2026 : 44 344 / 66 276 / 79 666 / 95 427 / 112 968 / 127 122 € + 14 164 €)
        upgrade(
            "action_logement_rfr_cap_1p",
            &mut self.action_logement_rfr_cap_1p,
            current.action_logement_rfr_cap_1p,
            &[dec!(43953)],
        );
        upgrade(
            "action_logement_rfr_cap_2p",
            &mut self.action_logement_rfr_cap_2p,
            current.action_logement_rfr_cap_2p,
            &[dec!(65691)],
        );
        upgrade(
            "action_logement_rfr_cap_3p",
            &mut self.action_logement_rfr_cap_3p,
            current.action_logement_rfr_cap_3p,
            &[dec!(78963)],
        );
        upgrade(
            "action_logement_rfr_cap_4p",
            &mut self.action_logement_rfr_cap_4p,
            current.action_logement_rfr_cap_4p,
            &[dec!(94585)],
        );
        upgrade(
            "action_logement_rfr_cap_5p",
            &mut self.action_logement_rfr_cap_5p,
            current.action_logement_rfr_cap_5p,
            &[dec!(111971)],
        );
        upgrade(
            "action_logement_rfr_cap_6p",
            &mut self.action_logement_rfr_cap_6p,
            current.action_logement_rfr_cap_6p,
            &[dec!(126001)],
        );
        upgrade(
            "action_logement_rfr_cap_extra",
            &mut self.action_logement_rfr_cap_extra,
            current.action_logement_rfr_cap_extra,
            &[dec!(14039)],
        );
        // v0.11.3 : taux de marché d'octobre 2026 remplacés par ceux de novembre (Observatoire Crédit Logement/CSA).
        // Les trois champs ne bougent qu'ensemble, et seulement s'ils sont tous restés ceux livrés jusqu'à la v0.11.2.
        const OCTOBER_2026_SOURCE: &str =
            "Observatoire Crédit Logement/CSA, octobre 2026 (prêts signés, hors assurance)";
        if self.market_rate_20y_pct == dec!(3.54)
            && self.market_rate_25y_pct == dec!(3.57)
            && self.market_rate_source == OCTOBER_2026_SOURCE
            && self.market_rate_source != current.market_rate_source
        {
            self.market_rate_20y_pct = current.market_rate_20y_pct;
            self.market_rate_25y_pct = current.market_rate_25y_pct;
            self.market_rate_source = current.market_rate_source.clone();
            upgraded.extend([
                "market_rate_20y_pct",
                "market_rate_25y_pct",
                "market_rate_source",
            ]);
        }
        upgraded
    }

    /// Refuse les barèmes hors de toute plausibilité (saisie manuelle, import de sauvegarde ou synchronisation en ligne).
    pub fn validate(&self) -> Result<(), String> {
        let z = Decimal::ZERO;
        let mut c = Checks(Vec::new());
        c.positive_max("Le ratio HCSF", self.hcsf_max_debt_ratio, Decimal::ONE);
        c.positive_max(
            "Le taux DMTO primo-accédant (%)",
            self.dmto_ancien_primo_pct,
            dec!(20),
        );
        c.positive_max(
            "Le taux DMTO standard (%)",
            self.dmto_ancien_standard_pct,
            dec!(20),
        );
        c.positive_max(
            "La taxe de publicité foncière neuf (%)",
            self.tpf_neuf_pct,
            dec!(10),
        );
        c.range(
            "Les débours notariaux",
            self.notary_debours_eur,
            z,
            dec!(50000),
        );
        c.positive_max(
            "Le taux d'usure < 10 ans (%)",
            self.usury_under_10y_pct,
            dec!(30),
        );
        c.positive_max(
            "Le taux d'usure 10 à 20 ans (%)",
            self.usury_10_to_20y_pct,
            dec!(30),
        );
        c.positive_max(
            "Le taux d'usure ≥ 20 ans (%)",
            self.usury_20y_plus_pct,
            dec!(30),
        );
        c.range(
            "Le taux effectif moyen ≥ 20 ans (%)",
            self.bdf_avg_rate_20y_plus_pct,
            z,
            dec!(30),
        );
        for (label, v) in [
            ("Le plafond RFR BRS 1 pers.", self.brs_rfr_cap_1p),
            ("Le plafond RFR BRS 2 pers.", self.brs_rfr_cap_2p),
            ("Le plafond RFR BRS 3 pers.", self.brs_rfr_cap_3p),
            ("Le plafond RFR BRS 4 pers.", self.brs_rfr_cap_4p),
            ("Le plafond RFR BRS 5 pers.", self.brs_rfr_cap_5p),
            ("Le plafond RFR BRS 6 pers.", self.brs_rfr_cap_6p),
            (
                "Le plafond RFR BRS par personne supplémentaire",
                self.brs_rfr_cap_extra,
            ),
            ("Le plafond RFR TVA 5,5 % 1 pers.", self.tva55_rfr_cap_1p),
            ("Le plafond RFR TVA 5,5 % 2 pers.", self.tva55_rfr_cap_2p),
            (
                "Le plafond PLI Action Logement 1 pers.",
                self.action_logement_rfr_cap_1p,
            ),
            (
                "Le plafond PLI Action Logement 2 pers.",
                self.action_logement_rfr_cap_2p,
            ),
            (
                "Le plafond PLI Action Logement 3 pers.",
                self.action_logement_rfr_cap_3p,
            ),
            (
                "Le plafond PLI Action Logement 4 pers.",
                self.action_logement_rfr_cap_4p,
            ),
            (
                "Le plafond PLI Action Logement 5 pers.",
                self.action_logement_rfr_cap_5p,
            ),
            (
                "Le plafond PLI Action Logement 6 pers.",
                self.action_logement_rfr_cap_6p,
            ),
            (
                "Le plafond PLI Action Logement par personne supplémentaire",
                self.action_logement_rfr_cap_extra,
            ),
        ] {
            c.range(label, v, z, dec!(1_000_000));
        }
        c.positive_max(
            "Le plafond de prix BRS zone A (€ HT/m²)",
            self.brs_price_cap_ht_m2_zone_a,
            dec!(50000),
        );
        c.positive_max(
            "Le plafond de prix BRS zone A bis (€ HT/m²)",
            self.brs_price_cap_ht_m2_zone_abis,
            dec!(50000),
        );
        c.range(
            "Le montant max du Prêt Action Logement",
            self.action_logement_max_eur,
            z,
            dec!(200000),
        );
        c.range(
            "Le taux du Prêt Action Logement (%)",
            self.action_logement_rate_pct,
            z,
            dec!(20),
        );
        c.range_int(
            "La durée max du Prêt Action Logement (mois)",
            self.action_logement_max_months as i64,
            12,
            300,
        );
        c.range(
            "Le reste à vivre minimal 1 pers.",
            self.min_reste_a_vivre_1p,
            z,
            dec!(100000),
        );
        c.range(
            "Le reste à vivre par personne supplémentaire",
            self.min_reste_a_vivre_extra_person,
            z,
            dec!(100000),
        );
        c.range(
            "Le taux FMG Crédit Logement (%)",
            self.credit_logement_fmg_rate_pct,
            z,
            dec!(5),
        );
        c.range(
            "La part fixe FMG Crédit Logement",
            self.credit_logement_fmg_fixed_eur,
            z,
            dec!(5000),
        );
        c.range(
            "Le taux de restitution du FMG (%)",
            self.credit_logement_refund_rate_pct,
            z,
            dec!(100),
        );
        c.range(
            "La commission Classic (part fixe)",
            self.credit_logement_classic_commission_fixed_eur,
            z,
            dec!(10000),
        );
        c.range(
            "La commission Classic (%)",
            self.credit_logement_classic_commission_rate_pct,
            z,
            dec!(5),
        );
        c.range(
            "Le plafond de commission Classic",
            self.credit_logement_classic_commission_cap_eur,
            z,
            dec!(10000),
        );
        c.range(
            "La commission Initio (part fixe)",
            self.credit_logement_initio_commission_fixed_eur,
            z,
            dec!(10000),
        );
        c.range(
            "La commission Initio (%)",
            self.credit_logement_initio_commission_rate_pct,
            z,
            dec!(5),
        );
        c.range(
            "La part fixe de l'hypothèque",
            self.hypotheque_fixed_eur,
            z,
            dec!(10000),
        );
        c.range(
            "Le taux d'hypothèque ancien (%)",
            self.hypotheque_ancien_rate_pct,
            z,
            dec!(5),
        );
        c.range(
            "Le taux d'hypothèque neuf (%)",
            self.hypotheque_neuf_rate_pct,
            z,
            dec!(5),
        );
        c.range(
            "Le taux moyen du marché à 20 ans (%)",
            self.market_rate_20y_pct,
            z,
            dec!(15),
        );
        c.range(
            "Le taux moyen du marché à 25 ans (%)",
            self.market_rate_25y_pct,
            z,
            dec!(15),
        );
        c.range(
            "Les frais de dossier LBP (% du prêt)",
            self.lbp_dossier_fee_pct,
            z,
            dec!(5),
        );
        c.range(
            "Le minimum des frais de dossier LBP",
            self.lbp_dossier_fee_min_eur,
            z,
            dec!(5000),
        );
        c.range(
            "Les honoraires de courtier estimés (% du montant emprunté)",
            self.broker_fee_pct,
            z,
            dec!(5),
        );
        c.range(
            "Le minimum des honoraires de courtier",
            self.broker_fee_min_eur,
            z,
            dec!(20000),
        );
        c.range(
            "Le maximum des honoraires de courtier",
            self.broker_fee_max_eur,
            z,
            dec!(20000),
        );
        if self.broker_fee_min_eur > self.broker_fee_max_eur {
            c.0.push(format!(
                "Le minimum des honoraires de courtier ({} €) dépasse leur maximum ({} €).",
                self.broker_fee_min_eur, self.broker_fee_max_eur
            ));
        }
        if self.market_rate_source.chars().count() > 200 {
            c.0.push("La source des taux du marché dépasse 200 caractères.".to_string());
        }
        if has_forbidden_text_chars(&self.market_rate_source, false) {
            c.0.push("La source des taux du marché contient des caractères interdits.".to_string());
        }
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
    /// Plafonds de ressources PLI 2026 applicables au Prêt Accession Action Logement : plafonds du logement
    /// intermédiaire, zone A (service-public.fr, bail conclu en 2026 ; identiques en A bis pour 1 et 2 personnes,
    /// plus hauts en A bis à partir de 3). Catégorie de ménage : voir `intermediate_housing_household_category`.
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
    /// Part du FMG restituée en fin de prêt, même après remboursement anticipé (dernier taux appliqué : 70,38 %,
    /// creditlogement.fr consulté le 02/12/2026, sans engagement ; 65 % retenu par prudence car le taux varie).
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
    /// Taux nominal moyen du marché à 20 ans, hors assurance (repère pour juger l'offre de la banque).
    pub market_rate_20y_pct: Decimal,
    /// Taux nominal moyen du marché à 25 ans, hors assurance.
    pub market_rate_25y_pct: Decimal,
    /// Source et période de ces taux moyens.
    pub market_rate_source: String,
    /// Frais de dossier La Banque Postale, prêt amortissable : % du montant du prêt, avec un minimum
    /// (tarifs particuliers LBP 2026 et 2027 : 1 %, 500 € minimum ; PTZ et Éco-PTZ gratuits).
    pub lbp_dossier_fee_pct: Decimal,
    pub lbp_dossier_fee_min_eur: Decimal,
    /// Honoraires de courtier ESTIMÉS (mode courtier, tant que le mandat n'est pas signé) : % du montant total
    /// emprunté, borné par un minimum et un maximum. Repères publics, pas un tarif réglementé : environ 1 % du
    /// capital emprunté (Caisse d'Épargne), forfaits observés d'environ 1 000 à 5 000 € selon les courtiers.
    pub broker_fee_pct: Decimal,
    pub broker_fee_min_eur: Decimal,
    pub broker_fee_max_eur: Decimal,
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
            action_logement_rfr_cap_1p: dec!(44344),
            action_logement_rfr_cap_2p: dec!(66276),
            action_logement_rfr_cap_3p: dec!(79666),
            action_logement_rfr_cap_4p: dec!(95427),
            action_logement_rfr_cap_5p: dec!(112968),
            action_logement_rfr_cap_6p: dec!(127122),
            action_logement_rfr_cap_extra: dec!(14164),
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
            market_rate_20y_pct: dec!(3.69),
            market_rate_25y_pct: dec!(3.72),
            market_rate_source:
                "Observatoire Crédit Logement/CSA, novembre 2026 (prêts accordés, hors assurance)"
                    .to_string(),
            lbp_dossier_fee_pct: dec!(1.00),
            lbp_dossier_fee_min_eur: dec!(500),
            broker_fee_pct: dec!(1.00),
            broker_fee_min_eur: dec!(1500),
            broker_fee_max_eur: dec!(5000),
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
    /// Honoraires du courtier (0 hors mode courtier) : coût du projet et TAEG.
    #[serde(default)]
    pub broker_fees: Decimal,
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
    /// Économie estimée en passant en délégation d'assurance (art. L313-30 du Code de la consommation).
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
    /// Honoraires du courtier (0 hors mode courtier).
    #[serde(default)]
    pub broker_fees: Decimal,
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

/// Commune d'un portail et son identifiant de localité (ex. Logic-Immo Neuf : Villiers-sur-Marne = « 35401_2 »).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PortalLocality {
    pub id: String,
    pub commune: String,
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
    /// Localités Logic-Immo Neuf (`localites=…`) des communes de la gare, commune principale d'abord (Paris non couvert).
    #[serde(default)]
    pub logic_immo_localities: Vec<PortalLocality>,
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
    /// Neuf VEFA classique (TVA 20 %) seul : enveloppe « Neuf VEFA + PTZ » si elle est finançable.
    /// `buyable_m2_neuf` reste la meilleure formule neuve (TVA 5,5 % comprise dans les secteurs repérés).
    #[serde(default)]
    pub buyable_m2_vefa: f64,
    /// Neuf TVA 5,5 % seul : uniquement aux gares repérées ANRU / QPV et si le foyer est éligible.
    #[serde(default)]
    pub buyable_m2_tva55: Option<f64>,
    #[serde(default)]
    pub accessible_vefa: bool,
    #[serde(default)]
    pub accessible_tva55: bool,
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
    /// Lots du programme qui répondent à la recherche (T2), du moins cher au plus cher, chacun évalué avec
    /// l'enveloppe de la formule du bien. Le prix et la surface de l'annonce sont ceux du lot le moins cher.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub lots: Vec<ListingLot>,
    /// Nom du programme neuf (« LE TRIANON »), quand le portail le donne : sert à reconnaître le même programme
    /// publié sur deux portails (SeLoger Neuf, Logic-Immo Neuf…) pour fusionner les deux fiches.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub program_name: Option<String>,
}

/// Lot d'un programme neuf (SeLoger Neuf) : un appartement précis, avec son propre prix et sa propre surface.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ListingLot {
    /// Référence du lot sur le portail, si elle est publiée.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reference: Option<String>,
    #[serde(default)]
    pub rooms: Option<u8>,
    pub price: Decimal,
    pub surface_m2: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub floor: Option<String>,
    /// Portail où le lot a été vu : une nouvelle capture d'un portail ne remplace que ses propres lots.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_portal: Option<String>,
    /// Évaluation par l'application (jamais reprise de la charge utile de l'extension).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub financing: Option<LotFinancingSummary>,
}

/// Financement d'un lot : même moteur que l'annonce, au prix et à la surface du lot.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LotFinancingSummary {
    pub envelope_kind: EnvelopeKind,
    pub financeable: bool,
    pub budget_ok: bool,
    pub total_project_cost: Decimal,
    pub monthly_credit_with_insurance: Decimal,
    pub total_monthly_housing_cost: Decimal,
    pub debt_ratio_pct: Decimal,
    pub reste_a_vivre: Decimal,
    /// Charges, taxe foncière et redevance BRS de l'annonce rapportées à la surface du lot (valeurs du lot le moins cher).
    #[serde(default)]
    pub charges_prorated: bool,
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
    /// Lots du programme répondant à la recherche (SeLoger Neuf). Le prix de l'annonce est celui du moins cher.
    #[serde(default)]
    pub lots: Vec<ListingLot>,
    /// Collecte assistée qui a ouvert la fiche (ajouté par l'extension) : l'application vérifie alors la formule et le
    /// plafond de prix de la collecte avec sa propre classification avant d'enregistrer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub crawl_job_id: Option<String>,
    /// Nom du programme neuf affiché par le portail (voir `Listing::program_name`).
    #[serde(default)]
    pub program_name: Option<String>,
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

/// Assiette de l'assurance emprunteur : capital initial (cotisation constante, contrats de groupe)
/// ou capital restant dû (cotisation décroissante, fréquent en délégation).
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum InsuranceBasis {
    #[default]
    InitialCapital,
    RemainingCapital,
}

/// Clause d'une offre de prêt : présente, absente, ou pas encore vérifiée dans l'offre écrite.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ClauseStatus {
    #[default]
    Unknown,
    Yes,
    No,
}

/// Garantie exigée par la banque. Crédit Logement se présente comme la seule caution à restituer une partie des
/// frais en fin de prêt (part versée au Fonds mutuel de garantie ; taux variable, dernier appliqué 70,38 %
/// selon creditlogement.fr consulté le 02/12/2026).
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum GuaranteeKind {
    #[default]
    Unknown,
    CreditLogement,
    CreditLogementInitio,
    /// Caution CEGC (SACCEF), groupe BPCE : Caisses d'Épargne, Banques Populaires.
    Cegc,
    /// Caution CAMCA, groupe Crédit Agricole.
    Camca,
    /// Hypothèque conventionnelle ou hypothèque légale spéciale du prêteur de deniers (ex-PPD).
    Hypotheque,
    /// Aucune garantie demandée (certains prêts CASDEN, par exemple).
    None,
    Other,
}

/// Une proposition de prêt (La Banque Postale ou banque concurrente), saisie depuis l'offre écrite.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct BankOffer {
    pub id: String,
    pub bank_name: String,
    /// Offre de référence (votre banque actuelle, La Banque Postale) : base de toutes les comparaisons.
    pub is_reference: bool,
    /// Taux nominal annuel du prêt principal (%).
    pub nominal_rate_pct: Decimal,
    pub duration_years: u16,
    /// Taux annuel d'assurance emprunteur (%), appliqué selon `insurance_basis`.
    pub insurance_rate_pct: Decimal,
    pub insurance_basis: InsuranceBasis,
    pub dossier_fees_eur: Decimal,
    /// Garantie (caution ou hypothèque) : montant versé au départ et part restituée en fin de prêt.
    pub guarantee_upfront_eur: Decimal,
    pub guarantee_refund_eur: Decimal,
    /// Honoraires de courtier (dus seulement après le déblocage des fonds).
    pub broker_fees_eur: Decimal,
    /// Surcoût annuel de compte (tenue de compte, carte…) par rapport à votre banque actuelle.
    pub account_fees_annual_eur: Decimal,
    /// Durée de domiciliation des revenus exigée (0 à 10 ans, plafond légal).
    pub domiciliation_years: u8,
    /// Prêt complémentaire proposé par la banque (prêt « jeunes » à 0 %, prêt bonifié…).
    pub extra_loan_amount_eur: Decimal,
    pub extra_loan_rate_pct: Decimal,
    pub extra_loan_months: u16,
    /// Indemnités de remboursement anticipé supprimées en cas de revente.
    pub ira_waived_on_sale: bool,
    /// Date de l'offre (AAAA-MM-JJ).
    pub offer_date: Option<String>,
    pub notes: String,
    /// Organisme de garantie (information : le coût se saisit dans `guarantee_upfront_eur`).
    pub guarantee_kind: GuaranteeKind,
    /// Modulation des échéances (hausse ou baisse de la mensualité en cours de prêt).
    pub modulation: ClauseStatus,
    /// Report ou pause d'échéances.
    pub payment_deferral: ClauseStatus,
    /// Transfert du prêt sur un futur logement (conserver le taux en cas de revente-rachat).
    pub transferable: ClauseStatus,
}

impl Default for BankOffer {
    fn default() -> Self {
        Self {
            id: String::new(),
            bank_name: String::new(),
            is_reference: false,
            nominal_rate_pct: Decimal::ZERO,
            duration_years: 25,
            insurance_rate_pct: Decimal::ZERO,
            insurance_basis: InsuranceBasis::InitialCapital,
            dossier_fees_eur: Decimal::ZERO,
            guarantee_upfront_eur: Decimal::ZERO,
            guarantee_refund_eur: Decimal::ZERO,
            broker_fees_eur: Decimal::ZERO,
            account_fees_annual_eur: Decimal::ZERO,
            domiciliation_years: 0,
            extra_loan_amount_eur: Decimal::ZERO,
            extra_loan_rate_pct: Decimal::ZERO,
            extra_loan_months: 0,
            ira_waived_on_sale: false,
            offer_date: None,
            notes: String::new(),
            guarantee_kind: GuaranteeKind::Unknown,
            modulation: ClauseStatus::Unknown,
            payment_deferral: ClauseStatus::Unknown,
            transferable: ClauseStatus::Unknown,
        }
    }
}

/// Carnet d'offres bancaires et réglages de la comparaison (onglet « Comparer les banques »).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct BankOffersBook {
    /// Enveloppe dont le prêt principal sert de base (vide = la plus grande enveloppe finançable).
    pub envelope_kind: Option<EnvelopeKind>,
    /// Capital du prêt principal à comparer (vide = celui de l'enveloppe).
    pub principal_override_eur: Option<Decimal>,
    /// Durée de détention envisagée avant revente (années ; vide = 10 ans).
    pub horizon_years: Option<u16>,
    pub offers: Vec<BankOffer>,
    pub updated_at: Option<DateTime<Utc>>,
}

impl BankOffersBook {
    pub const MAX_OFFERS: usize = 12;

    /// Refuse toute offre hors bornes plausibles avant enregistrement ou import.
    pub fn validate(&self) -> Result<(), String> {
        let z = Decimal::ZERO;
        let mut c = Checks(Vec::new());
        if self.offers.len() > Self::MAX_OFFERS {
            return Err(format!(
                "Trop d'offres ({} > {}).",
                self.offers.len(),
                Self::MAX_OFFERS
            ));
        }
        if let Some(p) = self.principal_override_eur {
            c.range("Le capital comparé", p, dec!(1000), dec!(5_000_000));
        }
        if let Some(h) = self.horizon_years {
            c.range_int("La durée de détention (ans)", h as i64, 1, 30);
        }
        if self.offers.iter().filter(|o| o.is_reference).count() > 1 {
            return Err("Une seule offre peut servir de référence.".to_string());
        }
        let mut ids = std::collections::HashSet::new();
        for o in &self.offers {
            let id_ok = !o.id.is_empty()
                && o.id.len() <= 40
                && o.id
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
            if !id_ok {
                return Err(format!("Identifiant d'offre invalide : « {} ».", o.id));
            }
            if !ids.insert(o.id.as_str()) {
                return Err(format!("Identifiant d'offre en double : « {} ».", o.id));
            }
            if o.bank_name.trim().is_empty() || o.bank_name.chars().count() > 80 {
                return Err(
                    "Chaque offre doit porter un nom de banque (80 caractères au plus)."
                        .to_string(),
                );
            }
            if o.notes.chars().count() > 1000 {
                return Err(format!(
                    "Notes trop longues pour l'offre {} (1 000 caractères au plus).",
                    o.bank_name
                ));
            }
            if has_forbidden_text_chars(&o.bank_name, false)
                || has_forbidden_text_chars(&o.notes, true)
            {
                return Err("Le nom ou les notes d'une offre contiennent des caractères de contrôle ou d'inversion du sens d'écriture.".to_string());
            }
            if let Some(d) = o.offer_date.as_deref().filter(|d| !d.is_empty()) {
                if NaiveDate::parse_from_str(d, "%Y-%m-%d").is_err() {
                    return Err(format!(
                        "Date d'offre invalide pour {} : « {} ».",
                        o.bank_name, d
                    ));
                }
            }
            let n = &o.bank_name;
            c.range(
                &format!("Le taux nominal ({n})"),
                o.nominal_rate_pct,
                z,
                dec!(20),
            );
            c.range_int(
                &format!("La durée ({n}, ans)"),
                o.duration_years as i64,
                5,
                30,
            );
            c.range(
                &format!("Le taux d'assurance ({n})"),
                o.insurance_rate_pct,
                z,
                dec!(3),
            );
            c.range(
                &format!("Les frais de dossier ({n})"),
                o.dossier_fees_eur,
                z,
                dec!(20000),
            );
            c.range(
                &format!("La garantie versée ({n})"),
                o.guarantee_upfront_eur,
                z,
                dec!(50000),
            );
            c.range(
                &format!("La garantie restituée ({n})"),
                o.guarantee_refund_eur,
                z,
                o.guarantee_upfront_eur.max(z),
            );
            c.range(
                &format!("Les honoraires de courtier ({n})"),
                o.broker_fees_eur,
                z,
                dec!(20000),
            );
            c.range(
                &format!("Le surcoût annuel de compte ({n})"),
                o.account_fees_annual_eur,
                z,
                dec!(2000),
            );
            c.range_int(
                &format!("La durée de domiciliation ({n}, ans)"),
                o.domiciliation_years as i64,
                0,
                10,
            );
            c.range(
                &format!("Le prêt complémentaire ({n})"),
                o.extra_loan_amount_eur,
                z,
                dec!(200000),
            );
            c.range(
                &format!("Le taux du prêt complémentaire ({n})"),
                o.extra_loan_rate_pct,
                z,
                dec!(20),
            );
            if o.extra_loan_amount_eur > z {
                c.range_int(
                    &format!("La durée du prêt complémentaire ({n}, mois)"),
                    o.extra_loan_months as i64,
                    12,
                    360,
                );
            }
        }
        c.finish()
    }
}

/// Résultat chiffré d'une offre (calcul exact au centime, à capital égal).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct BankOfferResult {
    pub id: String,
    pub bank_name: String,
    pub is_reference: bool,
    pub main_principal: Decimal,
    pub duration_months: u16,
    /// Mensualités du 1er mois : prêt principal, assurance, prêt complémentaire (assurance comprise), total.
    pub monthly_main: Decimal,
    pub monthly_insurance: Decimal,
    pub monthly_extra: Decimal,
    pub monthly_total: Decimal,
    pub total_interest: Decimal,
    pub total_insurance: Decimal,
    pub guarantee_net: Decimal,
    pub upfront_fees: Decimal,
    pub account_fees_total: Decimal,
    /// Coût total jusqu'au dernier remboursement (intérêts + assurance + frais + garantie nette + compte).
    pub total_cost: Decimal,
    pub horizon_months: u16,
    /// Coût si le bien est revendu à l'horizon (indemnités de remboursement anticipé comprises).
    pub cost_at_horizon: Decimal,
    pub ira_at_horizon: Decimal,
    pub taeg_pct: Decimal,
    /// TAEG du prêt principal avec tous les frais : contrôle prudent de l'usure.
    pub taeg_main_pct: Decimal,
    pub usury_cap_pct: Decimal,
    pub usury_ok: bool,
    /// Mensualité totale estimée du montage (PTZ, Action Logement compris) et respect du plafond de 35 %.
    pub montage_monthly_estimate: Decimal,
    pub hcsf_cap: Decimal,
    pub hcsf_ok: bool,
    /// Écarts avec l'offre de référence (positif = moins cher que la référence).
    pub gain_vs_reference: Decimal,
    pub gain_vs_reference_at_horizon: Decimal,
    pub monthly_delta_vs_reference: Decimal,
    /// Capital empruntable (principal + complémentaire) pour la même mensualité que la référence.
    pub borrowing_capacity_same_monthly: Decimal,
    /// Faux tant que le taux (ou la durée du prêt complémentaire) n'est pas saisi : l'offre est alors
    /// exclue du verdict et ses chiffres ne doivent pas être affichés.
    pub complete: bool,
    pub issues: Vec<String>,
    /// Souplesse : nombre de clauses obtenues parmi les 4 suivies (modulation, report, transfert,
    /// indemnités supprimées en cas de vente) et nombre de clauses encore à vérifier.
    #[serde(default)]
    pub flexibility_yes: u8,
    #[serde(default)]
    pub flexibility_unknown: u8,
}

/// Position d'un taux par rapport à la moyenne du marché.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MarketRateContext {
    pub market_rate_pct: Decimal,
    pub market_duration_years: u16,
    pub source: String,
    pub reference_rate_pct: Decimal,
    /// Écart taux de référence − marché, en points (positif = au-dessus du marché).
    pub reference_gap_pts: Decimal,
}

/// Verdict : rester, négocier ou changer de banque.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum BankDecision {
    Incomplete,
    Stay,
    Negotiate,
    Switch,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct BankRecommendation {
    pub decision: BankDecision,
    pub title: String,
    pub details: Vec<String>,
}

/// Comparaison complète des offres saisies.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct BankComparison {
    pub envelope_kind: Option<EnvelopeKind>,
    pub envelope_title: String,
    pub principal: Decimal,
    pub ptz_amount: Decimal,
    pub action_logement_amount: Decimal,
    pub horizon_years: u16,
    pub reference_id: Option<String>,
    pub best_id: Option<String>,
    /// Taux que l'offre de référence doit atteindre pour égaler la meilleure offre (coût à l'horizon).
    pub break_even_reference_rate_pct: Option<Decimal>,
    /// Seuil de gain au-delà duquel changer de banque vaut l'effort.
    pub switch_threshold_eur: Decimal,
    pub market: Option<MarketRateContext>,
    pub recommendation: BankRecommendation,
    pub results: Vec<BankOfferResult>,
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
    /// Courriers modifiés par l'utilisateur, par identifiant de modèle (absent = exemple proposé par l'interface).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub letters: BTreeMap<String, String>,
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
    /// Informations recueillies au fil des réponses (banque, courtier, notaire, promoteur…), par identifiant du
    /// catalogue [`COLLECTED_FACTS`], au format canonique de leur nature (voir [`FactKind`]).
    #[serde(default)]
    pub facts: BTreeMap<String, String>,
    #[serde(default)]
    pub updated_at: Option<DateTime<Utc>>,
}

/// Nature d'une information recueillie, et forme canonique de sa valeur enregistrée.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FactKind {
    /// Date `AAAA-MM-JJ`, entre 2024 et 2040.
    Date,
    /// Mois `AAAA-MM`, entre 2024 et 2040.
    Month,
    /// Montant en euros : chiffres, point décimal, 2 décimales au plus, entre `min` et `max`.
    Amount { min: Decimal, max: Decimal },
    /// Taux annuel en % : 3 décimales au plus, au plus `max`, strictement positif si `positive`.
    Rate { positive: bool, max: Decimal },
    /// Nombre entier d'années.
    Years { min: u16, max: u16 },
    /// Texte d'une ligne, sans espace en tête ni en fin.
    Text { max_chars: usize },
    /// Une valeur d'une liste fermée.
    Choice(&'static [&'static str]),
    /// Numéro d'immatriculation ORIAS : 8 chiffres, sans espace.
    Orias,
}

const FACT_AMOUNT: FactKind = FactKind::Amount {
    min: Decimal::ZERO,
    max: dec!(5_000_000),
};
/// Mêmes bornes que les frais de dossier et les honoraires du profil (`BorrowerProfile::validate`).
const FACT_FEES: FactKind = FactKind::Amount {
    min: Decimal::ZERO,
    max: dec!(20_000),
};
/// Mêmes bornes que le taux nominal du profil.
const FACT_RATE: FactKind = FactKind::Rate {
    positive: true,
    max: dec!(20),
};
const FACT_TAEG: FactKind = FactKind::Rate {
    positive: true,
    max: dec!(25),
};
/// Mêmes bornes que les taux d'assurance du profil.
const FACT_INSURANCE: FactKind = FactKind::Rate {
    positive: false,
    max: dec!(3),
};
/// Valeurs de [`GuaranteeType`].
pub const FACT_GUARANTEES: &[&str] = &[
    "credit_logement_auto",
    "credit_logement_initio",
    "credit_logement_classic",
    "hypotheque_ppd",
];

/// Catalogue des informations recueillies dans la feuille de route : identifiant, libellé, nature.
/// Les libellés, étapes et aides affichés sont dans ui/roadmap.js (`FACTS`), dont un test vérifie qu'il reprend
/// exactement ces identifiants, libellés et natures.
#[rustfmt::skip]
pub const COLLECTED_FACTS: &[(&str, &str, FactKind)] = &[
    // Banque de référence : accord de principe et attestation
    ("bank-accord-date", "Date de l’accord de principe écrit", FactKind::Date),
    ("bank-accord-amount", "Montant maximal financé, tous prêts compris", FACT_AMOUNT),
    ("bank-accord-duration", "Durée retenue", FactKind::Years { min: 5, max: 30 }),
    ("bank-accord-rate", "Taux nominal indicatif, hors assurance", FACT_RATE),
    ("bank-accord-taeg", "TAEG indicatif", FACT_TAEG),
    ("bank-accord-insurance", "Taux annuel de l’assurance groupe", FACT_INSURANCE),
    ("bank-accord-monthly", "Mensualité annoncée, assurance comprise", FACT_AMOUNT),
    ("bank-accord-dossier-fees", "Frais de dossier écrits", FACT_FEES),
    ("bank-accord-guarantee", "Garantie proposée", FactKind::Choice(FACT_GUARANTEES)),
    ("bank-accord-guarantee-fees", "Frais de garantie écrits, payés à la signature", FACT_FEES),
    ("bank-attestation-date", "Date de l’attestation de financement", FactKind::Date),
    ("bank-attestation-amount", "Prix d’achat attesté", FACT_AMOUNT),
    ("bank-aligned-rate", "Taux nominal obtenu après négociation, hors assurance", FACT_RATE),
    // Action Logement
    ("al-test-result", "Résultat du test d’éligibilité", FactKind::Choice(&["eligible", "not_eligible"])),
    ("al-request-date", "Dépôt de la demande en ligne", FactKind::Date),
    ("al-granted-amount", "Montant accordé par Action Logement", FACT_AMOUNT),
    ("al-granted-date", "Date de l’accord écrit d’Action Logement", FactKind::Date),
    // Courtier
    ("broker-name", "Courtier retenu (nom, société)", FactKind::Text { max_chars: 120 }),
    ("broker-orias", "Numéro d’immatriculation ORIAS", FactKind::Orias),
    ("broker-mandate-date", "Signature du mandat", FactKind::Date),
    ("broker-mandate-end", "Fin du mandat écrite au contrat", FactKind::Date),
    ("broker-mandate-fees", "Honoraires écrits au mandat", FACT_FEES),
    ("broker-study-amount", "Capacité d’emprunt étudiée par le courtier", FACT_AMOUNT),
    ("broker-study-rate", "Taux nominal indiqué par le courtier", FACT_RATE),
    ("broker-invoice-amount", "Montant facturé par le courtier", FACT_AMOUNT),
    ("broker-invoice-date", "Date de la facture du courtier", FactKind::Date),
    // Le bien et l'offre d'achat
    ("property-address", "Adresse du bien (ou programme et lot)", FactKind::Text { max_chars: 200 }),
    ("purchase-price", "Prix convenu avec le vendeur", FACT_AMOUNT),
    ("offer-accepted-date", "Date d’acceptation de l’offre d’achat", FactKind::Date),
    ("lot-price", "Prix TTC du lot, parking compris", FactKind::Amount { min: dec!(20_000), max: dec!(2_000_000) }),
    ("lot-vat", "Taux de TVA du lot", FactKind::Choice(&["reduced", "standard"])),
    ("lot-acte-month", "Mois prévu pour l’acte de vente", FactKind::Month),
    ("lot-delivery-month", "Mois de livraison prévu au contrat", FactKind::Month),
    // Avant-contrat et notaire
    ("notary-name", "Votre notaire (nom, étude, ville)", FactKind::Text { max_chars: 160 }),
    ("precontract-date", "Signature du compromis ou de la promesse", FactKind::Date),
    ("reservation-date", "Signature du contrat de réservation", FactKind::Date),
    ("sru-notice-date", "Notification de l’avant-contrat : première présentation de la lettre (ou remise en main propre)", FactKind::Date),
    ("loan-condition-deadline", "Date limite pour obtenir l’offre de prêt", FactKind::Date),
    ("loan-condition-amount", "Montant maximal des prêts écrit dans la clause", FACT_AMOUNT),
    ("loan-condition-rate", "Taux nominal maximal écrit dans la clause", FACT_RATE),
    ("deposit-amount", "Dépôt de garantie versé", FACT_AMOUNT),
    // Demandes de prêt et assurance
    ("loan-request-date", "Dépôt des demandes de prêt", FactKind::Date),
    ("delegation-insurer", "Assureur retenu pour la délégation", FactKind::Text { max_chars: 120 }),
    ("delegation-rate", "Taux annuel de l’assurance déléguée", FACT_INSURANCE),
    ("delegation-accepted-date", "Acceptation écrite de la délégation par la banque", FactKind::Date),
    // Offre de prêt et signature
    ("loan-offer-bank", "Banque qui émet l’offre de prêt", FactKind::Choice(&["reference", "other"])),
    ("loan-offer-received-date", "Réception de l’offre de prêt", FactKind::Date),
    ("loan-offer-amount", "Montant total des prêts de l’offre", FACT_AMOUNT),
    ("loan-offer-rate", "Taux nominal de l’offre de prêt", FACT_RATE),
    ("loan-offer-taeg", "TAEG de l’offre de prêt", FACT_TAEG),
    ("loan-offer-guarantee-fees", "Frais de garantie de l’offre de prêt, payés à la signature", FACT_FEES),
    ("loan-offer-accepted-date", "Envoi de votre acceptation de l’offre", FactKind::Date),
    ("notary-funds-amount", "Somme à virer au notaire (décompte)", FACT_AMOUNT),
    ("act-date", "Date de signature de l’acte fixée par le notaire", FactKind::Date),
    // Après l'achat (neuf et BRS)
    ("delivery-date", "Livraison : date du procès-verbal", FactKind::Date),
    ("completion-date", "Achèvement des travaux", FactKind::Date),
];

/// Nature et libellé d'une information du catalogue.
pub fn collected_fact(id: &str) -> Option<(&'static str, FactKind)> {
    COLLECTED_FACTS
        .iter()
        .find(|(fid, _, _)| *fid == id)
        .map(|(_, label, kind)| (*label, *kind))
}

/// Nombre décimal canonique (chiffres, point décimal, `max_scale` décimales au plus) : refuse signe, espace,
/// exposant et virgule, que l'interface convertit avant l'envoi.
fn parse_canonical_decimal(raw: &str, max_scale: usize) -> Option<Decimal> {
    let (int_part, frac) = match raw.split_once('.') {
        Some((i, f)) => (i, Some(f)),
        None => (raw, None),
    };
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    if !digits(int_part) || int_part.len() > 10 {
        return None;
    }
    if let Some(f) = frac {
        if !digits(f) || f.len() > max_scale {
            return None;
        }
    }
    raw.parse::<Decimal>().ok()
}

fn fact_date_in_range(d: NaiveDate) -> bool {
    let min = NaiveDate::from_ymd_opt(2024, 1, 1).expect("date fixe");
    let max = NaiveDate::from_ymd_opt(2040, 12, 31).expect("date fixe");
    (min..=max).contains(&d)
}

/// Vérifie qu'une valeur respecte la nature de l'information ; renvoie un message lisible sinon.
pub fn validate_fact_value(kind: FactKind, value: &str) -> Result<(), String> {
    if value.is_empty() {
        return Err("valeur vide (supprimez plutôt l'information)".into());
    }
    match kind {
        FactKind::Date => {
            let ok = value.len() == 10
                && NaiveDate::parse_from_str(value, "%Y-%m-%d")
                    .ok()
                    .filter(|d| fact_date_in_range(*d))
                    .is_some();
            if !ok {
                return Err(format!(
                    "date attendue au format AAAA-MM-JJ, entre 2024 et 2040 (reçu : « {value} »)"
                ));
            }
        }
        FactKind::Month => {
            let ok = value.len() == 7
                && vefa_month_index(value)
                    .filter(|m| (2024 * 12..=2040 * 12 + 11).contains(m))
                    .is_some();
            if !ok {
                return Err(format!(
                    "mois attendu au format AAAA-MM, entre 2024 et 2040 (reçu : « {value} »)"
                ));
            }
        }
        FactKind::Amount { min, max } => {
            let v = parse_canonical_decimal(value, 2)
                .ok_or_else(|| format!("montant illisible (reçu : « {value} »)"))?;
            if v < min || v > max {
                return Err(format!(
                    "montant attendu entre {min} et {max} € (reçu : {v})"
                ));
            }
        }
        FactKind::Rate { positive, max } => {
            let v = parse_canonical_decimal(value, 3)
                .ok_or_else(|| format!("taux illisible (reçu : « {value} »)"))?;
            if (positive && v <= Decimal::ZERO) || v > max {
                let low = if positive {
                    "strictement positif"
                } else {
                    "positif"
                };
                return Err(format!(
                    "taux {low} et au plus {max} % attendu (reçu : {v})"
                ));
            }
        }
        FactKind::Years { min, max } => {
            let ok = value.len() <= 2
                && value.bytes().all(|b| b.is_ascii_digit())
                && value
                    .parse::<u16>()
                    .ok()
                    .filter(|y| (min..=max).contains(y))
                    .is_some();
            if !ok {
                return Err(format!(
                    "nombre entier d'années entre {min} et {max} attendu (reçu : « {value} »)"
                ));
            }
        }
        FactKind::Text { max_chars } => {
            if value.trim() != value {
                return Err("texte avec des espaces en tête ou en fin".into());
            }
            if has_forbidden_text_chars(value, false) {
                return Err(
                    "texte avec des caractères de contrôle ou d'inversion du sens d'écriture"
                        .into(),
                );
            }
            if value.chars().count() > max_chars {
                return Err(format!("texte trop long ({max_chars} caractères au plus)"));
            }
        }
        FactKind::Choice(options) => {
            if !options.contains(&value) {
                return Err(format!("valeur inconnue : « {value} »"));
            }
        }
        FactKind::Orias => {
            if value.len() != 8 || !value.bytes().all(|b| b.is_ascii_digit()) {
                return Err(format!(
                    "numéro ORIAS attendu : 8 chiffres (reçu : « {value} »)"
                ));
            }
        }
    }
    Ok(())
}

/// Champ du profil ou du simulateur d'achat sur plan fixé par une information recueillie : il s'affiche en
/// lecture seule et ne se modifie plus que dans la feuille de route.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CollectedLock {
    /// Nom du champ JSON (`lbp_nominal_rate_pct`, `price`…).
    pub field: String,
    /// Identifiant de l'information recueillie qui le fixe.
    pub fact: String,
}

impl RoadmapProgress {
    pub const MAX_STEPS: usize = 200;
    pub const MAX_NOTE_CHARS: usize = 4000;
    pub const MAX_LETTERS_PER_STEP: usize = 8;
    pub const MAX_LETTER_CHARS: usize = 8000;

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
        fn id_ok(id: &str) -> bool {
            !id.is_empty()
                && id.len() <= 48
                && id
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        }
        for (id, step) in &self.steps {
            if !id_ok(id) {
                return Err(format!("Identifiant d'étape invalide : « {id} »."));
            }
            if step.letters.len() > Self::MAX_LETTERS_PER_STEP {
                return Err(format!(
                    "Trop de courriers pour l'étape {id} ({} > {}).",
                    step.letters.len(),
                    Self::MAX_LETTERS_PER_STEP
                ));
            }
            for (letter_id, body) in &step.letters {
                if !id_ok(letter_id) {
                    return Err(format!(
                        "Identifiant de courrier invalide pour l'étape {id} : « {letter_id} »."
                    ));
                }
                if has_forbidden_text_chars(body, true) {
                    return Err(format!("Le courrier {letter_id} de l'étape {id} contient des caractères de contrôle ou d'inversion du sens d'écriture."));
                }
                if body.chars().count() > Self::MAX_LETTER_CHARS {
                    return Err(format!(
                        "Courrier trop long pour l'étape {id} (max {} caractères).",
                        Self::MAX_LETTER_CHARS
                    ));
                }
            }
            if has_forbidden_text_chars(&step.note, true) {
                return Err(format!("La note de l'étape {id} contient des caractères de contrôle ou d'inversion du sens d'écriture."));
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
        for (id, value) in &self.facts {
            let (label, kind) = collected_fact(id)
                .ok_or_else(|| format!("Information recueillie inconnue : « {id} »."))?;
            validate_fact_value(kind, value).map_err(|e| format!("{label} : {e}."))?;
        }
        Ok(())
    }

    /// Valeur enregistrée d'une information recueillie.
    pub fn fact(&self, id: &str) -> Option<&str> {
        self.facts.get(id).map(String::as_str)
    }

    fn fact_decimal(&self, id: &str) -> Option<Decimal> {
        self.fact(id).and_then(|v| v.parse::<Decimal>().ok())
    }

    /// Applique au profil les réponses recueillies qui remplacent une hypothèse de l'onglet Crédit, et renvoie
    /// les champs ainsi verrouillés. Le taux de l'offre de prêt de la banque de référence prime sur celui de
    /// l'accord de principe ; l'offre d'une autre banque se compare dans l'onglet Banques et ne change pas le
    /// profil (qui décrit la banque de référence).
    pub fn apply_to_profile(&self, profile: &mut BorrowerProfile) -> Vec<CollectedLock> {
        let mut locks = Vec::new();
        let mut lock = |field: &str, fact: &str| {
            locks.push(CollectedLock {
                field: field.to_string(),
                fact: fact.to_string(),
            })
        };
        let offer_rate = if self.fact("loan-offer-bank") == Some("reference") {
            self.fact_decimal("loan-offer-rate")
        } else {
            None
        };
        if let Some(rate) = offer_rate {
            profile.lbp_nominal_rate_pct = rate;
            lock("lbp_nominal_rate_pct", "loan-offer-rate");
        } else if let Some(rate) = self.fact_decimal("bank-aligned-rate") {
            // Taux écrit obtenu en faisant jouer la concurrence : il remplace le taux indicatif de l'accord
            profile.lbp_nominal_rate_pct = rate;
            lock("lbp_nominal_rate_pct", "bank-aligned-rate");
        } else if let Some(rate) = self.fact_decimal("bank-accord-rate") {
            profile.lbp_nominal_rate_pct = rate;
            lock("lbp_nominal_rate_pct", "bank-accord-rate");
        }
        // Délégation acceptée par écrit : c'est elle que vous paierez, elle remplace l'assurance groupe partout
        // (mensualité, endettement, TAEG et usure). Sans acceptation, elle reste une comparaison.
        let accepted_delegation = self
            .fact("delegation-accepted-date")
            .and_then(|_| self.fact_decimal("delegation-rate"));
        if let Some(rate) = accepted_delegation {
            profile.insurance_rate_pct = rate;
            lock("insurance_rate_pct", "delegation-rate");
        } else if let Some(rate) = self.fact_decimal("bank-accord-insurance") {
            profile.insurance_rate_pct = rate;
            lock("insurance_rate_pct", "bank-accord-insurance");
        }
        if let Some(fees) = self.fact_decimal("bank-accord-dossier-fees") {
            profile.lbp_dossier_fees = fees;
            profile.lbp_dossier_fees_negotiated = true;
            lock("lbp_dossier_fees", "bank-accord-dossier-fees");
            lock("lbp_dossier_fees_negotiated", "bank-accord-dossier-fees");
        }
        let guarantee = self.fact("bank-accord-guarantee").and_then(|g| {
            serde_json::from_value::<GuaranteeType>(serde_json::Value::String(g.to_string())).ok()
        });
        if let Some(g) = guarantee {
            profile.guarantee_type = g;
            lock("guarantee_type", "bank-accord-guarantee");
        }
        // Frais de garantie écrits : ceux de l'offre de prêt de la banque de référence priment sur ceux de l'accord
        // de principe ; l'offre d'une autre banque se compare dans l'onglet Banques.
        let offer_guarantee = if self.fact("loan-offer-bank") == Some("reference") {
            self.fact_decimal("loan-offer-guarantee-fees")
                .map(|fees| (fees, "loan-offer-guarantee-fees"))
        } else {
            None
        };
        let written_guarantee = offer_guarantee.or_else(|| {
            self.fact_decimal("bank-accord-guarantee-fees")
                .map(|fees| (fees, "bank-accord-guarantee-fees"))
        });
        if let Some((fees, fact)) = written_guarantee {
            profile.guarantee_fees_eur = fees;
            profile.guarantee_fees_negotiated = true;
            lock("guarantee_fees_eur", fact);
            lock("guarantee_fees_negotiated", fact);
        }
        if let Some(result) = self.fact("al-test-result") {
            profile.private_sector_action_logement = result == "eligible";
            lock("private_sector_action_logement", "al-test-result");
        }
        // Montant accordé : suit toujours l'information (aucun champ de l'onglet Crédit ne le porte), sauf si le
        // test d'éligibilité noté dit « Non éligible » : la contradiction est signalée, rien n'entre dans les budgets.
        profile.action_logement_granted_eur = if self.fact("al-test-result") == Some("not_eligible")
        {
            None
        } else {
            self.fact_decimal("al-granted-amount")
        };
        if profile.action_logement_granted_eur.is_some() {
            lock("action_logement_granted_eur", "al-granted-amount");
        }
        if let Some(fees) = self.fact_decimal("broker-mandate-fees") {
            profile.broker_fees_eur = fees;
            profile.broker_fees_negotiated = true;
            lock("broker_fees_eur", "broker-mandate-fees");
            lock("broker_fees_negotiated", "broker-mandate-fees");
        }
        if let Some(rate) = self.fact_decimal("delegation-rate") {
            profile.delegation_insurance_rate_pct = rate;
            lock("delegation_insurance_rate_pct", "delegation-rate");
        }
        locks
    }

    /// Applique au simulateur d'achat sur plan le prix, la TVA et les dates du lot recueillis, et renvoie les
    /// champs ainsi verrouillés. Une hypothèse que vous saisissez et qui contredit une date reçue reste en place :
    /// `VefaSettings::validate` la refuse (enregistrement du simulateur).
    pub fn apply_to_vefa(&self, settings: &mut VefaSettings) -> Vec<CollectedLock> {
        let mut locks = Vec::new();
        let mut lock = |field: &str, fact: &str| {
            locks.push(CollectedLock {
                field: field.to_string(),
                fact: fact.to_string(),
            })
        };
        if let Some(price) = self.fact_decimal("lot-price") {
            settings.price = price;
            lock("price", "lot-price");
        }
        if let Some(vat) = self.fact("lot-vat") {
            settings.reduced_vat = vat == "reduced";
            lock("reduced_vat", "lot-vat");
        }
        if let Some(month) = self.fact("reservation-date").and_then(|d| d.get(..7)) {
            settings.reservation_month = month.to_string();
            lock("reservation_month", "reservation-date");
        }
        if let Some(month) = self.fact("lot-acte-month") {
            settings.acte_month = month.to_string();
            lock("acte_month", "lot-acte-month");
        }
        if let Some(month) = self.fact("lot-delivery-month") {
            settings.delivery_month = month.to_string();
            lock("delivery_month", "lot-delivery-month");
        }
        locks
    }

    /// Comme [`Self::apply_to_vefa`], puis efface les hypothèses que les dates reçues contredisent (enregistrement
    /// de la feuille de route, import d'une sauvegarde, affichage) : voir [`reconcile_vefa_hypotheses`].
    pub fn apply_to_vefa_and_reconcile(&self, settings: &mut VefaSettings) -> Vec<CollectedLock> {
        let locks = self.apply_to_vefa(settings);
        reconcile_vefa_hypotheses(settings, &locks);
        locks
    }
}

/// Une date reçue ne doit jamais être refusée à cause d'une hypothèse : un mois du simulateur que vous aviez
/// supposé et qui la contredit (acte avant la réservation, livraison avant l'acte, plus de 3 ans entre réservation
/// et acte) est effacé, puis recalculé par défaut à partir des dates reçues ; un échéancier personnalisé dont un
/// appel précède l'acte reçu est mis de côté (conservé, désactivé). Deux dates reçues incompatibles entre elles
/// restent refusées par `VefaSettings::validate`.
fn reconcile_vefa_hypotheses(settings: &mut VefaSettings, locks: &[CollectedLock]) {
    let locked = |field: &str| locks.iter().any(|l| l.field == field);
    // Mêmes contrôles que `VefaSettings::validate` : (mois antérieur, mois postérieur, ordre strict, écart maximal)
    const RULES: [(&str, &str, bool, Option<i32>); 3] = [
        ("reservation_month", "acte_month", false, Some(36)),
        ("reservation_month", "delivery_month", true, None),
        ("acte_month", "delivery_month", true, Some(60)),
    ];
    fn month<'a>(settings: &'a mut VefaSettings, field: &str) -> &'a mut String {
        match field {
            "reservation_month" => &mut settings.reservation_month,
            "acte_month" => &mut settings.acte_month,
            _ => &mut settings.delivery_month,
        }
    }
    for (first, second, strict, max_gap) in RULES {
        let (Some(a), Some(b)) = (
            vefa_month_index(month(settings, first)),
            vefa_month_index(month(settings, second)),
        ) else {
            continue;
        };
        let conflict = b < a || (strict && b == a) || max_gap.is_some_and(|g| b - a > g);
        if !conflict {
            continue;
        }
        // Seule une hypothèse contredite par une date reçue s'efface ; deux hypothèses (ou deux dates reçues)
        // incompatibles restent en place et la validation les refuse.
        match (locked(first), locked(second)) {
            (true, false) => month(settings, second).clear(),
            (false, true) => month(settings, first).clear(),
            _ => {}
        }
    }
    if settings.custom_schedule && locked("acte_month") {
        if let Some(a) = vefa_month_index(&settings.acte_month) {
            let before_acte = settings
                .calls
                .iter()
                .any(|c| vefa_month_index(&c.month).is_some_and(|m| m < a));
            if before_acte {
                settings.custom_schedule = false;
            }
        }
    }
}

// ============================================================================================
// Achat sur plan (VEFA) : appels de fonds, intérêts intercalaires et loyer jusqu'aux clés
// ============================================================================================

/// Avancement du chantier le jour de la signature de l'acte chez le notaire (sert à proposer l'échéancier type).
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum VefaStageAtSigning {
    /// Travaux pas encore aux fondations : seul le dépôt de garantie est imputé à la signature.
    #[default]
    NotStarted,
    /// Fondations achevées : jusqu'à 35 % du prix sont exigibles dès la signature.
    Foundations,
    /// Immeuble hors d'eau : jusqu'à 70 % du prix sont exigibles dès la signature.
    HorsDEau,
}

/// Ordre dans lequel l'apport et les prêts paient les appels de fonds.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum VefaDisbursementOrder {
    /// Apport d'abord, puis les prêts au prorata de leurs montants (hypothèse prudente).
    #[default]
    ApportThenProrata,
    /// Apport d'abord, puis PTZ (0 %), prêt Action Logement (1 %), et le prêt principal en dernier.
    ApportThenAidedLoans,
    /// Prêts d'abord (au prorata), apport gardé jusqu'à la fin : sert à mesurer ce que l'apport fait gagner.
    LoansFirst,
}

/// Base de calcul de l'assurance emprunteur pendant le chantier.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum VefaInsuranceBase {
    /// Sur tout le capital emprunté dès le premier déblocage (hypothèse prudente).
    #[default]
    TotalBorrowed,
    /// Sur le seul capital déjà débloqué.
    Disbursed,
}

/// Traitement des intérêts pendant le chantier (différé d'amortissement).
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum VefaDeferral {
    /// Différé partiel : vous payez chaque mois les intérêts sur les sommes débloquées, plus l'assurance.
    #[default]
    Partial,
    /// Différé total : vous ne payez que l'assurance ; les intérêts s'ajoutent au capital.
    Total,
}

/// Un appel de fonds de l'échéancier : pourcentage CUMULÉ du prix exigible à ce mois.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct VefaCall {
    pub label: String,
    /// Mois au format AAAA-MM.
    pub month: String,
    /// Pourcentage cumulé du prix (0 à 100).
    pub cumulative_pct: Decimal,
}

/// Réglages du simulateur VEFA (enregistrés localement et inclus dans la sauvegarde).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct VefaSettings {
    /// Prix TTC du logement (parking compris). 0 = prix maximal de l'enveloppe « Neuf ».
    pub price: Decimal,
    /// Logement neuf à TVA 5,5 % (quartier prioritaire ANRU) plutôt qu'à 20 %.
    pub reduced_vat: bool,
    /// Signature du contrat de réservation (AAAA-MM) : versement du dépôt de garantie.
    pub reservation_month: String,
    /// Signature de l'acte de vente chez le notaire (AAAA-MM).
    pub acte_month: String,
    /// Livraison prévue au contrat (AAAA-MM).
    pub delivery_month: String,
    pub stage_at_signing: VefaStageAtSigning,
    /// Dépôt de garantie versé à la réservation (% du prix ; 5 % au plus, selon le délai jusqu'à l'acte).
    pub deposit_pct: Decimal,
    /// Utiliser l'échéancier saisi (`calls`) plutôt que l'échéancier type aux plafonds légaux.
    pub custom_schedule: bool,
    pub calls: Vec<VefaCall>,
    /// Retard de livraison simulé (mois) : décale l'achèvement et la livraison.
    pub delay_months: u8,
    pub disbursement_order: VefaDisbursementOrder,
    pub insurance_base: VefaInsuranceBase,
    pub deferral: VefaDeferral,
    /// Durée maximale de la phase de préfinancement écrite dans l'offre de prêt (mois).
    pub max_prefinancing_months: u8,
    /// Mois de loyer encore payés après la remise des clés (préavis du bail).
    pub rent_overlap_months: u8,
    /// Loyer charges comprises pendant le chantier (vide = loyer du profil).
    pub rent_override: Option<Decimal>,
    pub updated_at: Option<DateTime<Utc>>,
}

impl Default for VefaSettings {
    fn default() -> Self {
        Self {
            price: Decimal::ZERO,
            reduced_vat: false,
            reservation_month: String::new(),
            acte_month: String::new(),
            delivery_month: String::new(),
            stage_at_signing: VefaStageAtSigning::NotStarted,
            deposit_pct: dec!(5),
            custom_schedule: false,
            calls: Vec::new(),
            delay_months: 0,
            disbursement_order: VefaDisbursementOrder::ApportThenProrata,
            insurance_base: VefaInsuranceBase::TotalBorrowed,
            deferral: VefaDeferral::Partial,
            max_prefinancing_months: 24,
            rent_overlap_months: 1,
            rent_override: None,
            updated_at: None,
        }
    }
}

/// Convertit « AAAA-MM » en numéro de mois absolu (année × 12 + mois − 1).
pub fn vefa_month_index(s: &str) -> Option<i32> {
    let (y, m) = s.trim().split_once('-')?;
    if y.len() != 4 || m.len() != 2 {
        return None;
    }
    let y: i32 = y.parse().ok()?;
    let m: i32 = m.parse().ok()?;
    if !(2000..=2100).contains(&y) || !(1..=12).contains(&m) {
        return None;
    }
    Some(y * 12 + m - 1)
}

/// Inverse de [`vefa_month_index`].
pub fn vefa_month_label(index: i32) -> String {
    format!(
        "{:04}-{:02}",
        index.div_euclid(12),
        index.rem_euclid(12) + 1
    )
}

impl VefaSettings {
    pub const MAX_CALLS: usize = 15;

    /// Refuse les réglages incohérents avant enregistrement, import ou calcul.
    /// Les mois vides sont admis : le serveur les remplit avec un calendrier par défaut.
    pub fn validate(&self) -> Result<(), String> {
        let mut c = Checks(Vec::new());
        if self.price != Decimal::ZERO {
            c.range(
                "Le prix du logement",
                self.price,
                dec!(20000),
                dec!(2_000_000),
            );
        }
        c.range(
            "Le dépôt de garantie (%)",
            self.deposit_pct,
            Decimal::ZERO,
            dec!(5),
        );
        c.range_int(
            "Le retard de livraison (mois)",
            self.delay_months as i64,
            0,
            24,
        );
        c.range_int(
            "Le nombre maximal de mois de préfinancement",
            self.max_prefinancing_months as i64,
            6,
            60,
        );
        c.range_int(
            "Le nombre de mois de loyer après la remise des clés",
            self.rent_overlap_months as i64,
            0,
            3,
        );
        if let Some(r) = self.rent_override {
            c.range(
                "Le loyer pendant le chantier",
                r,
                Decimal::ZERO,
                dec!(10000),
            );
        }
        c.finish()?;

        let parse = |label: &str, s: &str| -> Result<Option<i32>, String> {
            if s.trim().is_empty() {
                return Ok(None);
            }
            vefa_month_index(s)
                .map(Some)
                .ok_or_else(|| format!("{label} invalide : « {s} » (format attendu AAAA-MM)."))
        };
        let resa = parse("Mois de réservation", &self.reservation_month)?;
        let acte = parse("Mois de l'acte", &self.acte_month)?;
        let delivery = parse("Mois de livraison", &self.delivery_month)?;
        if let (Some(r), Some(a)) = (resa, acte) {
            if a < r {
                return Err(
                    "L'acte de vente ne peut pas précéder le contrat de réservation.".into(),
                );
            }
            if a - r > 36 {
                return Err(
                    "Plus de 3 ans entre la réservation et l'acte : vérifiez les dates.".into(),
                );
            }
        }
        if let (Some(r), Some(d)) = (resa, delivery) {
            if d <= r {
                return Err("La livraison doit être postérieure au contrat de réservation.".into());
            }
        }
        if let (Some(a), Some(d)) = (acte, delivery) {
            if d <= a {
                return Err("La livraison doit être postérieure à la signature de l'acte.".into());
            }
            if d - a > 60 {
                return Err("Plus de 5 ans de chantier après l'acte : vérifiez les dates.".into());
            }
        }

        if self.calls.len() > Self::MAX_CALLS {
            return Err(format!(
                "Trop d'appels de fonds ({} > {}).",
                self.calls.len(),
                Self::MAX_CALLS
            ));
        }
        if self.custom_schedule {
            if self.calls.is_empty() {
                return Err(
                    "Échéancier personnalisé vide : ajoutez au moins la livraison à 100 %.".into(),
                );
            }
            let mut prev_pct = Decimal::ZERO;
            let mut prev_month = i32::MIN;
            for (i, call) in self.calls.iter().enumerate() {
                let n = i + 1;
                if call.label.chars().count() > 80 || has_forbidden_text_chars(&call.label, false) {
                    return Err(format!(
                        "Libellé de l'appel n° {n} invalide (80 caractères au plus)."
                    ));
                }
                let m = vefa_month_index(&call.month).ok_or_else(|| {
                    format!(
                        "Mois de l'appel n° {n} invalide : « {} » (AAAA-MM).",
                        call.month
                    )
                })?;
                if let Some(a) = acte {
                    if m < a {
                        return Err(format!(
                            "L'appel n° {n} ({}) précède l'acte : avant la signature, seul le dépôt de garantie peut être versé.",
                            call.month
                        ));
                    }
                }
                if m < prev_month {
                    return Err(format!("Les appels de fonds doivent être dans l'ordre chronologique (appel n° {n})."));
                }
                if call.cumulative_pct < prev_pct || call.cumulative_pct > dec!(100) {
                    return Err(format!(
                        "Le pourcentage cumulé de l'appel n° {n} doit être entre {} % et 100 %.",
                        prev_pct
                    ));
                }
                let last = n == self.calls.len();
                if !last && call.cumulative_pct > dec!(95) {
                    return Err(format!(
                        "Appel n° {n} : au plus 95 % du prix avant la livraison (art. R261-14 du Code de la construction)."
                    ));
                }
                prev_pct = call.cumulative_pct;
                prev_month = m;
            }
            if prev_pct != dec!(100) {
                return Err(
                    "Le dernier appel (livraison) doit porter le cumul à 100 % du prix.".into(),
                );
            }
        }
        Ok(())
    }
}

/// Une ligne mensuelle de la simulation VEFA.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct VefaMonthRow {
    pub month: String,
    /// reservation | chantier | livraison | remboursement
    pub phase: String,
    pub events: Vec<String>,
    /// Montant appelé par le promoteur ce mois-ci.
    pub called: Decimal,
    /// Payé sur l'épargne : dépôt de garantie, apport, frais.
    pub from_savings: Decimal,
    pub disbursed_main: Decimal,
    pub disbursed_ptz: Decimal,
    pub disbursed_al: Decimal,
    /// Capital des prêts débloqué à la fin du mois (intérêts capitalisés compris).
    pub outstanding: Decimal,
    pub interest_paid: Decimal,
    pub interest_capitalized: Decimal,
    pub insurance: Decimal,
    pub rent: Decimal,
    /// Mensualité de crédit (assurance comprise) une fois l'amortissement commencé.
    pub loan_payment: Decimal,
    /// Charges de propriétaire estimées (copropriété, taxe foncière, assurance habitation, entretien).
    pub owner_charges: Decimal,
    /// Sortie d'argent du mois sur vos revenus : loyer + intérêts payés + assurance + mensualité + charges.
    pub monthly_outflow: Decimal,
}

/// Résultat complet du simulateur VEFA.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct VefaSimulation {
    pub available: bool,
    /// Le prix tient dans votre capacité d'emprunt (montage de l'onglet Finances).
    pub financeable: bool,
    pub price: Decimal,
    pub notary_fees: Decimal,
    pub guarantee_fees: Decimal,
    pub dossier_fees: Decimal,
    /// Honoraires du courtier réglés à l'acte, sur les fonds versés (0 hors mode courtier).
    #[serde(default)]
    pub broker_fees: Decimal,
    pub deposit_amount: Decimal,
    /// Plafond légal du dépôt pour le délai réservation → acte (5, 2 ou 0 %).
    pub deposit_cap_pct: Decimal,
    pub apport_used: Decimal,
    pub ptz_amount: Decimal,
    pub al_amount: Decimal,
    pub main_loan_amount: Decimal,
    pub main_rate_pct: Decimal,
    pub al_rate_pct: Decimal,
    pub insurance_rate_pct: Decimal,
    pub rent_monthly: Decimal,
    /// Échéancier effectivement simulé (retard appliqué).
    pub calls: Vec<VefaCall>,
    pub schedule_is_default: bool,
    pub first_disbursement_month: Option<String>,
    pub delivery_month_effective: String,
    pub prefinancing_months: u16,
    pub total_interest_paid: Decimal,
    pub total_interest_capitalized: Decimal,
    pub total_insurance: Decimal,
    /// Loyers payés du mois de l'acte au mois précédant la livraison : les mois de loyer que l'achat dans
    /// l'ancien (clés le jour de l'acte) vous aurait évités. Le préavis existe dans les deux cas et n'y figure pas.
    pub total_rent: Decimal,
    /// Coût de l'attente : ces loyers + intérêts intercalaires (payés ou capitalisés) + assurance du chantier.
    pub construction_cost: Decimal,
    /// Mensualité approximative si la banque démarre l'amortissement à la fin du préfinancement maximal
    /// alors que le logement n'est pas livré (0 si le préfinancement tient dans la limite).
    pub payment_if_prefinancing_exceeded: Decimal,
    /// Revenus nets mensuels du profil (pour situer le pic de dépenses).
    pub monthly_net_income: Decimal,
    pub peak_monthly_interest_and_insurance: Decimal,
    /// Mois le plus lourd de l'acte à la fin de la simulation (chantier, préavis et premières mensualités).
    pub peak_monthly_with_rent: Decimal,
    /// Mois (AAAA-MM) de ce pic : le premier qui l'atteint.
    pub peak_month: String,
    pub monthly_payment_after_delivery: Decimal,
    /// Supplément de mensualité dû aux intérêts capitalisés (différé total).
    pub extra_monthly_from_capitalization: Decimal,
    pub owner_charges_monthly: Decimal,
    pub cost_per_month_of_delay: Decimal,
    /// Intérêts et assurance évités en payant les appels avec l'apport avant les prêts.
    pub savings_from_apport_first: Decimal,
    /// Intérêts évités en débloquant PTZ et prêt Action Logement avant le prêt principal.
    pub savings_from_aided_loans_first: Decimal,
    /// Surcoût total du différé total par rapport au différé partiel (intérêts sur intérêts compris).
    pub extra_cost_of_total_deferral: Decimal,
    pub rows: Vec<VefaMonthRow>,
    pub warnings: Vec<String>,
    pub notes: Vec<String>,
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
    /// Offres bancaires comparées (absentes des sauvegardes antérieures à v0.6 : vide par défaut).
    #[serde(default)]
    pub bank_offers: BankOffersBook,
    /// Réglages du simulateur VEFA (absents des sauvegardes antérieures à v0.8 : valeurs par défaut).
    #[serde(default)]
    pub vefa_settings: VefaSettings,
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
    fn superseded_default_baremes_are_upgraded_but_manual_values_kept() {
        // Barèmes enregistrés avant la v0.8.10 : plafonds Action Logement 2025 repris par erreur pour 2026
        let mut stored = Baremes2026::default();
        stored.action_logement_rfr_cap_1p = dec!(43953);
        stored.action_logement_rfr_cap_2p = dec!(65691);
        stored.action_logement_rfr_cap_3p = dec!(78963);
        stored.action_logement_rfr_cap_4p = dec!(94585);
        stored.action_logement_rfr_cap_5p = dec!(111971);
        stored.action_logement_rfr_cap_6p = dec!(126001);
        stored.action_logement_rfr_cap_extra = dec!(14039);
        let upgraded = stored.upgrade_superseded_defaults();
        assert_eq!(upgraded.len(), 7, "{upgraded:?}");
        assert_eq!(stored.action_logement_rfr_cap_1p, dec!(44344));
        assert_eq!(stored.action_logement_rfr_cap_2p, dec!(66276));
        assert_eq!(stored.action_logement_rfr_cap_3p, dec!(79666));
        assert_eq!(stored.action_logement_rfr_cap_4p, dec!(95427));
        assert_eq!(stored.action_logement_rfr_cap_5p, dec!(112968));
        assert_eq!(stored.action_logement_rfr_cap_6p, dec!(127122));
        assert_eq!(stored.action_logement_rfr_cap_extra, dec!(14164));
        assert!(stored.validate().is_ok());
        // Deuxième passage : rien à faire
        assert!(stored.upgrade_superseded_defaults().is_empty());

        // Une valeur saisie à la main (ni l'ancienne valeur par défaut, ni la nouvelle) n'est jamais touchée
        let mut manual = Baremes2026::default();
        manual.action_logement_rfr_cap_1p = dec!(45000);
        manual.action_logement_rfr_cap_2p = dec!(65691);
        let upgraded = manual.upgrade_superseded_defaults();
        assert_eq!(upgraded, vec!["action_logement_rfr_cap_2p"]);
        assert_eq!(manual.action_logement_rfr_cap_1p, dec!(45000));
        assert_eq!(manual.action_logement_rfr_cap_2p, dec!(66276));

        // Barèmes à jour : aucun changement
        assert!(Baremes2026::default()
            .upgrade_superseded_defaults()
            .is_empty());
    }

    /// Taux de marché : la valeur d'octobre 2026 livrée jusqu'à la v0.11.2 est remplacée par celle de novembre,
    /// mais seulement si les trois champs (20 ans, 25 ans, source) sont restés ceux d'origine : un taux saisi à la
    /// main garde sa source, et une source réécrite à la main garde ses taux.
    #[test]
    fn market_rates_of_october_are_upgraded_to_november_only_when_untouched() {
        let current = Baremes2026::default();
        assert_eq!(current.market_rate_20y_pct, dec!(3.69));
        assert_eq!(current.market_rate_25y_pct, dec!(3.72));
        // L'Observatoire mesure les prêts bancaires accordés (pas les prêts signés), hors assurance
        assert_eq!(
            current.market_rate_source,
            "Observatoire Crédit Logement/CSA, novembre 2026 (prêts accordés, hors assurance)"
        );

        let october = |b: &mut Baremes2026| {
            b.market_rate_20y_pct = dec!(3.54);
            b.market_rate_25y_pct = dec!(3.57);
            b.market_rate_source =
                "Observatoire Crédit Logement/CSA, octobre 2026 (prêts signés, hors assurance)"
                    .into();
        };
        let mut stored = Baremes2026::default();
        october(&mut stored);
        let upgraded = stored.upgrade_superseded_defaults();
        assert_eq!(
            upgraded,
            vec![
                "market_rate_20y_pct",
                "market_rate_25y_pct",
                "market_rate_source"
            ]
        );
        assert_eq!(stored.market_rate_20y_pct, current.market_rate_20y_pct);
        assert_eq!(stored.market_rate_25y_pct, current.market_rate_25y_pct);
        assert_eq!(stored.market_rate_source, current.market_rate_source);
        assert!(stored.upgrade_superseded_defaults().is_empty());

        // Un taux saisi à la main : rien ne bouge, pas même la source
        let mut manual = Baremes2026::default();
        october(&mut manual);
        manual.market_rate_25y_pct = dec!(3.60);
        assert!(manual.upgrade_superseded_defaults().is_empty());
        assert_eq!(manual.market_rate_20y_pct, dec!(3.54));
        assert_eq!(manual.market_rate_25y_pct, dec!(3.60));
        assert!(manual.market_rate_source.contains("octobre 2026"));

        // Une source réécrite à la main : les taux non plus
        let mut sourced = Baremes2026::default();
        october(&mut sourced);
        sourced.market_rate_source = "Mon courtier, décembre 2026".into();
        assert!(sourced.upgrade_superseded_defaults().is_empty());
        assert_eq!(sourced.market_rate_20y_pct, dec!(3.54));
    }

    #[test]
    fn fr_num_formats_numbers_the_french_way() {
        assert_eq!(fr_num(27.14, 1), "27,1");
        assert_eq!(fr_num(-18.75, 1), "-18,8");
        assert_eq!(fr_num(1233.4, 0), "1\u{a0}233");
        assert_eq!(fr_num(1234567.891, 2), "1\u{a0}234\u{a0}567,89");
        assert_eq!(fr_num(-0.04, 1), "0,0");
        assert_eq!(fr_num(999.96, 1), "1\u{a0}000,0");
        assert_eq!(fr_num(f64::NAN, 1), "—");
        assert_eq!(fr_num(42.0, 0), "42");
        // Decimal : demi-unité arrondie vers le haut, jamais tronquée
        assert_eq!(fr_dec(dec!(1232.5), 0), "1\u{a0}233");
        assert_eq!(fr_dec(dec!(1232.49), 0), "1\u{a0}232");
        assert_eq!(fr_dec(dec!(4.055), 2), "4,06");
        assert_eq!(fr_dec(dec!(-2.5), 0), "-3");
    }

    #[test]
    fn contact_details_are_optional_tidied_and_checked() {
        // Facultatives : vides par défaut, anciennes sauvegardes lues sans elles
        let base = BorrowerProfile::default();
        assert_eq!(base.contact_email, "");
        assert_eq!(base.contact_phone, "");
        assert_eq!(base.validate(), Ok(()));
        let mut json = serde_json::to_value(&base).unwrap();
        let obj = json.as_object_mut().unwrap();
        obj.remove("contact_email");
        obj.remove("contact_phone");
        let old: BorrowerProfile = serde_json::from_value(json).unwrap();
        assert_eq!(old.contact_email, "");

        // Numéros français écrits par paires, quelle que soit la saisie (numéros réservés à la fiction)
        for (typed, tidy) in [
            ("0639980625", "06 39 98 06 25"),
            (" 06.39.98.06.25 ", "06 39 98 06 25"),
            ("06-39-98-06-25", "06 39 98 06 25"),
            ("01 99 00 10 34", "01 99 00 10 34"),
            ("+33639980625", "+33 6 39 98 06 25"),
            ("+33 (0)6 39 98 06 25", "+33 6 39 98 06 25"),
            ("0033 6 39 98 06 25", "+33 6 39 98 06 25"),
            ("+41 22 000 00 00", "+41 22 000 00 00"),
            // Indicatif international écrit « 00 » (habitude européenne) : devient « + », la saisie reste lisible
            ("0041 22 000 00 00", "+41 22 000 00 00"),
            ("00 41 22 000 00 00", "+41 22 000 00 00"),
            ("0032-2-000-00-00", "+32-2-000-00-00"),
            // Parenthèses autour de l'indicatif : le numéro est remis au propre, sans parenthèse orpheline
            ("(00) 41 22 000 00 00", "+41 22 000 00 00"),
            ("(0041) 22 000 00 00", "+41 22 000 00 00"),
            ("0041 (0)22 000 00 00", "+41 22 000 00 00"),
            ("", ""),
            ("   ", ""),
        ] {
            assert_eq!(normalize_phone(typed), tidy, "« {typed} »");
        }
        // Numéro étranger saisi avec « 00 » : accepté une fois mis en forme ; « 000… » reste refusé
        for (typed, valid) in [
            ("0041 22 000 00 00", true),
            ("00 44 20 0000 0000", true),
            ("000 41 22 000 00 00", false),
            ("0041", false),
        ] {
            let mut p = BorrowerProfile {
                contact_phone: typed.into(),
                ..base.clone()
            };
            p.normalize_contact();
            assert_eq!(
                p.validate().is_ok(),
                valid,
                "« {typed} » → « {} »",
                p.contact_phone
            );
        }
        let mut p = BorrowerProfile {
            contact_email: "  prenom.nom@example.com ".into(),
            contact_phone: "06.39.98.06.25".into(),
            ..base.clone()
        };
        p.normalize_contact();
        assert_eq!(p.contact_email, "prenom.nom@example.com");
        assert_eq!(p.contact_phone, "06 39 98 06 25");
        assert_eq!(p.validate(), Ok(()));

        // Adresses refusées, avec un message clair
        for bad in [
            "prenom.nom",
            "prenom.nom@",
            "@example.com",
            "prenom nom@example.com",
            "prenom.nom@example",
            "prenom@@example.com",
            "prenom.nom@example..com",
            "prenom.nom@-example.com",
            "prenom.nom@example.com\u{202E}",
            // Point en tête, en fin ou doublé avant le @ : refusé par les messageries (RFC 5322, « dot-atom »)
            ".prenom@example.com",
            "prenom.@example.com",
            "prenom..nom@example.com",
        ] {
            let p = BorrowerProfile {
                contact_email: bad.into(),
                ..base.clone()
            };
            let err = p.validate().unwrap_err();
            assert!(err.contains("adresse e-mail"), "« {bad} » : {err}");
        }
        let long = format!("{}@example.com", "a".repeat(250));
        assert!(BorrowerProfile {
            contact_email: long,
            ..base.clone()
        }
        .validate()
        .is_err());
        for ok in [
            "prenom.nom@example.com",
            "p+immo@sous.example.org",
            "a_b-c@example.co.uk",
        ] {
            let p = BorrowerProfile {
                contact_email: ok.into(),
                ..base.clone()
            };
            assert_eq!(p.validate(), Ok(()), "« {ok} »");
        }

        // Numéros refusés (après mise en forme)
        for bad in [
            "06 39 98 06",
            "6 39 98 06 25",
            "06 39 98 06 25 1",
            "+33 6 39 98",
            "téléphone",
            "+1",
            "00 00 00 00 00",
        ] {
            let mut p = BorrowerProfile {
                contact_phone: bad.into(),
                ..base.clone()
            };
            p.normalize_contact();
            let err = p.validate().unwrap_err();
            assert!(err.contains("numéro de téléphone"), "« {bad} » : {err}");
        }
    }

    #[test]
    fn free_text_fields_reject_control_and_bidi_override_characters() {
        assert!(!has_forbidden_text_chars(
            "Maxence Dupont-Élysée « T2 »",
            false
        ));
        assert!(!has_forbidden_text_chars("ligne 1\nligne 2\ttab", true));
        assert!(has_forbidden_text_chars("ligne 1\nligne 2", false));
        assert!(has_forbidden_text_chars("nom\u{0}", true));
        assert!(has_forbidden_text_chars("txt.exe\u{202E}fdp", true));
        assert!(has_forbidden_text_chars("\u{2066}isolé\u{2069}", true));

        let mut p = BorrowerProfile::default();
        p.display_name = "Max\u{202E}ecnam".into();
        assert!(p.validate().is_err());
        let mut b = Baremes2026::default();
        b.market_rate_source = "source\u{0}".into();
        assert!(b.validate().is_err());
        let book = BankOffersBook {
            offers: vec![BankOffer {
                id: "a".into(),
                bank_name: "Banque\u{202E}".into(),
                ..Default::default()
            }],
            ..Default::default()
        };
        assert!(book.validate().is_err());
        let mut ok_notes = BankOffersBook {
            offers: vec![BankOffer {
                id: "a".into(),
                bank_name: "Banque".into(),
                notes: "Taux 3,15 %\nfrais offerts".into(),
                ..Default::default()
            }],
            ..Default::default()
        };
        assert!(ok_notes.validate().is_ok());
        ok_notes.offers[0].notes.push('\u{1b}');
        assert!(ok_notes.validate().is_err());
        let mut r = RoadmapProgress::default();
        r.steps.insert(
            "note".into(),
            RoadmapStepState {
                note: "rdv\nOK".into(),
                ..Default::default()
            },
        );
        assert!(r.validate().is_ok());
        r.steps.insert(
            "note2".into(),
            RoadmapStepState {
                note: "\u{202D}x".into(),
                ..Default::default()
            },
        );
        assert!(r.validate().is_err());
    }

    fn with_facts(pairs: &[(&str, &str)]) -> RoadmapProgress {
        let mut r = RoadmapProgress::default();
        for (k, v) in pairs {
            r.facts.insert((*k).into(), (*v).into());
        }
        r
    }

    #[test]
    fn collected_facts_catalog_is_unique_and_well_formed() {
        let mut ids = std::collections::BTreeSet::new();
        for (id, label, _) in COLLECTED_FACTS {
            assert!(ids.insert(*id), "identifiant en double : {id}");
            assert!(
                !id.is_empty()
                    && id.len() <= 48
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'),
                "identifiant mal formé : {id}"
            );
            assert!(!label.trim().is_empty(), "libellé vide pour {id}");
        }
        // Les valeurs de garantie proposées sont exactement celles du profil
        for g in FACT_GUARANTEES {
            let parsed: GuaranteeType =
                serde_json::from_value(serde_json::Value::String((*g).into())).unwrap();
            assert_eq!(serde_json::to_value(parsed).unwrap(), *g);
        }
    }

    #[test]
    fn collected_facts_validation_accepts_canonical_values_and_rejects_the_rest() {
        let ok = with_facts(&[
            ("bank-accord-date", "2027-01-12"),
            ("bank-accord-amount", "245000"),
            ("bank-accord-duration", "25"),
            ("bank-accord-rate", "3.15"),
            ("bank-accord-taeg", "3.874"),
            ("bank-accord-insurance", "0.3"),
            ("bank-accord-dossier-fees", "500.50"),
            ("bank-accord-guarantee", "credit_logement_initio"),
            ("bank-accord-guarantee-fees", "2660"),
            ("loan-offer-guarantee-fees", "2702.40"),
            ("al-test-result", "not_eligible"),
            ("broker-name", "Courtier Exemple SARL"),
            ("broker-orias", "12345678"),
            ("lot-price", "249000"),
            ("lot-vat", "reduced"),
            ("lot-acte-month", "2027-09"),
            ("delegation-rate", "0"),
            ("loan-offer-bank", "reference"),
        ]);
        assert_eq!(ok.validate(), Ok(()));

        let rejected = [
            ("inconnue", "1"),
            ("bank-accord-date", "12/01/2027"),
            ("bank-accord-date", "2027-1-12"),
            ("bank-accord-date", "2041-01-01"),
            ("bank-accord-date", ""),
            ("lot-acte-month", "2027-9"),
            ("lot-acte-month", "2023-12"),
            ("bank-accord-amount", "245 000"),
            ("bank-accord-amount", "245000,50"),
            ("bank-accord-amount", "-1"),
            ("bank-accord-amount", "1e5"),
            ("bank-accord-amount", "12.345"),
            ("bank-accord-amount", "5000000.01"),
            ("bank-accord-dossier-fees", "20000.01"),
            ("bank-accord-guarantee-fees", "20000.01"),
            ("loan-offer-guarantee-fees", "-5"),
            ("bank-accord-rate", "0"),
            ("bank-accord-rate", "20.001"),
            ("bank-accord-rate", "3.1234"),
            ("bank-accord-insurance", "3.01"),
            ("bank-accord-duration", "4"),
            ("bank-accord-duration", "25.5"),
            ("bank-accord-guarantee", "caution"),
            ("broker-orias", "1234 5678"),
            ("broker-orias", "1234567"),
            ("broker-name", " Courtier"),
            ("broker-name", "Courtier\u{202E}"),
            ("lot-price", "19999"),
        ];
        for (id, value) in rejected {
            let r = with_facts(&[(id, value)]);
            assert!(r.validate().is_err(), "accepté à tort : {id} = {value:?}");
        }
        let long = "a".repeat(121);
        assert!(with_facts(&[("broker-name", long.as_str())])
            .validate()
            .is_err());
        // Le message nomme l'information en clair
        let err = with_facts(&[("bank-accord-rate", "0")])
            .validate()
            .unwrap_err();
        assert!(
            err.starts_with("Taux nominal indicatif, hors assurance :"),
            "{err}"
        );
    }

    #[test]
    fn collected_facts_replace_the_profile_hypotheses_and_lock_them() {
        let base = BorrowerProfile::default();
        let mut p = base.clone();
        assert!(RoadmapProgress::default()
            .apply_to_profile(&mut p)
            .is_empty());

        let r = with_facts(&[
            ("bank-accord-rate", "3.05"),
            ("bank-accord-insurance", "0.28"),
            ("bank-accord-dossier-fees", "0"),
            ("bank-accord-guarantee", "hypotheque_ppd"),
            ("al-test-result", "not_eligible"),
            ("broker-mandate-fees", "2400"),
            ("delegation-rate", "0.09"),
            // Informations affichées seulement : aucun effet sur le profil
            ("bank-accord-amount", "200000"),
            ("loan-offer-rate", "2.5"),
        ]);
        let mut p = base.clone();
        let locks = r.apply_to_profile(&mut p);
        assert_eq!(p.lbp_nominal_rate_pct, dec!(3.05));
        assert_eq!(p.insurance_rate_pct, dec!(0.28));
        assert_eq!(p.lbp_dossier_fees, Decimal::ZERO);
        assert!(p.lbp_dossier_fees_negotiated);
        assert_eq!(p.guarantee_type, GuaranteeType::HypothequePpd);
        assert!(!p.private_sector_action_logement);
        assert_eq!(p.broker_fees_eur, dec!(2400));
        assert!(p.broker_fees_negotiated);
        assert_eq!(p.delegation_insurance_rate_pct, dec!(0.09));
        let fields: Vec<(&str, &str)> = locks
            .iter()
            .map(|l| (l.field.as_str(), l.fact.as_str()))
            .collect();
        assert_eq!(
            fields,
            vec![
                ("lbp_nominal_rate_pct", "bank-accord-rate"),
                ("insurance_rate_pct", "bank-accord-insurance"),
                ("lbp_dossier_fees", "bank-accord-dossier-fees"),
                ("lbp_dossier_fees_negotiated", "bank-accord-dossier-fees"),
                ("guarantee_type", "bank-accord-guarantee"),
                ("private_sector_action_logement", "al-test-result"),
                ("broker_fees_eur", "broker-mandate-fees"),
                ("broker_fees_negotiated", "broker-mandate-fees"),
                ("delegation_insurance_rate_pct", "delegation-rate"),
            ]
        );
        assert_eq!(p.validate(), Ok(()));
        // Les autres champs ne bougent pas
        assert_eq!(p.monthly_net_before_tax, base.monthly_net_before_tax);
        assert_eq!(p.target_duration_years, base.target_duration_years);

        // Test Action Logement positif : la case passe à vrai
        let mut p = BorrowerProfile {
            private_sector_action_logement: false,
            ..base.clone()
        };
        with_facts(&[("al-test-result", "eligible")]).apply_to_profile(&mut p);
        assert!(p.private_sector_action_logement);
    }

    /// Même jeu d'informations que le test « audit : ordre complet des verrous » de scripts/tests/collected.test.mjs :
    /// l'interface (`collectedLocks`) doit annoncer exactement ces verrous, dans cet ordre.
    #[test]
    fn every_lock_in_order_with_the_relaying_facts() {
        let r = with_facts(&[
            ("bank-accord-rate", "3.20"),
            ("bank-aligned-rate", "3.05"),
            ("loan-offer-bank", "reference"),
            ("loan-offer-rate", "2.98"),
            ("bank-accord-insurance", "0.34"),
            ("delegation-rate", "0.10"),
            ("delegation-accepted-date", "2027-04-02"),
            ("bank-accord-dossier-fees", "500"),
            ("bank-accord-guarantee", "credit_logement_initio"),
            ("bank-accord-guarantee-fees", "2400"),
            ("loan-offer-guarantee-fees", "2380.50"),
            ("al-test-result", "eligible"),
            ("al-granted-amount", "22000"),
            ("broker-mandate-fees", "1800"),
        ]);
        let mut p = BorrowerProfile::default();
        let locks = r.apply_to_profile(&mut p);
        let fields: Vec<(&str, &str)> = locks
            .iter()
            .map(|l| (l.field.as_str(), l.fact.as_str()))
            .collect();
        assert_eq!(
            fields,
            vec![
                ("lbp_nominal_rate_pct", "loan-offer-rate"),
                ("insurance_rate_pct", "delegation-rate"),
                ("lbp_dossier_fees", "bank-accord-dossier-fees"),
                ("lbp_dossier_fees_negotiated", "bank-accord-dossier-fees"),
                ("guarantee_type", "bank-accord-guarantee"),
                ("guarantee_fees_eur", "loan-offer-guarantee-fees"),
                ("guarantee_fees_negotiated", "loan-offer-guarantee-fees"),
                ("private_sector_action_logement", "al-test-result"),
                ("action_logement_granted_eur", "al-granted-amount"),
                ("broker_fees_eur", "broker-mandate-fees"),
                ("broker_fees_negotiated", "broker-mandate-fees"),
                ("delegation_insurance_rate_pct", "delegation-rate"),
            ]
        );
        assert_eq!(p.lbp_nominal_rate_pct, dec!(2.98));
        assert_eq!(p.insurance_rate_pct, dec!(0.10));
        assert_eq!(p.action_logement_granted_eur, Some(dec!(22000)));
        assert_eq!(p.guarantee_fees_eur, dec!(2380.50));
        assert!(p.guarantee_fees_negotiated);
    }

    #[test]
    fn written_guarantee_fees_of_the_reference_offer_win_over_the_accord_but_not_another_bank_offer(
    ) {
        let base = BorrowerProfile::default();
        assert!(!base.guarantee_fees_negotiated);
        assert_eq!(base.guarantee_fees_eur, Decimal::ZERO);
        let both = |bank: &str| {
            with_facts(&[
                ("bank-accord-guarantee-fees", "2660"),
                ("loan-offer-bank", bank),
                ("loan-offer-guarantee-fees", "2702.40"),
            ])
        };
        let mut p = base.clone();
        let locks = both("reference").apply_to_profile(&mut p);
        assert_eq!(p.guarantee_fees_eur, dec!(2702.40));
        assert!(p.guarantee_fees_negotiated);
        assert_eq!(locks[0].field, "guarantee_fees_eur");
        assert_eq!(locks[0].fact, "loan-offer-guarantee-fees");
        assert_eq!(locks[1].field, "guarantee_fees_negotiated");

        let mut p = base.clone();
        let locks = both("other").apply_to_profile(&mut p);
        assert_eq!(p.guarantee_fees_eur, dec!(2660));
        assert_eq!(locks[0].fact, "bank-accord-guarantee-fees");

        // Offre d'une autre banque sans accord noté : le profil (banque de référence) ne change pas
        let mut p = base.clone();
        assert!(with_facts(&[
            ("loan-offer-bank", "other"),
            ("loan-offer-guarantee-fees", "2702.40"),
        ])
        .apply_to_profile(&mut p)
        .is_empty());
        assert!(!p.guarantee_fees_negotiated);
        // Garantie gratuite écrite : 0 € est un montant valable
        let mut p = base.clone();
        with_facts(&[("bank-accord-guarantee-fees", "0")]).apply_to_profile(&mut p);
        assert!(p.guarantee_fees_negotiated);
        assert_eq!(p.guarantee_fees_eur, Decimal::ZERO);
        assert_eq!(p.validate(), Ok(()));
        // Montant hors bornes saisi dans l'onglet Crédit : refusé
        let mut p = base.clone();
        p.guarantee_fees_eur = dec!(20000.01);
        assert!(p.validate().unwrap_err().contains("frais de garantie"));
    }

    #[test]
    fn the_reference_bank_loan_offer_rate_wins_over_the_accord_but_not_another_bank_offer() {
        let base = BorrowerProfile::default();
        let both = |bank: &str| {
            with_facts(&[
                ("bank-accord-rate", "3.20"),
                ("loan-offer-bank", bank),
                ("loan-offer-rate", "2.95"),
            ])
        };
        let mut p = base.clone();
        let locks = both("reference").apply_to_profile(&mut p);
        assert_eq!(p.lbp_nominal_rate_pct, dec!(2.95));
        assert_eq!(locks[0].fact, "loan-offer-rate");

        let mut p = base.clone();
        let locks = both("other").apply_to_profile(&mut p);
        assert_eq!(p.lbp_nominal_rate_pct, dec!(3.20));
        assert_eq!(locks[0].fact, "bank-accord-rate");

        // Offre de la banque de référence sans accord de principe noté
        let mut p = base.clone();
        with_facts(&[
            ("loan-offer-bank", "reference"),
            ("loan-offer-rate", "2.95"),
        ])
        .apply_to_profile(&mut p);
        assert_eq!(p.lbp_nominal_rate_pct, dec!(2.95));
        // Banque non précisée : l'offre ne change pas le profil
        let mut p = base.clone();
        assert!(with_facts(&[("loan-offer-rate", "2.95")])
            .apply_to_profile(&mut p)
            .is_empty());
        assert_eq!(p.lbp_nominal_rate_pct, base.lbp_nominal_rate_pct);
    }

    #[test]
    fn an_accepted_delegation_replaces_the_group_insurance_everywhere() {
        let base = BorrowerProfile::default();
        // Délégation chiffrée mais pas encore acceptée : simple comparaison
        let mut p = base.clone();
        let locks = with_facts(&[
            ("bank-accord-insurance", "0.34"),
            ("delegation-rate", "0.10"),
        ])
        .apply_to_profile(&mut p);
        assert_eq!(p.insurance_rate_pct, dec!(0.34));
        assert_eq!(p.delegation_insurance_rate_pct, dec!(0.10));
        assert!(locks
            .iter()
            .any(|l| l.field == "insurance_rate_pct" && l.fact == "bank-accord-insurance"));
        // Acceptée par écrit : c'est l'assurance payée, elle entre dans tous les calculs
        let mut p = base.clone();
        let locks = with_facts(&[
            ("bank-accord-insurance", "0.34"),
            ("delegation-rate", "0.10"),
            ("delegation-accepted-date", "2027-04-02"),
        ])
        .apply_to_profile(&mut p);
        assert_eq!(p.insurance_rate_pct, dec!(0.10));
        assert!(locks
            .iter()
            .any(|l| l.field == "insurance_rate_pct" && l.fact == "delegation-rate"));
        assert!(!locks.iter().any(|l| l.fact == "bank-accord-insurance"));
        // Une date d'acceptation sans taux noté ne change rien
        let mut p = base.clone();
        with_facts(&[("delegation-accepted-date", "2027-04-02")]).apply_to_profile(&mut p);
        assert_eq!(p.insurance_rate_pct, base.insurance_rate_pct);
    }

    #[test]
    fn the_negotiated_rate_replaces_the_indicative_one_until_the_reference_offer() {
        let base = BorrowerProfile::default();
        let mut p = base.clone();
        let locks = with_facts(&[("bank-accord-rate", "3.20"), ("bank-aligned-rate", "3.05")])
            .apply_to_profile(&mut p);
        assert_eq!(p.lbp_nominal_rate_pct, dec!(3.05));
        assert_eq!(locks[0].fact, "bank-aligned-rate");
        let mut p = base.clone();
        let locks = with_facts(&[
            ("bank-accord-rate", "3.20"),
            ("bank-aligned-rate", "3.05"),
            ("loan-offer-bank", "reference"),
            ("loan-offer-rate", "2.98"),
        ])
        .apply_to_profile(&mut p);
        assert_eq!(p.lbp_nominal_rate_pct, dec!(2.98));
        assert_eq!(locks[0].fact, "loan-offer-rate");
    }

    #[test]
    fn the_granted_action_logement_amount_follows_the_collected_fact() {
        let base = BorrowerProfile::default();
        let mut p = base.clone();
        let locks = with_facts(&[("al-granted-amount", "22000")]).apply_to_profile(&mut p);
        assert_eq!(p.action_logement_granted_eur, Some(dec!(22000)));
        assert!(locks
            .iter()
            .any(|l| l.field == "action_logement_granted_eur" && l.fact == "al-granted-amount"));
        assert_eq!(p.validate(), Ok(()));
        // Information effacée : le montant accordé n'est plus retenu (aucun champ ne le porte)
        RoadmapProgress::default().apply_to_profile(&mut p);
        assert_eq!(p.action_logement_granted_eur, None);
        // Anciennes sauvegardes sans ce champ : lues sans montant accordé
        let mut json = serde_json::to_value(&base).unwrap();
        json.as_object_mut()
            .unwrap()
            .remove("action_logement_granted_eur");
        let old: BorrowerProfile = serde_json::from_value(json).unwrap();
        assert_eq!(old.action_logement_granted_eur, None);
        // Test d'éligibilité noté « Non éligible » : le montant accordé n'entre pas dans les budgets, aucun verrou
        let mut p = base.clone();
        let locks = with_facts(&[
            ("al-test-result", "not_eligible"),
            ("al-granted-amount", "20000"),
        ])
        .apply_to_profile(&mut p);
        assert_eq!(p.action_logement_granted_eur, None);
        assert!(!p.private_sector_action_logement);
        assert!(locks
            .iter()
            .all(|l| l.field != "action_logement_granted_eur"));
    }

    #[test]
    fn a_received_date_wins_over_a_conflicting_simulator_hypothesis() {
        let supposed = VefaSettings {
            reservation_month: "2027-02".into(),
            acte_month: "2027-04".into(),
            delivery_month: "2028-10".into(),
            ..VefaSettings::default()
        };
        // Réservation réelle signée après l'acte supposé : l'acte supposé s'efface (recalculé par défaut)
        let mut s = supposed.clone();
        with_facts(&[("reservation-date", "2027-05-10")]).apply_to_vefa_and_reconcile(&mut s);
        assert_eq!(s.reservation_month, "2027-05");
        assert_eq!(s.acte_month, "");
        assert_eq!(s.delivery_month, "2028-10");
        assert_eq!(s.validate(), Ok(()));
        // Livraison reçue avant l'acte supposé : l'acte supposé s'efface
        let mut s = supposed.clone();
        with_facts(&[("lot-delivery-month", "2027-03")]).apply_to_vefa_and_reconcile(&mut s);
        assert_eq!(s.acte_month, "");
        assert_eq!(s.validate(), Ok(()));
        // Acte reçu plus de 3 ans après la réservation supposée : la réservation supposée s'efface
        let mut s = supposed.clone();
        with_facts(&[("lot-acte-month", "2030-06")]).apply_to_vefa_and_reconcile(&mut s);
        assert_eq!(s.reservation_month, "");
        assert_eq!(s.acte_month, "2030-06");
        assert_eq!(
            s.delivery_month, "",
            "livraison supposée antérieure à l'acte reçu"
        );
        assert_eq!(s.validate(), Ok(()));
        // Deux dates reçues incompatibles : rien n'est effacé, la validation refuse
        let mut s = supposed.clone();
        with_facts(&[
            ("lot-acte-month", "2027-06"),
            ("lot-delivery-month", "2027-03"),
        ])
        .apply_to_vefa_and_reconcile(&mut s);
        assert_eq!(s.acte_month, "2027-06");
        assert_eq!(s.delivery_month, "2027-03");
        assert!(s.validate().is_err());
        // Échéancier personnalisé dont un appel précède l'acte reçu : désactivé, conservé
        let mut s = VefaSettings {
            custom_schedule: true,
            calls: vec![
                VefaCall {
                    label: "Fondations".into(),
                    month: "2027-03".into(),
                    cumulative_pct: dec!(35),
                },
                VefaCall {
                    label: "Livraison".into(),
                    month: "2028-10".into(),
                    cumulative_pct: dec!(100),
                },
            ],
            ..supposed.clone()
        };
        with_facts(&[("lot-acte-month", "2027-05")]).apply_to_vefa_and_reconcile(&mut s);
        assert!(!s.custom_schedule);
        assert_eq!(s.calls.len(), 2);
        assert_eq!(s.validate(), Ok(()));
        // Réservation reçue après une livraison supposée (acte non renseigné) : la livraison supposée s'efface
        let mut s = VefaSettings {
            reservation_month: "2026-12".into(),
            acte_month: String::new(),
            delivery_month: "2027-03".into(),
            ..VefaSettings::default()
        };
        with_facts(&[("reservation-date", "2027-05-10")]).apply_to_vefa_and_reconcile(&mut s);
        assert_eq!(s.delivery_month, "");
        assert_eq!(s.validate(), Ok(()));
        // Livraison reçue plus de 5 ans après l'acte supposé : l'acte supposé s'efface
        let mut s = supposed.clone();
        with_facts(&[("lot-delivery-month", "2032-06")]).apply_to_vefa_and_reconcile(&mut s);
        assert_eq!(s.acte_month, "");
        assert_eq!(s.validate(), Ok(()));
        // Sans date reçue, rien ne s'efface : des hypothèses incohérentes restent refusées
        let mut s = VefaSettings {
            reservation_month: "2027-05".into(),
            ..supposed.clone()
        };
        assert!(RoadmapProgress::default()
            .apply_to_vefa_and_reconcile(&mut s)
            .is_empty());
        assert_eq!(s.acte_month, "2027-04");
        assert!(s.validate().is_err());
        // Enregistrement du simulateur : l'hypothèse saisie qui contredit une date reçue est refusée, pas effacée
        let mut s = supposed.clone();
        with_facts(&[("reservation-date", "2027-05-10")]).apply_to_vefa(&mut s);
        assert_eq!(s.acte_month, "2027-04");
        assert!(s.validate().is_err());
    }

    #[test]
    fn collected_lot_facts_fill_and_lock_the_off_plan_simulator() {
        let mut s = VefaSettings::default();
        assert!(RoadmapProgress::default().apply_to_vefa(&mut s).is_empty());
        let r = with_facts(&[
            ("lot-price", "251000.50"),
            ("lot-vat", "reduced"),
            ("reservation-date", "2027-02-15"),
            ("lot-acte-month", "2027-05"),
            ("lot-delivery-month", "2029-03"),
            ("precontract-date", "2027-02-20"),
        ]);
        let locks = r.apply_to_vefa(&mut s);
        assert_eq!(s.price, dec!(251000.50));
        assert!(s.reduced_vat);
        assert_eq!(s.reservation_month, "2027-02");
        assert_eq!(s.acte_month, "2027-05");
        assert_eq!(s.delivery_month, "2029-03");
        let fields: Vec<&str> = locks.iter().map(|l| l.field.as_str()).collect();
        assert_eq!(
            fields,
            vec![
                "price",
                "reduced_vat",
                "reservation_month",
                "acte_month",
                "delivery_month"
            ]
        );
        assert_eq!(s.validate(), Ok(()));
        let mut s = VefaSettings {
            reduced_vat: true,
            ..VefaSettings::default()
        };
        with_facts(&[("lot-vat", "standard")]).apply_to_vefa(&mut s);
        assert!(!s.reduced_vat);
    }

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

        // Courriers modifiés (v0.9.0) : identifiants, taille, caractères et nombre contrôlés
        let mut with_letter = ok.clone();
        with_letter.steps.insert(
            "offre-ecrite".into(),
            RoadmapStepState {
                letters: BTreeMap::from([(
                    "offre-achat".to_string(),
                    "Madame, Monsieur,\n\nJe vous propose 230 000 €.\n\tCordialement".to_string(),
                )]),
                ..Default::default()
            },
        );
        assert!(with_letter.validate().is_ok());
        for (key, body) in [
            ("Offre Achat", "texte".to_string()),
            (
                "offre-achat",
                "x".repeat(RoadmapProgress::MAX_LETTER_CHARS + 1),
            ),
            ("offre-achat", "texte\u{202E}inversé".to_string()),
            ("offre-achat", "texte\u{0}nul".to_string()),
        ] {
            let mut bad = ok.clone();
            bad.steps.insert(
                "offre-ecrite".into(),
                RoadmapStepState {
                    letters: BTreeMap::from([(key.to_string(), body)]),
                    ..Default::default()
                },
            );
            assert!(bad.validate().is_err(), "courrier accepté à tort : {key}");
        }
        let mut bad = ok.clone();
        bad.steps.insert(
            "offre-ecrite".into(),
            RoadmapStepState {
                letters: (0..=RoadmapProgress::MAX_LETTERS_PER_STEP)
                    .map(|i| (format!("c{i}"), "texte".to_string()))
                    .collect(),
                ..Default::default()
            },
        );
        assert!(bad.validate().is_err());
        // Ancienne sauvegarde sans courriers : relue telle quelle ; un état sans courrier ne les sérialise pas
        let old: RoadmapStepState =
            serde_json::from_str(r#"{"done":true,"done_at":"2026-12-01","note":"ok"}"#).unwrap();
        assert!(old.letters.is_empty());
        assert!(!serde_json::to_string(&old).unwrap().contains("letters"));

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

    /// Mode courtier (v0.9.0) : désactivé par défaut et pour les profils enregistrés avant ; montants bornés.
    #[test]
    fn broker_mode_is_off_by_default_and_its_amounts_are_bounded() {
        let p = BorrowerProfile::default();
        assert!(!p.use_broker && !p.broker_fees_negotiated);
        assert_eq!(p.broker_fees_eur, Decimal::ZERO);
        let mut json = serde_json::to_value(&p).unwrap();
        for key in ["use_broker", "broker_fees_eur", "broker_fees_negotiated"] {
            json.as_object_mut().unwrap().remove(key);
        }
        let old: BorrowerProfile = serde_json::from_value(json).unwrap();
        assert!(!old.use_broker && !old.broker_fees_negotiated);
        assert_eq!(old.broker_fees_eur, Decimal::ZERO);

        for fees in [dec!(-1), dec!(20000.01)] {
            let mut bad = BorrowerProfile::default();
            bad.broker_fees_eur = fees;
            assert!(
                bad.validate().is_err(),
                "honoraires acceptés à tort : {fees}"
            );
        }

        let b = Baremes2026::default();
        assert_eq!(
            (b.broker_fee_pct, b.broker_fee_min_eur, b.broker_fee_max_eur),
            (dec!(1.00), dec!(1500), dec!(5000))
        );
        let mut json = serde_json::to_value(&b).unwrap();
        for key in ["broker_fee_pct", "broker_fee_min_eur", "broker_fee_max_eur"] {
            json.as_object_mut().unwrap().remove(key);
        }
        let old: Baremes2026 = serde_json::from_value(json).unwrap();
        assert_eq!(old.broker_fee_min_eur, dec!(1500));
        let mut bad = Baremes2026::default();
        bad.broker_fee_min_eur = dec!(6000);
        assert!(bad.validate().is_err(), "minimum > maximum accepté");
        let mut bad = Baremes2026::default();
        bad.broker_fee_pct = dec!(5.01);
        assert!(bad.validate().is_err());
    }

    /// Composition du foyer (audit du 08/12/2026) : absente des profils enregistrés avant la v0.8.10, elle vaut
    /// « standard » ; elle doit rester cohérente avec le nombre d'occupants.
    #[test]
    fn household_composition_defaults_to_standard_and_matches_household_size() {
        let mut json = serde_json::to_value(BorrowerProfile::default()).unwrap();
        json.as_object_mut()
            .unwrap()
            .remove("household_composition");
        let old: BorrowerProfile = serde_json::from_value(json).unwrap();
        assert_eq!(old.household_composition, HouseholdComposition::Standard);
        assert_eq!(
            serde_json::to_value(HouseholdComposition::YoungCouple).unwrap(),
            "young_couple"
        );
        assert_eq!(
            serde_json::to_value(HouseholdComposition::SingleParent).unwrap(),
            "single_parent"
        );

        let mut p = BorrowerProfile::default();
        p.household_composition = HouseholdComposition::SingleParent;
        assert!(p.validate().unwrap_err().contains("parent isolé"));
        p.household_size = 2;
        assert!(p.validate().is_ok());
        p.household_size = 4;
        assert!(p.validate().is_ok());

        p.household_composition = HouseholdComposition::YoungCouple;
        assert!(p.validate().unwrap_err().contains("jeune ménage"));
        p.household_size = 2;
        assert!(p.validate().is_ok());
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
