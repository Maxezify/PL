use crate::dvf_stats::dvf_stats_for_station;
use maxence_immo_domain::{CoordWgs84, FloodRiskLevel, PortalLocality, Station, StationHorizon};
use rust_decimal::Decimal;

struct RawStation {
    id: &'static str,
    name: &'static str,
    commune: &'static str,
    dept: &'static str,
    cp: &'static str,
    lat: f64,
    lon: f64,
    lines: &'static [&'static str],
    existing_conn: &'static [&'static str],
    horizon: StationHorizon,
    horizon_label: &'static str,
    min_paris: u16,
    flood: FloodRiskLevel,
    flood_note: &'static str,
    anru_brs: bool,
}

/// Référentiel complet des 63 gares de l'Est & du Sud parisien :
/// RER A Est (hors Paris intra-muros) + Grand Paris Express (M15 Sud, M15 Est jusqu'à Rosny)
/// + Métros Ligne 1 (dès Porte de Vincennes), Ligne 8 (hors Paris), Ligne 9 (dès Porte de Montreuil),
///   Ligne 11 (de Porte des Lilas jusqu'à Rosny – Bois-Perrier)
/// + Métro 14 Sud (de Maison Blanche à Thiais – Orly) et Villejuif – Louis Aragon (M7, future M15 Sud)
/// + RER C (Ivry-sur-Seine, Vitry-sur-Seine, Choisy-le-Roi) et RER D (Créteil Pompadour).
///
/// Temps vers Paris centre : pour les gares RER C / RER D ajoutées en décembre 2026, ainsi que Les Ardoines et
/// Le Vert de Maisons, médiane des trains directs d'un mardi, départs 7 h – 9 h 30 (GTFS IDFM), jusqu'à
/// Saint-Michel Notre-Dame (RER C) ou Châtelet – Les Halles (RER D). Les autres temps sont des estimations.
///
/// Prix médians et volumes de ventes : `dvf_stats.rs`, généré depuis les DVF géolocalisées 2024-2025
/// (voir `scripts/dvf/station_medians.py`).
///
/// Coordonnées WGS84 exactes issues des jeux Open Data officiels Île-de-France Mobilités (IDFM) :
/// - `projets_arrets_idf` pour les futures gares du Grand Paris Express (M15 Sud, M15 Est) ;
/// - `emplacement-des-gares-idf` pour les gares et stations existantes (RER A, RER C, RER D, M1, M7, M8, M9, M11, M14).
pub fn default_east_paris_stations() -> Vec<Station> {
    let raw = vec![
        // ================= PÔLES D'INTERCONNEXION RER A + GPE =================
        RawStation {
            id: "val-de-fontenay",
            name: "Val de Fontenay",
            commune: "Fontenay-sous-Bois",
            dept: "94",
            cp: "94120",
            lat: 48.855847,
            lon: 2.489847,
            lines: &["RER A", "M15 Est", "RER E"],
            existing_conn: &["RER A", "RER E"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service (RER A + E) · M15 Est ~2031",
            min_paris: 15,
            flood: FloodRiskLevel::Faible,
            flood_note: "Hors zone inondable majeure de la Marne.",
            anru_brs: true,
        },
        RawStation {
            id: "saint-maur-creteil",
            name: "Saint-Maur – Créteil",
            commune: "Saint-Maur-des-Fossés",
            dept: "94",
            cp: "94100",
            lat: 48.806791,
            lon: 2.472705,
            lines: &["RER A", "M15 Sud"],
            existing_conn: &["RER A", "TVM"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service (RER A) · M15 Sud Automne 2027",
            min_paris: 18,
            flood: FloodRiskLevel::EleveMarneSeine,
            flood_note: "Vigilance PPRI Marne côté quais / bord de Marne (vérifier la rue).",
            anru_brs: false,
        },
        RawStation {
            id: "noisy-champs",
            name: "Noisy – Champs",
            commune: "Noisy-le-Grand / Champs-sur-Marne",
            dept: "93",
            cp: "93160",
            lat: 48.843507,
            lon: 2.581082,
            lines: &["RER A", "M15 Sud", "M16"],
            existing_conn: &["RER A"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service (RER A) · M15 Sud 2027 · M16 2029",
            min_paris: 25,
            flood: FloodRiskLevel::Faible,
            flood_note: "Plateau hors zone inondable Marne.",
            anru_brs: true,
        },

        // ================= RER A — TRONC COMMUN EST (HORS PARIS) =================
        RawStation {
            id: "vincennes",
            name: "Vincennes",
            commune: "Vincennes",
            dept: "94",
            cp: "94300",
            lat: 48.847340,
            lon: 2.432435,
            lines: &["RER A"],
            existing_conn: &["RER A", "M1 (proche)"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat",
            min_paris: 11,
            flood: FloodRiskLevel::Faible,
            flood_note: "Hors zone inondable.",
            anru_brs: false,
        },

        // ================= RER A — BRANCHE A2 (BOISSY-SAINT-LÉGER) =================
        RawStation {
            id: "fontenay-sous-bois",
            name: "Fontenay-sous-Bois",
            commune: "Fontenay-sous-Bois",
            dept: "94",
            cp: "94120",
            lat: 48.843794,
            lon: 2.463501,
            lines: &["RER A"],
            existing_conn: &["RER A"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat",
            min_paris: 14,
            flood: FloodRiskLevel::Faible,
            flood_note: "Proche Bois de Vincennes, hors zone inondable.",
            anru_brs: false,
        },
        RawStation {
            id: "nogent-sur-marne",
            name: "Nogent-sur-Marne",
            commune: "Nogent-sur-Marne",
            dept: "94",
            cp: "94130",
            lat: 48.834289,
            lon: 2.471681,
            lines: &["RER A"],
            existing_conn: &["RER A"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat",
            min_paris: 15,
            flood: FloodRiskLevel::Modere,
            flood_note: "Hors PPRI sur le plateau, vigilance bas de coteau / Marne.",
            anru_brs: false,
        },
        RawStation {
            id: "joinville-le-pont",
            name: "Joinville-le-Pont",
            commune: "Joinville-le-Pont",
            dept: "94",
            cp: "94340",
            lat: 48.821039,
            lon: 2.463857,
            lines: &["RER A"],
            existing_conn: &["RER A"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat",
            min_paris: 17,
            flood: FloodRiskLevel::EleveMarneSeine,
            flood_note: "PPRI Marne présent sur les secteurs Polangis / bords de Marne.",
            anru_brs: false,
        },
        RawStation {
            id: "le-parc-de-saint-maur",
            name: "Le Parc de Saint-Maur",
            commune: "Saint-Maur-des-Fossés",
            dept: "94",
            cp: "94100",
            lat: 48.805378,
            lon: 2.486350,
            lines: &["RER A"],
            existing_conn: &["RER A"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat",
            min_paris: 20,
            flood: FloodRiskLevel::Modere,
            flood_note: "Centre du Parc hors PPRI, vigilance vers les bords de Marne.",
            anru_brs: false,
        },
        RawStation {
            id: "champigny-rer-a",
            name: "Champigny (RER A)",
            commune: "Saint-Maur-des-Fossés / Champigny",
            dept: "94",
            cp: "94100",
            lat: 48.806985,
            lon: 2.510307,
            lines: &["RER A"],
            existing_conn: &["RER A"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat",
            min_paris: 22,
            flood: FloodRiskLevel::EleveMarneSeine,
            flood_note: "Proximité immédiate de la Marne : contrôler la parcelle sur Géorisques.",
            anru_brs: false,
        },
        RawStation {
            id: "la-varenne-chennevieres",
            name: "La Varenne – Chennevières",
            commune: "Saint-Maur-des-Fossés",
            dept: "94",
            cp: "94210",
            lat: 48.795384,
            lon: 2.513423,
            lines: &["RER A"],
            existing_conn: &["RER A"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat",
            min_paris: 24,
            flood: FloodRiskLevel::EleveMarneSeine,
            flood_note: "PPRI Marne très présent côté berges ; vérifier l'altitude de la rue.",
            anru_brs: false,
        },
        RawStation {
            id: "sucy-bonneuil",
            name: "Sucy – Bonneuil",
            commune: "Sucy-en-Brie",
            dept: "94",
            cp: "94370",
            lat: 48.771708,
            lon: 2.507483,
            lines: &["RER A"],
            existing_conn: &["RER A"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat",
            min_paris: 27,
            flood: FloodRiskLevel::Modere,
            flood_note: "Vigilance ruissellement / Morbras sur quelques rues basses.",
            anru_brs: true,
        },
        RawStation {
            id: "boissy-saint-leger",
            name: "Boissy-Saint-Léger",
            commune: "Boissy-Saint-Léger",
            dept: "94",
            cp: "94470",
            lat: 48.752186,
            lon: 2.504560,
            lines: &["RER A"],
            existing_conn: &["RER A"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat (terminus A2)",
            min_paris: 30,
            flood: FloodRiskLevel::Faible,
            flood_note: "Hors zone inondable majeure.",
            anru_brs: true,
        },

        // ================= RER A — BRANCHE A4 (MARNE-LA-VALLÉE) =================
        RawStation {
            id: "neuilly-plaisance",
            name: "Neuilly-Plaisance",
            commune: "Neuilly-Plaisance",
            dept: "93",
            cp: "93360",
            lat: 48.852907,
            lon: 2.514312,
            lines: &["RER A"],
            existing_conn: &["RER A"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat",
            min_paris: 18,
            flood: FloodRiskLevel::EleveMarneSeine,
            flood_note: "PPRI Marne au sud de la gare ; plateau d'Avron hors zone.",
            anru_brs: true,
        },
        RawStation {
            id: "bry-sur-marne",
            name: "Bry-sur-Marne",
            commune: "Bry-sur-Marne",
            dept: "94",
            cp: "94360",
            lat: 48.845193,
            lon: 2.525616,
            lines: &["RER A"],
            existing_conn: &["RER A"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat",
            min_paris: 20,
            flood: FloodRiskLevel::Modere,
            flood_note: "Haut de Bry hors PPRI, bas de ville proche Marne à vérifier.",
            anru_brs: false,
        },
        RawStation {
            id: "noisy-le-grand-mont-dest",
            name: "Noisy-le-Grand – Mont d'Est",
            commune: "Noisy-le-Grand",
            dept: "93",
            cp: "93160",
            lat: 48.840844,
            lon: 2.549900,
            lines: &["RER A"],
            existing_conn: &["RER A"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat",
            min_paris: 22,
            flood: FloodRiskLevel::Faible,
            flood_note: "Hors zone inondable Marne.",
            anru_brs: true,
        },
        RawStation {
            id: "noisiel",
            name: "Noisiel",
            commune: "Noisiel",
            dept: "77",
            cp: "77186",
            lat: 48.843509,
            lon: 2.616679,
            lines: &["RER A"],
            existing_conn: &["RER A"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat",
            min_paris: 28,
            flood: FloodRiskLevel::Faible,
            flood_note: "Hors zone inondable autour de la gare.",
            anru_brs: true,
        },
        RawStation {
            id: "lognes",
            name: "Lognes",
            commune: "Lognes",
            dept: "77",
            cp: "77185",
            lat: 48.839219,
            lon: 2.633211,
            lines: &["RER A"],
            existing_conn: &["RER A"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat",
            min_paris: 30,
            flood: FloodRiskLevel::Faible,
            flood_note: "Hors zone inondable majeure.",
            anru_brs: false,
        },
        RawStation {
            id: "torcy",
            name: "Torcy",
            commune: "Torcy",
            dept: "77",
            cp: "77200",
            lat: 48.839646,
            lon: 2.655130,
            lines: &["RER A"],
            existing_conn: &["RER A"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat",
            min_paris: 32,
            flood: FloodRiskLevel::Faible,
            flood_note: "Hors zone inondable.",
            anru_brs: true,
        },
        RawStation {
            id: "bussy-saint-georges",
            name: "Bussy-Saint-Georges",
            commune: "Bussy-Saint-Georges",
            dept: "77",
            cp: "77600",
            lat: 48.836536,
            lon: 2.708982,
            lines: &["RER A"],
            existing_conn: &["RER A"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat",
            min_paris: 35,
            flood: FloodRiskLevel::Faible,
            flood_note: "Ville nouvelle hors zone inondable.",
            anru_brs: true,
        },
        RawStation {
            id: "val-deurope",
            name: "Val d'Europe",
            commune: "Serris / Chessy",
            dept: "77",
            cp: "77700",
            lat: 48.854825,
            lon: 2.772428,
            lines: &["RER A"],
            existing_conn: &["RER A"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat",
            min_paris: 39,
            flood: FloodRiskLevel::Faible,
            flood_note: "Hors zone inondable.",
            anru_brs: false,
        },
        RawStation {
            id: "marne-la-vallee-chessy",
            name: "Marne-la-Vallée – Chessy",
            commune: "Chessy",
            dept: "77",
            cp: "77700",
            lat: 48.869950,
            lon: 2.782227,
            lines: &["RER A"],
            existing_conn: &["RER A", "TGV"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat (terminus A4)",
            min_paris: 42,
            flood: FloodRiskLevel::Faible,
            flood_note: "Hors zone inondable.",
            anru_brs: false,
        },

        // ================= GPE LIGNE 15 SUD (SECTEUR EST — AUTOMNE 2027) =================
        RawStation {
            id: "mairie-de-vitry-sur-seine",
            name: "Mairie de Vitry-sur-Seine",
            commune: "Vitry-sur-Seine",
            dept: "94",
            cp: "94400",
            lat: 48.789990,
            lon: 2.387039,
            lines: &["M15 Sud"],
            existing_conn: &["T9"],
            horizon: StationHorizon::Automne2027,
            horizon_label: "GPE M15 Sud · Automne 2027 (T9 aujourd'hui)",
            min_paris: 22,
            flood: FloodRiskLevel::Faible,
            flood_note: "Centre-ville sur coteau hors PPRI Seine.",
            anru_brs: true,
        },
        RawStation {
            id: "les-ardoines",
            name: "Les Ardoines",
            commune: "Vitry-sur-Seine",
            dept: "94",
            cp: "94400",
            lat: 48.782304,
            lon: 2.408869,
            lines: &["M15 Sud"],
            existing_conn: &["RER C"],
            horizon: StationHorizon::Automne2027,
            horizon_label: "GPE M15 Sud · Automne 2027 (RER C aujourd'hui)",
            min_paris: 16,
            flood: FloodRiskLevel::EleveMarneSeine,
            flood_note: "Quartier en mutation proche Seine : PPRI Seine à vérifier impérativement.",
            anru_brs: true,
        },
        RawStation {
            id: "le-vert-de-maisons",
            name: "Le Vert de Maisons",
            commune: "Alfortville / Maisons-Alfort",
            dept: "94",
            cp: "94140",
            lat: 48.789235,
            lon: 2.432804,
            lines: &["M15 Sud"],
            existing_conn: &["RER D"],
            horizon: StationHorizon::Automne2027,
            horizon_label: "GPE M15 Sud · Automne 2027 (RER D aujourd'hui)",
            min_paris: 13,
            flood: FloodRiskLevel::EleveMarneSeine,
            flood_note: "Confluence Seine/Marne : PPRI fréquent à Alfortville/Maisons-Alfort.",
            anru_brs: true,
        },
        RawStation {
            id: "creteil-lechat",
            name: "Créteil – L'Échat",
            commune: "Créteil",
            dept: "94",
            cp: "94000",
            lat: 48.795585,
            lon: 2.449936,
            lines: &["M8", "M15 Sud"],
            existing_conn: &["M8"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service (Métro 8) · M15 Sud Automne 2027",
            min_paris: 24,
            flood: FloodRiskLevel::Modere,
            flood_note: "Vigilance ponctuelle côté Marne / nord Créteil.",
            anru_brs: true,
        },
        RawStation {
            id: "champigny-centre",
            name: "Champigny Centre",
            commune: "Champigny-sur-Marne",
            dept: "94",
            cp: "94500",
            lat: 48.816169,
            lon: 2.502221,
            lines: &["M15 Sud", "M15 Est"],
            existing_conn: &[],
            horizon: StationHorizon::Automne2027,
            horizon_label: "GPE M15 Sud · Automne 2027 (+ M15 Est ~2031)",
            min_paris: 24,
            flood: FloodRiskLevel::EleveMarneSeine,
            flood_note: "Bords de Marne tout proches : contrôler la rue sur Géorisques.",
            anru_brs: true,
        },
        RawStation {
            id: "villiers-champigny-bry",
            name: "Villiers – Champigny – Bry",
            commune: "Villiers-sur-Marne / Champigny / Bry",
            dept: "94",
            cp: "94350",
            lat: 48.823987,
            lon: 2.526383,
            lines: &["M15 Sud"],
            existing_conn: &[],
            horizon: StationHorizon::Automne2027,
            horizon_label: "GPE M15 Sud · Automne 2027 (+ correspondance RER E)",
            min_paris: 25,
            flood: FloodRiskLevel::Faible,
            flood_note: "Plateau hors PPRI Marne.",
            anru_brs: true,
        },

        // ================= GPE LIGNE 15 EST (JUSQU'À ROSNY) =================
        RawStation {
            id: "nogent-le-perreux",
            name: "Nogent – Le Perreux",
            commune: "Nogent-sur-Marne / Le Perreux-sur-Marne",
            dept: "94",
            cp: "94170",
            lat: 48.838634,
            lon: 2.494783,
            lines: &["M15 Est"],
            existing_conn: &["RER E"],
            horizon: StationHorizon::Horizon2031,
            horizon_label: "GPE M15 Est ~2031 (RER E en service aujourd'hui)",
            min_paris: 19,
            flood: FloodRiskLevel::Modere,
            flood_note: "Vigilance PPRI vers les quais de Marne au sud.",
            anru_brs: false,
        },
        RawStation {
            id: "rosny-bois-perrier",
            name: "Rosny – Bois-Perrier",
            commune: "Rosny-sous-Bois",
            dept: "93",
            cp: "93110",
            lat: 48.882726,
            lon: 2.481721,
            lines: &["M11", "M15 Est"],
            existing_conn: &["M11", "RER E"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service (Métro 11 + RER E) · M15 Est ~2031",
            min_paris: 21,
            flood: FloodRiskLevel::Faible,
            flood_note: "Hors zone inondable ; forte offre neuve/BRS.",
            anru_brs: true,
        },

        // ================= MÉTRO 14 SUD (EN SERVICE) & GPE M15 SUD — SECTEUR VILLEJUIF =================
        // Positions : IDFM `emplacement-des-gares-idf` (quais M14 / M7) et `projets_arrets_idf` (M15 Louis Aragon).
        RawStation {
            id: "maison-blanche",
            name: "Maison Blanche",
            commune: "Paris 13e",
            dept: "75",
            cp: "75013",
            lat: 48.821420,
            lon: 2.359055,
            lines: &["M14", "M7"],
            existing_conn: &["M14", "M7"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service (Métro 14 + Métro 7)",
            min_paris: 11,
            flood: FloodRiskLevel::Faible,
            flood_note: "Hors PPRI Seine (plateau du 13e).",
            anru_brs: true,
        },
        RawStation {
            id: "hopital-bicetre",
            name: "Hôpital Bicêtre",
            commune: "Le Kremlin-Bicêtre",
            dept: "94",
            cp: "94270",
            lat: 48.809810,
            lon: 2.349750,
            lines: &["M14"],
            existing_conn: &["M14"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service (Métro 14)",
            min_paris: 14,
            flood: FloodRiskLevel::Faible,
            flood_note: "Plateau hors PPRI Seine.",
            anru_brs: true,
        },
        RawStation {
            id: "villejuif-gustave-roussy",
            name: "Villejuif – Gustave Roussy",
            commune: "Villejuif",
            dept: "94",
            cp: "94800",
            lat: 48.793055,
            lon: 2.349365,
            lines: &["M14", "M15 Sud"],
            existing_conn: &["M14"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service (Métro 14 depuis janv. 2025) · M15 Sud Automne 2027",
            min_paris: 16,
            flood: FloodRiskLevel::Faible,
            flood_note: "Plateau de Villejuif, hors PPRI.",
            anru_brs: true,
        },
        RawStation {
            id: "villejuif-louis-aragon",
            name: "Villejuif – Louis Aragon",
            commune: "Villejuif",
            dept: "94",
            cp: "94800",
            lat: 48.788465,
            lon: 2.367221,
            lines: &["M7", "M15 Sud"],
            existing_conn: &["M7", "T7"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service (Métro 7 + T7) · M15 Sud Automne 2027",
            min_paris: 24,
            flood: FloodRiskLevel::Faible,
            flood_note: "Plateau de Villejuif, hors PPRI.",
            anru_brs: true,
        },
        RawStation {
            id: "lhay-les-roses",
            name: "L'Haÿ-les-Roses",
            commune: "L'Haÿ-les-Roses",
            dept: "94",
            cp: "94240",
            lat: 48.775314,
            lon: 2.354365,
            lines: &["M14"],
            existing_conn: &["M14"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service (Métro 14)",
            min_paris: 18,
            flood: FloodRiskLevel::Faible,
            flood_note: "Hors PPRI Seine ; vallée de la Bièvre à l'ouest (ruissellement : vérifier la rue sur Géorisques).",
            anru_brs: true,
        },
        RawStation {
            id: "chevilly-larue",
            name: "Chevilly-Larue",
            commune: "Chevilly-Larue",
            dept: "94",
            cp: "94550",
            lat: 48.759550,
            lon: 2.366485,
            lines: &["M14"],
            existing_conn: &["M14", "T7"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service (Métro 14 + T7)",
            min_paris: 20,
            flood: FloodRiskLevel::Faible,
            flood_note: "Plateau hors PPRI.",
            anru_brs: true,
        },
        RawStation {
            id: "thiais-orly",
            name: "Thiais – Orly",
            commune: "Thiais",
            dept: "94",
            cp: "94320",
            lat: 48.746979,
            lon: 2.372840,
            lines: &["M14"],
            existing_conn: &["M14"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service (Métro 14)",
            min_paris: 22,
            flood: FloodRiskLevel::Faible,
            flood_note: "Plateau hors PPRI.",
            anru_brs: false,
        },

        // ================= RER C (VAL DE SEINE) & RER D — SUD-EST =================
        // Positions : IDFM `emplacement-des-gares-idf`. Temps : GTFS IDFM, mardi, départs 7 h – 9 h 30, médiane,
        // jusqu'à Saint-Michel Notre-Dame (RER C) ou Châtelet – Les Halles (RER D), trains directs.
        // Inondation : zones d'inondation potentielle Vigicrues (Géoplateforme, couche VIGINOND-DIFFUSION:zip).
        RawStation {
            id: "ivry-sur-seine",
            name: "Ivry-sur-Seine",
            commune: "Ivry-sur-Seine",
            dept: "94",
            cp: "94200",
            lat: 48.813989,
            lon: 2.391687,
            lines: &["RER C"],
            existing_conn: &["RER C"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service (RER C)",
            min_paris: 10,
            flood: FloodRiskLevel::Modere,
            flood_note: "Gare hors zone d'inondation potentielle, mais la zone inondée par une crue de la Seine à 7,58 m à Paris-Austerlitz (juin 2016 : 6,10 m ; 1910 : 8,62 m) passe à moins de 100 m : vérifier l'adresse exacte sur Géorisques.",
            anru_brs: true,
        },
        RawStation {
            id: "vitry-sur-seine",
            name: "Vitry-sur-Seine",
            commune: "Vitry-sur-Seine",
            dept: "94",
            cp: "94400",
            lat: 48.800209,
            lon: 2.402713,
            lines: &["RER C"],
            existing_conn: &["RER C"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service (RER C)",
            min_paris: 13,
            flood: FloodRiskLevel::Modere,
            flood_note: "Gare hors zone d'inondation potentielle, mais des zones inondables de la Seine (Vigicrues) commencent à moins de 100 m : vérifier l'adresse exacte sur Géorisques.",
            anru_brs: false,
        },
        RawStation {
            id: "choisy-le-roi",
            name: "Choisy-le-Roi",
            commune: "Choisy-le-Roi",
            dept: "94",
            cp: "94600",
            lat: 48.763787,
            lon: 2.411387,
            lines: &["RER C"],
            existing_conn: &["RER C", "TVM", "T9 (~400 m)"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service (RER C + TVM ; tram T9 à environ 400 m à vol d'oiseau)",
            min_paris: 17,
            flood: FloodRiskLevel::Modere,
            flood_note: "Gare hors zone d'inondation potentielle. Les zones inondables les plus proches (à moins de 100 m) n'apparaissent dans les cartes Vigicrues qu'à partir d'une crue de 3,68 m à Alfortville ; pour les crues plus faibles cartographiées (jusqu'à 3,01 m), elles sont à plus de 1,5 km. Vérifier l'adresse exacte sur Géorisques.",
            anru_brs: false,
        },
        RawStation {
            id: "creteil-pompadour",
            name: "Créteil Pompadour",
            commune: "Créteil",
            dept: "94",
            cp: "94000",
            lat: 48.771266,
            lon: 2.435306,
            lines: &["RER D"],
            existing_conn: &["RER D", "TVM"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service (RER D + TVM)",
            min_paris: 17,
            flood: FloodRiskLevel::Modere,
            flood_note: "Gare hors zone d'inondation potentielle, mais la zone inondée par une forte crue de la Seine (4,99 m à Alfortville dans les cartes Vigicrues, soit 90 % du débit de la crue de référence) passe à moins de 10 m de la gare : vérifier l'adresse exacte sur Géorisques.",
            anru_brs: false,
        },

        // ================= MÉTRO LIGNE 1 (EST — DÈS PORTE DE VINCENNES) =================
        RawStation {
            id: "porte-de-vincennes",
            name: "Porte de Vincennes",
            commune: "Paris 12e / 20e",
            dept: "75",
            cp: "75012",
            lat: 48.847336,
            lon: 2.408089,
            lines: &["M1"],
            existing_conn: &["M1", "T3a", "T3b"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat (Métro 1 + Tram T3a/T3b)",
            min_paris: 10,
            flood: FloodRiskLevel::Faible,
            flood_note: "Hors zone inondable ; limite Saint-Mandé.",
            anru_brs: false,
        },
        RawStation {
            id: "saint-mande",
            name: "Saint-Mandé",
            commune: "Saint-Mandé",
            dept: "94",
            cp: "94160",
            lat: 48.846423,
            lon: 2.418760,
            lines: &["M1"],
            existing_conn: &["M1"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat (Métro 1)",
            min_paris: 11,
            flood: FloodRiskLevel::Faible,
            flood_note: "Hors zone inondable ; lisière Bois de Vincennes.",
            anru_brs: false,
        },
        RawStation {
            id: "berault",
            name: "Bérault",
            commune: "Saint-Mandé / Vincennes",
            dept: "94",
            cp: "94300",
            lat: 48.845471,
            lon: 2.429205,
            lines: &["M1"],
            existing_conn: &["M1", "RER A (Vincennes proche)"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat (Métro 1)",
            min_paris: 12,
            flood: FloodRiskLevel::Faible,
            flood_note: "Hors zone inondable.",
            anru_brs: false,
        },
        RawStation {
            id: "chateau-de-vincennes",
            name: "Château de Vincennes",
            commune: "Vincennes",
            dept: "94",
            cp: "94300",
            lat: 48.844456,
            lon: 2.440440,
            lines: &["M1"],
            existing_conn: &["M1"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat (Terminus Métro 1)",
            min_paris: 14,
            flood: FloodRiskLevel::Faible,
            flood_note: "Hors zone inondable ; face au Bois de Vincennes.",
            anru_brs: false,
        },

        // ================= MÉTRO LIGNE 9 (EST — DÈS PORTE DE MONTREUIL) =================
        RawStation {
            id: "porte-de-montreuil",
            name: "Porte de Montreuil",
            commune: "Paris 20e",
            dept: "75",
            cp: "75020",
            lat: 48.853773,
            lon: 2.411895,
            lines: &["M9"],
            existing_conn: &["M9", "T3b"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat (Métro 9 + Tram T3b)",
            min_paris: 13,
            flood: FloodRiskLevel::Faible,
            flood_note: "Hors zone inondable ; limite Bas-Montreuil.",
            anru_brs: false,
        },
        RawStation {
            id: "robespierre",
            name: "Robespierre",
            commune: "Montreuil",
            dept: "93",
            cp: "93100",
            lat: 48.855726,
            lon: 2.422983,
            lines: &["M9"],
            existing_conn: &["M9"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat (Métro 9)",
            min_paris: 14,
            flood: FloodRiskLevel::Faible,
            flood_note: "Bas-Montreuil hors zone inondable majeure.",
            anru_brs: true,
        },
        RawStation {
            id: "croix-de-chavaux",
            name: "Croix de Chavaux",
            commune: "Montreuil",
            dept: "93",
            cp: "93100",
            lat: 48.857784,
            lon: 2.434538,
            lines: &["M9"],
            existing_conn: &["M9"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat (Métro 9)",
            min_paris: 16,
            flood: FloodRiskLevel::Faible,
            flood_note: "Centre de Montreuil hors PPRI.",
            anru_brs: true,
        },
        RawStation {
            id: "mairie-de-montreuil",
            name: "Mairie de Montreuil",
            commune: "Montreuil",
            dept: "93",
            cp: "93100",
            lat: 48.862299,
            lon: 2.441522,
            lines: &["M9"],
            existing_conn: &["M9"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat (Terminus Métro 9)",
            min_paris: 18,
            flood: FloodRiskLevel::Faible,
            flood_note: "Hors zone inondable ; programmes neufs / BRS sur Montreuil.",
            anru_brs: true,
        },

        // ================= MÉTRO LIGNE 8 (SUD-EST HORS PARIS) =================
        // (Note : Créteil – L'Échat est déjà référencée plus haut en interconnexion M8 + M15 Sud)
        RawStation {
            id: "liberte",
            name: "Liberté",
            commune: "Charenton-le-Pont",
            dept: "94",
            cp: "94220",
            lat: 48.826620,
            lon: 2.405852,
            lines: &["M8"],
            existing_conn: &["M8"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat (Métro 8)",
            min_paris: 13,
            flood: FloodRiskLevel::Modere,
            flood_note: "Nord de la station hors PPRI ; vigilance côté sud vers la Seine/Marne.",
            anru_brs: false,
        },
        RawStation {
            id: "charenton-ecoles",
            name: "Charenton – Écoles",
            commune: "Charenton-le-Pont",
            dept: "94",
            cp: "94220",
            lat: 48.821898,
            lon: 2.413133,
            lines: &["M8"],
            existing_conn: &["M8"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat (Métro 8)",
            min_paris: 15,
            flood: FloodRiskLevel::Modere,
            flood_note: "Centre-ville/plateau hors PPRI, vigilance quais de Marne au sud.",
            anru_brs: false,
        },
        RawStation {
            id: "ecole-veterinaire-maisons-alfort",
            name: "École Vétérinaire de Maisons-Alfort",
            commune: "Maisons-Alfort",
            dept: "94",
            cp: "94700",
            lat: 48.814803,
            lon: 2.422376,
            lines: &["M8"],
            existing_conn: &["M8"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat (Métro 8)",
            min_paris: 17,
            flood: FloodRiskLevel::EleveMarneSeine,
            flood_note: "Confluence Marne/Seine toute proche : contrôler impérativement la rue sur Géorisques.",
            anru_brs: false,
        },
        RawStation {
            id: "maisons-alfort-stade",
            name: "Maisons-Alfort – Stade",
            commune: "Maisons-Alfort",
            dept: "94",
            cp: "94700",
            lat: 48.809144,
            lon: 2.434510,
            lines: &["M8"],
            existing_conn: &["M8"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat (Métro 8)",
            min_paris: 19,
            flood: FloodRiskLevel::Modere,
            flood_note: "Secteur central globalement hors PPRI ; vigilance vers les bords de Marne.",
            anru_brs: false,
        },
        RawStation {
            id: "maisons-alfort-les-juilliottes",
            name: "Maisons-Alfort – Les Juilliottes",
            commune: "Maisons-Alfort",
            dept: "94",
            cp: "94700",
            lat: 48.803355,
            lon: 2.445574,
            lines: &["M8"],
            existing_conn: &["M8"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat (Métro 8)",
            min_paris: 21,
            flood: FloodRiskLevel::Modere,
            flood_note: "Vigilance PPRI ponctuelle côté nord/est vers la Marne.",
            anru_brs: true,
        },
        RawStation {
            id: "creteil-universite",
            name: "Créteil – Université",
            commune: "Créteil",
            dept: "94",
            cp: "94000",
            lat: 48.789920,
            lon: 2.450512,
            lines: &["M8"],
            existing_conn: &["M8", "TVM"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat (Métro 8 + TVM)",
            min_paris: 25,
            flood: FloodRiskLevel::Faible,
            flood_note: "Secteur surélevé globalement hors PPRI majeur.",
            anru_brs: true,
        },
        RawStation {
            id: "creteil-prefecture",
            name: "Créteil – Préfecture",
            commune: "Créteil",
            dept: "94",
            cp: "94000",
            lat: 48.780003,
            lon: 2.459363,
            lines: &["M8"],
            existing_conn: &["M8"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat (Métro 8)",
            min_paris: 27,
            flood: FloodRiskLevel::Faible,
            flood_note: "Quartier du Lac / Préfecture hors PPRI Marne.",
            anru_brs: true,
        },
        RawStation {
            id: "pointe-du-lac",
            name: "Pointe du Lac",
            commune: "Créteil",
            dept: "94",
            cp: "94000",
            lat: 48.768811,
            lon: 2.464280,
            lines: &["M8"],
            existing_conn: &["M8", "Câble C1"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat (Terminus Métro 8)",
            min_paris: 29,
            flood: FloodRiskLevel::Faible,
            flood_note: "Hors zone inondable ; écoquartier récent avec programmes neufs / BRS.",
            anru_brs: true,
        },

        // ================= MÉTRO LIGNE 11 (DE PORTE DES LILAS À ROSNY – BOIS-PERRIER) =================
        // (Note : Rosny – Bois-Perrier est déjà référencée plus haut en interconnexion M11 + M15 Est)
        RawStation {
            id: "porte-des-lilas",
            name: "Porte des Lilas",
            commune: "Paris 19e / 20e",
            dept: "75",
            cp: "75020",
            lat: 48.877175,
            lon: 2.406480,
            lines: &["M11"],
            existing_conn: &["M11", "M3bis", "T3b"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat (Métro 11 + M3bis + T3b)",
            min_paris: 14,
            flood: FloodRiskLevel::Faible,
            flood_note: "Hors zone inondable ; limite immédiate Les Lilas.",
            anru_brs: false,
        },
        RawStation {
            id: "mairie-des-lilas",
            name: "Mairie des Lilas",
            commune: "Les Lilas",
            dept: "93",
            cp: "93260",
            lat: 48.879761,
            lon: 2.416480,
            lines: &["M11"],
            existing_conn: &["M11"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat (Métro 11)",
            min_paris: 16,
            flood: FloodRiskLevel::Faible,
            flood_note: "Plateau des Lilas, hors zone inondable.",
            anru_brs: false,
        },
        RawStation {
            id: "serge-gainsbourg",
            name: "Serge Gainsbourg",
            commune: "Les Lilas",
            dept: "93",
            cp: "93260",
            lat: 48.881316,
            lon: 2.427186,
            lines: &["M11"],
            existing_conn: &["M11"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat (Prolongement Métro 11)",
            min_paris: 17,
            flood: FloodRiskLevel::Faible,
            flood_note: "Plateau hors zone inondable ; programmes neufs récents.",
            anru_brs: true,
        },
        RawStation {
            id: "romainville-carnot",
            name: "Romainville – Carnot",
            commune: "Romainville",
            dept: "93",
            cp: "93230",
            lat: 48.883136,
            lon: 2.440822,
            lines: &["M11"],
            existing_conn: &["M11"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat (Prolongement Métro 11)",
            min_paris: 19,
            flood: FloodRiskLevel::Faible,
            flood_note: "Hors zone inondable ; nombreux programmes neufs / TVA 5,5 % / BRS.",
            anru_brs: true,
        },
        RawStation {
            id: "montreuil-hopital",
            name: "Montreuil – Hôpital",
            commune: "Montreuil / Noisy-le-Sec",
            dept: "93",
            cp: "93100",
            lat: 48.878337,
            lon: 2.454714,
            lines: &["M11"],
            existing_conn: &["M11"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat (Prolongement Métro 11)",
            min_paris: 20,
            flood: FloodRiskLevel::Faible,
            flood_note: "Haut-Montreuil hors zone inondable ; écoquartiers / BRS.",
            anru_brs: true,
        },
        RawStation {
            id: "la-dhuys",
            name: "La Dhuys",
            commune: "Montreuil / Rosny-sous-Bois",
            dept: "93",
            cp: "93110",
            lat: 48.877993,
            lon: 2.465472,
            lines: &["M11"],
            existing_conn: &["M11"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat (Prolongement Métro 11)",
            min_paris: 21,
            flood: FloodRiskLevel::Faible,
            flood_note: "Hors zone inondable ; résidences neuves TVA 5,5 % / BRS à proximité.",
            anru_brs: true,
        },
        RawStation {
            id: "coteaux-beauclair",
            name: "Coteaux Beauclair",
            commune: "Rosny-sous-Bois / Noisy-le-Sec",
            dept: "93",
            cp: "93110",
            lat: 48.882244,
            lon: 2.467356,
            lines: &["M11"],
            existing_conn: &["M11"],
            horizon: StationHorizon::EnService,
            horizon_label: "En service immédiat (Prolongement Métro 11)",
            min_paris: 22,
            flood: FloodRiskLevel::Faible,
            flood_note: "Hors zone inondable ; quartier neuf en plein développement.",
            anru_brs: true,
        },
    ];

    raw.into_iter()
        .map(|r| {
            let (commune_slug, seloger_ids) = portal_meta_for_station(r.id);
            let dvf = dvf_stats_for_station(r.id).unwrap_or_else(|| {
                panic!(
                    "Statistiques DVF manquantes pour {} : relancer scripts/dvf/station_medians.py",
                    r.id
                )
            });
            let lines: Vec<String> = r.lines.iter().map(|s| s.to_string()).collect();
            let existing_connections: Vec<String> =
                r.existing_conn.iter().map(|s| s.to_string()).collect();
            let has_rer_a = lines.iter().any(|l| l == "RER A");
            let has_gpe = lines
                .iter()
                .any(|l| l.starts_with("M15") || l == "M16" || l == "M17" || l == "M18");
            Station {
                id: r.id.to_string(),
                name: r.name.to_string(),
                commune: r.commune.to_string(),
                commune_slug: commune_slug.to_string(),
                seloger_location_ids: seloger_ids.iter().map(|s| s.to_string()).collect(),
                logic_immo_localities: logic_immo_localities_for(seloger_ids),
                department: r.dept.to_string(),
                postal_code: r.cp.to_string(),
                coord: CoordWgs84 {
                    lat: r.lat,
                    lon: r.lon,
                },
                lines,
                has_rer_a,
                has_gpe,
                is_interchange_rer_a_gpe: has_rer_a && has_gpe,
                has_existing_rail_today: !existing_connections.is_empty(),
                existing_connections,
                horizon: r.horizon,
                horizon_label: r.horizon_label.to_string(),
                minutes_to_paris_center: r.min_paris,
                median_t2_price_per_m2: Decimal::from(dvf.median_m2),
                dvf_t2_q1_price_per_m2: Decimal::from(dvf.q1_m2),
                dvf_t2_q3_price_per_m2: Decimal::from(dvf.q3_m2),
                dvf_t2_sample_count: dvf.sales,
                dvf_radius_m: dvf.radius_m,
                vigilance_note: vigilance_note_for_station(r.id).to_string(),
                flood_risk: r.flood,
                flood_note: r.flood_note.to_string(),
                has_anru_tva55_or_brs: r.anru_brs,
                isochrone_10m_geojson: None,
                isochrone_source: "estimation_locale".to_string(),
            }
        })
        .collect()
}

/// Points de vigilance propres à une gare, hors risque inondation (déjà porté par `flood_note`).
fn vigilance_note_for_station(station_id: &str) -> &'static str {
    match station_id {
        "thiais-orly" => "Aucune vente de T2 à moins de 1,5 km en 2024-2025 : la gare est entourée de zones d'activités (Senia, Belle-Épine) et de l'emprise aéroportuaire, il n'y a presque pas de logements à 10 min à pied. Prix calculé sur 2 km. Avant toute offre à proximité : consulter le plan d'exposition au bruit (PEB) d'Orly.",
        "chevilly-larue" => "Marché très étroit autour de la gare (zone MIN de Rungis / Belle-Épine) : prix calculé sur un rayon élargi. Couloirs aériens d'Orly : consulter le plan d'exposition au bruit (PEB) avant toute offre.",
        "maison-blanche" => "Paris 13e (zone A bis) : prix de l'ancien hors de portée d'un budget primo-accédant standard ; piste réaliste = BRS de la Foncière de la Ville de Paris ou accession sociale.",
        "marne-la-vallee-chessy" => "Quasiment pas de logements à moins de 1 km (parcs Disneyland) : prix calculé sur un rayon élargi (Chessy / Serris).",
        // RER C / RER D : fréquences mesurées sur le GTFS IDFM (mardi, départs vers Paris de 7 h à 9 h) ;
        // quartiers prioritaires : périmètres 2015 de la Géoplateforme (les périmètres 2024 n'y sont pas publiés).
        "ivry-sur-seine" => "RER C : 7 à 8 trains par heure vers Paris à la pointe du matin (un toutes les 8 min en médiane, jusqu'à 11 min d'attente), contre 12 à Choisy-le-Roi (horaires IDFM relevés le 3 décembre 2026, à revérifier après le changement de service de décembre). Métro 7 (Mairie d'Ivry) à environ 650 m à vol d'oiseau. TVA 5,5 % possible : quartiers prioritaires Gagarine à 160 m et Ivry Port à 200 m (périmètres 2015) ; vérifier le périmètre 2024 et l'éligibilité du programme avant de compter dessus.",
        "vitry-sur-seine" => "RER C : 7 à 8 trains par heure vers Paris à la pointe du matin (un toutes les 8 min en médiane, jusqu'à 11 min d'attente ; horaires IDFM relevés le 3 décembre 2026, à revérifier après le changement de service de décembre). Quartier prioritaire le plus proche à environ 1 km (périmètres 2015 ; vérifier le périmètre 2024) : pas de TVA à 5,5 % retenue autour de la gare.",
        "choisy-le-roi" => "Quartier prioritaire le plus proche (Quartier Sud) à environ 980 m (périmètres 2015 ; vérifier le périmètre 2024) : pas de TVA à 5,5 % retenue autour de la gare.",
        "creteil-pompadour" => "RER D : environ 14 trains par heure vers Paris à la pointe du matin, dont une partie s'arrête à Gare de Lyon (12 min) au lieu de continuer jusqu'à Châtelet – Les Halles (17 min) (horaires IDFM relevés le 3 décembre 2026, à revérifier après le changement de service de décembre). Quartier prioritaire le plus proche à environ 1,4 km (périmètres 2015 ; vérifier le périmètre 2024) : pas de TVA à 5,5 % retenue autour de la gare.",
        _ => "",
    }
}

/// Identifiants officiels SeLoger (plateforme AVIV AD08FR / AD09FR) et slugs Bien'ici / SeLoger Neuf
/// vérifiés pour chacune des 63 gares de l'Est & du Sud parisien.
/// Identifiants de localité Logic-Immo Neuf (`neuf.logic-immo.com/recherche?localites=<id>`) des communes couvertes par
/// la recherche, indexés par le code AVIV de la commune (le même que SeLoger : AD08FR…). Relevés un par un sur le site
/// le 4 décembre 2026 (la recherche Logic-Immo propose la commune, l'adresse de la page de résultats donne l'identifiant).
/// Saint-Maur-des-Fossés, commune à deux codes postaux, a un identifiant de niveau 99. Paris n'est pas couvert :
/// les arrondissements des portes de Paris restent cherchés sur SeLoger Neuf.
pub const LOGIC_IMMO_LOCALITIES: &[(&str, &str, &str)] = &[
    // Val-de-Marne (94)
    ("AD08FR36676", "Alfortville", "436_2"),
    ("AD08FR36678", "Boissy-Saint-Léger", "3940_2"),
    ("AD08FR36680", "Bry-sur-Marne", "5068_2"),
    ("AD08FR36682", "Champigny-sur-Marne", "6493_2"),
    ("AD08FR36683", "Charenton-le-Pont", "6686_2"),
    ("AD08FR36685", "Chevilly-Larue", "7387_2"),
    ("AD08FR36686", "Choisy-le-Roi", "7497_2"),
    ("AD08FR36687", "Créteil", "8802_2"),
    ("AD08FR36688", "Fontenay-sous-Bois", "11413_2"),
    ("AD08FR36690", "Gentilly", "12229_2"),
    ("AD08FR36692", "Ivry-sur-Seine", "14052_2"),
    ("AD08FR36693", "Joinville-le-Pont", "14203_2"),
    ("AD08FR36691", "L'Haÿ-les-Roses", "17982_2"),
    ("AD08FR36694", "Le Kremlin-Bicêtre", "16866_2"),
    ("AD08FR36704", "Le Perreux-sur-Marne", "17058_2"),
    ("AD08FR36696", "Maisons-Alfort", "19093_2"),
    ("AD08FR36699", "Nogent-sur-Marne", "22616_2"),
    ("AD08FR36708", "Saint-Mandé", "28901_2"),
    ("AD08FR36709", "Saint-Maur-des-Fossés", "348_99"),
    ("AD08FR36712", "Sucy-en-Brie", "32342_2"),
    ("AD08FR36713", "Thiais", "32775_2"),
    ("AD08FR36716", "Villejuif", "35046_2"),
    ("AD08FR36719", "Villiers-sur-Marne", "35401_2"),
    ("AD08FR36720", "Vincennes", "35460_2"),
    ("AD08FR36721", "Vitry-sur-Seine", "35588_2"),
    // Seine-Saint-Denis (93)
    ("AD08FR36651", "Les Lilas", "17679_2"),
    ("AD08FR36654", "Montreuil", "21595_2"),
    ("AD08FR36655", "Neuilly-Plaisance", "22392_2"),
    ("AD08FR36657", "Noisy-le-Grand", "22653_2"),
    ("AD08FR36658", "Noisy-le-Sec", "22655_2"),
    ("AD08FR36664", "Romainville", "26175_2"),
    ("AD08FR36665", "Rosny-sous-Bois", "26316_2"),
    // Seine-et-Marne (77)
    ("AD08FR31903", "Bussy-Saint-Georges", "5251_2"),
    ("AD08FR31926", "Champs-sur-Marne", "6531_2"),
    ("AD08FR31952", "Chessy", "7350_2"),
    ("AD08FR32096", "Lognes", "18356_2"),
    ("AD08FR32174", "Noisiel", "22651_2"),
    ("AD08FR32281", "Serris", "31751_2"),
    ("AD08FR32300", "Torcy", "33052_2"),
];

/// Localités Logic-Immo Neuf des communes d'une gare, dans l'ordre de ses codes AVIV (arrondissements de Paris
/// ignorés).
fn logic_immo_localities_for(seloger_ids: &[&str]) -> Vec<PortalLocality> {
    let mut out: Vec<PortalLocality> = Vec::new();
    for code in seloger_ids {
        if let Some((_, commune, id)) = LOGIC_IMMO_LOCALITIES.iter().find(|(c, _, _)| c == code) {
            if !out.iter().any(|o| o.id == *id) {
                out.push(PortalLocality {
                    id: id.to_string(),
                    commune: commune.to_string(),
                });
            }
        }
    }
    out
}

fn portal_meta_for_station(station_id: &str) -> (&'static str, &'static [&'static str]) {
    match station_id {
        // Pôles d'interconnexion RER A + GPE
        "val-de-fontenay" => ("fontenay-sous-bois", &["AD08FR36688"]),
        "saint-maur-creteil" => ("saint-maur-des-fosses", &["AD08FR36709"]),
        "noisy-champs" => ("noisy-le-grand", &["AD08FR36657", "AD08FR31926"]),

        // RER A — Tronc commun Est (hors Paris)
        "vincennes" => ("vincennes", &["AD08FR36720"]),

        // RER A — Branche A2 (Boissy-Saint-Léger)
        "fontenay-sous-bois" => ("fontenay-sous-bois", &["AD08FR36688"]),
        "nogent-sur-marne" => ("nogent-sur-marne", &["AD08FR36699"]),
        "joinville-le-pont" => ("joinville-le-pont", &["AD08FR36693"]),
        "le-parc-de-saint-maur" => ("saint-maur-des-fosses", &["AD08FR36709"]),
        "champigny-rer-a" => ("saint-maur-des-fosses", &["AD08FR36709", "AD08FR36682"]),
        "la-varenne-chennevieres" => ("saint-maur-des-fosses", &["AD08FR36709"]),
        "sucy-bonneuil" => ("sucy-en-brie", &["AD08FR36712"]),
        "boissy-saint-leger" => ("boissy-saint-leger", &["AD08FR36678"]),

        // RER A — Branche A4 (Marne-la-Vallée)
        "neuilly-plaisance" => ("neuilly-plaisance", &["AD08FR36655"]),
        "bry-sur-marne" => ("bry-sur-marne", &["AD08FR36680"]),
        "noisy-le-grand-mont-dest" => ("noisy-le-grand", &["AD08FR36657"]),
        "noisiel" => ("noisiel", &["AD08FR32174"]),
        "lognes" => ("lognes", &["AD08FR32096"]),
        "torcy" => ("torcy", &["AD08FR32300"]),
        "bussy-saint-georges" => ("bussy-saint-georges", &["AD08FR31903"]),
        "val-deurope" => ("serris", &["AD08FR32281", "AD08FR31952"]),
        "marne-la-vallee-chessy" => ("chessy", &["AD08FR31952"]),

        // GPE Ligne 15 Sud
        "mairie-de-vitry-sur-seine" | "les-ardoines" => ("vitry-sur-seine", &["AD08FR36721"]),
        "le-vert-de-maisons" => ("alfortville", &["AD08FR36676", "AD08FR36696"]),
        "creteil-lechat" => ("creteil", &["AD08FR36687"]),
        "champigny-centre" => ("champigny-sur-marne", &["AD08FR36682"]),
        "villiers-champigny-bry" => (
            "villiers-sur-marne",
            &["AD08FR36719", "AD08FR36682", "AD08FR36680"],
        ),

        // GPE Ligne 15 Est (jusqu'à Rosny)
        "nogent-le-perreux" => ("le-perreux-sur-marne", &["AD08FR36704", "AD08FR36699"]),
        "rosny-bois-perrier" => ("rosny-sous-bois", &["AD08FR36665"]),

        // Métro 14 Sud & Villejuif (codes AVIV Val-de-Marne = AD08FR36674 + rang INSEE de la commune,
        // règle vérifiée sur les 17 codes déjà validés ; Paris = AD09FR(25 + arrondissement))
        "maison-blanche" => ("paris-13e", &["AD09FR38", "AD08FR36694"]),
        "hopital-bicetre" => ("le-kremlin-bicetre", &["AD08FR36694", "AD08FR36690"]),
        "villejuif-gustave-roussy" | "villejuif-louis-aragon" => ("villejuif", &["AD08FR36716"]),
        "lhay-les-roses" => ("l-hay-les-roses", &["AD08FR36691"]),
        "chevilly-larue" => ("chevilly-larue", &["AD08FR36685"]),
        "thiais-orly" => ("thiais", &["AD08FR36713"]),

        // RER C (Val de Seine) & RER D — Sud-Est
        "ivry-sur-seine" => ("ivry-sur-seine", &["AD08FR36692"]),
        "vitry-sur-seine" => ("vitry-sur-seine", &["AD08FR36721"]),
        "choisy-le-roi" => ("choisy-le-roi", &["AD08FR36686"]),
        "creteil-pompadour" => ("creteil", &["AD08FR36687"]),

        // Métro Ligne 1 (dès Porte de Vincennes)
        "porte-de-vincennes" => ("paris-12e", &["AD09FR37", "AD09FR45", "AD08FR36708"]),
        "saint-mande" => ("saint-mande", &["AD08FR36708"]),
        "berault" => ("vincennes", &["AD08FR36708", "AD08FR36720"]),
        "chateau-de-vincennes" => ("vincennes", &["AD08FR36720"]),

        // Métro Ligne 9 (dès Porte de Montreuil)
        "porte-de-montreuil" => ("paris-20e", &["AD09FR45", "AD08FR36654"]),
        "robespierre" | "croix-de-chavaux" | "mairie-de-montreuil" => {
            ("montreuil", &["AD08FR36654"])
        }

        // Métro Ligne 8 (Sud-Est hors Paris)
        "liberte" | "charenton-ecoles" => ("charenton-le-pont", &["AD08FR36683"]),
        "ecole-veterinaire-maisons-alfort"
        | "maisons-alfort-stade"
        | "maisons-alfort-les-juilliottes" => ("maisons-alfort", &["AD08FR36696"]),
        "creteil-universite" | "creteil-prefecture" | "pointe-du-lac" => {
            ("creteil", &["AD08FR36687"])
        }

        // Métro Ligne 11 (de Porte des Lilas à Rosny – Bois-Perrier)
        "porte-des-lilas" => ("paris-20e", &["AD09FR45", "AD09FR44", "AD08FR36651"]),
        "mairie-des-lilas" => ("les-lilas", &["AD08FR36651"]),
        "serge-gainsbourg" => ("les-lilas", &["AD08FR36651", "AD08FR36664"]),
        "romainville-carnot" => ("romainville", &["AD08FR36664"]),
        "montreuil-hopital" => ("montreuil", &["AD08FR36654", "AD08FR36658"]),
        "la-dhuys" => ("rosny-sous-bois", &["AD08FR36665", "AD08FR36654"]),
        "coteaux-beauclair" => ("rosny-sous-bois", &["AD08FR36665", "AD08FR36658"]),

        other => panic!("Station sans métadonnées portail vérifiées : {}", other),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Passe totale 0.11.3 : notes des gares RER C / RER D conformes aux mesures (Vigicrues via la Géoplateforme,
    /// quartiers prioritaires 2015, horaires IDFM relevés le 3/12/2026), sans formule trop absolue.
    #[test]
    fn rer_c_and_d_notes_state_the_measured_facts_exactly() {
        let stations = default_east_paris_stations();
        let find = |id: &str| {
            stations
                .iter()
                .find(|s| s.id == id)
                .unwrap_or_else(|| panic!("gare {id} absente"))
        };
        let choisy = find("choisy-le-roi");
        // Les crues les plus fréquentes cartographiées n'atteignent pas les abords de la gare
        assert!(
            !choisy
                .flood_note
                .contains("y compris pour les crues les plus fréquentes"),
            "{}",
            choisy.flood_note
        );
        assert!(
            choisy.flood_note.contains("3,68 m"),
            "{}",
            choisy.flood_note
        );
        assert!(
            choisy.flood_note.contains("1,5 km"),
            "{}",
            choisy.flood_note
        );
        assert!(
            choisy.horizon_label.contains("vol d'oiseau"),
            "{}",
            choisy.horizon_label
        );
        // Quartier Sud à environ 980 m : « aucun à moins de 1 km » était faux
        assert!(
            !choisy
                .vigilance_note
                .contains("Aucun quartier prioritaire à moins de 1 km"),
            "{}",
            choisy.vigilance_note
        );
        assert!(
            choisy.vigilance_note.contains("980 m"),
            "{}",
            choisy.vigilance_note
        );
        let creteil = find("creteil-pompadour");
        assert!(
            creteil.flood_note.contains("10 m"),
            "{}",
            creteil.flood_note
        );
        let ivry = find("ivry-sur-seine");
        assert!(
            ivry.vigilance_note.contains("650 m à vol d'oiseau"),
            "{}",
            ivry.vigilance_note
        );
        for s in [ivry, find("vitry-sur-seine"), choisy, creteil] {
            assert!(
                s.vigilance_note.contains("périmètres 2015"),
                "{} : {}",
                s.id,
                s.vigilance_note
            );
            assert!(
                s.vigilance_note.contains("périmètre 2024"),
                "{} : {}",
                s.id,
                s.vigilance_note
            );
            if s.vigilance_note.contains("trains par heure") {
                assert!(
                    s.vigilance_note.contains("3 décembre 2026"),
                    "{} : {}",
                    s.id,
                    s.vigilance_note
                );
            }
        }
    }

    #[test]
    fn every_east_paris_station_has_verified_portal_metadata() {
        let stations = default_east_paris_stations();
        assert_eq!(stations.len(), 63);
        assert!(
            stations.iter().all(|s| s.id != "chelles"),
            "Chelles a été retirée du référentiel"
        );
        let allowed_paris_portes = [
            "porte-de-vincennes",
            "porte-de-montreuil",
            "porte-des-lilas",
            "maison-blanche",
        ];
        for st in &stations {
            assert!(
                !st.commune_slug.is_empty(),
                "commune_slug manquant pour {}",
                st.id
            );
            assert!(
                !st.seloger_location_ids.is_empty(),
                "seloger_location_ids manquant pour {}",
                st.id
            );
            for id in &st.seloger_location_ids {
                assert!(
                    id.starts_with("AD08FR") || id.starts_with("AD09FR"),
                    "Code SeLoger invalide {} pour {}",
                    id,
                    st.id
                );
            }
            if st.department == "75" {
                assert!(
                    allowed_paris_portes.contains(&st.id.as_str()),
                    "Station Paris non demandée présente : {}",
                    st.id
                );
            }
        }
    }

    #[test]
    fn gpe_m15_m14_and_m11_coordinates_match_official_idfm_positions() {
        let stations = default_east_paris_stations();
        let find = |id: &str| {
            stations
                .iter()
                .find(|s| s.id == id)
                .unwrap_or_else(|| panic!("Station introuvable: {}", id))
        };

        let expected: &[(&str, f64, f64)] = &[
            ("villiers-champigny-bry", 48.823987, 2.526383),
            ("champigny-centre", 48.816169, 2.502221),
            ("mairie-de-vitry-sur-seine", 48.789990, 2.387039),
            ("les-ardoines", 48.782304, 2.408869),
            ("le-vert-de-maisons", 48.789235, 2.432804),
            ("creteil-lechat", 48.795585, 2.449936),
            ("saint-maur-creteil", 48.806791, 2.472705),
            ("noisy-champs", 48.843507, 2.581082),
            ("nogent-le-perreux", 48.838634, 2.494783),
            ("val-de-fontenay", 48.855847, 2.489847),
            ("rosny-bois-perrier", 48.882726, 2.481721),
            ("coteaux-beauclair", 48.882244, 2.467356),
            // Métro 14 Sud (quais M14, IDFM emplacement-des-gares-idf) et M15 Sud Villejuif (projets_arrets_idf)
            ("maison-blanche", 48.821420, 2.359055),
            ("hopital-bicetre", 48.809810, 2.349750),
            ("villejuif-gustave-roussy", 48.793055, 2.349365),
            ("villejuif-louis-aragon", 48.788465, 2.367221),
            ("lhay-les-roses", 48.775314, 2.354365),
            ("chevilly-larue", 48.759550, 2.366485),
            ("thiais-orly", 48.746979, 2.372840),
            // RER C et RER D (quais, IDFM emplacement-des-gares-idf)
            ("ivry-sur-seine", 48.813989, 2.391687),
            ("vitry-sur-seine", 48.800209, 2.402713),
            ("choisy-le-roi", 48.763787, 2.411387),
            ("creteil-pompadour", 48.771266, 2.435306),
        ];

        for &(id, lat, lon) in expected {
            let st = find(id);
            let err_m = crate::haversine_meters(st.coord, CoordWgs84 { lat, lon });
            assert!(
                err_m < 5.0,
                "Station {} décalée de {:.1} m par rapport à IDFM ({:.6}, {:.6})",
                id,
                err_m,
                lat,
                lon
            );
        }

        // Vérification d'ordre géographique Ouest -> Est sur M15 Sud Est
        let vcb = find("villiers-champigny-bry");
        let cc = find("champigny-centre");
        let nc = find("noisy-champs");
        assert!(cc.coord.lon < vcb.coord.lon && vcb.coord.lon < nc.coord.lon);

        // Métro 14 Sud : stations ordonnées du nord au sud
        let m14 = [
            "maison-blanche",
            "hopital-bicetre",
            "villejuif-gustave-roussy",
            "lhay-les-roses",
            "chevilly-larue",
            "thiais-orly",
        ];
        for pair in m14.windows(2) {
            assert!(
                find(pair[0]).coord.lat > find(pair[1]).coord.lat,
                "{} doit être au nord de {}",
                pair[0],
                pair[1]
            );
            assert!(find(pair[0]).lines.iter().any(|l| l == "M14"));
        }
    }

    #[test]
    fn val_de_marne_seloger_codes_follow_the_insee_order_of_communes() {
        // Les 47 communes du Val-de-Marne dans l'ordre de leur code INSEE (le code AVIV = AD08FR36674 + rang).
        const VAL_DE_MARNE: [&str; 47] = [
            "Ablon-sur-Seine",
            "Alfortville",
            "Arcueil",
            "Boissy-Saint-Léger",
            "Bonneuil-sur-Marne",
            "Bry-sur-Marne",
            "Cachan",
            "Champigny-sur-Marne",
            "Charenton-le-Pont",
            "Chennevières-sur-Marne",
            "Chevilly-Larue",
            "Choisy-le-Roi",
            "Créteil",
            "Fontenay-sous-Bois",
            "Fresnes",
            "Gentilly",
            "L'Haÿ-les-Roses",
            "Ivry-sur-Seine",
            "Joinville-le-Pont",
            "Le Kremlin-Bicêtre",
            "Limeil-Brévannes",
            "Maisons-Alfort",
            "Mandres-les-Roses",
            "Marolles-en-Brie",
            "Nogent-sur-Marne",
            "Noiseau",
            "Orly",
            "Ormesson-sur-Marne",
            "Périgny",
            "Le Perreux-sur-Marne",
            "Le Plessis-Trévise",
            "La Queue-en-Brie",
            "Rungis",
            "Saint-Mandé",
            "Saint-Maur-des-Fossés",
            "Saint-Maurice",
            "Santeny",
            "Sucy-en-Brie",
            "Thiais",
            "Valenton",
            "Villecresnes",
            "Villejuif",
            "Villeneuve-le-Roi",
            "Villeneuve-Saint-Georges",
            "Villiers-sur-Marne",
            "Vincennes",
            "Vitry-sur-Seine",
        ];
        let code_of = |commune: &str| {
            let rank = VAL_DE_MARNE
                .iter()
                .position(|c| *c == commune)
                .expect("commune du 94")
                + 1;
            format!("AD08FR{}", 36674 + rank)
        };
        // Les codes déjà validés en production suivent la règle…
        assert_eq!(code_of("Alfortville"), "AD08FR36676");
        assert_eq!(code_of("Créteil"), "AD08FR36687");
        assert_eq!(code_of("Vincennes"), "AD08FR36720");
        assert_eq!(code_of("Vitry-sur-Seine"), "AD08FR36721");
        // … et chaque gare du 94 porte le code de sa commune principale.
        for st in default_east_paris_stations()
            .iter()
            .filter(|s| s.department == "94")
        {
            let main_commune = st.commune.split(" / ").next().unwrap_or_default();
            if let Some(rank) = VAL_DE_MARNE.iter().position(|c| *c == main_commune) {
                let expected = format!("AD08FR{}", 36674 + rank + 1);
                assert!(
                    st.seloger_location_ids.contains(&expected),
                    "{} ({}) devrait inclure {}",
                    st.id,
                    main_commune,
                    expected
                );
            }
        }
    }

    #[test]
    fn logic_immo_localities_cover_every_suburban_commune_of_the_search() {
        // Format relevé sur le site : <nombre>_<niveau> (2 = commune ; 99 pour Saint-Maur-des-Fossés)
        for (code, commune, id) in LOGIC_IMMO_LOCALITIES {
            let (num, level) = id.split_once('_').expect("format <id>_<niveau>");
            assert!(
                !num.is_empty() && num.chars().all(|c| c.is_ascii_digit()),
                "{} : {}",
                commune,
                id
            );
            assert!(level == "2" || level == "99", "{} : {}", commune, id);
            assert!(code.starts_with("AD08FR"), "{} : {}", commune, code);
        }
        // Pas de doublon (ni code AVIV, ni identifiant Logic-Immo)
        let mut codes: Vec<&str> = LOGIC_IMMO_LOCALITIES.iter().map(|(c, _, _)| *c).collect();
        let mut ids: Vec<&str> = LOGIC_IMMO_LOCALITIES.iter().map(|(_, _, i)| *i).collect();
        codes.sort();
        codes.dedup();
        ids.sort();
        ids.dedup();
        assert_eq!(codes.len(), LOGIC_IMMO_LOCALITIES.len());
        assert_eq!(ids.len(), LOGIC_IMMO_LOCALITIES.len());
        // Villiers-sur-Marne : identifiant confirmé indépendamment (35401_2)
        assert!(LOGIC_IMMO_LOCALITIES.contains(&("AD08FR36719", "Villiers-sur-Marne", "35401_2")));

        let stations = default_east_paris_stations();
        // Chaque commune hors Paris d'une gare a son identifiant Logic-Immo, et chaque identifiant sert à une gare.
        for st in &stations {
            for code in st
                .seloger_location_ids
                .iter()
                .filter(|c| c.starts_with("AD08"))
            {
                assert!(
                    LOGIC_IMMO_LOCALITIES.iter().any(|(c, _, _)| c == code),
                    "{} : commune {} sans identifiant Logic-Immo",
                    st.id,
                    code
                );
            }
            assert!(
                !st.logic_immo_localities.is_empty(),
                "{} sans localité Logic-Immo",
                st.id
            );
        }
        for (code, commune, _) in LOGIC_IMMO_LOCALITIES {
            assert!(
                stations
                    .iter()
                    .any(|s| s.seloger_location_ids.iter().any(|c| c == code)),
                "{} n'est la commune d'aucune gare",
                commune
            );
        }
        // Exemples : pôle Villiers – Champigny – Bry (3 communes, dans l'ordre), porte de Vincennes (Saint-Mandé seul)
        let by_id = |id: &str| stations.iter().find(|s| s.id == id).expect("gare");
        let ids = |id: &str| -> Vec<String> {
            by_id(id)
                .logic_immo_localities
                .iter()
                .map(|l| format!("{}={}", l.commune, l.id))
                .collect()
        };
        assert_eq!(
            ids("villiers-champigny-bry"),
            vec![
                "Villiers-sur-Marne=35401_2",
                "Champigny-sur-Marne=6493_2",
                "Bry-sur-Marne=5068_2"
            ]
        );
        assert_eq!(ids("porte-de-vincennes"), vec!["Saint-Mandé=28901_2"]);
        assert_eq!(
            ids("le-parc-de-saint-maur"),
            vec!["Saint-Maur-des-Fossés=348_99"]
        );
    }
}
