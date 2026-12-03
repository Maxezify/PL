pub mod dvf_stats;
pub mod stations;

use anyhow::Result;
use geo::{Contains, Point};
use geojson::GeoJson;
use maxence_immo_domain::{
    fr_num, AddressConfidence, AdemeCandidate, CoordWgs84, GeoResolution, IngestListingPayload,
    Station,
};
use reqwest::Client;
use serde_json::{json, Value};
use std::time::Duration;
use tracing::warn;

/// Construit un client HTTP robuste avec timeouts courts pour les API Open Data publiques.
pub fn build_http_client() -> Client {
    Client::builder()
        .timeout(Duration::from_secs(9))
        .connect_timeout(Duration::from_secs(4))
        .user_agent("Maxence-Immo/0.1 (Local Desktop Assistant)")
        .build()
        .unwrap_or_else(|_| Client::new())
}

/// Distance géodésique Haversine en mètres entre deux points WGS84.
pub fn haversine_meters(a: CoordWgs84, b: CoordWgs84) -> f64 {
    let r = 6_371_000.0_f64;
    let dlat = (b.lat - a.lat).to_radians();
    let dlon = (b.lon - a.lon).to_radians();
    let lat1 = a.lat.to_radians();
    let lat2 = b.lat.to_radians();
    let h = (dlat / 2.0).sin().powi(2) + lat1.cos() * lat2.cos() * (dlon / 2.0).sin().powi(2);
    2.0 * r * h.clamp(0.0, 1.0).sqrt().asin()
}

/// Estimation conservatrice du temps de marche (facteur de détour urbain 1.28) si l'API IGN est indisponible.
pub fn estimate_walk_from_straight_line(distance_m: f64, walking_speed_kmh: f64) -> (u32, f64) {
    let walk_m = (distance_m * 1.28).round() as u32;
    let m_per_min = (walking_speed_kmh.clamp(3.5, 6.0) * 1000.0) / 60.0;
    let mins = ((walk_m as f64) / m_per_min * 10.0).round() / 10.0;
    (walk_m, mins)
}

/// Génère un polygone GeoJSON d'estimation locale (rayon piéton conservateur ~680 m) en secours hors-ligne.
pub fn fallback_isochrone_polygon(center: CoordWgs84, radius_m: f64) -> Value {
    let steps = 32;
    let lat_deg_per_m = 1.0 / 111_320.0;
    let lon_deg_per_m = 1.0 / (111_320.0 * center.lat.to_radians().cos());
    let mut ring = Vec::with_capacity(steps + 1);
    for i in 0..=steps {
        let angle = (i as f64) * 2.0 * std::f64::consts::PI / (steps as f64);
        let lon = center.lon + radius_m * angle.cos() * lon_deg_per_m;
        let lat = center.lat + radius_m * angle.sin() * lat_deg_per_m;
        ring.push(json!([lon, lat]));
    }
    json!({
        "type": "Polygon",
        "coordinates": [ring]
    })
}

/// Teste géométriquement si un point appartient à un polygone GeoJSON d'isochrone.
pub fn point_in_isochrone(coord: CoordWgs84, geojson_val: &Value) -> bool {
    let Ok(gj) = GeoJson::from_json_value(geojson_val.clone()) else {
        return false;
    };
    let pt = Point::new(coord.lon, coord.lat);
    match gj {
        GeoJson::Geometry(g) => geometry_contains(g, pt),
        GeoJson::Feature(f) => f.geometry.is_some_and(|g| geometry_contains(g, pt)),
        GeoJson::FeatureCollection(fc) => fc
            .features
            .into_iter()
            .any(|f| f.geometry.is_some_and(|g| geometry_contains(g, pt))),
    }
}

fn geometry_contains(g: geojson::Geometry, pt: Point<f64>) -> bool {
    let Ok(geom): Result<geo::Geometry<f64>, _> = g.try_into() else {
        return false;
    };
    match geom {
        geo::Geometry::Polygon(p) => p.contains(&pt),
        geo::Geometry::MultiPolygon(mp) => mp.contains(&pt),
        _ => false,
    }
}

/// Trouve la gare Est la plus proche à vol d'oiseau.
pub fn find_nearest_station(coord: CoordWgs84, stations: &[Station]) -> Option<(&Station, f64)> {
    stations
        .iter()
        .map(|s| (s, haversine_meters(coord, s.coord)))
        .min_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal))
}

/// Vérifie qu'un isochrone mis en cache en base correspond bien aux coordonnées actuelles de la gare.
/// Évite d'afficher un ancien polygone décalé après correction des coordonnées (ex. Villiers-Champigny-Bry, Champigny Centre).
pub fn is_cached_isochrone_valid_for_station(
    station_id: &str,
    center: CoordWgs84,
    cached_source: &str,
    geojson_val: &Value,
) -> bool {
    if !point_in_isochrone(center, geojson_val) {
        return false;
    }
    if let Some((_, coords_part)) = cached_source.split_once('@') {
        if let Some((lat_s, lon_s)) = coords_part.split_once(',') {
            if let (Ok(lat), Ok(lon)) = (lat_s.trim().parse::<f64>(), lon_s.trim().parse::<f64>()) {
                return haversine_meters(center, CoordWgs84 { lat, lon }) <= 35.0;
            }
        }
        return false;
    }
    // Cache hérité sans balise `@lat,lon` (antérieur à v0.2.10) : invalider pour les gares recalées de > 75 m.
    const MOVED_LEGACY_STATIONS: &[&str] = &[
        "villiers-champigny-bry",
        "champigny-centre",
        "coteaux-beauclair",
        "val-de-fontenay",
        "mairie-de-vitry-sur-seine",
        "chelles",
        "la-dhuys",
        "porte-de-vincennes",
        "liberte",
        "montreuil-hopital",
        "noisy-champs",
        "boissy-saint-leger",
        "croix-de-chavaux",
        "maisons-alfort-stade",
        "bussy-saint-georges",
        "le-vert-de-maisons",
        "serge-gainsbourg",
        "maisons-alfort-les-juilliottes",
        "charenton-ecoles",
    ];
    !MOVED_LEGACY_STATIONS.contains(&station_id)
}

