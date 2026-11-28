use anyhow::{Context, Result};
use chrono::Utc;
use maxence_immo_domain::{
    BackupBundle, Baremes2026, BorrowerProfile, CachedStationIsochrone, ChecklistItem, Listing,
    ScoringWeights,
};
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;
use std::sync::Mutex;
use uuid::Uuid;

pub struct Storage {
    conn: Mutex<Connection>,
}

impl Storage {
    pub fn open<P: AsRef<Path>>(path: P) -> Result<Self> {
        if let Some(parent) = path.as_ref().parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }
        let conn = Connection::open(path)?;
        conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;")?;
        let storage = Self {
            conn: Mutex::new(conn),
        };
        storage.init_schema()?;
        storage.ensure_defaults()?;
        Ok(storage)
    }

    pub fn open_in_memory() -> Result<Self> {
        let conn = Connection::open_in_memory()?;
        let storage = Self {
            conn: Mutex::new(conn),
        };
        storage.init_schema()?;
        storage.ensure_defaults()?;
        Ok(storage)
    }

    fn init_schema(&self) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS kv_store (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS listings (
                id TEXT PRIMARY KEY,
                fingerprint TEXT NOT NULL,
                url TEXT,
                payload_json TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_listings_fingerprint ON listings(fingerprint);
            CREATE INDEX IF NOT EXISTS idx_listings_url ON listings(url);

            CREATE TABLE IF NOT EXISTS station_isochrones (
                station_id TEXT PRIMARY KEY,
                geojson_text TEXT NOT NULL,
                source TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS checklist (
                id TEXT PRIMARY KEY,
                sort_order INTEGER NOT NULL,
                payload_json TEXT NOT NULL
            );
            "#,
        )?;
        Ok(())
    }

    fn ensure_defaults(&self) -> Result<()> {
        if self.get_kv::<BorrowerProfile>("profile")?.is_none() {
            self.set_kv("profile", &BorrowerProfile::default())?;
        }
        if self.get_kv::<Baremes2026>("baremes")?.is_none() {
            self.set_kv("baremes", &Baremes2026::default())?;
        }
        if self.get_kv::<ScoringWeights>("weights")?.is_none() {
            self.set_kv("weights", &ScoringWeights::default())?;
        }
        if self.get_kv::<String>("local_token")?.is_none() {
            let token = format!("MI-{}", Uuid::new_v4().simple().to_string()[..16].to_uppercase());
            self.set_kv("local_token", &token)?;
        }
        if self.list_checklist()?.is_empty() {
            for (idx, item) in default_lbp_checklist().into_iter().enumerate() {
                self.upsert_checklist_item(&item, idx as i64)?;
            }
        }
        Ok(())
    }

    fn get_kv<T: serde::de::DeserializeOwned>(&self, key: &str) -> Result<Option<T>> {
        let conn = self.conn.lock().unwrap();
        let raw: Option<String> = conn
            .query_row(
                "SELECT value_json FROM kv_store WHERE key = ?1",
                params![key],
                |row| row.get(0),
            )
            .optional()?;
        match raw {
            Some(s) => Ok(Some(serde_json::from_str(&s)?)),
            None => Ok(None),
        }
    }

    fn set_kv<T: serde::Serialize>(&self, key: &str, value: &T) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let json = serde_json::to_string(value)?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO kv_store (key, value_json, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
            params![key, json, now],
        )?;
        Ok(())
    }

    pub fn get_local_token(&self) -> Result<String> {
        Ok(self
            .get_kv::<String>("local_token")?
            .unwrap_or_else(|| "MI-LOCAL".to_string()))
    }

    pub fn get_profile(&self) -> Result<BorrowerProfile> {
        Ok(self.get_kv("profile")?.unwrap_or_default())
    }

    pub fn save_profile(&self, profile: &BorrowerProfile) -> Result<()> {
        self.set_kv("profile", profile)
    }

    pub fn get_baremes(&self) -> Result<Baremes2026> {
        Ok(self.get_kv("baremes")?.unwrap_or_default())
    }

    pub fn save_baremes(&self, baremes: &Baremes2026) -> Result<()> {
        self.set_kv("baremes", baremes)
    }

    pub fn get_weights(&self) -> Result<ScoringWeights> {
        Ok(self.get_kv("weights")?.unwrap_or_default())
    }

    pub fn save_weights(&self, weights: &ScoringWeights) -> Result<()> {
        self.set_kv("weights", weights)
    }

    pub fn list_listings(&self) -> Result<Vec<Listing>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT payload_json FROM listings ORDER BY updated_at DESC")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        let mut out = Vec::new();
        for r in rows {
            let s = r?;
            match serde_json::from_str::<Listing>(&s) {
                Ok(item) => out.push(item),
                Err(err) => eprintln!("[storage] Annonce JSON invalide ignorée : {}", err),
            }
        }
        Ok(out)
    }

    pub fn get_listing(&self, id: &str) -> Result<Option<Listing>> {
        let conn = self.conn.lock().unwrap();
        let raw: Option<String> = conn
            .query_row(
                "SELECT payload_json FROM listings WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()?;
        match raw {
            Some(s) => Ok(Some(serde_json::from_str(&s)?)),
            None => Ok(None),
        }
    }

    pub fn find_listing_by_url(&self, url: &str) -> Result<Option<Listing>> {
        let trimmed = url.trim();
        if trimmed.is_empty() {
            return Ok(None);
        }
        let conn = self.conn.lock().unwrap();
        let raw: Option<String> = conn
            .query_row(
                "SELECT payload_json FROM listings WHERE url = ?1 LIMIT 1",
                params![trimmed],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(s) = raw {
            return Ok(Some(serde_json::from_str(&s)?));
        }
        drop(conn);
        // Vérifie aussi les URLs alternatives enregistrées sur les doublons fusionnés
        for item in self.list_listings()? {
            if item.alternate_urls.iter().any(|u| u.trim() == trimmed) {
                return Ok(Some(item));
            }
        }
        Ok(None)
    }

    pub fn list_listings_by_postal_code(&self, postal_code: &str) -> Result<Vec<Listing>> {
        let cp = postal_code.trim();
        if cp.is_empty() {
            return Ok(Vec::new());
        }
        Ok(self
            .list_listings()?
            .into_iter()
            .filter(|l| l.postal_code.trim() == cp)
            .collect())
    }

    pub fn find_listing_by_url_or_fingerprint(
        &self,
        url: Option<&str>,
        fingerprint: &str,
    ) -> Result<Option<Listing>> {
        if let Some(u) = url.filter(|s| !s.trim().is_empty()) {
            if let Some(found) = self.find_listing_by_url(u)? {
                return Ok(Some(found));
            }
        }
        let conn = self.conn.lock().unwrap();
        let raw: Option<String> = conn
            .query_row(
                "SELECT payload_json FROM listings WHERE fingerprint = ?1 LIMIT 1",
                params![fingerprint],
                |row| row.get(0),
            )
            .optional()?;
        match raw {
            Some(s) => Ok(Some(serde_json::from_str(&s)?)),
            None => Ok(None),
        }
    }

    pub fn upsert_listing(&self, listing: &Listing) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let json = serde_json::to_string(listing)?;
        conn.execute(
            "INSERT INTO listings (id, fingerprint, url, payload_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(id) DO UPDATE SET
               fingerprint = excluded.fingerprint,
               url = excluded.url,
               payload_json = excluded.payload_json,
               updated_at = excluded.updated_at",
            params![
                listing.id,
                listing.fingerprint,
                listing.url,
                json,
                listing.created_at.to_rfc3339(),
                listing.updated_at.to_rfc3339()
            ],
        )?;
        Ok(())
    }

    pub fn delete_listing(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let n = conn.execute("DELETE FROM listings WHERE id = ?1", params![id])?;
        Ok(n > 0)
    }

    pub fn list_cached_isochrones(&self) -> Result<Vec<CachedStationIsochrone>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT station_id, geojson_text, source, updated_at FROM station_isochrones",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
            ))
        })?;
        let mut out = Vec::new();
        for r in rows {
            let (station_id, gj_str, source, ts) = r?;
            if let Ok(gj) = serde_json::from_str(&gj_str) {
                let updated_at = chrono::DateTime::parse_from_rfc3339(&ts)
                    .map(|d| d.with_timezone(&Utc))
                    .unwrap_or_else(|_| Utc::now());
                out.push(CachedStationIsochrone {
                    station_id,
                    isochrone_10m_geojson: gj,
                    source,
                    updated_at,
                });
            }
        }
        Ok(out)
    }

    pub fn upsert_cached_isochrone(&self, item: &CachedStationIsochrone) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let gj_str = serde_json::to_string(&item.isochrone_10m_geojson)?;
        conn.execute(
            "INSERT INTO station_isochrones (station_id, geojson_text, source, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(station_id) DO UPDATE SET
               geojson_text = excluded.geojson_text,
               source = excluded.source,
               updated_at = excluded.updated_at",
            params![
                item.station_id,
                gj_str,
                item.source,
                item.updated_at.to_rfc3339()
            ],
        )?;
        Ok(())
    }

    pub fn list_checklist(&self) -> Result<Vec<ChecklistItem>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT payload_json FROM checklist ORDER BY sort_order ASC")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        let mut out = Vec::new();
        for r in rows {
            let s = r?;
            match serde_json::from_str::<ChecklistItem>(&s) {
                Ok(item) => out.push(item),
                Err(err) => eprintln!("[storage] Élément checklist JSON invalide ignoré : {}", err),
            }
        }
        Ok(out)
    }

    pub fn upsert_checklist_item(&self, item: &ChecklistItem, sort_order: i64) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let json = serde_json::to_string(item)?;
        conn.execute(
            "INSERT INTO checklist (id, sort_order, payload_json) VALUES (?1, ?2, ?3)
             ON CONFLICT(id) DO UPDATE SET payload_json = excluded.payload_json",
            params![item.id, sort_order, json],
        )?;
        Ok(())
    }

    pub fn update_checklist_item(&self, id: &str, completed: bool, note: String) -> Result<Option<ChecklistItem>> {
        let items = self.list_checklist()?;
        for (idx, mut item) in items.into_iter().enumerate() {
            if item.id == id {
                item.completed = completed;
                item.note = note;
                self.upsert_checklist_item(&item, idx as i64)?;
                return Ok(Some(item));
            }
        }
        Ok(None)
    }

    /// Exporte l'intégralité des données utilisateur dans un fichier JSON portable et versionné.
    pub fn export_backup(&self) -> Result<BackupBundle> {
        Ok(BackupBundle {
            schema_version: 1,
            app_name: "Maxence-Immo".to_string(),
            exported_at: Utc::now(),
            profile: self.get_profile()?,
            baremes: self.get_baremes()?,
            weights: self.get_weights()?,
            listings: self.list_listings()?,
            checklist: self.list_checklist()?,
            cached_isochrones: self.list_cached_isochrones()?,
        })
    }

    /// Restaure l'intégralité d'une sauvegarde JSON de manière atomique (transactionnelle).
    pub fn import_backup(&self, bundle: &BackupBundle) -> Result<()> {
        anyhow::ensure!(
            bundle.schema_version == 1,
            "Version de sauvegarde non supportée : {}",
            bundle.schema_version
        );
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction().context("Ouverture transaction import backup")?;
        let now = Utc::now().to_rfc3339();

        let set_kv_tx = |tx: &rusqlite::Transaction, k: &str, val: &str| -> Result<()> {
            tx.execute(
                "INSERT INTO kv_store (key, value_json, updated_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
                params![k, val, now],
            )?;
            Ok(())
        };

        set_kv_tx(&tx, "profile", &serde_json::to_string(&bundle.profile)?)?;
        set_kv_tx(&tx, "baremes", &serde_json::to_string(&bundle.baremes)?)?;
        set_kv_tx(&tx, "weights", &serde_json::to_string(&bundle.weights)?)?;

        tx.execute("DELETE FROM listings", [])?;
        for listing in &bundle.listings {
            let json = serde_json::to_string(listing)?;
            tx.execute(
                "INSERT INTO listings (id, fingerprint, url, payload_json, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    listing.id,
                    listing.fingerprint,
                    listing.url,
                    json,
                    listing.created_at.to_rfc3339(),
                    listing.updated_at.to_rfc3339()
                ],
            )?;
        }

        tx.execute("DELETE FROM checklist", [])?;
        let checklist_to_store: Vec<ChecklistItem> = if bundle.checklist.is_empty() {
            default_lbp_checklist()
        } else {
            bundle.checklist.clone()
        };
        for (idx, item) in checklist_to_store.iter().enumerate() {
            let json = serde_json::to_string(item)?;
            tx.execute(
                "INSERT INTO checklist (id, sort_order, payload_json) VALUES (?1, ?2, ?3)",
                params![item.id, idx as i64, json],
            )?;
        }

        tx.execute("DELETE FROM station_isochrones", [])?;
        for iso in &bundle.cached_isochrones {
            let gj_str = serde_json::to_string(&iso.isochrone_10m_geojson)?;
            tx.execute(
                "INSERT INTO station_isochrones (station_id, geojson_text, source, updated_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![
                    iso.station_id,
                    gj_str,
                    iso.source,
                    iso.updated_at.to_rfc3339()
                ],
            )?;
        }

        tx.commit()?;
        Ok(())
    }
}

