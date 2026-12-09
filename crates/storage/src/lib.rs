use anyhow::{anyhow, Context, Result};
use chrono::Utc;
use maxence_immo_domain::{
    BackupBundle, BankOffersBook, Baremes2026, BorrowerProfile, CachedStationIsochrone,
    ChecklistItem, Listing, RoadmapProgress, ScoringWeights, VefaSettings,
};
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use uuid::Uuid;

pub struct Storage {
    conn: Mutex<Connection>,
}

fn configure_connection(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA busy_timeout = 5000;
         PRAGMA foreign_keys = ON;
         PRAGMA cache_size = -16000;
         PRAGMA temp_store = MEMORY;",
    )?;
    Ok(())
}

fn sync_listing_urls_tx(tx: &rusqlite::Transaction<'_>, listing: &Listing) -> Result<()> {
    let mut del_stmt = tx.prepare_cached("DELETE FROM listing_urls WHERE listing_id = ?1")?;
    del_stmt.execute(params![listing.id])?;
    let mut ins_stmt =
        tx.prepare_cached("INSERT OR REPLACE INTO listing_urls (url, listing_id) VALUES (?1, ?2)")?;
    if let Some(u) = listing
        .url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        ins_stmt.execute(params![u, listing.id])?;
    }
    for alt in &listing.alternate_urls {
        let u = alt.trim();
        if !u.is_empty() {
            ins_stmt.execute(params![u, listing.id])?;
        }
    }
    Ok(())
}

fn upsert_listing_in_tx(tx: &rusqlite::Transaction<'_>, listing: &Listing) -> Result<()> {
    let json = serde_json::to_string(listing)?;
    let mut stmt = tx.prepare_cached(
        "INSERT INTO listings (id, fingerprint, url, postal_code, payload_json, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(id) DO UPDATE SET
           fingerprint = excluded.fingerprint,
           url = excluded.url,
           postal_code = excluded.postal_code,
           payload_json = excluded.payload_json,
           updated_at = excluded.updated_at",
    )?;
    stmt.execute(params![
        listing.id,
        listing.fingerprint,
        listing.url,
        listing.postal_code.trim(),
        json,
        listing.created_at.to_rfc3339(),
        listing.updated_at.to_rfc3339()
    ])?;
    sync_listing_urls_tx(tx, listing)?;
    Ok(())
}