/// API IGN Géoplateforme — Isochrone piéton réel (BD TOPO®).
pub async fn fetch_ign_pedestrian_isochrone(
    client: &Client,
    center: CoordWgs84,
    minutes: u8,
) -> Result<(Value, String)> {
    let seconds = (minutes as u32) * 60;
    for resource in ["bdtopo-valhalla", "bdtopo-pgr"] {
        let url = format!(
            "https://data.geopf.fr/navigation/isochrone?resource={}&point={:.6},{:.6}&costType=time&costValue={}&profile=pedestrian&direction=departure&geometryFormat=geojson",
            resource, center.lon, center.lat, seconds
        );
        if let Ok(resp) = client.get(&url).send().await {
            if resp.status().is_success() {
                if let Ok(body) = resp.json::<Value>().await {
                    if let Some(geom) = body.get("geometry").cloned() {
                        return Ok((
                            geom,
                            format!("ign_{}@{:.5},{:.5}", resource, center.lat, center.lon),
                        ));
                    }
                }
            }
        }
    }
    Ok((
        fallback_isochrone_polygon(center, (minutes as f64) * 68.0),
        "estimation_locale".to_string(),
    ))
}

#[derive(Debug, Clone)]
pub struct PedestrianRouteResult {
    pub distance_m: u32,
    pub duration_min: f64,
    pub geometry: Option<Value>,
    pub from_ign: bool,
}

/// API IGN Géoplateforme — Itinéraire piéton réel rue par rue (BD TOPO®).
pub async fn fetch_ign_pedestrian_route(
    client: &Client,
    from: CoordWgs84,
    to: CoordWgs84,
    walking_speed_kmh: f64,
) -> PedestrianRouteResult {
    let url = format!(
        "https://data.geopf.fr/navigation/itineraire?resource=bdtopo-osrm&start={:.6},{:.6}&end={:.6},{:.6}&profile=pedestrian&geometryFormat=geojson",
        from.lon, from.lat, to.lon, to.lat
    );
    if let Ok(resp) = client.get(&url).send().await {
        if resp.status().is_success() {
            if let Ok(body) = resp.json::<Value>().await {
                if let Some(dist) = body.get("distance").and_then(|v| v.as_f64()) {
                    // On recalcule la durée à la vitesse choisie par l'utilisateur (ex: 4,5 km/h conservateur)
                    let m_per_min = (walking_speed_kmh.clamp(3.5, 6.0) * 1000.0) / 60.0;
                    let dur_min = ((dist / m_per_min) * 10.0).round() / 10.0;
                    let geom = body.get("geometry").cloned();
                    return PedestrianRouteResult {
                        distance_m: dist.round() as u32,
                        duration_min: dur_min,
                        geometry: geom,
                        from_ign: true,
                    };
                }
            }
        }
    }

    let straight = haversine_meters(from, to);
    let (walk_m, mins) = estimate_walk_from_straight_line(straight, walking_speed_kmh);
    PedestrianRouteResult {
        distance_m: walk_m,
        duration_min: mins,
        geometry: Some(json!({
            "type": "LineString",
            "coordinates": [[from.lon, from.lat], [to.lon, to.lat]]
        })),
        from_ign: false,
    }
}

#[derive(Debug, Clone)]
pub struct GeocodeHit {
    pub label: String,
    pub coord: CoordWgs84,
    pub result_type: String,
    pub score: f64,
}

