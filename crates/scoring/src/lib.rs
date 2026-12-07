use maxence_immo_domain::{
    fr_dec, fr_num, AddressConfidence, BorrowerProfile, EnvelopeKind, FinancingEnvelope,
    FloodRiskLevel, IngestListingPayload, Listing, ListingScore, PropertyFinancingPlan,
    ScoringWeights, Station, StationHorizon, StationOpportunity,
};
use rust_decimal::prelude::ToPrimitive;
use rust_decimal::Decimal;

/// Génère une empreinte discriminative pour indexer un bien (code postal, surface exacte au dixième, pièces, DPE, tranche de prix).
pub fn compute_dedup_fingerprint(
    postal_code: &str,
    surface_m2: f64,
    rooms: Option<u8>,
    dpe: Option<&str>,
) -> String {
    let cp = postal_code.trim();
    let surf_tenths = (surface_m2 * 10.0).round() as i32;
    let r = rooms.unwrap_or(2);
    let dpe_norm = dpe
        .map(|s| s.trim().to_uppercase())
        .filter(|s| s.len() == 1)
        .unwrap_or_else(|| "X".to_string());
    format!("{}:{}:{}p:{}", cp, surf_tenths, r, dpe_norm)
}

fn normalize_floor_token(raw: Option<&str>) -> Option<String> {
    let s = raw?.trim().to_lowercase();
    if s.is_empty() {
        return None;
    }
    if s.contains("rdc") || s.contains("rez-de-chauss") || s.contains("rez de chauss") || s == "0" {
        return Some("0".to_string());
    }
    let digits: String = s.chars().filter(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        None
    } else {
        Some(digits)
    }
}

fn extract_leading_street_number(s: &str) -> Option<u32> {
    let trimmed = s.trim_start();
    let digits: String = trimmed.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() || digits.len() > 4 {
        return None;
    }
    digits.parse::<u32>().ok()
}

fn address_street_tokens(s: &str, commune: &str) -> Vec<String> {
    let commune_words: Vec<String> = commune
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.len() >= 3)
        .map(String::from)
        .collect();

    s.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| {
            if w.len() < 3 {
                return false;
            }
            // Exclure les codes postaux 5 chiffres et les numéros purs
            if w.chars().all(|c| c.is_ascii_digit()) {
                return false;
            }
            // Exclure les mots appartenant au nom de la commune
            if commune_words.iter().any(|cw| cw == *w) {
                return false;
            }
            !matches!(
                *w,
                "rue"
                    | "avenue"
                    | "ave"
                    | "boulevard"
                    | "allee"
                    | "allée"
                    | "impasse"
                    | "place"
                    | "chemin"
                    | "route"
                    | "villa"
                    | "square"
                    | "cours"
                    | "quai"
                    | "passage"
                    | "sentier"
                    | "voie"
                    | "mail"
                    | "parvis"
                    | "esplanade"
                    | "faubourg"
                    | "cite"
                    | "cité"
                    | "les"
                    | "des"
                    | "sur"
                    | "sous"
                    | "aux"
                    | "bis"
                    | "ter"
                    | "saint"
                    | "sainte"
                    | "general"
                    | "général"
                    | "marechal"
                    | "maréchal"
                    | "docteur"
                    | "president"
                    | "président"
                    | "jean"
                    | "charles"
                    | "louis"
                    | "pierre"
                    | "paul"
                    | "henri"
                    | "victor"
                    | "jules"
                    | "leon"
                    | "léon"
                    | "marcel"
                    | "georges"
                    | "roger"
                    | "maurice"
                    | "andre"
                    | "andré"
                    | "rene"
                    | "rené"
                    | "marne"
                    | "seine"
                    | "paris"
                    | "noisy"
                    | "grand"
                    | "sec"
                    | "champs"
                    | "france"
                    | "cedex"
            )
        })
        .map(String::from)
        .collect()
}

fn addresses_conflict(a: Option<&str>, b: Option<&str>, commune_a: &str, commune_b: &str) -> bool {
    let (Some(sa), Some(sb)) = (a.map(str::trim), b.map(str::trim)) else {
        return false;
    };
    if sa.len() < 4 || sb.len() < 4 {
        return false;
    }
    let ta = address_street_tokens(sa, commune_a);
    let tb = address_street_tokens(sb, commune_b);
    if ta.is_empty() || tb.is_empty() {
        return false;
    }
    // Conflit avéré si aucun mot distinctif de rue/quartier n'est partagé
    if !ta.iter().any(|w| tb.contains(w)) {
        return true;
    }
    // Même rue mais numéros clairement différents (> 2 d'écart) = deux immeubles distincts
    if let (Some(na), Some(nb)) = (
        extract_leading_street_number(sa),
        extract_leading_street_number(sb),
    ) {
        if na.abs_diff(nb) > 2 {
            return true;
        }
    }
    false
}

fn addresses_match(a: Option<&str>, b: Option<&str>, commune_a: &str, commune_b: &str) -> bool {
    let (Some(sa), Some(sb)) = (a.map(str::trim), b.map(str::trim)) else {
        return false;
    };
    if sa.len() < 4 || sb.len() < 4 {
        return false;
    }
    let ta = address_street_tokens(sa, commune_a);
    let tb = address_street_tokens(sb, commune_b);
    if ta.is_empty() || tb.is_empty() {
        return false;
    }
    !addresses_conflict(Some(sa), Some(sb), commune_a, commune_b)
}

/// Vérifie de manière stricte si une annonce entrante (avec une URL différente) est réellement
/// un doublon physique d'une annonce déjà en base (ex: même bien publié par deux agences ou sur
/// deux portails), sans jamais fusionner deux appartements distincts du même code postal.
pub fn is_strict_duplicate(existing: &Listing, incoming: &IngestListingPayload) -> bool {
    // 1. Numéro DPE ADEME (13 caractères) identique = même logement à 100 %
    if let (Some(a), Some(b)) = (
        existing
            .dpe_number
            .as_deref()
            .map(str::trim)
            .filter(|s| s.len() >= 10),
        incoming
            .dpe_number
            .as_deref()
            .map(str::trim)
            .filter(|s| s.len() >= 10),
    ) {
        if a.eq_ignore_ascii_case(b) {
            return true;
        }
        // Deux numéros DPE officiels différents = deux logements distincts garantis
        return false;
    }

    // 2. Même code postal valide & même type d'opération (ne jamais fusionner Ancien et Neuf/BRS)
    let cp_a = existing.postal_code.trim();
    let cp_b = incoming.postal_code.trim();
    if cp_a.len() != 5 || cp_a != cp_b {
        return false;
    }
    if existing.property_type != incoming.property_type {
        return false;
    }

    // 3. Même nombre de pièces (si connu sur les deux)
    if let (Some(ra), Some(rb)) = (existing.rooms, incoming.rooms) {
        if ra != rb {
            return false;
        }
    }

    // 4. Surface quasi-identique (±0,5 m² max)
    if (existing.surface_m2 - incoming.surface_m2).abs() > 0.55 {
        return false;
    }

    // 5. Prix cohérent (±4 % max d'écart d'honoraires entre agences)
    let pa = existing.price.to_f64().unwrap_or(0.0);
    let pb = incoming.price.to_f64().unwrap_or(0.0);
    if pa <= 0.0 || pb <= 0.0 {
        return false;
    }
    let price_diff_pct = ((pa - pb).abs() / pa.max(pb)) * 100.0;
    if price_diff_pct > 4.0 {
        return false;
    }

    // 6. Étages et adresses ne doivent jamais se contredire
    if let (Some(fa), Some(fb)) = (
        normalize_floor_token(existing.floor.as_deref()),
        normalize_floor_token(incoming.floor.as_deref()),
    ) {
        if fa != fb {
            return false;
        }
    }
    if addresses_conflict(
        existing.raw_address.as_deref(),
        incoming.raw_address.as_deref(),
        &existing.commune,
        &incoming.commune,
    ) {
        return false;
    }
    // Année de construction, lettre GES et charges de copropriété : deux valeurs connues qui se contredisent
    // désignent deux logements différents (même surface et même prix dans le même immeuble, par exemple).
    if let (Some(ya), Some(yb)) = (existing.construction_year, incoming.construction_year) {
        if ya.abs_diff(yb) > 1 {
            return false;
        }
    }
    let letter = |s: Option<&str>| s.map(|v| v.trim().to_uppercase()).filter(|v| v.len() == 1);
    if let (Some(ga), Some(gb)) = (
        letter(existing.ges_letter.as_deref()),
        letter(incoming.ges_letter.as_deref()),
    ) {
        if ga != gb {
            return false;
        }
    }
    if let (Some(ca), Some(cb)) = (
        existing
            .monthly_copro_charges
            .and_then(|d| d.to_f64())
            .filter(|v| *v > 0.0),
        incoming
            .monthly_copro_charges
            .and_then(|d| d.to_f64())
            .filter(|v| *v > 0.0),
    ) {
        if (ca - cb).abs() / ca.max(cb) > 0.20 {
            return false;
        }
    }

    let same_portal = existing
        .source_portal
        .trim()
        .eq_ignore_ascii_case(incoming.source_portal.trim());

    // 7. En Neuf / TVA 5,5 % / BRS, un programme comporte plusieurs lots identiques :
    //    ne jamais fusionner deux URLs différentes du même portail !
    if existing.property_type != maxence_immo_domain::PropertyType::Ancien && same_portal {
        return false;
    }

    // 8. Exiger une lettre DPE connue et identique (jamais fusionner deux DPE inconnus sur le seul CP+m²)
    let dpe_a = existing
        .dpe_letter
        .as_deref()
        .map(|s| s.trim().to_uppercase())
        .filter(|s| s.len() == 1);
    let dpe_b = incoming
        .dpe_letter
        .as_deref()
        .map(|s| s.trim().to_uppercase())
        .filter(|s| s.len() == 1);
    let dpe_exact = match (&dpe_a, &dpe_b) {
        (Some(a), Some(b)) if a == b => true,
        (Some(_), Some(_)) => return false,
        _ => false,
    };

    let kwh_exact = match (existing.dpe_kwh, incoming.dpe_kwh) {
        (Some(ka), Some(kb)) => (ka - kb).abs() <= 3.0,
        _ => false,
    };
    let addr_match = addresses_match(
        existing.raw_address.as_deref(),
        incoming.raw_address.as_deref(),
        &existing.commune,
        &incoming.commune,
    );

    // Fusion autorisée uniquement avec une preuve forte d'identité commune :
    // - inter-portails (ex: SeLoger vs Leboncoin) + DPE connu identique (ou adresse identique)
    // - ou même portail Ancien + DPE kWh identique (ou adresse identique + DPE identique)
    if !same_portal {
        dpe_exact || addr_match
    } else {
        (dpe_exact && (kwh_exact || addr_match)) || (addr_match && price_diff_pct <= 1.5)
    }
}