impl Storage {
    pub fn open<P: AsRef<Path>>(path: P) -> Result<Self> {
        if let Some(parent) = path.as_ref().parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }
        let conn = Connection::open(path)?;
        configure_connection(&conn)?;
        let storage = Self {
            conn: Mutex::new(conn),
        };
        storage.init_schema()?;
        storage.ensure_defaults()?;
        storage.upgrade_superseded_baremes()?;
        Ok(storage)
    }

    pub fn open_in_memory() -> Result<Self> {
        let conn = Connection::open_in_memory()?;
        conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA temp_store = MEMORY;")?;
        let storage = Self {
            conn: Mutex::new(conn),
        };
        storage.init_schema()?;
        storage.ensure_defaults()?;
        Ok(storage)
    }

    fn lock_conn(&self) -> Result<MutexGuard<'_, Connection>> {
        self.conn
            .lock()
            .map_err(|_| anyhow!("Verrou SQLite corrompu après une panique interne"))
    }

    fn init_schema(&self) -> Result<()> {
        let mut conn = self.lock_conn()?;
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
                postal_code TEXT NOT NULL DEFAULT '',
                payload_json TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS listing_urls (
                url TEXT PRIMARY KEY,
                listing_id TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE
            );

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

        // Migration douce pour les bases existantes créées avant v0.3.0 (ajout colonne postal_code)
        let has_postal_col: bool = {
            let mut stmt = conn.prepare("PRAGMA table_info(listings)")?;
            let cols = stmt.query_map([], |row| row.get::<_, String>(1))?;
            let mut found = false;
            for name in cols.flatten() {
                if name == "postal_code" {
                    found = true;
                    break;
                }
            }
            found
        };
        if !has_postal_col {
            conn.execute(
                "ALTER TABLE listings ADD COLUMN postal_code TEXT NOT NULL DEFAULT ''",
                [],
            )?;
            let _ = conn.execute(
                "UPDATE listings SET postal_code = TRIM(COALESCE(json_extract(payload_json, '$.postal_code'), '')) WHERE postal_code = ''",
                [],
            );
        }

        conn.execute_batch(
            r#"
            CREATE INDEX IF NOT EXISTS idx_listings_fingerprint ON listings(fingerprint);
            CREATE INDEX IF NOT EXISTS idx_listings_url ON listings(url);
            CREATE INDEX IF NOT EXISTS idx_listings_postal_code ON listings(postal_code);
            CREATE INDEX IF NOT EXISTS idx_listings_updated_at ON listings(updated_at DESC);
            CREATE INDEX IF NOT EXISTS idx_listing_urls_listing_id ON listing_urls(listing_id);
            "#,
        )?;

        // Backfill de la table normalisée `listing_urls` si des annonces préexistaient avant v0.3.0
        let listings_count: i64 =
            conn.query_row("SELECT COUNT(*) FROM listings", [], |r| r.get(0))?;
        let urls_count: i64 =
            conn.query_row("SELECT COUNT(*) FROM listing_urls", [], |r| r.get(0))?;
        if listings_count > 0 && urls_count == 0 {
            let payloads: Vec<String> = {
                let mut stmt = conn.prepare("SELECT payload_json FROM listings")?;
                let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
                rows.filter_map(|r| r.ok()).collect()
            };
            let tx = conn.transaction()?;
            for raw in payloads {
                if let Ok(item) = serde_json::from_str::<Listing>(&raw) {
                    let _ = sync_listing_urls_tx(&tx, &item);
                    let _ = tx.execute(
                        "UPDATE listings SET postal_code = ?1 WHERE id = ?2 AND postal_code = ''",
                        params![item.postal_code.trim(), item.id],
                    );
                }
            }
            tx.commit()?;
        }

        Ok(())
    }

    /// Barèmes enregistrés (et dernier instantané officiel) : remplace les valeurs par défaut corrigées depuis
    /// une version précédente, sans toucher aux valeurs saisies à la main (voir `upgrade_superseded_defaults`).
    fn upgrade_superseded_baremes(&self) -> Result<()> {
        if let Some(mut baremes) = self.get_kv::<Baremes2026>("baremes")? {
            if !baremes.upgrade_superseded_defaults().is_empty() && baremes.validate().is_ok() {
                self.set_kv("baremes", &baremes)?;
            }
        }
        if let Some(mut snapshot) = self.get_baremes_official_snapshot()? {
            if !snapshot.upgrade_superseded_defaults().is_empty() && snapshot.validate().is_ok() {
                self.set_baremes_official_snapshot(&snapshot)?;
            }
        }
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
            let token = format!(
                "MI-{}",
                Uuid::new_v4().simple().to_string()[..16].to_uppercase()
            );
            self.set_kv("local_token", &token)?;
        }
        let mut conn = self.lock_conn()?;
        let checklist_count: i64 =
            conn.query_row("SELECT COUNT(*) FROM checklist", [], |r| r.get(0))?;
        if checklist_count == 0 {
            let tx = conn.transaction()?;
            {
                let mut stmt = tx.prepare_cached(
                    "INSERT INTO checklist (id, sort_order, payload_json) VALUES (?1, ?2, ?3)",
                )?;
                for (idx, item) in default_lbp_checklist().into_iter().enumerate() {
                    let json = serde_json::to_string(&item)?;
                    stmt.execute(params![item.id, idx as i64, json])?;
                }
            }
            tx.commit()?;
        }
        Ok(())
    }

    fn get_kv<T: serde::de::DeserializeOwned>(&self, key: &str) -> Result<Option<T>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare_cached("SELECT value_json FROM kv_store WHERE key = ?1")?;
        let raw: Option<String> = stmt.query_row(params![key], |row| row.get(0)).optional()?;
        match raw {
            Some(s) => Ok(Some(serde_json::from_str(&s)?)),
            None => Ok(None),
        }
    }

    fn set_kv<T: serde::Serialize>(&self, key: &str, value: &T) -> Result<()> {
        let conn = self.lock_conn()?;
        let json = serde_json::to_string(value)?;
        let now = Utc::now().to_rfc3339();
        let mut stmt = conn.prepare_cached(
            "INSERT INTO kv_store (key, value_json, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
        )?;
        stmt.execute(params![key, json, now])?;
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

    /// Dernières valeurs OFFICIELLES issues d'une synchronisation : sert à distinguer les champs que
    /// l'utilisateur a modifiés à la main (≠ instantané) de ceux qu'une nouvelle synchro peut mettre à jour.
    pub fn get_baremes_official_snapshot(&self) -> Result<Option<Baremes2026>> {
        self.get_kv("baremes_official_snapshot")
    }

    pub fn set_baremes_official_snapshot(&self, baremes: &Baremes2026) -> Result<()> {
        self.set_kv("baremes_official_snapshot", baremes)
    }

    pub fn get_bank_offers(&self) -> Result<BankOffersBook> {
        Ok(self.get_kv("bank_offers")?.unwrap_or_default())
    }

    pub fn save_bank_offers(&self, book: &BankOffersBook) -> Result<()> {
        self.set_kv("bank_offers", book)
    }

    pub fn get_vefa_settings(&self) -> Result<VefaSettings> {
        Ok(self.get_kv("vefa_settings")?.unwrap_or_default())
    }

    pub fn save_vefa_settings(&self, settings: &VefaSettings) -> Result<()> {
        self.set_kv("vefa_settings", settings)
    }

    pub fn get_roadmap(&self) -> Result<RoadmapProgress> {
        Ok(self.get_kv("roadmap")?.unwrap_or_default())
    }

    pub fn save_roadmap(&self, roadmap: &RoadmapProgress) -> Result<()> {
        self.set_kv("roadmap", roadmap)
    }

    pub fn get_baremes_last_sync(&self) -> Result<Option<String>> {
        self.get_kv("baremes_last_sync_at")
    }

    pub fn set_baremes_last_sync(&self, iso_ts: &str) -> Result<()> {
        self.set_kv("baremes_last_sync_at", &iso_ts.to_string())
    }

    /// Version de l'application qui a calculé pour la dernière fois les annonces enregistrées
    /// (plan de financement, score, notes des gares). `None` : jamais recalculées depuis la v0.11.3.
    pub fn get_listings_evaluated_version(&self) -> Result<Option<String>> {
        self.get_kv("listings_evaluated_version")
    }

    pub fn set_listings_evaluated_version(&self, version: &str) -> Result<()> {
        self.set_kv("listings_evaluated_version", &version.to_string())
    }

    pub fn get_weights(&self) -> Result<ScoringWeights> {
        Ok(self.get_kv("weights")?.unwrap_or_default())
    }

    pub fn save_weights(&self, weights: &ScoringWeights) -> Result<()> {
        self.set_kv("weights", weights)
    }

    pub fn count_listings(&self) -> Result<usize> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare_cached("SELECT COUNT(*) FROM listings")?;
        let n: i64 = stmt.query_row([], |row| row.get(0))?;
        Ok(n.max(0) as usize)
    }

    pub fn list_known_urls(&self) -> Result<Vec<String>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare_cached("SELECT url FROM listing_urls")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn list_listings(&self) -> Result<Vec<Listing>> {
        let conn = self.lock_conn()?;
        let mut stmt =
            conn.prepare_cached("SELECT payload_json FROM listings ORDER BY updated_at DESC")?;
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
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare_cached("SELECT payload_json FROM listings WHERE id = ?1")?;
        let raw: Option<String> = stmt.query_row(params![id], |row| row.get(0)).optional()?;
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
        let conn = self.lock_conn()?;
        // Recherche indexée O(log N) sur l'URL principale ET les URLs alternatives fusionnées
        let mut stmt = conn.prepare_cached(
            "SELECT l.payload_json FROM listing_urls u
             JOIN listings l ON l.id = u.listing_id
             WHERE u.url = ?1 LIMIT 1",
        )?;
        let raw: Option<String> = stmt
            .query_row(params![trimmed], |row| row.get(0))
            .optional()?;
        if let Some(s) = raw {
            return Ok(Some(serde_json::from_str(&s)?));
        }
        let mut fallback =
            conn.prepare_cached("SELECT payload_json FROM listings WHERE url = ?1 LIMIT 1")?;
        let raw2: Option<String> = fallback
            .query_row(params![trimmed], |row| row.get(0))
            .optional()?;
        match raw2 {
            Some(s) => Ok(Some(serde_json::from_str(&s)?)),
            None => Ok(None),
        }
    }

    pub fn list_listings_by_postal_code(&self, postal_code: &str) -> Result<Vec<Listing>> {
        let cp = postal_code.trim();
        if cp.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare_cached(
            "SELECT payload_json FROM listings WHERE postal_code = ?1 ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map(params![cp], |row| row.get::<_, String>(0))?;
        let mut out = Vec::new();
        for r in rows {
            let s = r?;
            if let Ok(item) = serde_json::from_str::<Listing>(&s) {
                out.push(item);
            }
        }
        Ok(out)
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
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare_cached("SELECT payload_json FROM listings WHERE fingerprint = ?1 LIMIT 1")?;
        let raw: Option<String> = stmt
            .query_row(params![fingerprint], |row| row.get(0))
            .optional()?;
        match raw {
            Some(s) => Ok(Some(serde_json::from_str(&s)?)),
            None => Ok(None),
        }
    }

    pub fn upsert_listing(&self, listing: &Listing) -> Result<()> {
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;
        upsert_listing_in_tx(&tx, listing)?;
        tx.commit()?;
        Ok(())
    }

    /// Met à jour un lot d'annonces dans une unique transaction SQLite (zéro fsync par ligne).
    pub fn upsert_listings_batch(&self, listings: &[Listing]) -> Result<()> {
        if listings.is_empty() {
            return Ok(());
        }
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;
        for listing in listings {
            upsert_listing_in_tx(&tx, listing)?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Enregistre des annonces et en supprime d'autres dans une seule transaction (fusion de fiches en double : la
    /// fiche gardée reprend les URL de la fiche absorbée, qui disparaît).
    pub fn apply_listing_changes(&self, upserts: &[Listing], deleted_ids: &[String]) -> Result<()> {
        if upserts.is_empty() && deleted_ids.is_empty() {
            return Ok(());
        }
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;
        {
            let mut del = tx.prepare_cached("DELETE FROM listings WHERE id = ?1")?;
            for id in deleted_ids {
                del.execute(params![id])?;
            }
        }
        for listing in upserts {
            upsert_listing_in_tx(&tx, listing)?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn delete_listing(&self, id: &str) -> Result<bool> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare_cached("DELETE FROM listings WHERE id = ?1")?;
        let n = stmt.execute(params![id])?;
        Ok(n > 0)
    }

    pub fn list_cached_isochrones(&self) -> Result<Vec<CachedStationIsochrone>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare_cached(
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
        let conn = self.lock_conn()?;
        let gj_str = serde_json::to_string(&item.isochrone_10m_geojson)?;
        let mut stmt = conn.prepare_cached(
            "INSERT INTO station_isochrones (station_id, geojson_text, source, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(station_id) DO UPDATE SET
               geojson_text = excluded.geojson_text,
               source = excluded.source,
               updated_at = excluded.updated_at",
        )?;
        stmt.execute(params![
            item.station_id,
            gj_str,
            item.source,
            item.updated_at.to_rfc3339()
        ])?;
        Ok(())
    }

    pub fn list_checklist(&self) -> Result<Vec<ChecklistItem>> {
        let conn = self.lock_conn()?;
        let mut stmt =
            conn.prepare_cached("SELECT payload_json FROM checklist ORDER BY sort_order ASC")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        let defaults = default_lbp_checklist();
        let mut out = Vec::new();
        for r in rows {
            let s = r?;
            match serde_json::from_str::<ChecklistItem>(&s) {
                Ok(mut item) => {
                    upgrade_superseded_checklist_text(&mut item, &defaults);
                    out.push(item)
                }
                Err(err) => eprintln!("[storage] Élément checklist JSON invalide ignoré : {}", err),
            }
        }
        Ok(out)
    }

    pub fn upsert_checklist_item(&self, item: &ChecklistItem, sort_order: i64) -> Result<()> {
        let conn = self.lock_conn()?;
        let json = serde_json::to_string(item)?;
        let mut stmt = conn.prepare_cached(
            "INSERT INTO checklist (id, sort_order, payload_json) VALUES (?1, ?2, ?3)
             ON CONFLICT(id) DO UPDATE SET payload_json = excluded.payload_json",
        )?;
        stmt.execute(params![item.id, sort_order, json])?;
        Ok(())
    }

    pub fn update_checklist_item(
        &self,
        id: &str,
        completed: bool,
        note: String,
    ) -> Result<Option<ChecklistItem>> {
        let conn = self.lock_conn()?;
        let raw: Option<String> = {
            let mut stmt =
                conn.prepare_cached("SELECT payload_json FROM checklist WHERE id = ?1")?;
            stmt.query_row(params![id], |row| row.get(0)).optional()?
        };
        let Some(s) = raw else {
            return Ok(None);
        };
        let mut item: ChecklistItem = serde_json::from_str(&s)?;
        item.completed = completed;
        item.note = note;
        let json = serde_json::to_string(&item)?;
        let mut upd =
            conn.prepare_cached("UPDATE checklist SET payload_json = ?1 WHERE id = ?2")?;
        upd.execute(params![json, id])?;
        Ok(Some(item))
    }

    /// Exporte l'intégralité des données utilisateur dans un instantané transactionnel cohérent.
    pub fn export_backup(&self) -> Result<BackupBundle> {
        let mut conn = self.lock_conn()?;
        let tx = conn
            .transaction()
            .context("Ouverture transaction export backup")?;

        let read_kv = |tx: &rusqlite::Transaction<'_>, k: &str| -> Result<Option<String>> {
            let mut stmt = tx.prepare_cached("SELECT value_json FROM kv_store WHERE key = ?1")?;
            Ok(stmt.query_row(params![k], |r| r.get(0)).optional()?)
        };

        let profile: BorrowerProfile = read_kv(&tx, "profile")?
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let baremes: Baremes2026 = read_kv(&tx, "baremes")?
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let weights: ScoringWeights = read_kv(&tx, "weights")?
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let roadmap: RoadmapProgress = read_kv(&tx, "roadmap")?
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let bank_offers: BankOffersBook = read_kv(&tx, "bank_offers")?
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let vefa_settings: VefaSettings = read_kv(&tx, "vefa_settings")?
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();

        let listings = {
            let mut stmt =
                tx.prepare_cached("SELECT payload_json FROM listings ORDER BY updated_at DESC")?;
            let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
            rows.filter_map(|r| r.ok())
                .filter_map(|s| serde_json::from_str::<Listing>(&s).ok())
                .collect()
        };

        let checklist = {
            let mut stmt =
                tx.prepare_cached("SELECT payload_json FROM checklist ORDER BY sort_order ASC")?;
            let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
            rows.filter_map(|r| r.ok())
                .filter_map(|s| serde_json::from_str::<ChecklistItem>(&s).ok())
                .collect()
        };

        let cached_isochrones = {
            let mut stmt = tx.prepare_cached(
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
            out
        };

        Ok(BackupBundle {
            schema_version: 1,
            app_name: "Maxence-Immo".to_string(),
            exported_at: Utc::now(),
            profile,
            baremes,
            weights,
            listings,
            checklist,
            cached_isochrones,
            roadmap,
            bank_offers,
            vefa_settings,
        })
    }

    /// Restaure l'intégralité d'une sauvegarde JSON de manière atomique (transactionnelle).
    pub fn import_backup(&self, bundle: &BackupBundle) -> Result<()> {
        anyhow::ensure!(
            bundle.schema_version == 1,
            "Version de sauvegarde non supportée : {}",
            bundle.schema_version
        );
        let mut conn = self.lock_conn()?;
        let tx = conn
            .transaction()
            .context("Ouverture transaction import backup")?;
        let now = Utc::now().to_rfc3339();

        {
            let mut kv_stmt = tx.prepare_cached(
                "INSERT INTO kv_store (key, value_json, updated_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
            )?;
            kv_stmt.execute(params![
                "profile",
                serde_json::to_string(&bundle.profile)?,
                now
            ])?;
            // Sauvegarde faite avant une correction de valeur par défaut : la valeur erronée n'est pas réimportée
            let mut baremes = bundle.baremes.clone();
            let _ = baremes.upgrade_superseded_defaults();
            kv_stmt.execute(params!["baremes", serde_json::to_string(&baremes)?, now])?;
            kv_stmt.execute(params![
                "weights",
                serde_json::to_string(&bundle.weights)?,
                now
            ])?;
            kv_stmt.execute(params![
                "roadmap",
                serde_json::to_string(&bundle.roadmap)?,
                now
            ])?;
            kv_stmt.execute(params![
                "bank_offers",
                serde_json::to_string(&bundle.bank_offers)?,
                now
            ])?;
            kv_stmt.execute(params![
                "vefa_settings",
                serde_json::to_string(&bundle.vefa_settings)?,
                now
            ])?;
        }

        tx.execute("DELETE FROM listing_urls", [])?;
        tx.execute("DELETE FROM listings", [])?;
        for listing in &bundle.listings {
            upsert_listing_in_tx(&tx, listing)?;
        }

        tx.execute("DELETE FROM checklist", [])?;
        let checklist_to_store: Vec<ChecklistItem> = if bundle.checklist.is_empty() {
            default_lbp_checklist()
        } else {
            bundle.checklist.clone()
        };
        {
            let mut chk_stmt = tx.prepare_cached(
                "INSERT INTO checklist (id, sort_order, payload_json) VALUES (?1, ?2, ?3)",
            )?;
            for (idx, item) in checklist_to_store.iter().enumerate() {
                let json = serde_json::to_string(item)?;
                chk_stmt.execute(params![item.id, idx as i64, json])?;
            }
        }

        tx.execute("DELETE FROM station_isochrones", [])?;
        {
            let mut iso_stmt = tx.prepare_cached(
                "INSERT INTO station_isochrones (station_id, geojson_text, source, updated_at)
                 VALUES (?1, ?2, ?3, ?4)",
            )?;
            for iso in &bundle.cached_isochrones {
                let gj_str = serde_json::to_string(&iso.isochrone_10m_geojson)?;
                iso_stmt.execute(params![
                    iso.station_id,
                    gj_str,
                    iso.source,
                    iso.updated_at.to_rfc3339()
                ])?;
            }
        }

        tx.commit()?;
        Ok(())
    }
}

const CHECKLIST_PRIMO_PROOF_DETAILS: &str = "Bail d'habitation et quittances de loyer, ou attestation d'hébergement : demandés pour le PTZ. Les droits de mutation sans la hausse de 2025 (environ 5,81 % au total dans l'ancien) supposent la même condition : ne pas avoir été propriétaire de sa résidence principale au cours des 2 dernières années.";
const CHECKLIST_COMPROMIS_DETAILS: &str = "Vérifiez le délai de la condition suspensive de prêt : 1 mois au minimum légal, 60 jours conseillés pour avoir le temps d'obtenir l'offre. Pour un achat sur plan, le dépôt de réservation vous est rendu si le prêt n'est pas obtenu (art. R261-31 du Code de la construction).";
const CHECKLIST_DPE_DETAILS: &str = "Dans l'ancien, le dossier de diagnostic technique (DPE compris) est annexé au compromis. L'application recoupe l'annonce avec la base publique des DPE de l'Ademe quand elle le peut : vérifiez le numéro du DPE sur l'Observatoire DPE de l'Ademe.";

/// Textes de la liste des pièces livrés jusqu'à la v0.11.2 puis corrigés : (id, champ, ancien texte). Un élément
/// enregistré qui porte encore l'ancien texte prend le nouveau ; un texte modifié par l'utilisateur ne bouge pas.
const SUPERSEDED_CHECKLIST_TEXTS: &[(&str, ChecklistField, &str)] = &[
    (
        "primo-proof",
        ChecklistField::Details,
        "Bail d'habitation + quittances de loyer (ou attestation d'hébergement) requis pour le PTZ et les DMTO primo 5,81 %.",
    ),
    (
        "compromis",
        ChecklistField::Details,
        "Vérifiez que la clause suspensive de prêt prévoit bien 45 à 60 jours.",
    ),
    (
        "dpe-doc",
        ChecklistField::Details,
        "Requis par LBP (et vérifié automatiquement dans Maxence-Immo via l'ADEME).",
    ),
    (
        "insurance-quote",
        ChecklistField::Label,
        "Devis de délégation d'assurance emprunteur (Loi Lemoine)",
    ),
];

#[derive(Clone, Copy)]
enum ChecklistField {
    Label,
    Details,
}

/// Remplace dans `item` un texte livré puis corrigé (voir `SUPERSEDED_CHECKLIST_TEXTS`) par le texte actuel.
/// Coche et note sont conservées.
fn upgrade_superseded_checklist_text(item: &mut ChecklistItem, defaults: &[ChecklistItem]) {
    for (id, field, old) in SUPERSEDED_CHECKLIST_TEXTS {
        if item.id != *id {
            continue;
        }
        let Some(fresh) = defaults.iter().find(|d| d.id == *id) else {
            continue;
        };
        match field {
            ChecklistField::Label if item.label == *old => item.label = fresh.label.clone(),
            ChecklistField::Details if item.details == *old => item.details = fresh.details.clone(),
            _ => {}
        }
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
            details: CHECKLIST_PRIMO_PROOF_DETAILS.into(),
            stage: "Dès compromis".into(),
            completed: false,
            note: String::new(),
        },
        ChecklistItem {
            id: "compromis".into(),
            category: "Bien".into(),
            label: "Compromis de vente ou contrat de réservation VEFA signé".into(),
            details: CHECKLIST_COMPROMIS_DETAILS.into(),
            stage: "Dès compromis".into(),
            completed: false,
            note: String::new(),
        },
        ChecklistItem {
            id: "dpe-doc".into(),
            category: "Bien".into(),
            label: "Diagnostic DPE officiel & diagnostics techniques".into(),
            details: CHECKLIST_DPE_DETAILS.into(),
            stage: "Dès compromis".into(),
            completed: false,
            note: String::new(),
        },
        ChecklistItem {
            id: "insurance-quote".into(),
            category: "Optimisation".into(),
            label: "Devis de délégation d'assurance emprunteur".into(),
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

    /// Barèmes enregistrés par une version antérieure à la correction des plafonds Action Logement (v0.8.10) :
    /// à l'ouverture comme à l'import d'une ancienne sauvegarde, les valeurs par défaut erronées sont remplacées.
    fn stale_baremes() -> Baremes2026 {
        Baremes2026 {
            action_logement_rfr_cap_1p: dec!(43953),
            action_logement_rfr_cap_2p: dec!(65691),
            action_logement_rfr_cap_extra: dec!(14039),
            // Valeur personnelle : conservée
            notary_debours_eur: dec!(1350),
            ..Default::default()
        }
    }

    #[test]
    fn stale_default_baremes_are_upgraded_on_open_and_on_backup_import() {
        let dir = std::env::temp_dir().join(format!("mi-baremes-{}", Uuid::new_v4().simple()));
        let db = dir.join("db.sqlite");
        {
            let store = Storage::open(&db).unwrap();
            store.save_baremes(&stale_baremes()).unwrap();
            store
                .set_baremes_official_snapshot(&stale_baremes())
                .unwrap();
        }
        let store = Storage::open(&db).unwrap();
        let b = store.get_baremes().unwrap();
        assert_eq!(b.action_logement_rfr_cap_1p, dec!(44344));
        assert_eq!(b.action_logement_rfr_cap_2p, dec!(66276));
        assert_eq!(b.action_logement_rfr_cap_extra, dec!(14164));
        assert_eq!(
            b.notary_debours_eur,
            dec!(1350),
            "valeur personnelle conservée"
        );
        // L'instantané officiel suit : une prochaine synchronisation ne prend pas 44 344 € pour une saisie manuelle
        let snap = store.get_baremes_official_snapshot().unwrap().unwrap();
        assert_eq!(snap.action_logement_rfr_cap_1p, dec!(44344));
        drop(store);
        let _ = std::fs::remove_dir_all(&dir);

        // Import d'une sauvegarde faite avant la correction
        let src = Storage::open_in_memory().unwrap();
        src.save_baremes(&stale_baremes()).unwrap();
        let bundle = src.export_backup().unwrap();
        assert_eq!(bundle.baremes.action_logement_rfr_cap_1p, dec!(43953));
        let dst = Storage::open_in_memory().unwrap();
        dst.import_backup(&bundle).unwrap();
        let b = dst.get_baremes().unwrap();
        assert_eq!(b.action_logement_rfr_cap_1p, dec!(44344));
        assert_eq!(b.notary_debours_eur, dec!(1350));
    }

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

    /// Liste des pièces : les textes livrés jusqu'à la v0.11.2 et corrigés depuis sont remplacés à la lecture,
    /// sans toucher aux cases cochées ni aux notes ; un texte modifié par l'utilisateur ne bouge pas.
    #[test]
    fn superseded_checklist_texts_are_replaced_but_ticks_notes_and_custom_texts_kept() {
        let store = Storage::open_in_memory().unwrap();
        let defaults = default_lbp_checklist();
        let old = [
            ("primo-proof", "details", "Bail d'habitation + quittances de loyer (ou attestation d'hébergement) requis pour le PTZ et les DMTO primo 5,81 %."),
            ("compromis", "details", "Vérifiez que la clause suspensive de prêt prévoit bien 45 à 60 jours."),
            ("dpe-doc", "details", "Requis par LBP (et vérifié automatiquement dans Maxence-Immo via l'ADEME)."),
            ("insurance-quote", "label", "Devis de délégation d'assurance emprunteur (Loi Lemoine)"),
        ];
        for (idx, item) in defaults.iter().enumerate() {
            let mut stored = item.clone();
            for (id, field, text) in old {
                if stored.id == id {
                    match field {
                        "label" => stored.label = text.to_string(),
                        _ => stored.details = text.to_string(),
                    }
                    stored.completed = true;
                    stored.note = format!("note {id}");
                }
            }
            store.upsert_checklist_item(&stored, idx as i64).unwrap();
        }
        let listed = store.list_checklist().unwrap();
        for (id, _, text) in old {
            let item = listed.iter().find(|i| i.id == id).unwrap();
            let fresh = defaults.iter().find(|i| i.id == id).unwrap();
            assert_ne!(item.label, text, "{id}");
            assert_ne!(item.details, text, "{id}");
            assert_eq!(item.label, fresh.label, "{id}");
            assert_eq!(item.details, fresh.details, "{id}");
            assert!(item.completed, "{id} : case cochée conservée");
            assert_eq!(item.note, format!("note {id}"), "{id} : note conservée");
        }
        let all = format!("{:?}", listed);
        for banned in [
            "requis pour le PTZ et les DMTO",
            "Requis par LBP",
            "vérifié automatiquement",
            "Loi Lemoine",
        ] {
            assert!(!all.contains(banned), "{banned}");
        }

        // Un texte réécrit par l'utilisateur reste le sien
        let mut custom = defaults
            .iter()
            .find(|i| i.id == "compromis")
            .unwrap()
            .clone();
        custom.details = "Mon notaire demande 50 jours.".into();
        store.upsert_checklist_item(&custom, 8).unwrap();
        let listed = store.list_checklist().unwrap();
        assert_eq!(
            listed.iter().find(|i| i.id == "compromis").unwrap().details,
            "Mon notaire demande 50 jours."
        );
    }

    #[test]
    fn roadmap_progress_is_saved_exported_and_restored() {
        use maxence_immo_domain::RoadmapStepState;
        let store1 = Storage::open_in_memory().unwrap();
        assert_eq!(store1.get_roadmap().unwrap(), RoadmapProgress::default());

        let mut roadmap = RoadmapProgress {
            target_date: Some("2027-07-15".into()),
            route: Some("neuf".into()),
            ..Default::default()
        };
        roadmap.steps.insert(
            "rdv-banque".into(),
            RoadmapStepState {
                done: true,
                done_at: Some("2026-12-12".into()),
                note: "Accord de principe à 3,15 %".into(),
                // Courrier modifié par l'utilisateur : conservé par la sauvegarde et la restauration
                letters: std::collections::BTreeMap::from([(
                    "accord-principe".to_string(),
                    "Objet : demande d'accord de principe\n\nBonjour,\n[à compléter]".to_string(),
                )]),
            },
        );
        // Informations recueillies (réponses de la banque…) : sauvegardées et restaurées avec la feuille de route
        roadmap
            .facts
            .insert("bank-accord-rate".into(), "3.15".into());
        roadmap
            .facts
            .insert("notary-name".into(), "Maître Exemple, Vincennes".into());
        store1.save_roadmap(&roadmap).unwrap();

        let json = serde_json::to_string(&store1.export_backup().unwrap()).unwrap();
        let store2 = Storage::open_in_memory().unwrap();
        store2
            .import_backup(&serde_json::from_str(&json).unwrap())
            .unwrap();
        assert_eq!(store2.get_roadmap().unwrap(), roadmap);

        // Sauvegarde produite par une version antérieure (pas de champ « roadmap ») : toujours importable
        let mut legacy: serde_json::Value = serde_json::from_str(&json).unwrap();
        legacy.as_object_mut().unwrap().remove("roadmap");
        let parsed: BackupBundle = serde_json::from_value(legacy).unwrap();
        assert_eq!(parsed.roadmap, RoadmapProgress::default());
        assert_eq!(parsed.bank_offers, BankOffersBook::default());

        // Feuille de route d'une version antérieure (sans « facts ») : importable, sans information recueillie
        let mut legacy: serde_json::Value = serde_json::from_str(&json).unwrap();
        legacy["roadmap"].as_object_mut().unwrap().remove("facts");
        let parsed: BackupBundle = serde_json::from_value(legacy).unwrap();
        assert!(parsed.roadmap.facts.is_empty());
        assert_eq!(parsed.roadmap.steps, roadmap.steps);
    }

    #[test]
    fn bank_offers_are_saved_exported_and_restored() {
        use maxence_immo_domain::BankOffer;
        use rust_decimal_macros::dec;
        let store1 = Storage::open_in_memory().unwrap();
        let book = BankOffersBook {
            horizon_years: Some(8),
            offers: vec![
                BankOffer {
                    id: "lbp".into(),
                    bank_name: "La Banque Postale".into(),
                    is_reference: true,
                    nominal_rate_pct: dec!(3.30),
                    ..Default::default()
                },
                BankOffer {
                    id: "ce".into(),
                    bank_name: "Caisse d'Épargne".into(),
                    nominal_rate_pct: dec!(3.15),
                    extra_loan_amount_eur: dec!(20000),
                    extra_loan_months: 180,
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        store1.save_bank_offers(&book).unwrap();
        let json = serde_json::to_string(&store1.export_backup().unwrap()).unwrap();
        let store2 = Storage::open_in_memory().unwrap();
        store2
            .import_backup(&serde_json::from_str(&json).unwrap())
            .unwrap();
        assert_eq!(store2.get_bank_offers().unwrap(), book);
    }
}