/// API IGN Géoplateforme — Géocodage Base Adresse Nationale (BAN).
pub async fn geocode_ban(
    client: &Client,
    query: &str,
    postal_code: Option<&str>,
) -> Option<GeocodeHit> {
    let mut url = format!(
        "https://data.geopf.fr/geocodage/search/?q={}&limit=1",
        urlencoding::encode(query)
    );
    if let Some(cp) = postal_code {
        if cp.len() == 5 {
            url.push_str(&format!("&postcode={}", urlencoding::encode(cp)));
        }
    }
    let resp = client.get(&url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body = resp.json::<Value>().await.ok()?;
    let feat = body.get("features")?.as_array()?.first()?;
    let coords = feat.get("geometry")?.get("coordinates")?.as_array()?;
    let lon = coords.first()?.as_f64()?;
    let lat = coords.get(1)?.as_f64()?;
    let props = feat.get("properties")?;
    Some(GeocodeHit {
        label: props.get("label")?.as_str()?.to_string(),
        coord: CoordWgs84 { lat, lon },
        result_type: props
            .get("type")
            .and_then(|v| v.as_str())
            .unwrap_or("unknown")
            .to_string(),
        score: props.get("score").and_then(|v| v.as_f64()).unwrap_or(0.0),
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HeatingMode {
    Individuel,
    Collectif,
    Mixte,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HeatingEnergy {
    Electricite,
    Gaz,
    ReseauUrbain,
    Fioul,
    Bois,
    PompeAChaleur,
}

/// Normalise un libellé de chauffage portail ou ADEME en `(mode, énergie)`.
pub fn parse_heating_profile(
    raw_mode: Option<&str>,
    raw_energy: Option<&str>,
    raw_generator: Option<&str>,
) -> (Option<HeatingMode>, Option<HeatingEnergy>) {
    let combined = format!(
        "{} {} {}",
        raw_mode.unwrap_or(""),
        raw_energy.unwrap_or(""),
        raw_generator.unwrap_or("")
    )
    .to_lowercase();

    if combined.trim().is_empty() {
        return (None, None);
    }

    let mode = if combined.contains("mixte") {
        Some(HeatingMode::Mixte)
    } else if combined.contains("collectif")
        || combined.contains("collective")
        || combined.contains("commun")
        || combined.contains("urbain")
        || combined.contains("cpcu")
        || combined.contains("réseau de chaleur")
        || combined.contains("reseau de chaleur")
    {
        Some(HeatingMode::Collectif)
    } else if combined.contains("individuel")
        || combined.contains("individuelle")
        || combined.contains("autonome")
    {
        Some(HeatingMode::Individuel)
    } else {
        None
    };

    let energy = if combined.contains("pompe à chaleur")
        || combined.contains("pompe a chaleur")
        || combined.contains("thermodynamique")
        || combined
            .split(|c: char| !c.is_ascii_alphanumeric())
            .any(|w| w == "pac")
    {
        Some(HeatingEnergy::PompeAChaleur)
    } else if combined.contains("urbain")
        || combined.contains("réseau de chaleur")
        || combined.contains("reseau de chaleur")
        || combined.contains("cpcu")
        || combined.contains("géothermie")
        || combined.contains("geothermie")
    {
        Some(HeatingEnergy::ReseauUrbain)
    } else if combined.contains("gaz")
        || combined.contains("gpl")
        || combined.contains("propane")
        || combined.contains("butane")
    {
        Some(HeatingEnergy::Gaz)
    } else if combined.contains("fioul") || combined.contains("fuel") || combined.contains("mazout")
    {
        Some(HeatingEnergy::Fioul)
    } else if combined.contains("bois")
        || combined.contains("granul")
        || combined.contains("pellet")
        || combined.contains("poêle")
        || combined.contains("poele")
    {
        Some(HeatingEnergy::Bois)
    } else if combined.contains("électr")
        || combined.contains("electr")
        || combined.contains("convecteur")
        || combined.contains("inertie")
    {
        Some(HeatingEnergy::Electricite)
    } else {
        None
    };

    (mode, energy)
}

/// Convertit une période de construction ADEME (`"avant 1948"`, `"1948-1974"`, `"après 2021"`) en intervalle `[min, max]`.
pub fn parse_ademe_period(raw: &str) -> Option<(u16, u16)> {
    let low = raw.trim().to_lowercase();
    if low.is_empty() {
        return None;
    }
    if low.contains("avant") {
        let year = low
            .split(|c: char| !c.is_ascii_digit())
            .find_map(|tok| tok.parse::<u16>().ok())?;
        return Some((1600, year.saturating_sub(1)));
    }
    if low.contains("après") || low.contains("apres") {
        let year = low
            .split(|c: char| !c.is_ascii_digit())
            .find_map(|tok| tok.parse::<u16>().ok())?;
        return Some((year.saturating_add(1), 2035));
    }
    let years: Vec<u16> = low
        .split(|c: char| !c.is_ascii_digit())
        .filter_map(|tok| {
            if tok.len() == 4 {
                tok.parse::<u16>().ok()
            } else {
                None
            }
        })
        .collect();
    if years.len() >= 2 && years[0] <= years[1] {
        Some((years[0], years[1]))
    } else if years.len() == 1 {
        Some((years[0], years[0]))
    } else {
        None
    }
}

fn parse_positive_floor_number(raw: &str) -> Option<u8> {
    let low = raw.trim().to_lowercase();
    if low.is_empty() || low.contains("rdc") || low.contains("rez") {
        return None;
    }
    let digits: String = low
        .chars()
        .skip_while(|c| !c.is_ascii_digit())
        .take_while(|c| c.is_ascii_digit())
        .collect();
    digits.parse::<u8>().ok().filter(|&n| (1..=40).contains(&n))
}

#[derive(Debug, Clone, Default)]
pub struct AdemeQueryParams<'a> {
    pub dpe_number: Option<&'a str>,
    pub postal_code: &'a str,
    pub surface_m2: f64,
    pub dpe_letter: Option<&'a str>,
    pub dpe_kwh: Option<f64>,
    pub ges_letter: Option<&'a str>,
    pub ges_kg: Option<f64>,
    pub construction_year: Option<u16>,
    pub heating_type: Option<&'a str>,
    pub floor: Option<&'a str>,
}

/// Score un candidat ADEME par rapport aux caractéristiques connues de l'annonce
/// (DPE kWh, GES, surface, année/période de construction, chauffage énergie+mode, étage).
#[allow(clippy::too_many_arguments)]
pub fn score_ademe_candidate(
    params: &AdemeQueryParams<'_>,
    cand_surface: f64,
    cand_kwh: Option<f64>,
    cand_ges: Option<f64>,
    cand_year: Option<u16>,
    cand_period: Option<&str>,
    cand_heat_mode: Option<&str>,
    cand_heat_energy: Option<&str>,
    cand_heat_gen: Option<&str>,
    cand_floor_num: Option<u8>,
) -> (u8, Vec<String>) {
    let mut reasons = Vec::new();
    if params.dpe_number.filter(|s| s.trim().len() >= 10).is_some() {
        reasons.push("Numéro DPE officiel exact".to_string());
        return (100, reasons);
    }

    let mut score: i32 = 50;

    if let (Some(k1), Some(k2)) = (params.dpe_kwh, cand_kwh) {
        if (k1 - k2).abs() <= 1.0 {
            score += 22;
            reasons.push(format!("Conso {:.0} kWh ✓", k2));
        } else if (k1 - k2).abs() <= 2.5 {
            score += 14;
            reasons.push(format!("Conso ~{:.0} kWh", k2));
        }
    }
    if let (Some(g1), Some(g2)) = (params.ges_kg, cand_ges) {
        if (g1 - g2).abs() <= 1.0 {
            score += 10;
            reasons.push(format!("GES {:.0} kg ✓", g2));
        }
    }
    if (params.surface_m2 - cand_surface).abs() <= 0.5 {
        score += 8;
        reasons.push(format!("Surface {} m² ✓", fr_num(cand_surface, 1)));
    }

    // 1. Croisement année / période de construction
    if let Some(y1) = params.construction_year {
        if let Some(y2) = cand_year {
            let diff = y1.abs_diff(y2);
            if diff <= 2 {
                score += 14;
                reasons.push(format!("Année {} ✓", y2));
            } else if diff <= 5 {
                score += 6;
                reasons.push(format!("Année ~{}", y2));
            } else if diff >= 12 {
                score -= 18;
                reasons.push(format!("Année {} ≠ {}", y2, y1));
            }
        } else if let Some(per) = cand_period {
            if let Some((lo, hi)) = parse_ademe_period(per) {
                if y1 >= lo.saturating_sub(2) && y1 <= hi.saturating_add(2) {
                    score += 10;
                    reasons.push(format!("Période {} ✓", per));
                } else if y1 + 10 < lo || y1 > hi + 10 {
                    score -= 15;
                    reasons.push(format!("Période {} ≠ {}", per, y1));
                }
            }
        }
    }

    // 2. Croisement système de chauffage (énergie + mode individuel/collectif)
    if let Some(listing_heat) = params.heating_type.filter(|s| !s.trim().is_empty()) {
        let (l_mode, l_energy) = parse_heating_profile(Some(listing_heat), None, None);
        let (c_mode, c_energy) =
            parse_heating_profile(cand_heat_mode, cand_heat_energy, cand_heat_gen);

        if let (Some(le), Some(ce)) = (l_energy, c_energy) {
            if le == ce {
                score += 12;
                reasons.push(format!(
                    "Énergie {} ✓",
                    cand_heat_energy.unwrap_or("compatible")
                ));
            } else if matches!(
                (le, ce),
                (HeatingEnergy::PompeAChaleur, HeatingEnergy::Electricite)
                    | (HeatingEnergy::Electricite, HeatingEnergy::PompeAChaleur)
            ) {
                score += 6;
                reasons.push("Énergie électrique/PAC ✓".to_string());
            } else {
                score -= 20;
                reasons.push(format!(
                    "Énergie {} ≠ annonce",
                    cand_heat_energy.unwrap_or("différente")
                ));
            }
        }

        if let (Some(lm), Some(cm)) = (l_mode, c_mode) {
            if lm == cm {
                score += 8;
                reasons.push(format!(
                    "Chauffage {} ✓",
                    cand_heat_mode.unwrap_or("compatible")
                ));
            } else if lm != HeatingMode::Mixte && cm != HeatingMode::Mixte {
                score -= 12;
                reasons.push(format!(
                    "Mode {} ≠ annonce",
                    cand_heat_mode.unwrap_or("différent")
                ));
            }
        }
    }

    // 3. Étage (uniquement si ADEME fournit un étage strictement > 0, car ADEME laisse souvent 0 par défaut)
    if let (Some(lf), Some(cf)) = (
        params.floor.and_then(parse_positive_floor_number),
        cand_floor_num.filter(|&n| n > 0),
    ) {
        if lf == cf {
            score += 8;
            reasons.push(format!("Étage {} ✓", cf));
        } else {
            score -= 8;
            reasons.push(format!("Étage {} ≠ {}", cf, lf));
        }
    }

    (score.clamp(0, 100) as u8, reasons)
}

/// API ADEME Open Data (`dpe03existant`) — Résolution d'adresse par n° DPE (13 car.) ou par empreinte DPE
/// croisée avec année/période de construction, chauffage (énergie + mode), GES et étage.
pub async fn search_ademe_dpe_candidates(
    client: &Client,
    params: &AdemeQueryParams<'_>,
    stations: &[Station],
    walking_speed_kmh: f64,
) -> Vec<AdemeCandidate> {
    let mut qs_parts = Vec::new();
    if let Some(num) = params.dpe_number.filter(|s| s.trim().len() >= 10) {
        let clean: String = num
            .trim()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .collect();
        if clean.len() >= 10 {
            qs_parts.push(format!("numero_dpe:\"{}\"", clean));
        } else {
            return Vec::new();
        }
    } else {
        if params.postal_code.len() != 5 {
            return Vec::new();
        }
        // Sans valeur kWh ni lettre DPE, le croisement serait trop bruité
        if params.dpe_kwh.is_none() && params.dpe_letter.is_none() {
            return Vec::new();
        }
        qs_parts.push(format!("code_postal_ban:{}", params.postal_code));
        qs_parts.push("type_batiment:appartement".to_string());
        if params.surface_m2 > 10.0 {
            let s_min = (params.surface_m2 - 1.5).max(10.0);
            let s_max = params.surface_m2 + 1.5;
            qs_parts.push(format!(
                "surface_habitable_logement:[{:.1} TO {:.1}]",
                s_min, s_max
            ));
        }
        if let Some(letter) = params.dpe_letter.filter(|l| l.len() == 1) {
            qs_parts.push(format!("etiquette_dpe:{}", letter.to_uppercase()));
        }
        if let Some(ges_let) = params.ges_letter.filter(|l| l.len() == 1) {
            let gl = ges_let.to_uppercase();
            if matches!(gl.as_str(), "A" | "B" | "C" | "D" | "E" | "F" | "G") {
                qs_parts.push(format!("etiquette_ges:{}", gl));
            }
        }
        if let Some(kwh) = params.dpe_kwh.filter(|&k| k > 10.0) {
            qs_parts.push(format!(
                "conso_5_usages_par_m2_ep:[{:.0} TO {:.0}]",
                (kwh - 2.0).max(0.0),
                kwh + 2.0
            ));
        }
        if let Some(ges) = params.ges_kg.filter(|&g| g >= 0.0) {
            qs_parts.push(format!(
                "emission_ges_5_usages_par_m2:[{:.0} TO {:.0}]",
                (ges - 2.0).max(0.0),
                ges + 2.0
            ));
        }
    }

    let qs = qs_parts.join(" AND ");
    let url = format!(
        "https://data.ademe.fr/data-fair/api/v1/datasets/dpe03existant/lines?size=20&qs={}&select=numero_dpe,adresse_ban,code_postal_ban,_geopoint,surface_habitable_logement,etiquette_dpe,etiquette_ges,conso_5_usages_par_m2_ep,emission_ges_5_usages_par_m2,date_etablissement_dpe,numero_etage_appartement,annee_construction,periode_construction,type_energie_principale_chauffage,type_installation_chauffage,type_generateur_chauffage_principal",
        urlencoding::encode(&qs)
    );

    let Ok(resp) = client.get(&url).send().await else {
        return Vec::new();
    };
    if !resp.status().is_success() {
        return Vec::new();
    }
    let Ok(body) = resp.json::<Value>().await else {
        return Vec::new();
    };
    let Some(results) = body.get("results").and_then(|v| v.as_array()) else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for row in results {
        let Some(geopoint) = row.get("_geopoint").and_then(|v| v.as_str()) else {
            continue;
        };
        let parts: Vec<&str> = geopoint.split(',').collect();
        if parts.len() != 2 {
            continue;
        }
        let (Ok(lat), Ok(lon)) = (
            parts[0].trim().parse::<f64>(),
            parts[1].trim().parse::<f64>(),
        ) else {
            continue;
        };
        let coord = CoordWgs84 { lat, lon };
        let cand_surface = row
            .get("surface_habitable_logement")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let cand_kwh = row.get("conso_5_usages_par_m2_ep").and_then(|v| v.as_f64());
        let cand_ges = row
            .get("emission_ges_5_usages_par_m2")
            .and_then(|v| v.as_f64());
        let cand_year = row
            .get("annee_construction")
            .and_then(|v| {
                v.as_u64()
                    .or_else(|| v.as_str().and_then(|s| s.trim().parse().ok()))
            })
            .and_then(|y| u16::try_from(y).ok())
            .filter(|&y| (1600..=2035).contains(&y));
        let cand_period = row
            .get("periode_construction")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let cand_heat_energy = row
            .get("type_energie_principale_chauffage")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let cand_heat_mode = row
            .get("type_installation_chauffage")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let cand_heat_gen = row
            .get("type_generateur_chauffage_principal")
            .and_then(|v| v.as_str());
        let cand_floor_str = row.get("numero_etage_appartement").and_then(|v| {
            v.as_str()
                .map(|s| s.to_string())
                .or_else(|| v.as_i64().map(|n| n.to_string()))
        });
        let cand_floor_num = cand_floor_str
            .as_deref()
            .and_then(parse_positive_floor_number);

        let (match_score_pct, match_reasons) = score_ademe_candidate(
            params,
            cand_surface,
            cand_kwh,
            cand_ges,
            cand_year,
            cand_period.as_deref(),
            cand_heat_mode.as_deref(),
            cand_heat_energy.as_deref(),
            cand_heat_gen,
            cand_floor_num,
        );

        let (nearest_name, walk_min) = find_nearest_station(coord, stations)
            .map(|(st, dist_m)| {
                let (_, mins) = estimate_walk_from_straight_line(dist_m, walking_speed_kmh);
                (Some(st.name.clone()), Some(mins))
            })
            .unwrap_or((None, None));

        out.push(AdemeCandidate {
            numero_dpe: row
                .get("numero_dpe")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            address_ban: row
                .get("adresse_ban")
                .and_then(|v| v.as_str())
                .unwrap_or("Adresse inconnue")
                .to_string(),
            postal_code: row
                .get("code_postal_ban")
                .and_then(|v| v.as_str())
                .unwrap_or(params.postal_code)
                .to_string(),
            coord,
            surface_m2: cand_surface,
            dpe_letter: row
                .get("etiquette_dpe")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            ges_letter: row
                .get("etiquette_ges")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_uppercase())
                .filter(|s| !s.is_empty()),
            conso_kwh: cand_kwh,
            ges_kg: cand_ges,
            date_dpe: row
                .get("date_etablissement_dpe")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string()),
            floor: cand_floor_str,
            construction_year: cand_year,
            construction_period: cand_period,
            heating_energy: cand_heat_energy,
            heating_mode: cand_heat_mode,
            match_reasons,
            match_score_pct,
            walk_minutes_nearest: walk_min,
            nearest_station_name: nearest_name,
        });
    }

    out.sort_by_key(|a| std::cmp::Reverse(a.match_score_pct));
    // Élimine les candidats clairement contredits par l'année de construction ou le chauffage quand de meilleurs candidats existent
    if let Some(best_score) = out.first().map(|c| c.match_score_pct) {
        if best_score >= 60 {
            out.retain(|c| {
                c.match_score_pct >= 45 || best_score.saturating_sub(c.match_score_pct) < 20
            });
        }
    }
    out.truncate(8);
    out
}

/// API Géorisques (BRGM) — Vérifie la présence d'un risque inondation / PPRI sur les coordonnées.
pub async fn check_georisques_flood(client: &Client, coord: CoordWgs84) -> (bool, Option<String>) {
    let url = format!(
        "https://georisques.gouv.fr/api/v1/gaspar/risques?latlon={:.5},{:.5}&rayon=200",
        coord.lon, coord.lat
    );
    let Ok(resp) = client.get(&url).send().await else {
        return (false, None);
    };
    if !resp.status().is_success() {
        return (false, None);
    }
    let Ok(body) = resp.json::<Value>().await else {
        return (false, None);
    };
    let Some(data) = body.get("data").and_then(|v| v.as_array()) else {
        return (false, None);
    };

    let mut risks = Vec::new();
    let mut flood = false;
    for entry in data {
        if let Some(arr) = entry.get("risques_detail").and_then(|v| v.as_array()) {
            for r in arr {
                if let Some(lib) = r.get("libelle_risque_long").and_then(|v| v.as_str()) {
                    let lower = lib.to_lowercase();
                    if lower.contains("inondation") || lower.contains("crue") {
                        flood = true;
                    }
                    if !risks.contains(&lib.to_string()) && risks.len() < 4 {
                        risks.push(lib.to_string());
                    }
                }
            }
        }
    }

    if risks.is_empty() {
        (
            false,
            Some("Aucun risque majeur remonté sur Géorisques.".to_string()),
        )
    } else {
        (flood, Some(risks.join(" · ")))
    }
}

/// Pipeline complet de résolution géographique à 4 niveaux pour une annonce.
pub async fn resolve_listing_geo(
    client: &Client,
    payload: &IngestListingPayload,
    stations: &[Station],
    walking_speed_kmh: f64,
    max_walk_minutes: u8,
) -> GeoResolution {
    // Niveau 1 : Coordonnées exactes ou adresse complète explicite ou numéro DPE 13 chiffres
    if let Some(dpe_num) = payload
        .dpe_number
        .as_deref()
        .filter(|s| s.trim().len() >= 10)
    {
        let params = AdemeQueryParams {
            dpe_number: Some(dpe_num),
            postal_code: &payload.postal_code,
            surface_m2: payload.surface_m2,
            dpe_letter: payload.dpe_letter.as_deref(),
            dpe_kwh: payload.dpe_kwh,
            ges_letter: payload.ges_letter.as_deref(),
            ges_kg: payload.ges_kg,
            construction_year: payload.construction_year,
            heating_type: payload.heating_type.as_deref(),
            floor: payload.floor.as_deref(),
        };
        let cands = search_ademe_dpe_candidates(client, &params, stations, walking_speed_kmh).await;
        if let Some(best) = cands.first() {
            return build_resolved_geo(
                client,
                AddressConfidence::Exact,
                format!(
                    "Adresse officielle confirmée par n° DPE {}",
                    best.numero_dpe
                ),
                Some(best.address_ban.clone()),
                best.coord,
                cands,
                stations,
                walking_speed_kmh,
                max_walk_minutes,
            )
            .await;
        }
    }

    if let Some(addr) = payload
        .raw_address
        .as_deref()
        .filter(|s| s.trim().len() >= 6)
    {
        let query = format!(
            "{} {} {}",
            addr.trim(),
            payload.postal_code,
            payload.commune
        );
        if let Some(hit) = geocode_ban(client, &query, Some(&payload.postal_code)).await {
            if hit.result_type == "housenumber" || hit.result_type == "street" {
                let conf = if hit.result_type == "housenumber" {
                    AddressConfidence::Exact
                } else {
                    AddressConfidence::AdemeResolved
                };
                let label = if hit.result_type == "housenumber" {
                    "Adresse exacte vérifiée (IGN BAN)".to_string()
                } else {
                    "Rue identifiée (IGN BAN ±80 m)".to_string()
                };
                return build_resolved_geo(
                    client,
                    conf,
                    label,
                    Some(hit.label),
                    hit.coord,
                    Vec::new(),
                    stations,
                    walking_speed_kmh,
                    max_walk_minutes,
                )
                .await;
            }
        }
    }

    let valid_payload_coord = payload.coord.filter(|c| {
        c.lat.is_finite()
            && c.lon.is_finite()
            && (41.0..=52.0).contains(&c.lat)
            && (-6.0..=10.0).contains(&c.lon)
    });

    if payload.coord_is_exact {
        if let Some(coord) = valid_payload_coord {
            return build_resolved_geo(
                client,
                AddressConfidence::Exact,
                "Coordonnées exactes fournies".to_string(),
                payload.raw_address.clone(),
                coord,
                Vec::new(),
                stations,
                walking_speed_kmh,
                max_walk_minutes,
            )
            .await;
        }
    }

    // Niveau 2 : Croisement Open Data ADEME DPE (DPE + GES + surface + année construction + chauffage + étage)
    let params = AdemeQueryParams {
        dpe_number: None,
        postal_code: &payload.postal_code,
        surface_m2: payload.surface_m2,
        dpe_letter: payload.dpe_letter.as_deref(),
        dpe_kwh: payload.dpe_kwh,
        ges_letter: payload.ges_letter.as_deref(),
        ges_kg: payload.ges_kg,
        construction_year: payload.construction_year,
        heating_type: payload.heating_type.as_deref(),
        floor: payload.floor.as_deref(),
    };
    let mut cands = search_ademe_dpe_candidates(client, &params, stations, walking_speed_kmh).await;

    // Si le portail (ex. Leboncoin / SeLoger) fournit une zone approximative, on s'en sert pour départager les candidats ADEME
    if let Some(approx_c) = valid_payload_coord {
        if cands.len() >= 2 {
            let near: Vec<AdemeCandidate> = cands
                .iter()
                .filter(|c| haversine_meters(approx_c, c.coord) <= 1200.0)
                .cloned()
                .collect();
            if !near.is_empty() {
                cands = near;
                for c in &mut cands {
                    let dist = haversine_meters(approx_c, c.coord);
                    if dist <= 500.0 {
                        c.match_score_pct = c.match_score_pct.saturating_add(8).min(99);
                        c.match_reasons
                            .push("Dans le cercle portail ≤500 m ✓".to_string());
                    }
                }
                cands.sort_by_key(|a| std::cmp::Reverse(a.match_score_pct));
            }
        }
    }

    let dominant_match = cands.len() >= 2
        && cands[0].match_score_pct >= 82
        && cands[0].match_score_pct >= cands[1].match_score_pct.saturating_add(18);
    if (cands.len() == 1 && cands[0].match_score_pct >= 55)
        || (cands.len() >= 2 && cands[0].match_score_pct >= 85 && same_building(&cands))
        || dominant_match
    {
        let best = &cands[0];
        return build_resolved_geo(
            client,
            AddressConfidence::AdemeResolved,
            format!(
                "Adresse retrouvée via DPE ADEME (concordance {} %)",
                best.match_score_pct
            ),
            Some(best.address_ban.clone()),
            best.coord,
            cands,
            stations,
            walking_speed_kmh,
            max_walk_minutes,
        )
        .await;
    }

    if !cands.is_empty() && cands.len() <= 5 {
        let min_w = cands
            .iter()
            .filter_map(|c| c.walk_minutes_nearest)
            .fold(f64::INFINITY, f64::min);
        let max_w = cands
            .iter()
            .filter_map(|c| c.walk_minutes_nearest)
            .fold(0.0_f64, f64::max);
        let best = &cands[0];
        let mut res = build_resolved_geo(
            client,
            AddressConfidence::MultipleCandidates,
            format!(
                "{} adresses candidates via DPE ADEME (entre {} et {} min à pied)",
                cands.len(),
                fr_num(if min_w.is_finite() { min_w } else { 0.0 }, 0),
                fr_num(max_w, 0)
            ),
            Some(format!(
                "{} (+ {} autres candidats)",
                best.address_ban,
                cands.len() - 1
            )),
            best.coord,
            cands,
            stations,
            walking_speed_kmh,
            max_walk_minutes,
        )
        .await;
        if min_w.is_finite() {
            res.walk_minutes_min = Some(min_w);
            res.walk_minutes_max = Some(max_w);
            if (max_w - min_w) > 1.0 {
                // Ne pas présenter le candidat #1 comme un temps de marche exact confirmé
                res.walk_minutes = None;
                res.walk_distance_m = None;
                res.route_geojson = None;
            }
            if max_w <= max_walk_minutes as f64 {
                res.within_10_min = Some(true);
            } else if min_w > max_walk_minutes as f64 {
                res.within_10_min = Some(false);
            } else {
                res.within_10_min = None;
            }
        }
        return res;
    }

    // Niveau 3 : Zone approximative portail (cercle Leboncoin/SeLoger) — sans jamais fabriquer un faux temps piéton "exact"
    if let Some(approx_c) = valid_payload_coord {
        let nearest = find_nearest_station(approx_c, stations);
        return GeoResolution {
            confidence: AddressConfidence::Approximate,
            confidence_label:
                "Zone approximative portail (cercle non exact) — adresse ou n° DPE à demander"
                    .to_string(),
            resolved_address: Some(format!(
                "{} ({}) — zone approximative portail",
                payload.commune, payload.postal_code
            )),
            coord: Some(approx_c),
            nearest_station_id: nearest.map(|(s, _)| s.id.clone()),
            nearest_station_name: nearest.map(|(s, _)| s.name.clone()),
            nearest_station_lines: nearest.map(|(s, _)| s.lines.clone()).unwrap_or_default(),
            walk_minutes: None,
            walk_distance_m: None,
            walk_minutes_min: None,
            walk_minutes_max: None,
            within_10_min: None,
            route_geojson: None,
            ademe_candidates: cands,
            georisques_flood_alert: nearest
                .map(|(s, _)| s.flood_risk == maxence_immo_domain::FloodRiskLevel::EleveMarneSeine)
                .unwrap_or(false),
            georisques_summary: nearest.map(|(s, _)| s.flood_note.clone()),
        };
    }

    // Niveau 4 : Repli sur commune / indices textuels (à confirmer par téléphone)
    let fallback_query = format!("{} {}", payload.postal_code, payload.commune);
    if let Some(hit) = geocode_ban(client, &fallback_query, Some(&payload.postal_code)).await {
        let nearest = find_nearest_station(hit.coord, stations);
        return GeoResolution {
            confidence: AddressConfidence::Approximate,
            confidence_label:
                "Zone communale approximative — adresse exacte ou n° DPE à demander à l'agence"
                    .to_string(),
            resolved_address: Some(format!(
                "{} ({}) — adresse exacte masquée",
                payload.commune, payload.postal_code
            )),
            coord: Some(hit.coord),
            nearest_station_id: nearest.map(|(s, _)| s.id.clone()),
            nearest_station_name: nearest.map(|(s, _)| s.name.clone()),
            nearest_station_lines: nearest.map(|(s, _)| s.lines.clone()).unwrap_or_default(),
            walk_minutes: None,
            walk_distance_m: None,
            walk_minutes_min: None,
            walk_minutes_max: None,
            within_10_min: None,
            route_geojson: None,
            ademe_candidates: cands,
            georisques_flood_alert: nearest
                .map(|(s, _)| s.flood_risk == maxence_immo_domain::FloodRiskLevel::EleveMarneSeine)
                .unwrap_or(false),
            georisques_summary: nearest.map(|(s, _)| s.flood_note.clone()),
        };
    }

    warn!("Impossible de géocoder {}", fallback_query);
    GeoResolution {
        confidence: AddressConfidence::Approximate,
        confidence_label: "Localisation non résolue — saisissez la rue ou le n° DPE".to_string(),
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
    }
}

fn same_building(cands: &[AdemeCandidate]) -> bool {
    if cands.len() <= 1 {
        return true;
    }
    let first = cands[0].coord;
    cands
        .iter()
        .skip(1)
        .all(|c| haversine_meters(first, c.coord) <= 45.0)
}

#[allow(clippy::too_many_arguments)]
async fn build_resolved_geo(
    client: &Client,
    confidence: AddressConfidence,
    confidence_label: String,
    resolved_address: Option<String>,
    coord: CoordWgs84,
    ademe_candidates: Vec<AdemeCandidate>,
    stations: &[Station],
    walking_speed_kmh: f64,
    max_walk_minutes: u8,
) -> GeoResolution {
    let nearest = find_nearest_station(coord, stations);
    let route_fut = async {
        if let Some((st, _)) = nearest {
            Some(fetch_ign_pedestrian_route(client, coord, st.coord, walking_speed_kmh).await)
        } else {
            None
        }
    };
    let flood_fut = check_georisques_flood(client, coord);
    let (route, (mut flood_alert, mut geo_summary)) = tokio::join!(route_fut, flood_fut);

    let (st_id, st_name, st_lines) = if let Some((st, _)) = nearest {
        (Some(st.id.clone()), Some(st.name.clone()), st.lines.clone())
    } else {
        (None, None, Vec::new())
    };
    if geo_summary.is_none() {
        if let Some((st, _)) = nearest {
            flood_alert = st.flood_risk == maxence_immo_domain::FloodRiskLevel::EleveMarneSeine;
            geo_summary = Some(st.flood_note.clone());
        }
    }

    let walk_min = route.as_ref().map(|r| r.duration_min);
    let walk_m = route.as_ref().map(|r| r.distance_m);
    let within_10 = walk_min.map(|m| m <= max_walk_minutes as f64);

    GeoResolution {
        confidence,
        confidence_label,
        resolved_address,
        coord: Some(coord),
        nearest_station_id: st_id,
        nearest_station_name: st_name,
        nearest_station_lines: st_lines,
        walk_minutes: walk_min,
        walk_distance_m: walk_m,
        walk_minutes_min: walk_min,
        walk_minutes_max: walk_min,
        within_10_min: within_10,
        route_geojson: route.and_then(|r| r.geometry),
        ademe_candidates,
        georisques_flood_alert: flood_alert,
        georisques_summary: geo_summary,
    }
}

/// Recalcule la gare la plus proche et l'itinéraire piéton d'un bien déjà géocodé
/// (utile après recalage des coordonnées officielles des gares GPE / Métro).
pub async fn refresh_geo_nearest_station(
    client: &Client,
    geo: &mut GeoResolution,
    stations: &[Station],
    walking_speed_kmh: f64,
    max_walk_minutes: u8,
) -> bool {
    // Ne jamais fabriquer de temps de marche exact sur une localisation approximative ou multi-candidats
    if !matches!(
        geo.confidence,
        AddressConfidence::Exact | AddressConfidence::AdemeResolved
    ) {
        return false;
    }
    let Some(coord) = geo.coord else {
        return false;
    };
    let Some((st, _)) = find_nearest_station(coord, stations) else {
        return false;
    };

    let station_changed = geo.nearest_station_id.as_deref() != Some(st.id.as_str());
    // Évite les appels IGN redondants si la gare la plus proche n'a pas changé et qu'un itinéraire valide existe déjà
    if !station_changed && geo.walk_distance_m.is_some() && geo.route_geojson.is_some() {
        return false;
    }

    let route = fetch_ign_pedestrian_route(client, coord, st.coord, walking_speed_kmh).await;
    // Ne jamais écraser un itinéraire IGN déjà enregistré par une estimation hors-ligne à vol d'oiseau
    if !route.from_ign && !station_changed && geo.walk_distance_m.is_some() {
        return false;
    }
    let dist_changed = geo
        .walk_distance_m
        .map(|old_m| old_m.abs_diff(route.distance_m) >= 40)
        .unwrap_or(true);

    if !station_changed && !dist_changed {
        return false;
    }

    geo.nearest_station_id = Some(st.id.clone());
    geo.nearest_station_name = Some(st.name.clone());
    geo.nearest_station_lines = st.lines.clone();
    geo.walk_minutes = Some(route.duration_min);
    geo.walk_distance_m = Some(route.distance_m);
    geo.walk_minutes_min = Some(route.duration_min);
    geo.walk_minutes_max = Some(route.duration_min);
    geo.within_10_min = Some(route.duration_min <= max_walk_minutes as f64);
    geo.route_geojson = route.geometry;
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_contains_all_east_southeast_stations_and_interchanges() {
        let st = stations::default_east_paris_stations();
        assert_eq!(st.len(), 63);
        let interchanges: Vec<&str> = st
            .iter()
            .filter(|s| s.is_interchange_rer_a_gpe)
            .map(|s| s.id.as_str())
            .collect();
        assert!(interchanges.contains(&"val-de-fontenay"));
        assert!(interchanges.contains(&"saint-maur-creteil"));
        assert!(interchanges.contains(&"noisy-champs"));
        assert!(!st.iter().any(|s| s.id == "nation"));
        assert!(!st
            .iter()
            .any(|s| s.id == "bondy" || s.id == "sevran-livry" || s.id == "clichy-montfermeil"));
        assert!(st
            .iter()
            .any(|s| s.id == "porte-de-vincennes" && s.lines.contains(&"M1".to_string())));
        assert!(st
            .iter()
            .any(|s| s.id == "porte-de-montreuil" && s.lines.contains(&"M9".to_string())));
        assert!(st
            .iter()
            .any(|s| s.id == "porte-des-lilas" && s.lines.contains(&"M11".to_string())));
        assert!(st.iter().any(|s| s.id == "rosny-bois-perrier"
            && s.lines.contains(&"M11".to_string())
            && s.lines.contains(&"M15 Est".to_string())));
        assert!(!st.iter().any(|s| s.id == "chelles"));
        assert!(st.iter().any(|s| s.id == "villejuif-gustave-roussy"
            && s.lines.contains(&"M14".to_string())
            && s.lines.contains(&"M15 Sud".to_string())
            && s.has_gpe));
        assert!(st
            .iter()
            .any(|s| s.id == "villejuif-louis-aragon" && s.lines.contains(&"M7".to_string())));
        for (id, line) in [
            ("ivry-sur-seine", "RER C"),
            ("vitry-sur-seine", "RER C"),
            ("choisy-le-roi", "RER C"),
            ("creteil-pompadour", "RER D"),
        ] {
            let s = st
                .iter()
                .find(|s| s.id == id)
                .unwrap_or_else(|| panic!("{} absente", id));
            assert_eq!(s.lines, vec![line.to_string()]);
            // RER C / D seuls : ni RER A ni GPE, mais desservies dès aujourd'hui.
            assert!(!s.has_rer_a && !s.has_gpe && s.has_existing_rail_today);
        }
        for id in [
            "maison-blanche",
            "hopital-bicetre",
            "lhay-les-roses",
            "chevilly-larue",
            "thiais-orly",
        ] {
            assert!(
                st.iter()
                    .any(|s| s.id == id && s.lines.contains(&"M14".to_string())),
                "{} absente",
                id
            );
        }
        assert!(st
            .iter()
            .any(|s| s.id == "charenton-ecoles" && s.lines.contains(&"M8".to_string())));
        assert!(st.iter().any(|s| s.id == "creteil-lechat"
            && s.lines.contains(&"M8".to_string())
            && s.lines.contains(&"M15 Sud".to_string())));
    }

    #[test]
    fn fallback_polygon_contains_center_and_excludes_far_point() {
        let center = CoordWgs84 {
            lat: 48.8542,
            lon: 2.4892,
        };
        let poly = fallback_isochrone_polygon(center, 680.0);
        assert!(point_in_isochrone(center, &poly));
        let far = CoordWgs84 {
            lat: 48.8700,
            lon: 2.5200,
        };
        assert!(!point_in_isochrone(far, &poly));
    }

    #[test]
    fn rejects_stale_cached_isochrone_after_station_relocation() {
        let new_vcb = CoordWgs84 {
            lat: 48.823987,
            lon: 2.526383,
        };
        let old_vcb = CoordWgs84 {
            lat: 48.8226,
            lon: 2.5504,
        };
        let old_poly = fallback_isochrone_polygon(old_vcb, 680.0);
        let new_poly = fallback_isochrone_polygon(new_vcb, 680.0);

        // Ancien polygone centré 1,76 km trop à l'est : rejeté
        assert!(!is_cached_isochrone_valid_for_station(
            "villiers-champigny-bry",
            new_vcb,
            "ign_bdtopo-valhalla",
            &old_poly
        ));
        // Cache hérité sans balise @lat,lon sur gare déplacée : rejeté
        assert!(!is_cached_isochrone_valid_for_station(
            "villiers-champigny-bry",
            new_vcb,
            "ign_bdtopo-valhalla",
            &new_poly
        ));
        // Nouveau cache balisé avec les coordonnées exactes : accepté
        assert!(is_cached_isochrone_valid_for_station(
            "villiers-champigny-bry",
            new_vcb,
            "ign_bdtopo-valhalla@48.82399,2.52638",
            &new_poly
        ));
        // Cache balisé avec anciennes coordonnées : rejeté
        assert!(!is_cached_isochrone_valid_for_station(
            "villiers-champigny-bry",
            new_vcb,
            "ign_bdtopo-valhalla@48.82260,2.55040",
            &new_poly
        ));
    }

    #[test]
    fn ademe_scoring_disambiguates_by_construction_year_and_heating() {
        assert_eq!(parse_ademe_period("avant 1948"), Some((1600, 1947)));
        assert_eq!(parse_ademe_period("1948-1974"), Some((1948, 1974)));
        assert_eq!(parse_ademe_period("après 2021"), Some((2022, 2035)));

        assert_eq!(
            parse_heating_profile(Some("Collectif · Gaz naturel"), None, None),
            (Some(HeatingMode::Collectif), Some(HeatingEnergy::Gaz))
        );
        assert_eq!(
            parse_heating_profile(Some("individuel"), Some("Électricité"), None),
            (
                Some(HeatingMode::Individuel),
                Some(HeatingEnergy::Electricite)
            )
        );

        let params = AdemeQueryParams {
            postal_code: "93100",
            surface_m2: 40.5,
            dpe_letter: Some("D"),
            dpe_kwh: Some(210.0),
            ges_letter: Some("C"),
            construction_year: Some(1960),
            heating_type: Some("Collectif · Gaz"),
            floor: Some("3e étage"),
            ..Default::default()
        };

        // Candidat exact : 1960, collectif gaz naturel, 3e étage
        let (good_score, good_reasons) = score_ademe_candidate(
            &params,
            40.5,
            Some(210.0),
            None,
            Some(1960),
            Some("1948-1974"),
            Some("collectif"),
            Some("Gaz naturel"),
            None,
            Some(3),
        );
        // Candidat trompeur : 2015, individuel électrique, 1er étage
        let (bad_score, _) = score_ademe_candidate(
            &params,
            40.5,
            Some(210.0),
            None,
            Some(2015),
            Some("2013-2021"),
            Some("individuel"),
            Some("Électricité"),
            None,
            Some(1),
        );

        assert!(
            good_score >= 90,
            "good_score={} reasons={:?}",
            good_score,
            good_reasons
        );
        assert!(bad_score <= 45, "bad_score={}", bad_score);
        assert!(good_score >= bad_score + 40);
    }
}
