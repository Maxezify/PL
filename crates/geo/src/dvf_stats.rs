//! FICHIER GÉNÉRÉ par `scripts/dvf/station_medians.py` — ne pas modifier à la main.
//!
//! Source : DVF géolocalisées (Etalab / DGFiP), mutations du 2024-01-01 au 2025-12-31.
//! Ventes d'un seul appartement de 2 pièces (dépendances admises), 25–70 m², 1 500–20 000 €/m²,
//! à vol d'oiseau de la gare : 1 000 m, élargi à 1 500 puis 2 000 m si moins de 20 ventes anciennes.

/// Statistiques DVF des ventes de T2 anciens autour d'une gare.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DvfStationStats {
    pub median_m2: u32,
    pub q1_m2: u32,
    pub q3_m2: u32,
    /// Nombre de ventes de T2 anciens sur 2024-2025 dans le rayon.
    pub sales: u32,
    pub radius_m: u32,
}

/// Période couverte, pour l'affichage.
pub const DVF_PERIOD_LABEL: &str = "DVF 2024-2025";

/// Médiane, sur les 30 gares ayant au moins 5 ventes VEFA, du ratio prix VEFA / prix ancien (T2).
/// Inclut les ventes en accession sociale (BRS, PSLA) et les parkings vendus avec le logement.
pub const DVF_VEFA_OVER_ANCIEN_RATIO: f64 = 1.348;

/// Même ratio en écartant les gares où le neuf se vend moins cher que l'ancien (signe d'accession sociale).
pub const DVF_VEFA_OVER_ANCIEN_RATIO_MARKET: f64 = 1.364;

pub fn dvf_stats_for_station(station_id: &str) -> Option<DvfStationStats> {
    let stats = match station_id {
        "val-de-fontenay" => (4186, 3483, 4923, 49, 1000),
        "saint-maur-creteil" => (5182, 4584, 6213, 121, 1000),
        "noisy-champs" => (3661, 3239, 4266, 46, 1000),
        "vincennes" => (8244, 7331, 9151, 478, 1000),
        "fontenay-sous-bois" => (6118, 5134, 7000, 185, 1000),
        "nogent-sur-marne" => (6150, 5414, 6815, 130, 1000),
        "joinville-le-pont" => (5225, 3009, 5909, 109, 1000),
        "le-parc-de-saint-maur" => (5395, 4697, 6279, 150, 1000),
        "champigny-rer-a" => (4663, 3839, 5851, 76, 1000),
        "la-varenne-chennevieres" => (5526, 4844, 6463, 83, 1000),
        "sucy-bonneuil" => (3929, 3370, 4412, 39, 1500),
        "boissy-saint-leger" => (3595, 3045, 4195, 76, 1000),
        "neuilly-plaisance" => (4796, 4359, 5292, 92, 1000),
        "bry-sur-marne" => (5114, 4651, 5615, 83, 1000),
        "noisy-le-grand-mont-dest" => (4640, 3886, 5244, 138, 1000),
        "noisiel" => (3471, 2717, 4307, 26, 1000),
        "lognes" => (4440, 3716, 4686, 30, 1000),
        "torcy" => (3871, 3611, 4333, 51, 1000),
        "bussy-saint-georges" => (4510, 4122, 5042, 120, 1000),
        "val-deurope" => (5000, 4617, 5348, 69, 1000),
        "marne-la-vallee-chessy" => (5125, 4545, 5393, 27, 1500),
        "mairie-de-vitry-sur-seine" => (3911, 3376, 4331, 56, 1000),
        "les-ardoines" => (4347, 4021, 4702, 34, 1000),
        "le-vert-de-maisons" => (4953, 4113, 5424, 45, 1000),
        "creteil-lechat" => (4200, 3738, 4951, 91, 1000),
        "champigny-centre" => (4000, 3402, 4516, 86, 1000),
        "villiers-champigny-bry" => (4108, 3709, 4891, 127, 1500),
        "nogent-le-perreux" => (5655, 4596, 6337, 194, 1000),
        "rosny-bois-perrier" => (4077, 3409, 4471, 86, 1000),
        "maison-blanche" => (7872, 6446, 8898, 397, 1000),
        "hopital-bicetre" => (5650, 5071, 6149, 207, 1000),
        "villejuif-gustave-roussy" => (4904, 4239, 5581, 55, 1000),
        "villejuif-louis-aragon" => (4891, 4420, 5636, 100, 1000),
        "lhay-les-roses" => (4240, 3700, 4747, 62, 1000),
        "chevilly-larue" => (4553, 4089, 4900, 26, 1500),
        "thiais-orly" => (3803, 3179, 4419, 60, 2000),
        "ivry-sur-seine" => (5000, 4481, 5738, 173, 1000),
        "vitry-sur-seine" => (4222, 3765, 4904, 107, 1000),
        "choisy-le-roi" => (3548, 2803, 4009, 136, 1000),
        "creteil-pompadour" => (3744, 3494, 4384, 41, 1500),
        "porte-de-vincennes" => (8396, 7444, 9289, 564, 1000),
        "saint-mande" => (8171, 7317, 9028, 430, 1000),
        "berault" => (8357, 7452, 9286, 422, 1000),
        "chateau-de-vincennes" => (8278, 7230, 9238, 371, 1000),
        "porte-de-montreuil" => (7713, 6667, 8760, 508, 1000),
        "robespierre" => (7170, 6032, 8100, 358, 1000),
        "croix-de-chavaux" => (7045, 6120, 7883, 371, 1000),
        "mairie-de-montreuil" => (6117, 5264, 6969, 257, 1000),
        "liberte" => (7647, 6731, 8617, 159, 1000),
        "charenton-ecoles" => (7059, 6120, 8066, 209, 1000),
        "ecole-veterinaire-maisons-alfort" => (5873, 4822, 6940, 250, 1000),
        "maisons-alfort-stade" => (5619, 5000, 6272, 181, 1000),
        "maisons-alfort-les-juilliottes" => (5217, 4455, 6125, 171, 1000),
        "creteil-universite" => (3925, 3358, 4440, 66, 1000),
        "creteil-prefecture" => (3500, 3086, 3945, 36, 1000),
        "pointe-du-lac" => (4167, 3435, 4718, 47, 1000),
        "porte-des-lilas" => (7281, 6310, 8302, 459, 1000),
        "mairie-des-lilas" => (6321, 5333, 7157, 244, 1000),
        "serge-gainsbourg" => (5849, 5217, 6746, 212, 1000),
        "romainville-carnot" => (5258, 4673, 5682, 134, 1000),
        "montreuil-hopital" => (4726, 4210, 5266, 65, 1000),
        "la-dhuys" => (4103, 3605, 4868, 87, 1000),
        "coteaux-beauclair" => (3870, 3395, 4355, 62, 1000),
        _ => return None,
    };
    Some(DvfStationStats {
        median_m2: stats.0,
        q1_m2: stats.1,
        q3_m2: stats.2,
        sales: stats.3,
        radius_m: stats.4,
    })
}