/// Minuscules sans accents ni ligatures, pour comparer des noms écrits différemment selon les portails.
fn fold_lower_ascii(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars().flat_map(char::to_lowercase) {
        match c {
            'à' | 'â' | 'ä' | 'á' | 'ã' | 'å' => out.push('a'),
            'ç' => out.push('c'),
            'é' | 'è' | 'ê' | 'ë' => out.push('e'),
            'î' | 'ï' | 'í' | 'ì' => out.push('i'),
            'ô' | 'ö' | 'ó' | 'ò' | 'õ' => out.push('o'),
            'ù' | 'û' | 'ü' | 'ú' => out.push('u'),
            'ÿ' => out.push('y'),
            'œ' => out.push_str("oe"),
            'æ' => out.push_str("ae"),
            '’' | '\'' => out.push(' '),
            _ => out.push(c),
        }
    }
    out
}

/// Mots qui ne distinguent pas un programme d'un autre (« Résidence », « programme neuf », « T2 »…).
fn is_generic_programme_word(w: &str) -> bool {
    matches!(
        w,
        "le" | "la"
            | "les"
            | "l"
            | "d"
            | "de"
            | "du"
            | "des"
            | "et"
            | "a"
            | "au"
            | "aux"
            | "en"
            | "programme"
            | "programmes"
            | "program"
            | "immobilier"
            | "immobiliere"
            | "neuf"
            | "neufs"
            | "neuve"
            | "neuves"
            | "residence"
            | "residences"
            | "logement"
            | "logements"
            | "appartement"
            | "appartements"
            | "studio"
            | "studios"
            | "piece"
            | "pieces"
            | "vente"
            | "achat"
            | "nouveau"
            | "nouvelle"
            | "t1"
            | "t2"
            | "t3"
            | "t4"
            | "t5"
            | "seloger"
            | "logic"
            | "immo"
    )
}

/// Mot qui distingue une tranche d'un même programme (« Le Trianon 2 », « tranche II ») : deux tranches sont deux
/// programmes, jamais fusionnés.
fn is_phase_word(w: &str) -> bool {
    w.chars().any(|c| c.is_ascii_digit())
        || matches!(w, "ii" | "iii" | "iv" | "tranche" | "phase" | "bis")
}

/// Nom de programme réduit à ses mots distinctifs : minuscules sans accents, sans mots génériques, sans le nom des
/// communes ni code postal. `None` quand il ne reste rien de distinctif (« Résidence neuve à Villiers »).
pub fn normalize_programme_name(raw: &str, communes: &[&str]) -> Option<String> {
    let commune_words: Vec<String> = communes
        .iter()
        .flat_map(|c| {
            fold_lower_ascii(c)
                .split(|ch: char| !ch.is_alphanumeric())
                .filter(|w| w.len() >= 3)
                .map(String::from)
                .collect::<Vec<_>>()
        })
        .collect();
    let words: Vec<String> = fold_lower_ascii(raw)
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .filter(|w| !is_generic_programme_word(w))
        .filter(|w| !(w.len() == 5 && w.chars().all(|c| c.is_ascii_digit())))
        .filter(|w| !commune_words.iter().any(|cw| cw == w))
        .map(String::from)
        .collect();
    let joined = words.join(" ");
    let distinctive = words
        .iter()
        .any(|w| w.chars().filter(|c| c.is_alphabetic()).count() >= 3);
    if distinctive {
        Some(joined)
    } else {
        None
    }
}

/// Nom du programme repris du titre « LE TRIANON — T2 40 m² · Villiers-sur-Marne » que l'extension compose pour le
/// neuf. `None` pour les autres titres (« T2 Neuf · 40 m² — Villiers-sur-Marne »).
pub fn programme_name_from_title(title: &str) -> Option<String> {
    let (left, right) = title.split_once(" — ")?;
    let right = right.trim_start();
    let mut chars = right.chars();
    let starts_with_typology =
        matches!(chars.next(), Some('T')) && chars.next().is_some_and(|c| c.is_ascii_digit());
    let left = left.trim();
    if !starts_with_typology
        || left.chars().count() < 2
        || left.chars().count() > 80
        || left.contains("m²")
        || left.contains('€')
        || left.contains('·')
    {
        return None;
    }
    Some(left.to_string())
}

/// Nom du programme repris du titre d'une fiche de portail : « Programme Sylva », « Programme immobilier neuf Le
/// Trianon à Villiers-sur-Marne » (titre des fiches Logic-Immo Neuf capturées avant la v0.8.6), ou le titre composé
/// par l'extension (« LE TRIANON — T2 40 m² · Villiers-sur-Marne », voir [`programme_name_from_title`]). `None` pour un
/// titre descriptif (« Programme neuf à Villiers-sur-Marne », « Appartement 2 pièces »).
pub fn programme_name_from_portal_title(title: &str) -> Option<String> {
    if let Some(name) = programme_name_from_title(title) {
        return Some(name);
    }
    let collapsed = title.split_whitespace().collect::<Vec<_>>().join(" ");
    // Nom du portail en fin de titre (« … - Logic-Immo », « … | SeLoger Neuf »)
    let mut core = collapsed.as_str();
    for sep in [" - ", " | ", " – ", " • "] {
        if let Some((head, tail)) = core.rsplit_once(sep) {
            let t = fold_lower_ascii(tail);
            if t.contains("logic") || t.contains("seloger") || t.contains("immo") {
                core = head;
            }
        }
    }
    let folded = fold_lower_ascii(core);
    let mut rest_start = None;
    for prefix in [
        "programme immobilier neuf ",
        "programme immobilier ",
        "programme neuf ",
        "programme ",
    ] {
        if folded.starts_with(prefix) {
            rest_start = Some(prefix.chars().count());
            break;
        }
    }
    let rest: String = core.chars().skip(rest_start?).collect();
    // « … à Villiers-sur-Marne » : la commune suit le nom (« Programme neuf à Villiers » : aucun nom)
    let padded = format!(" {}", rest.trim());
    let name = match padded.find(" à ") {
        Some(idx) => padded[..idx].trim(),
        None => padded.trim(),
    };
    if name.chars().count() < 2
        || name.chars().count() > 80
        || name.contains('€')
        || name.contains("m²")
        || name.contains('·')
        || name.contains(" — ")
    {
        return None;
    }
    // Il faut un mot distinctif : « Programme neuf à Villiers » ne nomme aucun programme
    normalize_programme_name(name, &[])?;
    Some(name.to_string())
}

/// Années citées dans une date de livraison (« 4e trimestre 2027 » → 2027).
fn delivery_years(raw: Option<&str>) -> Vec<u16> {
    raw.unwrap_or("")
        .split(|c: char| !c.is_ascii_digit())
        .filter(|w| w.len() == 4)
        .filter_map(|w| w.parse::<u16>().ok())
        .filter(|y| (2015..=2045).contains(y))
        .collect()
}

/// Nom de programme distinctif d'une fiche : champ dédié, sinon repris du titre.
fn listing_programme_key(name: Option<&str>, title: &str, communes: &[&str]) -> Option<String> {
    name.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .or_else(|| programme_name_from_portal_title(title))
        .and_then(|n| normalize_programme_name(&n, communes))
}