pub fn default_lbp_checklist() -> Vec<ChecklistItem> {
    vec![
        ChecklistItem {
            id: "id-doc".into(),
            category: "Identité".into(),
            label: "Pièce d'identité en cours de validité".into(),
            details: "Carte nationale d'identité (recto/verso) ou passeport.".into(),
            stage: "Avant RDV LBP".into(),
            completed: false,
            note: String::new(),
        },
        ChecklistItem {
            id: "domicile".into(),
            category: "Identité".into(),
            label: "Justificatif de domicile (< 3 mois)".into(),
            details: "Facture énergie, box internet ou quittance de loyer (montre aussi votre loyer actuel pour le saut de charge).".into(),
            stage: "Avant RDV LBP".into(),
            completed: false,
            note: String::new(),
        },
        ChecklistItem {
            id: "payslips".into(),
            category: "Revenus".into(),
            label: "3 derniers bulletins de salaire + décembre N-1".into(),
            details: "Indispensable pour valider le revenu net avant impôt et la régularité des primes.".into(),
            stage: "Avant RDV LBP".into(),
            completed: false,
            note: String::new(),
        },
        ChecklistItem {
            id: "contract".into(),
            category: "Revenus".into(),
            label: "Contrat de travail / attestation employeur".into(),
            details: "Confirme le CDI hors période d'essai (ou titularisation fonction publique).".into(),
            stage: "Avant RDV LBP".into(),
            completed: false,
            note: String::new(),
        },
        ChecklistItem {
            id: "tax-notices".into(),
            category: "Fiscalité & PTZ".into(),
            label: "2 derniers avis d'imposition (complets)".into(),
            details: "L'avis N-1 (sur revenus N-2) prouve votre RFR pour le PTZ, la TVA 5,5 % et le BRS.".into(),
            stage: "Avant RDV LBP".into(),
            completed: false,
            note: String::new(),
        },
        ChecklistItem {
            id: "bank-statements".into(),
            category: "Comptes".into(),
            label: "3 derniers relevés de TOUS vos comptes bancaires".into(),
            details: "LBP + banques externes. Point clé : zéro découvert ni incident sur les 3 derniers mois.".into(),
            stage: "Avant RDV LBP".into(),
            completed: false,
            note: String::new(),
        },
        ChecklistItem {
            id: "savings-proof".into(),
            category: "Apport".into(),
            label: "Justificatifs de votre apport personnel".into(),
            details: "Relevés Livret A, LDDS, PEL, PEE / épargne salariale (avec attestation de déblocage anticipé possible).".into(),
            stage: "Avant RDV LBP".into(),
            completed: false,
            note: String::new(),
        },
        ChecklistItem {
            id: "primo-proof".into(),
            category: "Primo-accédant".into(),
            label: "Justificatifs de non-propriété sur les 2 dernières années".into(),
            details: "Bail d'habitation + quittances de loyer (ou attestation d'hébergement) requis pour le PTZ et les DMTO primo 5,81 %.".into(),
            stage: "Dès compromis".into(),
            completed: false,
            note: String::new(),
        },
        ChecklistItem {
            id: "compromis".into(),
            category: "Bien".into(),
            label: "Compromis de vente ou contrat de réservation VEFA signé".into(),
            details: "Vérifiez que la clause suspensive de prêt prévoit bien 45 à 60 jours.".into(),
            stage: "Dès compromis".into(),
            completed: false,
            note: String::new(),
        },
        ChecklistItem {
            id: "dpe-doc".into(),
            category: "Bien".into(),
            label: "Diagnostic DPE officiel & diagnostics techniques".into(),
            details: "Requis par LBP (et vérifié automatiquement dans Maxence-Immo via l'ADEME).".into(),
            stage: "Dès compromis".into(),
            completed: false,
            note: String::new(),
        },
        ChecklistItem {
            id: "insurance-quote".into(),
            category: "Optimisation".into(),
            label: "Devis de délégation d'assurance emprunteur (Loi Lemoine)".into(),
            details: "Comparez le contrat groupe CNP Assurances avec 1–2 devis externes à garanties équivalentes.".into(),
            stage: "Dès compromis".into(),
            completed: false,
            note: String::new(),
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use rust_decimal_macros::dec;

    #[test]
    fn backup_export_and_restore_roundtrip() {
        let store1 = Storage::open_in_memory().unwrap();
        let mut profile = store1.get_profile().unwrap();
        profile.display_name = "Maxence Test".into();
        profile.monthly_net_before_tax = dec!(3850);
        store1.save_profile(&profile).unwrap();
        store1
            .update_checklist_item("payslips", true, "3 fiches PDF prêtes".into())
            .unwrap();

        let backup = store1.export_backup().unwrap();
        let json = serde_json::to_string(&backup).unwrap();

        // Restauration dans une toute nouvelle base vierge (simulation réinstallation Windows)
        let store2 = Storage::open_in_memory().unwrap();
        let parsed: BackupBundle = serde_json::from_str(&json).unwrap();
        store2.import_backup(&parsed).unwrap();

        let restored_profile = store2.get_profile().unwrap();
        assert_eq!(restored_profile.display_name, "Maxence Test");
        assert_eq!(restored_profile.monthly_net_before_tax, dec!(3850));
        let cl = store2.list_checklist().unwrap();
        assert!(cl.iter().find(|i| i.id == "payslips").unwrap().completed);
    }
}
