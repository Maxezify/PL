//! Un fichier de sauvegarde importé (`POST /api/backup/import`, désérialisé en `BackupBundle`) vient de
//! l'extérieur : un fichier piégé doit être refusé proprement, jamais faire planter l'application.
//!
//! Cas réel : RUSTSEC-2026-0650 (serde_json < 1.0.157). Avec la fonctionnalité `raw_value` (activée par
//! une dépendance), la clé `$serde_json::private::RawValue` contournait la limite d'imbrication de 128
//! et le décodage d'un `serde_json::Value` débordait la pile. `BackupBundle` contient des `Value`
//! (isochrones en cache), d'où ce test au niveau du type importé.

use maxence_immo_domain::BackupBundle;

/// Charge utile de l'avis RUSTSEC-2026-0650 : `layers` couches de `RawValue` imbriquées.
fn raw_value_bomb(layers: usize) -> String {
    let mut nested = "1".to_string();
    for _ in 0..layers {
        let text = format!("{}{nested}{}", "[".repeat(120), "]".repeat(120))
            .replace('\\', "\\u005c")
            .replace('"', "\\u0022");
        nested = format!(r#"{{"$serde_json::private::RawValue":"{text}"}}"#);
    }
    nested
}

#[test]
fn une_sauvegarde_piegee_est_refusee_sans_planter() {
    // Le champ piégé est placé en premier : il est décodé avant le contrôle des champs manquants.
    let fichier = format!(
        r#"{{"cached_isochrones":[{{"station_id":"x","isochrone_10m_geojson":{},"source":"test","updated_at":"2026-12-07T00:00:00Z"}}]}}"#,
        raw_value_bomb(400)
    );
    // Thread à pile de 2 Mio, comme les threads de travail de tokio qui servent l'import.
    let resultat = std::thread::Builder::new()
        .stack_size(2 * 1024 * 1024)
        .spawn(move || serde_json::from_str::<BackupBundle>(&fichier).is_err())
        .expect("thread de test")
        .join()
        .expect("le décodage ne doit pas paniquer");
    assert!(resultat, "un fichier piégé doit être refusé");
}