/// Deux fiches décrivent-elles le même programme neuf (même résidence publiée sur deux portails, ou republiée) ?
///
/// Règles, de la plus sûre à la plus prudente :
/// - jamais l'ancien (un appartement ancien passe par [`is_strict_duplicate`]) ; même formule (VEFA, TVA 5,5 %, BRS)
///   et même code postal valide ; adresses et années de livraison qui ne se contredisent pas ;
/// - même nom de programme sur deux portails : même programme ; sur un même portail, l'adresse doit aussi concorder
///   (le portail publie normalement un programme une seule fois) ;
/// - un nom contenu dans l'autre (« Trianon » / « Le Trianon Parc ») : l'adresse doit concorder, et un numéro de
///   tranche (« Trianon 2 ») sépare toujours ;
/// - noms différents : jamais ;
/// - nom inconnu : seulement entre deux portails, avec la même rue et le même numéro.
pub fn is_same_programme(existing: &Listing, incoming: &IngestListingPayload) -> bool {
    use maxence_immo_domain::PropertyType;
    if existing.property_type == PropertyType::Ancien
        || incoming.property_type == PropertyType::Ancien
        || existing.property_type != incoming.property_type
    {
        return false;
    }
    let cp_a = existing.postal_code.trim();
    let cp_b = incoming.postal_code.trim();
    if cp_a.len() != 5 || !cp_a.chars().all(|c| c.is_ascii_digit()) || cp_a != cp_b {
        return false;
    }
    let (addr_a, addr_b) = (
        existing.raw_address.as_deref(),
        incoming.raw_address.as_deref(),
    );
    if addresses_conflict(addr_a, addr_b, &existing.commune, &incoming.commune) {
        return false;
    }
    let (years_a, years_b) = (
        delivery_years(existing.delivery_date.as_deref()),
        delivery_years(incoming.delivery_date.as_deref()),
    );
    if let (Some(ya), Some(yb)) = (years_a.iter().max(), years_b.iter().max()) {
        if ya.abs_diff(*yb) > 1 {
            return false;
        }
    }
    let same_portal = existing
        .source_portal
        .trim()
        .eq_ignore_ascii_case(incoming.source_portal.trim());
    let addr_match = addresses_match(addr_a, addr_b, &existing.commune, &incoming.commune);
    let communes = [existing.commune.as_str(), incoming.commune.as_str()];
    let name_a =
        listing_programme_key(existing.program_name.as_deref(), &existing.title, &communes);
    let name_b =
        listing_programme_key(incoming.program_name.as_deref(), &incoming.title, &communes);
    match (name_a, name_b) {
        (Some(a), Some(b)) if a == b => !same_portal || addr_match,
        (Some(a), Some(b)) => {
            let wa: Vec<&str> = a.split(' ').collect();
            let wb: Vec<&str> = b.split(' ').collect();
            let (short, long) = if wa.len() <= wb.len() {
                (&wa, &wb)
            } else {
                (&wb, &wa)
            };
            let contained = short.iter().all(|w| long.contains(w));
            let extra_is_phase = long
                .iter()
                .filter(|w| !short.contains(w))
                .any(|w| is_phase_word(w));
            contained && !extra_is_phase && addr_match
        }
        _ => {
            let same_number = match (
                addr_a.and_then(extract_leading_street_number),
                addr_b.and_then(extract_leading_street_number),
            ) {
                (Some(na), Some(nb)) => na == nb,
                _ => false,
            };
            !same_portal && addr_match && same_number
        }
    }
}

/// Capture d'un programme neuf SANS lieu (code postal absent) : est-ce le programme d'une fiche déjà en base ?
///
/// Le lieu manque quand la fiche du portail ne le donne pas de façon sûre (jamais l'adresse du promoteur à la place) :
/// la capture n'est gardée que si elle complète une fiche existante. Règles, plus strictes qu'avec un lieu :
/// - neuf seulement, même formule, deux portails différents ;
/// - même nom de programme distinctif, à l'identique (jamais un nom contenu dans l'autre) ;
/// - adresses et années de livraison qui ne se contredisent pas.
///
/// L'appelant ne fusionne que si une seule fiche répond (deux programmes homonymes dans deux communes : aucune).
pub fn is_same_programme_without_location(
    existing: &Listing,
    incoming: &IngestListingPayload,
) -> bool {
    use maxence_immo_domain::PropertyType;
    if !incoming.postal_code.trim().is_empty()
        || existing.property_type == PropertyType::Ancien
        || incoming.property_type == PropertyType::Ancien
        || existing.property_type != incoming.property_type
        || existing
            .source_portal
            .trim()
            .eq_ignore_ascii_case(incoming.source_portal.trim())
    {
        return false;
    }
    if addresses_conflict(
        existing.raw_address.as_deref(),
        incoming.raw_address.as_deref(),
        &existing.commune,
        &incoming.commune,
    ) {
        return false;
    }
    let (years_a, years_b) = (
        delivery_years(existing.delivery_date.as_deref()),
        delivery_years(incoming.delivery_date.as_deref()),
    );
    if let (Some(ya), Some(yb)) = (years_a.iter().max(), years_b.iter().max()) {
        if ya.abs_diff(*yb) > 1 {
            return false;
        }
    }
    let communes = [existing.commune.as_str()];
    let name_a =
        listing_programme_key(existing.program_name.as_deref(), &existing.title, &communes);
    let name_b =
        listing_programme_key(incoming.program_name.as_deref(), &incoming.title, &communes);
    matches!((name_a, name_b), (Some(a), Some(b)) if a == b)
}

fn contains_apartment_code(text: &str, code: &str) -> bool {
    // Exclut les trimestres de livraison ("livraison t2 2027", "t1 2026") et lignes de tramway ("tram t1", "tramway t2")
    let words: Vec<&str> = text
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect();
    for (i, w) in words.iter().enumerate() {
        if *w != code {
            continue;
        }
        let prev = i
            .checked_sub(1)
            .and_then(|idx| words.get(idx))
            .copied()
            .unwrap_or("");
        let next = words.get(i + 1).copied().unwrap_or("");
        if matches!(
            prev,
            "livraison" | "tram" | "tramway" | "ligne" | "trimestre"
        ) {
            continue;
        }
        if next.len() == 4 && next.starts_with("20") && next.chars().all(|c| c.is_ascii_digit()) {
            continue;
        }
        return true;
    }
    false
}

/// Vérifie rigoureusement le critère « 1 chambre minimum » (T2, T3+ avec 1, 2 chambres ou plus).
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
        if beds == 0 {
            return (false, "0 chambre déclarée (studio / T1).".to_string());
        }
        if beds == 1 {
            return (
                true,
                "1 chambre confirmée dans l'annonce (≥ 1 ch. ✓).".to_string(),
            );
        }
        return (
            true,
            format!(
                "{} chambres confirmées (critère ≥ 1 chambre respecté ✓).",
                beds
            ),
        );
    }

    if let Some(rooms) = payload.rooms {
        if rooms == 1 {
            return (
                false,
                "1 pièce (studio) — pas de chambre séparée.".to_string(),
            );
        }
        if rooms == 2 {
            if text.contains("double séjour") && !text.contains("chambre") {
                return (
                    false,
                    "2 pièces décrit comme double séjour sans chambre mentionnée.".to_string(),
                );
            }
            return (
                true,
                "T2 (2 pièces) compatible critère ≥ 1 chambre.".to_string(),
            );
        }
        if rooms >= 3 {
            return (
                true,
                format!(
                    "T{} ({} pièces) compatible critère ≥ 1 chambre.",
                    rooms, rooms
                ),
            );
        }
    }

    if text.contains("1 chambre")
        || text.contains("une chambre")
        || text.contains("2 chambres")
        || text.contains("deux chambres")
        || text.contains("3 chambres")
        || contains_apartment_code(&text, "t2")
        || contains_apartment_code(&text, "f2")
        || contains_apartment_code(&text, "t3")
        || contains_apartment_code(&text, "f3")
    {
        (
            true,
            "≥ 1 chambre (T2/T3+) détecté dans la description.".to_string(),
        )
    } else if text.contains("studio") || contains_apartment_code(&text, "t1") {
        (false, "Studio / T1 détecté.".to_string())
    } else {
        (
            true,
            "Nombre de chambres non précisé — à confirmer lors de la lecture complète.".to_string(),
        )
    }
}

/// Prime de prix du neuf sur l'ancien local, à TVA 20 % (DVF 2024-2025 : VEFA ≈ 1,35 × ancien autour des
/// gares du référentiel, dont ≈ 5 % de parking vendu avec le logement). Vérifiée contre les données générées
/// par un test du serveur.
pub const NEUF_PREMIUM_OVER_ANCIEN: f64 = 1.30;
/// Passage d'un prix TTC à TVA 20 % au même prix hors taxes taxé à 5,5 % (zones ANRU / QPV).
pub const TVA_55_OVER_TVA_20: f64 = 1.055 / 1.20;

/// Distance en kilomètres au format français : 1500 → « 1,5 km », 2000 → « 2 km ».
fn format_km(meters: u32) -> String {
    let km = format!("{:.1}", meters as f64 / 1000.0);
    format!("{} km", km.trim_end_matches(".0").replace('.', ","))
}

/// Pouvoir d'achat (sur 40) selon la surface achetable sur le marché libre, continu pour départager les gares :
/// 4 pts à 8 m² sous la surface minimale, 26 pts à la surface minimale, 40 pts à 16 m² au-dessus.
fn purchasing_power_points(m2: f64, min_m2: f64) -> f64 {
    if !m2.is_finite() || m2 <= min_m2 - 8.0 {
        4.0
    } else if m2 < min_m2 {
        4.0 + 22.0 * (m2 - (min_m2 - 8.0)) / 8.0
    } else {
        (26.0 + 14.0 * (m2 - min_m2) / 16.0).min(40.0)
    }
}

/// Lignes de métro en service prises en compte (le Grand Paris Express est traité à part).
fn is_metro_in_service(line: &str) -> bool {
    matches!(line, "M1" | "M7" | "M8" | "M9" | "M11" | "M14")
}

/// Mode A : classe stratégiquement les gares du référentiel face aux enveloppes LBP de l'utilisateur.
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
    // VEFA seule (recherche « Neuf VEFA + PTZ ») : 0 si l'enveloppe n'est pas finançable (ex. TAEG au-delà de l'usure).
    let budget_vefa_only = envelopes
        .iter()
        .find(|e| e.kind == EnvelopeKind::NeufVefa && e.eligible)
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
        let m2_price = st
            .median_t2_price_per_m2
            .to_f64()
            .unwrap_or(5000.0)
            .max(1500.0);
        // Neuf classique : +30 % sur l'ancien local (DVF 2024-2025 : VEFA ≈ 1,35 × ancien, dont ≈ 5 % de parking
        // vendu avec le logement) ; TVA 5,5 % au lieu de 20 % : même prix hors taxes × 1,055 / 1,20 ; BRS ≈ -28 %.
        let neuf_m2_price = if st.has_anru_tva55_or_brs && budget_tva55.is_some() {
            m2_price * NEUF_PREMIUM_OVER_ANCIEN * TVA_55_OVER_TVA_20
        } else {
            m2_price * NEUF_PREMIUM_OVER_ANCIEN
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

        // Formules neuves prises une à une (recherche par formule) : VEFA au prix TVA 20 %, TVA 5,5 % au même prix HT.
        let vefa_m2_price = m2_price * NEUF_PREMIUM_OVER_ANCIEN;
        let buyable_vefa = (budget_vefa_only / vefa_m2_price * 10.0).round() / 10.0;
        let buyable_tva55 = if st.has_anru_tva55_or_brs {
            budget_tva55.map(|b| (b / (vefa_m2_price * TVA_55_OVER_TVA_20) * 10.0).round() / 10.0)
        } else {
            None
        };

        let acc_ancien = buyable_ancien >= min_m2;
        let acc_neuf = buyable_neuf >= min_m2;
        let acc_brs = buyable_brs.is_some_and(|m| m >= min_m2);
        let acc_vefa = buyable_vefa >= min_m2;
        let acc_tva55 = buyable_tva55.is_some_and(|m| m >= min_m2);

        let best_m2 = buyable_ancien
            .max(buyable_neuf)
            .max(buyable_brs.unwrap_or(0.0));

        // Score stratégique /100
        // 1. Pouvoir d'achat en m² (40 pts), sur le marché libre (ancien ou neuf). Le BRS, rare, à revente
        // encadrée et sous plafonds de ressources, est un bonus du critère 3, pas la base du classement.
        let market_m2 = buyable_ancien.max(buyable_neuf);
        let power_pts = purchasing_power_points(market_m2, min_m2);

        // 2. Qualité transport & horizon (35 pts)
        let has_metro_est = st.lines.iter().any(|l| is_metro_in_service(l));
        let mut transit_pts: f64 = if st.is_interchange_rer_a_gpe {
            35.0
        } else if has_metro_est && st.has_gpe {
            33.0
        } else if st.has_rer_a {
            29.0
        } else if has_metro_est
            || (st.horizon == StationHorizon::Automne2027 && st.has_existing_rail_today)
        {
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

        // 3. Liquidité DVF & leviers neuf/BRS (15 pts) — ventes de T2 anciens sur 2 ans dans le rayon DVF
        let mut market_pts: f64 = if st.dvf_t2_sample_count >= 150 {
            11.0
        } else if st.dvf_t2_sample_count >= 60 {
            9.0
        } else if st.dvf_t2_sample_count >= 20 {
            7.0
        } else {
            5.0
        };
        if st.dvf_radius_m > 1000 {
            // Marché trop étroit à 10 min à pied pour que le prix médian soit représentatif de la gare elle-même
            market_pts = (market_pts - 2.0).max(3.0);
        }
        // Leviers : neuf à TVA 5,5 % accessible (+2), BRS accessible (+2)
        if st.has_anru_tva55_or_brs && acc_neuf {
            market_pts += 2.0;
        }
        if acc_brs {
            market_pts += 2.0;
        }
        let market_pts = market_pts.min(15.0);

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
                    .filter(|l| is_metro_in_service(l))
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
        } else if st.has_existing_rail_today && st.has_gpe {
            highlights.push(format!(
                "Déjà desservie ({}) + futur GPE",
                st.existing_connections.join(" / ")
            ));
        } else if st.has_existing_rail_today {
            // Gares RER C / RER D sans projet Grand Paris Express : ne pas promettre de « futur GPE ».
            highlights.push(format!(
                "Desservie aujourd'hui ({}) · {} min de Paris centre",
                st.existing_connections.join(" / "),
                st.minutes_to_paris_center
            ));
        }
        if acc_ancien {
            highlights.push(format!(
                "~{} m² achetables dans l'ancien",
                fr_num(buyable_ancien, 0)
            ));
        }
        // Une ligne par formule neuve : la VEFA (TVA 20 %) et la TVA 5,5 % ont chacune leur enveloppe
        if acc_vefa {
            highlights.push(format!(
                "~{} m² achetables en neuf VEFA + PTZ",
                fr_num(buyable_vefa, 0)
            ));
        }
        if let Some(m_tva) = buyable_tva55.filter(|_| acc_tva55) {
            highlights.push(format!(
                "~{} m² achetables en neuf TVA 5,5 %",
                fr_num(m_tva, 0)
            ));
        }
        if let Some(m_brs) = buyable_brs.filter(|&m| m >= min_m2) {
            highlights.push(format!("~{} m² accessibles en BRS", fr_num(m_brs, 0)));
        }

        let mut cautions = Vec::new();
        if !acc_ancien && !acc_neuf && !acc_brs {
            cautions.push(format!(
                "Marché tendu pour le budget actuel (surface médiane estimée {} m² < {} m²).",
                fr_num(best_m2, 0),
                fr_num(min_m2, 0)
            ));
        }
        if st.flood_risk == FloodRiskLevel::EleveMarneSeine {
            cautions.push(st.flood_note.clone());
        }
        if !st.has_existing_rail_today {
            cautions.push(format!("Transport lourd attendu à {}", st.horizon_label));
        }
        if st.dvf_radius_m > 1000 {
            cautions.push(format!(
                "Peu de ventes à 10 min à pied : prix DVF calculé sur {} ({} ventes de T2 en 2024-2025).",
                format_km(st.dvf_radius_m),
                st.dvf_t2_sample_count
            ));
        }
        if !st.vigilance_note.is_empty() {
            cautions.push(st.vigilance_note.clone());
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
            buyable_m2_vefa: buyable_vefa,
            buyable_m2_tva55: buyable_tva55,
            accessible_vefa: acc_vefa,
            accessible_tva55: acc_tva55,
            highlights,
            cautions,
        });
    }

    out.sort_by_key(|a| std::cmp::Reverse(a.score));
    out
}

/// Classe l'état général du bien (section Performance énergétique / Critères) :
/// - `2` : Rénovation nécessaire / À rénover / Travaux à prévoir (malus fort)
/// - `1` : À rafraîchir / État moyen (malus modéré)
/// - `0` : Bon état / Très bon état / Refait à neuf / Neutre
pub fn property_condition_penalty_level(raw: &str) -> u8 {
    let low = raw
        .trim()
        .to_lowercase()
        .replace(['é', 'è', 'ê', 'ë'], "e")
        .replace(['à', 'â'], "a")
        .replace(['î', 'ï'], "i")
        .replace('ô', "o")
        .replace(['ù', 'û'], "u");
    if low.is_empty() {
        return 0;
    }
    if low.contains("renovation necessaire")
        || low.contains("a renover")
        || low.contains("travaux a prevoir")
        || low.contains("gros travaux")
        || low.contains("renovation complete")
        || low.contains("renovation lourde")
        || low.contains("rehabilitation")
        || low.contains("mauvais etat")
        || low.contains("a refaire")
        || low.contains("travaux importants")
    {
        return 2;
    }
    if low.contains("a rafraichir")
        || low.contains("rafraichissement")
        || low.contains("etat moyen")
        || low.contains("travaux legers")
        || low.contains("petits travaux")
    {
        return 1;
    }
    0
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
                    "À {} min à pied réels de {}",
                    fr_num(mins, 0),
                    listing
                        .geo
                        .nearest_station_name
                        .as_deref()
                        .unwrap_or("la gare")
                ));
                98.0
            } else if mins <= 8.0 {
                strengths.push(format!(
                    "À {} min à pied de {}",
                    fr_num(mins, 0),
                    listing
                        .geo
                        .nearest_station_name
                        .as_deref()
                        .unwrap_or("la gare")
                ));
                88.0
            } else if mins <= profile.max_walk_minutes as f64 {
                strengths.push(format!(
                    "Dans la limite des {} min ({} min à pied)",
                    profile.max_walk_minutes,
                    fr_num(mins, 0)
                ));
                76.0
            } else if mins <= (profile.max_walk_minutes as f64) + 3.0 {
                warnings.push(format!(
                    "Légèrement au-delà des {} min ({} min à pied estimés).",
                    profile.max_walk_minutes,
                    fr_num(mins, 1)
                ));
                45.0
            } else {
                warnings.push(format!(
                    "Hors critère ≤ {} min ({} min à pied de la gare la plus proche).",
                    profile.max_walk_minutes,
                    fr_num(mins, 0)
                ));
                15.0
            }
        }
        None => {
            if let (Some(min_w), Some(max_w)) =
                (listing.geo.walk_minutes_min, listing.geo.walk_minutes_max)
            {
                phone_questions.push(
                    "Quelle est l'adresse exacte parmi les candidats DPE ADEME pour confirmer le temps de marche ?".to_string()
                );
                let max_ok = profile.max_walk_minutes as f64;
                if max_w <= max_ok {
                    strengths.push(format!(
                        "Tous les candidats DPE sont entre {} et {} min à pied (≤ {} min)",
                        fr_num(min_w, 0),
                        fr_num(max_w, 0),
                        profile.max_walk_minutes
                    ));
                    80.0
                } else if min_w <= max_ok {
                    warnings.push(format!(
                        "Fourchette estimée entre {} et {} min à pied : confirmer la rue exacte.",
                        fr_num(min_w, 0),
                        fr_num(max_w, 0)
                    ));
                    58.0
                } else {
                    warnings.push(format!(
                        "Candidats DPE estimés entre {} et {} min (> {} min).",
                        fr_num(min_w, 0),
                        fr_num(max_w, 0),
                        profile.max_walk_minutes
                    ));
                    25.0
                }
            } else {
                warnings.push(
                    "Temps de marche exact non confirmé (adresse masquée dans l'annonce)."
                        .to_string(),
                );
                phone_questions.push(
                    "Quelle est la rue exacte (ou le numéro DPE à 13 chiffres) pour vérifier le temps de marche réel ?".to_string()
                );
                55.0
            }
        }
    };

    // 2. Score Faisabilité Financière LBP & Budget propriétaire réel (0..100)
    let finance_raw: f64 = match plan {
        Some(p) => {
            let hcsf = p.debt_ratio_pct.to_f64().unwrap_or(40.0);
            let effort = p.total_effort_ratio_pct.to_f64().unwrap_or(hcsf);
            let rfr_blocked = p.warnings.iter().any(|w| w.starts_with("Non éligible"));
            if p.financeable && effort <= 32.0 {
                strengths.push(format!(
                    "Confortablement finançable (HCSF {} % · tout compris {} €/mois soit {} %)",
                    fr_num(hcsf, 1),
                    fr_dec(p.total_monthly_housing_cost, 0),
                    fr_num(effort, 1)
                ));
                96.0
            } else if p.financeable && effort <= 35.5 {
                strengths.push(format!(
                    "Finançable LBP & budget propriétaire respecté ({} €/mois tout compris · reste à vivre réel {} €)",
                    fr_dec(p.total_monthly_housing_cost, 0), fr_dec(p.reste_a_vivre, 0)
                ));
                85.0
            } else if p.financeable {
                warnings.push(format!(
                    "Finançable HCSF ({} %), mais effort logement réel élevé ({} % · {} €/mois tout compris).",
                    fr_num(hcsf, 1), fr_num(effort, 1), fr_dec(p.total_monthly_housing_cost, 0)
                ));
                68.0
            } else if rfr_blocked {
                warnings.push("Hors plafond de revenus RFR (BRS / TVA 5,5 %).".to_string());
                15.0
            } else if hcsf <= 35.0 && !p.budget_ok {
                warnings.push(format!(
                    "OK banque HCSF ({} %), MAIS hors budget propriétaire tout compris ({} €/mois dont {} € de charges TF/copro/MRH/entretien).",
                    fr_num(hcsf, 1), fr_dec(p.total_monthly_housing_cost, 0), fr_dec(p.total_owner_charges_monthly, 0)
                ));
                44.0
            } else if hcsf <= 35.0 && !p.usury_ok {
                warnings.push(format!(
                    "TAEG ({} %) au-dessus du taux d'usure : délégation d'assurance nécessaire.",
                    fr_dec(p.taeg_pct, 2)
                ));
                48.0
            } else if hcsf <= 35.0 {
                warnings.push(format!(
                    "Reste à vivre réel ({} €/mois) sous le seuil prudent Île-de-France malgré un HCSF à {} %.",
                    fr_dec(p.reste_a_vivre, 0), fr_num(hcsf, 1)
                ));
                42.0
            } else if hcsf <= 37.0 {
                warnings.push(format!(
                    "Légèrement hors capacité HCSF ({} % · {} €/mois tout compris) : négociable ou apport à ajuster.",
                    fr_num(hcsf, 1), fr_dec(p.total_monthly_housing_cost, 0)
                ));
                34.0
            } else {
                warnings.push(format!(
                    "Hors capacité HCSF ({} % banque · {} % tout compris).",
                    fr_num(hcsf, 1),
                    fr_num(effort, 1)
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
                strengths.push(format!(
                    "Décote attractive : {} % sous le prix médian DVF local",
                    fr_num(diff, 1)
                ));
                96.0
            } else if diff <= -3.0 {
                strengths.push(format!(
                    "Bien positionné : {} % sous la médiane DVF locale",
                    fr_num(diff, 1)
                ));
                85.0
            } else if diff <= 6.0 {
                72.0
            } else if diff <= 15.0 {
                warnings.push(format!(
                    "Prix affiché +{} % au-dessus du DVF local : marge de négociation à tester.",
                    fr_num(diff, 1)
                ));
                50.0
            } else {
                warnings.push(format!(
                    "Bien nettement surcoté (+{} % vs DVF local).",
                    fr_num(diff, 1)
                ));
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
        strengths.push(format!(
            "Belle surface T2 ({} m²)",
            fr_num(listing.surface_m2, 0)
        ));
    } else if listing.surface_m2 >= profile.min_surface_m2 {
        quality_raw += 6.0;
    } else {
        quality_raw -= 18.0;
        warnings.push(format!(
            "Surface ({} m²) inférieure à votre cible ({} m²).",
            fr_num(listing.surface_m2, 0),
            fr_num(profile.min_surface_m2, 0)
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
            strengths.push(format!(
                "Bon DPE ({})",
                listing.dpe_letter.as_deref().unwrap_or("")
            ));
        }
        Some("D") => quality_raw += 3.0,
        Some("E") => {
            quality_raw -= 6.0;
            warnings.push("DPE E : anticiper le budget chauffage / isolation.".to_string());
        }
        Some("F") | Some("G") => {
            quality_raw -= if profile.penalize_dpe_fg { 26.0 } else { 12.0 };
            warnings.push(
                "Passoire thermique (DPE F/G) : travaux énergétiques à chiffrer et négocier."
                    .to_string(),
            );
        }
        _ => {
            phone_questions.push(
                "Quelle est l'étiquette DPE officielle et sa date de réalisation ?".to_string(),
            );
        }
    }
    if let (Some(lo), Some(hi)) = (
        listing.annual_energy_cost_min,
        listing.annual_energy_cost_max,
    ) {
        let avg = ((lo + hi).to_f64().unwrap_or(0.0)) / 2.0;
        if avg > 0.0 && avg <= 750.0 {
            quality_raw += 4.0;
            strengths.push(format!(
                "Facture énergétique DPE maîtrisée ({}–{} €/an, soit ~{} €/mois)",
                fr_dec(lo, 0),
                fr_dec(hi, 0),
                fr_num(avg / 12.0, 0)
            ));
        } else if avg >= 1300.0 {
            quality_raw -= 5.0;
            warnings.push(format!(
                "Facture énergétique DPE élevée ({}–{} €/an, soit ~{} €/mois) : vérifier si chauffage inclus dans la copro.",
                fr_dec(lo, 0), fr_dec(hi, 0), fr_num(avg / 12.0, 0)
            ));
        }
    }
    let mut condition_risk_malus = 0.0;
    if let Some(cond) = listing
        .property_condition
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        match property_condition_penalty_level(cond) {
            2 => {
                quality_raw -= 24.0;
                condition_risk_malus = 10.0;
                warnings.push(format!(
                    "État du bien (« {} ») : malus rénovation — prévoir un budget travaux (souvent 600 à 1 200 €/m²) en plus de votre apport.",
                    cond
                ));
                phone_questions.push(
                    "Quel est le détail et le chiffrage estimé des travaux de rénovation nécessaires (électricité, plomberie, fenêtres, cuisine/SDB) ?".to_string(),
                );
            }
            1 => {
                quality_raw -= 10.0;
                warnings.push(format!(
                    "État du bien (« {} ») : prévoir une enveloppe rafraîchissement (peintures, sols, cuisine/SDB).",
                    cond
                ));
                phone_questions.push(
                    "Quels postes de rafraîchissement sont à prévoir dans le logement ?"
                        .to_string(),
                );
            }
            _ => {
                let low = cond.to_lowercase();
                if low.contains("refait")
                    || low.contains("très bon")
                    || low.contains("tres bon")
                    || low.contains("excellent")
                    || low.contains("rénové")
                    || low.contains("renove")
                {
                    quality_raw += 4.0;
                    strengths.push(format!("État du bien : {}", cond));
                }
            }
        }
    }
    let quality_raw = quality_raw.clamp(0.0, 100.0);

    // 5. Score Risques & Certitude (0..100)
    let mut risk_raw: f64 = 90.0 - condition_risk_malus;
    if listing.geo.georisques_flood_alert {
        risk_raw -= 35.0;
        warnings
            .push("Vigilance PPRI inondation (Marne/Seine) détectée sur le secteur.".to_string());
        phone_questions
            .push("L'immeuble ou la cave sont-ils situés en zone inondable PPRI ?".to_string());
    }
    match listing.geo.confidence {
        AddressConfidence::Exact => {}
        AddressConfidence::AdemeResolved => risk_raw -= 5.0,
        AddressConfidence::MultipleCandidates => risk_raw -= 18.0,
        AddressConfidence::Approximate => risk_raw -= 25.0,
    }
    if listing.property_type == maxence_immo_domain::PropertyType::NeufBrs
        && listing.monthly_brs_fee.is_none()
    {
        phone_questions.push("Quel est le montant exact de la redevance foncière BRS (€/m²/mois) et son indice de révision annuel ?".to_string());
    }
    if listing.monthly_copro_charges.is_none() {
        phone_questions.push("Quel est le montant exact des charges mensuelles de copropriété et que comprennent-elles (chauffage/eau) ?".to_string());
    }
    if listing.annual_property_tax.is_none() || listing.annual_property_tax_is_estimated {
        phone_questions
            .push("Quel est le montant exact de la dernière taxe foncière ?".to_string());
    }
    phone_questions.push(
        "Y a-t-il des travaux importants votés ou prévus en AG (ravalement, toiture, ascenseur) ?"
            .to_string(),
    );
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

    let verdict = if total >= 80 && plan.is_none_or(|p| p.financeable) {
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
pub fn compute_dvf_diff_pct(
    price: Decimal,
    surface_m2: f64,
    local_median_m2: Decimal,
) -> Option<f64> {
    if surface_m2 <= 5.0 || local_median_m2 <= Decimal::ZERO {
        return None;
    }
    let price_m2 = price.to_f64()? / surface_m2;
    let med = local_median_m2.to_f64()?;
    Some(((price_m2 - med) / med * 1000.0).round() / 10.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;
    use maxence_immo_domain::{GeoResolution, ListingStatus, PropertyType};

    /// Titres, noms de programme et adresses viennent des annonces : aucune analyse ne doit paniquer
    /// sur des accents, tirets longs ou symboles. Textes pseudo-aléatoires reproductibles.
    #[test]
    fn analyse_des_noms_et_adresses_ne_panique_jamais() {
        const MORCEAUX: &[&str] = &[
            "Programme ",
            "Résidence ",
            "Le Clos ",
            "Les Jardins de ",
            "neuf ",
            " à ",
            " — ",
            " - ",
            "–",
            "·",
            "T2",
            "t2 ",
            "tram ",
            "livraison ",
            "2027",
            "12",
            "bis ",
            "rue ",
            "avenue ",
            "Villiers-sur-Marne",
            "Créteil",
            "Saint-Maur-des-Fossés",
            "€",
            "m²",
            "é",
            "É",
            "İ",
            "ß",
            "😀",
            "\u{301}",
            "\u{a0}",
            " ",
            "\n",
            ",",
            ".",
            ":",
            "Rénovation",
            "travaux",
        ];
        let mut graine: u64 = 0x5eed_2026_1207;
        let mut suivant = || {
            graine = graine
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            (graine >> 33) as usize
        };
        for _ in 0..4_000 {
            let n = 1 + suivant() % 12;
            let texte: String = (0..n)
                .map(|_| MORCEAUX[suivant() % MORCEAUX.len()])
                .collect();
            let resultat = std::panic::catch_unwind(|| {
                let t = texte.as_str();
                let _ = normalize_programme_name(t, &[t, "Créteil"]);
                let _ = programme_name_from_title(t);
                let _ = programme_name_from_portal_title(t);
                let _ = property_condition_penalty_level(t);
                let _ = normalize_floor_token(Some(t));
                let _ = extract_leading_street_number(t);
                let _ = address_street_tokens(t, t);
                let _ = addresses_conflict(Some(t), Some("12 rue de Paris"), t, "Créteil");
                let _ = addresses_match(Some(t), Some(t), t, t);
                let _ = fold_lower_ascii(t);
                let _ = delivery_years(Some(t));
                let _ = listing_programme_key(Some(t), t, &[t]);
                let _ = contains_apartment_code(t, "t2");
            });
            assert!(resultat.is_ok(), "panique sur le texte {texte:?}");
        }
    }

    #[test]
    fn dvf_radius_and_metro_lines_are_rendered_correctly() {
        assert_eq!(format_km(1000), "1 km");
        assert_eq!(format_km(1500), "1,5 km");
        assert_eq!(format_km(2000), "2 km");
        for line in ["M1", "M7", "M8", "M9", "M11", "M14"] {
            assert!(is_metro_in_service(line), "{}", line);
        }
        for line in ["M15 Sud", "M15 Est", "RER A", "T7"] {
            assert!(!is_metro_in_service(line), "{}", line);
        }
        // TVA 5,5 % : même prix hors taxes, environ 12 % de moins qu'à 20 %
        assert!((NEUF_PREMIUM_OVER_ANCIEN * TVA_55_OVER_TVA_20 - 1.1429).abs() < 0.001);
    }

    #[test]
    fn purchasing_power_is_continuous_and_monotonic() {
        let min = 34.0;
        assert_eq!(purchasing_power_points(20.0, min), 4.0);
        assert_eq!(purchasing_power_points(26.0, min), 4.0);
        assert!((purchasing_power_points(30.0, min) - 15.0).abs() < 1e-9);
        assert_eq!(purchasing_power_points(34.0, min), 26.0);
        assert!((purchasing_power_points(42.0, min) - 33.0).abs() < 1e-9);
        assert_eq!(purchasing_power_points(50.0, min), 40.0);
        assert_eq!(purchasing_power_points(80.0, min), 40.0);
        assert_eq!(purchasing_power_points(f64::NAN, min), 4.0);
        // Continue au seuil et croissante partout : deux surfaces différentes ne donnent pas le même score
        assert!((purchasing_power_points(33.999, min) - 26.0).abs() < 0.01);
        let mut prev = 0.0;
        for tenth in 200..=600 {
            let p = purchasing_power_points(tenth as f64 / 10.0, min);
            assert!(p >= prev);
            prev = p;
        }
    }
    use rust_decimal_macros::dec;

    #[allow(clippy::too_many_arguments)]
    fn sample_listing(
        portal: &str,
        pt: PropertyType,
        price: Decimal,
        surface_m2: f64,
        dpe: Option<&str>,
        kwh: Option<f64>,
        floor: Option<&str>,
        addr: Option<&str>,
    ) -> Listing {
        let now = Utc::now();
        Listing {
            lots: Vec::new(),
            program_name: None,
            id: "id-1".to_string(),
            fingerprint: compute_dedup_fingerprint("93160", surface_m2, Some(2), dpe),
            title: "T2 40 m² Noisy-le-Grand".to_string(),
            url: Some("https://www.seloger.com/annonce/achat/93160/AAA".to_string()),
            source_portal: portal.to_string(),
            property_type: pt,
            price,
            surface_m2,
            rooms: Some(2),
            bedrooms: Some(1),
            is_valid_one_bedroom: true,
            one_bedroom_note: String::new(),
            commune: "Noisy-le-Grand".to_string(),
            postal_code: "93160".to_string(),
            raw_address: addr.map(String::from),
            dpe_letter: dpe.map(String::from),
            dpe_kwh: kwh,
            ges_letter: None,
            ges_kg: None,
            dpe_number: None,
            dpe_date: None,
            floor: floor.map(String::from),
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
                total: 70,
                transit_score: 70,
                finance_score: 70,
                dvf_score: 70,
                quality_score: 70,
                risk_score: 70,
                verdict: String::new(),
                strengths: Vec::new(),
                warnings: Vec::new(),
                phone_questions: Vec::new(),
            },
            created_at: now,
            updated_at: now,
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn sample_payload(
        portal: &str,
        pt: PropertyType,
        price: Decimal,
        surface_m2: f64,
        dpe: Option<&str>,
        kwh: Option<f64>,
        floor: Option<&str>,
        addr: Option<&str>,
    ) -> IngestListingPayload {
        IngestListingPayload {
            lots: Vec::new(),
            crawl_job_id: None,
            program_name: None,
            title: "T2 Noisy-le-Grand".to_string(),
            url: Some("https://www.seloger.com/annonce/achat/93160/BBB".to_string()),
            source_portal: portal.to_string(),
            property_type: pt,
            price,
            surface_m2,
            rooms: Some(2),
            bedrooms: Some(1),
            commune: "Noisy-le-Grand".to_string(),
            postal_code: "93160".to_string(),
            raw_address: addr.map(String::from),
            coord: None,
            coord_is_exact: false,
            dpe_letter: dpe.map(String::from),
            dpe_kwh: kwh,
            ges_letter: None,
            ges_kg: None,
            dpe_number: None,
            dpe_date: None,
            floor: floor.map(String::from),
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
            monthly_brs_fee: None,
            annual_energy_cost_min: None,
            annual_energy_cost_max: None,
            description: None,
            image_url: None,
        }
    }

    #[test]
    fn strict_dedup_keeps_distinct_apartments_and_merges_true_duplicates() {
        let existing = sample_listing(
            "SeLoger",
            PropertyType::Ancien,
            dec!(195000),
            40.0,
            Some("D"),
            Some(210.0),
            Some("2e étage"),
            Some("Rue de l'Université"),
        );

        // 1. Deux T2 différents sur SeLoger (40 vs 41 m², prix différents) -> JAMAIS fusionner
        let diff_flat = sample_payload(
            "SeLoger",
            PropertyType::Ancien,
            dec!(219000),
            41.0,
            Some("D"),
            None,
            None,
            None,
        );
        assert!(!is_strict_duplicate(&existing, &diff_flat));

        // 2. Même surface et prix proche mais rue différente -> JAMAIS fusionner
        let diff_street = sample_payload(
            "Leboncoin",
            PropertyType::Ancien,
            dec!(197000),
            40.0,
            Some("D"),
            Some(210.0),
            Some("2e étage"),
            Some("Avenue Aristide Briand"),
        );
        assert!(!is_strict_duplicate(&existing, &diff_street));

        // 2b. Deux rues distinctes à Montreuil contenant toutes deux "93100 Montreuil" -> JAMAIS fusionner !
        let mut montreuil_a = sample_listing(
            "SeLoger",
            PropertyType::Ancien,
            dec!(210000),
            42.0,
            Some("D"),
            None,
            None,
            Some("14 rue Victor Hugo, 93100 Montreuil"),
        );
        montreuil_a.commune = "Montreuil".to_string();
        montreuil_a.postal_code = "93100".to_string();
        let mut montreuil_b = sample_payload(
            "SeLoger",
            PropertyType::Ancien,
            dec!(211000),
            42.0,
            Some("D"),
            None,
            None,
            Some("88 boulevard Chanzy, 93100 Montreuil"),
        );
        montreuil_b.commune = "Montreuil".to_string();
        montreuil_b.postal_code = "93100".to_string();
        assert!(!is_strict_duplicate(&montreuil_a, &montreuil_b));

        // 3. Même immeuble mais étage différent -> JAMAIS fusionner
        let diff_floor = sample_payload(
            "Leboncoin",
            PropertyType::Ancien,
            dec!(196000),
            40.0,
            Some("D"),
            Some(210.0),
            Some("5e étage"),
            Some("Rue de l'Université"),
        );
        assert!(!is_strict_duplicate(&existing, &diff_floor));

        // 4. Deux lots Neuf VEFA distincts sur SeLoger (même CP, même surface, DPE inconnu) -> JAMAIS fusionner
        let existing_neuf = sample_listing(
            "SeLoger",
            PropertyType::NeufVefa,
            dec!(215000),
            40.0,
            None,
            None,
            None,
            None,
        );
        let lot2_neuf = sample_payload(
            "SeLoger",
            PropertyType::NeufVefa,
            dec!(216000),
            40.0,
            None,
            None,
            None,
            None,
        );
        assert!(!is_strict_duplicate(&existing_neuf, &lot2_neuf));

        // 5. Vrai doublon inter-portails (SeLoger + Leboncoin : même CP, surface ±0.3 m², prix ±2 %, même DPE D) -> FUSIONNE
        let cross_portal_dup = sample_payload(
            "Leboncoin",
            PropertyType::Ancien,
            dec!(199000),
            40.2,
            Some("D"),
            Some(210.0),
            Some("2e"),
            Some("Rue de l'Université"),
        );
        assert!(is_strict_duplicate(&existing, &cross_portal_dup));

        // 6. evaluate_one_bedroom : 1 chambre minimum (accepte 1 ch., 2 ch., T3+, rejette studio / 0 ch.)
        let mut studio_vefa = sample_payload(
            "SeLoger",
            PropertyType::NeufVefa,
            dec!(180000),
            28.0,
            None,
            None,
            None,
            None,
        );
        studio_vefa.rooms = None;
        studio_vefa.bedrooms = None;
        studio_vefa.title = "Studio neuf livraison T2 2027".to_string();
        assert!(!evaluate_one_bedroom(&studio_vefa).0);

        let mut three_rooms = sample_payload(
            "Leboncoin",
            PropertyType::Ancien,
            dec!(220000),
            55.0,
            None,
            None,
            None,
            None,
        );
        three_rooms.rooms = Some(3);
        three_rooms.bedrooms = None;
        three_rooms.title = "Appartement 3 pièces lumineux".to_string();
        assert!(evaluate_one_bedroom(&three_rooms).0);

        let mut two_beds = sample_payload(
            "SeLoger",
            PropertyType::Ancien,
            dec!(235000),
            58.0,
            None,
            None,
            None,
            None,
        );
        two_beds.rooms = Some(3);
        two_beds.bedrooms = Some(2);
        two_beds.title = "Appartement T3 2 chambres".to_string();
        assert!(evaluate_one_bedroom(&two_beds).0);

        let mut zero_beds = sample_payload(
            "SeLoger",
            PropertyType::Ancien,
            dec!(160000),
            30.0,
            None,
            None,
            None,
            None,
        );
        zero_beds.rooms = Some(1);
        zero_beds.bedrooms = Some(0);
        assert!(!evaluate_one_bedroom(&zero_beds).0);
    }

    #[test]
    fn renovation_needed_condition_applies_malus_and_warning() {
        assert_eq!(property_condition_penalty_level("Rénovation nécessaire"), 2);
        assert_eq!(property_condition_penalty_level("Travaux à prévoir"), 2);
        assert_eq!(property_condition_penalty_level("À rafraîchir"), 1);
        assert_eq!(property_condition_penalty_level("Bon état"), 0);
        assert_eq!(property_condition_penalty_level("Refait à neuf"), 0);

        let profile = BorrowerProfile::default();
        let weights = ScoringWeights::default();

        let base = sample_listing(
            "SeLoger",
            PropertyType::Ancien,
            dec!(200000),
            42.0,
            Some("D"),
            Some(210.0),
            Some("2e"),
            Some("10 Rue de l'Université"),
        );
        let base_score = score_listing(&base, None, &profile, &weights);

        let mut reno = base.clone();
        reno.property_condition = Some("Rénovation nécessaire".to_string());
        let reno_score = score_listing(&reno, None, &profile, &weights);

        assert!(
            reno_score.quality_score + 20 <= base_score.quality_score,
            "quality_score should drop by ~24 pts (base={}, reno={})",
            base_score.quality_score,
            reno_score.quality_score
        );
        assert!(
            reno_score.risk_score + 10 == base_score.risk_score,
            "risk_score should drop by 10 pts (base={}, reno={})",
            base_score.risk_score,
            reno_score.risk_score
        );
        assert!(reno_score.total < base_score.total);
        assert!(reno_score
            .warnings
            .iter()
            .any(|w| w.contains("Rénovation nécessaire") && w.contains("malus rénovation")));
        assert!(reno_score
            .phone_questions
            .iter()
            .any(|q| q.contains("travaux de rénovation")));

        let mut refresh = base.clone();
        refresh.property_condition = Some("À rafraîchir".to_string());
        let refresh_score = score_listing(&refresh, None, &profile, &weights);
        assert!(refresh_score.quality_score < base_score.quality_score);
        assert!(refresh_score.quality_score > reno_score.quality_score);

        let mut good = base;
        good.property_condition = Some("Bon état".to_string());
        let good_score = score_listing(&good, None, &profile, &weights);
        assert_eq!(good_score.quality_score, base_score.quality_score);
        assert_eq!(good_score.risk_score, base_score.risk_score);
    }

    #[test]
    fn programme_names_are_reduced_to_their_distinctive_words() {
        let communes = ["Villiers-sur-Marne"];
        assert_eq!(
            normalize_programme_name("LE TRIANON", &communes).as_deref(),
            Some("trianon")
        );
        assert_eq!(
            normalize_programme_name("Résidence Le Trianon - Villiers-sur-Marne 94350", &communes)
                .as_deref(),
            Some("trianon")
        );
        assert_eq!(
            normalize_programme_name("Les Jardins d’Éole", &communes).as_deref(),
            Some("jardins eole")
        );
        assert_eq!(
            normalize_programme_name("Programme neuf à Villiers-sur-Marne", &communes),
            None
        );
        assert_eq!(normalize_programme_name("Résidence T2", &communes), None);

        assert_eq!(
            programme_name_from_title("LE TRIANON — T2 40 m² · Villiers-sur-Marne").as_deref(),
            Some("LE TRIANON")
        );
        assert_eq!(
            programme_name_from_title("T2 Neuf · 40 m² (1 ch.) — Villiers-sur-Marne"),
            None
        );
        assert_eq!(programme_name_from_title("Appartement 2 pièces"), None);
    }

    fn neuf_listing(portal: &str, title: &str, addr: Option<&str>) -> Listing {
        let mut l = sample_listing(
            portal,
            PropertyType::NeufVefa,
            dec!(215000),
            41.0,
            None,
            None,
            None,
            addr,
        );
        l.title = title.to_string();
        l.delivery_date = Some("4e trimestre 2027".to_string());
        l
    }

    fn neuf_capture(portal: &str, name: Option<&str>, addr: Option<&str>) -> IngestListingPayload {
        let mut p = sample_payload(
            portal,
            PropertyType::NeufVefa,
            dec!(199000),
            39.5,
            None,
            None,
            None,
            addr,
        );
        p.title = "T2 Neuf · 39,5 m² — Noisy-le-Grand".to_string();
        p.program_name = name.map(String::from);
        p.delivery_date = Some("2027".to_string());
        p
    }

    #[test]
    fn same_programme_on_two_portals_is_recognised_without_merging_distinct_programmes() {
        let seloger = neuf_listing(
            "SeLoger Neuf",
            "LE TRIANON — T2 41 m² · Noisy-le-Grand",
            None,
        );

        // Même nom sur deux portails, prix d'appel et surface différents (lots différents) : même programme.
        let logic = neuf_capture("Logic-Immo Neuf", Some("Le Trianon"), None);
        assert!(is_same_programme(&seloger, &logic));

        // Même nom sur le même portail sans adresse qui concorde : deux fiches gardées.
        let same_portal = neuf_capture("SeLoger Neuf", Some("Le Trianon"), None);
        assert!(!is_same_programme(&seloger, &same_portal));
        let mut seloger_addr = seloger.clone();
        seloger_addr.raw_address = Some("12 rue de la Gare".to_string());
        let same_portal_addr = neuf_capture(
            "SeLoger Neuf",
            Some("Le Trianon"),
            Some("12 Rue de la Gare"),
        );
        assert!(is_same_programme(&seloger_addr, &same_portal_addr));

        // Noms différents : jamais.
        let other = neuf_capture("Logic-Immo Neuf", Some("Les Terrasses du Parc"), None);
        assert!(!is_same_programme(&seloger, &other));

        // Nom contenu dans l'autre : seulement avec la même adresse, et jamais pour une autre tranche.
        let longer = neuf_capture("Logic-Immo Neuf", Some("Le Trianon Parc"), None);
        assert!(!is_same_programme(&seloger, &longer));
        let longer_addr = neuf_capture(
            "Logic-Immo Neuf",
            Some("Le Trianon Parc"),
            Some("12 rue de la Gare"),
        );
        assert!(is_same_programme(&seloger_addr, &longer_addr));
        let phase2 = neuf_capture(
            "Logic-Immo Neuf",
            Some("Le Trianon 2"),
            Some("12 rue de la Gare"),
        );
        assert!(!is_same_programme(&seloger_addr, &phase2));

        // Adresses qui se contredisent, autre code postal, autre formule, livraison trop éloignée : jamais.
        let far = neuf_capture(
            "Logic-Immo Neuf",
            Some("Le Trianon"),
            Some("88 avenue Foch"),
        );
        assert!(!is_same_programme(&seloger_addr, &far));
        let mut other_cp = neuf_capture("Logic-Immo Neuf", Some("Le Trianon"), None);
        other_cp.postal_code = "94350".to_string();
        assert!(!is_same_programme(&seloger, &other_cp));
        let mut brs = neuf_capture("Logic-Immo Neuf", Some("Le Trianon"), None);
        brs.property_type = PropertyType::NeufBrs;
        assert!(!is_same_programme(&seloger, &brs));
        let mut late = neuf_capture("Logic-Immo Neuf", Some("Le Trianon"), None);
        late.delivery_date = Some("1er trimestre 2030".to_string());
        assert!(!is_same_programme(&seloger, &late));

        // L'ancien ne passe jamais par cette règle.
        let mut ancien = seloger.clone();
        ancien.property_type = PropertyType::Ancien;
        let mut ancien_in = neuf_capture("Logic-Immo Neuf", Some("Le Trianon"), None);
        ancien_in.property_type = PropertyType::Ancien;
        assert!(!is_same_programme(&ancien, &ancien_in));

        // Nom inconnu : deux portails, même rue et même numéro seulement.
        let unnamed = neuf_listing(
            "SeLoger Neuf",
            "T2 Neuf · 41 m² — Noisy-le-Grand",
            Some("12 rue de la Gare"),
        );
        let unnamed_in = neuf_capture(
            "Logic-Immo Neuf",
            None,
            Some("12 Rue de la Gare, 93160 Noisy-le-Grand"),
        );
        assert!(is_same_programme(&unnamed, &unnamed_in));
        let no_number = neuf_capture("Logic-Immo Neuf", None, Some("Rue de la Gare"));
        assert!(!is_same_programme(&unnamed, &no_number));
        let unnamed_same_portal = neuf_capture("SeLoger Neuf", None, Some("12 rue de la Gare"));
        assert!(!is_same_programme(&unnamed, &unnamed_same_portal));
    }

    #[test]
    fn programme_names_are_read_from_portal_titles() {
        // Titre des fiches Logic-Immo Neuf capturées avant la v0.8.6 (écran de l'utilisateur : « Programme Sylva »)
        assert_eq!(
            programme_name_from_portal_title("Programme Sylva").as_deref(),
            Some("Sylva")
        );
        assert_eq!(
            programme_name_from_portal_title(
                "Programme immobilier neuf Villas Sohana à Noisy-le-Grand"
            )
            .as_deref(),
            Some("Villas Sohana")
        );
        assert_eq!(
            programme_name_from_portal_title("Programme Le Trianon - Logic-Immo Neuf").as_deref(),
            Some("Le Trianon")
        );
        // Titre composé par l'extension
        assert_eq!(
            programme_name_from_portal_title("Sylva — T2 38.85 m² · Bussy-Saint-Georges")
                .as_deref(),
            Some("Sylva")
        );
        // Titres descriptifs : aucun nom
        assert_eq!(
            programme_name_from_portal_title("Programme neuf à Villiers-sur-Marne"),
            None
        );
        assert_eq!(
            programme_name_from_portal_title("Programme immobilier neuf"),
            None
        );
        assert_eq!(
            programme_name_from_portal_title("T2 Neuf · 40 m² — Villiers-sur-Marne"),
            None
        );
        assert_eq!(
            programme_name_from_portal_title("Appartement 2 pièces"),
            None
        );
        assert_eq!(
            programme_name_from_portal_title("Programme 2 pièces 45 m²"),
            None
        );
    }

    #[test]
    fn sylva_seen_on_logic_immo_and_seloger_neuf_is_one_programme() {
        // Les deux cartes de l'écran de l'utilisateur, une fois le lieu Logic-Immo lu dans l'URL (77600) :
        // fiche Logic-Immo sans nom de programme enregistré (titre « Programme Sylva »), prix d'appel d'un studio.
        let mut seloger = neuf_listing(
            "SeLoger Neuf",
            "Sylva — T2 38.85 m² · Bussy-Saint-Georges",
            None,
        );
        seloger.program_name = Some("Sylva".to_string());
        seloger.postal_code = "77600".to_string();
        seloger.commune = "Bussy-Saint-Georges".to_string();
        seloger.delivery_date = Some("4e trimestre 2028".to_string());
        let mut logic = neuf_capture("Logic-Immo Neuf", None, None);
        logic.title = "Programme Sylva".to_string();
        logic.price = dec!(157000);
        logic.surface_m2 = 29.0;
        logic.postal_code = "77600".to_string();
        logic.commune = "Bussy-Saint-Georges".to_string();
        logic.delivery_date = Some("2028-T4".to_string());
        assert!(is_same_programme(&seloger, &logic));

        // Avant la correction : code postal du promoteur (35136) → jamais rapprochées
        let mut promoter_cp = logic.clone();
        promoter_cp.postal_code = "35136".to_string();
        promoter_cp.commune = "Saint-Jacques-de-la-Lande".to_string();
        assert!(!is_same_programme(&seloger, &promoter_cp));
    }

    #[test]
    fn programme_without_location_merges_only_into_a_single_named_card() {
        let mut seloger = neuf_listing(
            "SeLoger Neuf",
            "Sylva — T2 38.85 m² · Bussy-Saint-Georges",
            None,
        );
        seloger.program_name = Some("Sylva".to_string());
        seloger.postal_code = "77600".to_string();
        seloger.commune = "Bussy-Saint-Georges".to_string();
        let mut capture = neuf_capture("Logic-Immo Neuf", Some("SYLVA"), None);
        capture.postal_code = String::new();
        capture.commune = String::new();
        assert!(is_same_programme_without_location(&seloger, &capture));

        // Lieu connu : la règle avec code postal s'applique, pas celle-ci
        let mut located = capture.clone();
        located.postal_code = "77600".to_string();
        assert!(!is_same_programme_without_location(&seloger, &located));
        // Même portail, autre nom, nom contenu, autre formule, livraison éloignée, adresse contraire : jamais
        let mut same_portal = capture.clone();
        same_portal.source_portal = "SeLoger Neuf".to_string();
        assert!(!is_same_programme_without_location(&seloger, &same_portal));
        let mut other = capture.clone();
        other.program_name = Some("Sylvana".to_string());
        assert!(!is_same_programme_without_location(&seloger, &other));
        let mut contained = capture.clone();
        contained.program_name = Some("Sylva Parc".to_string());
        assert!(!is_same_programme_without_location(&seloger, &contained));
        let mut brs = capture.clone();
        brs.property_type = PropertyType::NeufBrs;
        assert!(!is_same_programme_without_location(&seloger, &brs));
        let mut late = capture.clone();
        late.delivery_date = Some("2031".to_string());
        assert!(!is_same_programme_without_location(&seloger, &late));
        let mut seloger_addr = seloger.clone();
        seloger_addr.raw_address = Some("12 rue de la Gare".to_string());
        let mut far = capture.clone();
        far.raw_address = Some("88 avenue Foch".to_string());
        assert!(!is_same_programme_without_location(&seloger_addr, &far));
        // Sans nom : jamais
        let mut unnamed = capture.clone();
        unnamed.program_name = None;
        assert!(!is_same_programme_without_location(&seloger, &unnamed));
        // L'ancien : jamais
        let mut ancien = seloger.clone();
        ancien.property_type = PropertyType::Ancien;
        let mut ancien_in = capture.clone();
        ancien_in.property_type = PropertyType::Ancien;
        assert!(!is_same_programme_without_location(&ancien, &ancien_in));
    }

    #[test]
    fn strict_dedup_refuses_contradicting_year_ges_or_charges() {
        let mut existing = sample_listing(
            "SeLoger",
            PropertyType::Ancien,
            dec!(195000),
            40.0,
            Some("D"),
            Some(210.0),
            Some("2e étage"),
            Some("Rue de l'Université"),
        );
        existing.construction_year = Some(1965);
        existing.ges_letter = Some("E".to_string());
        existing.monthly_copro_charges = Some(dec!(150));
        let mut incoming = sample_payload(
            "Leboncoin",
            PropertyType::Ancien,
            dec!(199000),
            40.2,
            Some("D"),
            Some(210.0),
            Some("2e"),
            Some("Rue de l'Université"),
        );
        incoming.construction_year = Some(1966);
        incoming.ges_letter = Some("e".to_string());
        incoming.monthly_copro_charges = Some(dec!(160));
        assert!(is_strict_duplicate(&existing, &incoming));

        let mut other_year = incoming.clone();
        other_year.construction_year = Some(1990);
        assert!(!is_strict_duplicate(&existing, &other_year));
        let mut other_ges = incoming.clone();
        other_ges.ges_letter = Some("B".to_string());
        assert!(!is_strict_duplicate(&existing, &other_ges));
        let mut other_charges = incoming;
        other_charges.monthly_copro_charges = Some(dec!(240));
        assert!(!is_strict_duplicate(&existing, &other_charges));
    }
}
