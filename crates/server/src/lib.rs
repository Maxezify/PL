use anyhow::Result;
use axum::{
    extract::{DefaultBodyLimit, Path, Query, Request, State},
    http::{header, HeaderMap, Method, StatusCode, Uri},
    middleware::{self, Next},
    response::{
        sse::{Event, KeepAlive, Sse},
        Html, IntoResponse, Response,
    },
    routing::{get, patch, post, put},
    Json, Router,
};
use chrono::{Datelike, Utc};
use maxence_immo_domain::{
    fr_dec, fr_num, vefa_month_index, vefa_month_label, BackupBundle, BankComparison,
    BankOffersBook, Baremes2026, BorrowerProfile, CachedStationIsochrone, ChecklistItem,
    CollectedLock, FinancingEnvelope, IngestListingPayload, Listing, ListingLot, ListingStatus,
    PriceHistoryEntry, RoadmapProgress, ScoringWeights, Station, StationOpportunity, VefaSettings,
    VefaSimulation,
};
use maxence_immo_finance::{
    compute_all_envelopes, compute_lot_financing, compute_property_plan,
    dossier::render_feasibility_dossier_html, resource_caps, ResourceCaps,
};
use maxence_immo_geo::{
    build_http_client, fetch_ign_pedestrian_isochrone, is_cached_isochrone_valid_for_station,
    refresh_geo_nearest_station, resolve_listing_geo, stations::default_east_paris_stations,
};
use maxence_immo_scoring::{
    compute_dedup_fingerprint, compute_dvf_diff_pct, evaluate_one_bedroom, is_same_programme,
    is_same_programme_without_location, is_strict_duplicate, programme_name_from_portal_title,
    programme_name_from_title, rank_stations_for_profile, score_listing,
};
use maxence_immo_storage::Storage;
use reqwest::Client;
use rust_decimal::Decimal;
use rust_embed::RustEmbed;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::convert::Infallible;
use std::net::SocketAddr;
use std::path::{Component, Path as FsPath, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, RwLock as StdRwLock,
};
use std::time::{Duration, Instant};
use tokio::sync::broadcast;
use tokio_stream::wrappers::{errors::BroadcastStreamRecvError, BroadcastStream};
use tokio_stream::StreamExt;
use tower_http::cors::{AllowOrigin, CorsLayer};
use tracing::{info, warn};
use uuid::Uuid;

#[derive(RustEmbed)]
#[folder = "../../ui"]
struct UiAssets;

#[derive(RustEmbed)]
#[folder = "../../extension"]
struct ExtensionAssets;

#[derive(Clone, Serialize, Deserialize)]
pub struct CrawlJob {
    pub id: String,
    pub portal: String,
    pub url: String,
    #[serde(default)]
    pub buy_type: Option<String>,
    /// Plafond de prix de chaque formule pendant la collecte (absent = pas de contrôle de prix, ex. lien collé).
    #[serde(default)]
    pub price_caps: Option<CrawlPriceCaps>,
    pub max_listings: usize,
    pub max_pages: usize,
    pub close_when_done: bool,
    pub skip_known: bool,
    pub status: String, // "pending" | "running" | "paused" | "paused_captcha" | "completed" | "stopped" | "error"
    pub captured_count: usize,
    #[serde(default)]
    pub merged_count: usize,
    pub skipped_count: usize,
    pub pages_done: usize,
    pub current_page: usize,
    pub current_action: String,
    pub created_at: String,
    pub updated_at: String,
}

/// Plafond de prix (€) par formule d'achat pour une collecte assistée : l'enveloppe LBP de la formule + la marge de
/// négociation choisie dans l'onglet Recherche. Un lien de portail ne porte qu'un prix maximum ; l'extension compare
/// chaque bien au plafond de SA formule. `0` = formule non éligible (ses biens sont écartés) ; absent = pas de contrôle.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CrawlPriceCaps {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ancien_primo: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub neuf_vefa: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub neuf_tva55: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub neuf_brs: Option<f64>,
}

/// Plafond au-delà duquel une valeur est forcément une erreur de saisie (aucun T2 finançable n'en approche).
const CRAWL_PRICE_CAP_MAX: f64 = 20_000_000.0;

/// Valide les plafonds reçus (fini, ≥ 0, borné) et les arrondit à l'euro ; aucun plafond renseigné = pas de contrôle.
fn validate_crawl_price_caps(
    caps: Option<CrawlPriceCaps>,
) -> Result<Option<CrawlPriceCaps>, String> {
    let Some(caps) = caps else {
        return Ok(None);
    };
    let check = |name: &str, v: Option<f64>| -> Result<Option<f64>, String> {
        match v {
            None => Ok(None),
            Some(x) if x.is_finite() && (0.0..=CRAWL_PRICE_CAP_MAX).contains(&x) => {
                Ok(Some(x.round()))
            }
            Some(x) => Err(format!(
                "Plafond de prix invalide pour {} : {} (attendu entre 0 et {} €).",
                name, x, CRAWL_PRICE_CAP_MAX
            )),
        }
    };
    let out = CrawlPriceCaps {
        ancien_primo: check("ancien_primo", caps.ancien_primo)?,
        neuf_vefa: check("neuf_vefa", caps.neuf_vefa)?,
        neuf_tva55: check("neuf_tva55", caps.neuf_tva55)?,
        neuf_brs: check("neuf_brs", caps.neuf_brs)?,
    };
    if out == CrawlPriceCaps::default() {
        return Ok(None);
    }
    Ok(Some(out))
}

/// Type de biens retenus par une collecte : une formule (VEFA, TVA 5,5 %, BRS), tout le neuf, l'ancien ou tout.
/// Type de collecte demandé. Absent ou vide = toutes les formules ; une valeur inconnue est refusée plutôt
/// qu'élargie à « toutes les formules » (une collecte ne doit jamais capturer plus large que demandé).
fn normalize_crawl_buy_type(raw: Option<&str>) -> Result<String, String> {
    let key = raw.map(|s| s.trim().to_lowercase()).unwrap_or_default();
    let normalized = match key.as_str() {
        "" | "all" => "all",
        "ancien" => "ancien",
        "neuf" => "neuf",
        "neuf_vefa" | "vefa" => "neuf_vefa",
        "neuf_tva55" | "tva55" => "neuf_tva55",
        "neuf_brs" | "brs" => "neuf_brs",
        // Ancien mode combiné « TVA 5,5 % / BRS » (v0.8.1 et avant) : plus étroit que « all », toujours accepté
        "brs_tva" => "brs_tva",
        _ => {
            return Err(format!(
                "Type de collecte inconnu : « {} » (attendu : all, ancien, neuf, neuf_vefa, neuf_tva55 ou neuf_brs).",
                raw.unwrap_or_default().trim()
            ))
        }
    };
    Ok(normalized.to_string())
}

#[derive(Clone, Serialize, Deserialize)]
pub struct MunicipalTaxInfo {
    pub insee_code: String,
    pub commune: String,
    pub postal_code: String,
    pub year: String,
    pub taux_global_tfb_pct: f64,
    pub taux_teom_pct: f64,
    pub taux_communal_tfb_pct: Option<f64>,
    pub live_dgfip: bool,
    pub source_label: String,
}

#[derive(Clone)]
pub struct CachedBootstrapCalc {
    pub envelopes: Vec<FinancingEnvelope>,
    pub station_opportunities: Vec<StationOpportunity>,
    pub ign_isochrones_cached_count: usize,
}

#[derive(Clone)]
pub struct AppState {
    pub storage: Arc<Storage>,
    pub http: Client,
    pub events_tx: broadcast::Sender<String>,
    pub port: u16,
    pub data_dir: PathBuf,
    pub local_token: String,
    pub installed_ext_version: Arc<StdRwLock<String>>,
    pub stations_cache: Arc<StdRwLock<Option<Vec<Station>>>>,
    pub bootstrap_cache: Arc<StdRwLock<Option<CachedBootstrapCalc>>>,
    pub crawl_jobs: Arc<tokio::sync::RwLock<HashMap<String, CrawlJob>>>,
    pub tax_cache: Arc<tokio::sync::RwLock<HashMap<String, (MunicipalTaxInfo, Instant)>>>,
    pub isochrone_sync_running: Arc<AtomicBool>,
    pub update_in_progress: Arc<AtomicBool>,
}

impl AppState {
    pub fn invalidate_calc_cache(&self) {
        if let Ok(mut guard) = self.bootstrap_cache.write() {
            *guard = None;
        }
    }

    /// Profil utilisé par tous les calculs : le profil enregistré, dont les hypothèses sont remplacées par les
    /// réponses recueillies dans la feuille de route (taux, assurance, frais, garantie…), et les champs ainsi
    /// verrouillés. Chaque enregistrement du profil ou de la feuille de route y écrit déjà ces réponses :
    /// l'application à la lecture garantit seulement qu'une sauvegarde importée reste cohérente.
    pub fn effective_profile(&self) -> Result<(BorrowerProfile, Vec<CollectedLock>)> {
        let mut profile = self.storage.get_profile()?;
        let locks = self.storage.get_roadmap()?.apply_to_profile(&mut profile);
        Ok((profile, locks))
    }

    pub fn invalidate_stations_cache(&self) {
        if let Ok(mut guard) = self.stations_cache.write() {
            *guard = None;
        }
        self.invalidate_calc_cache();
    }

    pub fn refresh_installed_ext_version(&self) {
        let ver =
            installed_extension_version(&self.data_dir).unwrap_or_else(embedded_extension_version);
        if let Ok(mut guard) = self.installed_ext_version.write() {
            *guard = ver;
        }
    }

    pub fn build_stations_with_cache(&self) -> Vec<Station> {
        if let Ok(guard) = self.stations_cache.read() {
            if let Some(ref cached) = *guard {
                return cached.clone();
            }
        }
        let mut stations = default_east_paris_stations();
        if let Ok(cached) = self.storage.list_cached_isochrones() {
            let map: HashMap<String, CachedStationIsochrone> = cached
                .into_iter()
                .map(|c| (c.station_id.clone(), c))
                .collect();
            for st in &mut stations {
                if let Some(c) = map.get(&st.id) {
                    if is_cached_isochrone_valid_for_station(
                        &st.id,
                        st.coord,
                        &c.source,
                        &c.isochrone_10m_geojson,
                    ) {
                        st.isochrone_10m_geojson = Some(c.isochrone_10m_geojson.clone());
                        st.isochrone_source = c.source.clone();
                    } else {
                        st.isochrone_10m_geojson = Some(
                            maxence_immo_geo::fallback_isochrone_polygon(st.coord, 680.0),
                        );
                        st.isochrone_source = "estimation_locale".to_string();
                    }
                } else {
                    st.isochrone_10m_geojson = Some(maxence_immo_geo::fallback_isochrone_polygon(
                        st.coord, 680.0,
                    ));
                }
            }
        }
        if let Ok(mut guard) = self.stations_cache.write() {
            *guard = Some(stations.clone());
        }
        stations
    }

    pub fn emit_event(&self, kind: &str, payload: serde_json::Value) {
        let msg = serde_json::json!({
            "kind": kind,
            "payload": payload,
            "ts": Utc::now().to_rfc3339()
        })
        .to_string();
        let _ = self.events_tx.send(msg);
    }

    pub fn recalculate_all_listings(&self) -> Result<()> {
        let (profile, _) = self.effective_profile()?;
        let baremes = self.storage.get_baremes()?;
        let weights = self.storage.get_weights()?;
        let stations = self.build_stations_with_cache();
        let stations_by_id: HashMap<&str, &Station> =
            stations.iter().map(|s| (s.id.as_str(), s)).collect();
        let mut listings = self.storage.list_listings()?;
        let speed_m_per_min = (profile.walking_speed_kmh.clamp(3.5, 6.0) * 1000.0) / 60.0;
        let now = Utc::now();

        for listing in &mut listings {
            if matches!(
                listing.geo.confidence,
                maxence_immo_domain::AddressConfidence::Exact
                    | maxence_immo_domain::AddressConfidence::AdemeResolved
            ) {
                if let Some(dist_m) = listing.geo.walk_distance_m {
                    let mins = ((dist_m as f64) / speed_m_per_min * 10.0).round() / 10.0;
                    listing.geo.walk_minutes = Some(mins);
                    listing.geo.walk_minutes_min = Some(mins);
                    listing.geo.walk_minutes_max = Some(mins);
                    listing.geo.within_10_min = Some(mins <= profile.max_walk_minutes as f64);
                }
            }
            if let Some(st_id) = listing.geo.nearest_station_id.as_deref() {
                if let Some(st) = stations_by_id.get(st_id) {
                    listing.dvf_local_median_m2 = Some(st.median_t2_price_per_m2);
                    listing.dvf_diff_pct = compute_dvf_diff_pct(
                        listing.price,
                        listing.surface_m2,
                        st.median_t2_price_per_m2,
                    );
                }
            }
            evaluate_listing_finance(listing, &profile, &baremes, &weights);
            listing.updated_at = now;
        }
        self.storage.upsert_listings_batch(&listings)?;
        self.invalidate_calc_cache();
        Ok(())
    }

    /// Au premier démarrage d'une nouvelle version, recalcule une fois toutes les annonces enregistrées (plan de
    /// financement, avertissements, score) : une règle ou un texte corrigés dans le moteur s'appliquent aussi aux
    /// annonces déjà notées, sans attendre que l'utilisateur modifie son profil. Renvoie `true` si le calcul a eu lieu.
    pub fn recalculate_listings_after_upgrade(&self) -> Result<bool> {
        let current = env!("CARGO_PKG_VERSION");
        if self.storage.get_listings_evaluated_version()?.as_deref() == Some(current) {
            return Ok(false);
        }
        self.recalculate_all_listings()?;
        self.storage.set_listings_evaluated_version(current)?;
        Ok(true)
    }
}

/// Origines de l'interface locale : uniquement le port exact de CE serveur (la fenêtre Tauri charge
/// `http://127.0.0.1:<port>`). Toute autre appli locale (`http://localhost:3000`, autre appli Tauri…) est étrangère.
fn is_local_ui_origin(origin: &str, port: u16) -> bool {
    origin == format!("http://127.0.0.1:{}", port) || origin == format!("http://localhost:{}", port)
}

fn is_allowed_cors_origin(origin: &str, port: u16) -> bool {
    is_local_ui_origin(origin, port) || origin.starts_with("chrome-extension://")
}

/// En-tête `Host` autorisé : seuls `127.0.0.1:<port>` et `localhost:<port>` sont acceptés.
/// Bloque le DNS rebinding (un site malveillant dont le domaine résout vers 127.0.0.1 envoie son propre nom d'hôte).
fn is_allowed_host(host: &str, port: u16) -> bool {
    let h = host.trim().to_ascii_lowercase();
    h == format!("127.0.0.1:{}", port)
        || h == format!("localhost:{}", port)
        || (port == 80 && (h == "127.0.0.1" || h == "localhost"))
}

fn check_host_header(
    headers: &HeaderMap,
    uri: &Uri,
    port: u16,
) -> Result<(), (StatusCode, String)> {
    let host = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
        .or_else(|| uri.authority().map(|a| a.as_str().to_string()));
    match host {
        Some(h) if is_allowed_host(&h, port) => Ok(()),
        _ => Err((
            StatusCode::FORBIDDEN,
            "Hôte non autorisé : le moteur local n'accepte que 127.0.0.1 / localhost.".to_string(),
        )),
    }
}

fn provided_token(headers: &HeaderMap) -> Option<&str> {
    headers
        .get("x-local-token")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
}

/// Fetch Metadata : un navigateur indique toujours si la requête vient d'un autre site
/// (`Sec-Fetch-Site: cross-site | same-site`), même pour un `<img>`, un `<iframe>` ou un `fetch` en mode no-cors
/// qui n'envoient pas d'en-tête `Origin`. Ces requêtes ne sont acceptées qu'avec le jeton local (extension).
fn check_fetch_metadata(headers: &HeaderMap, expected: &str) -> Result<(), (StatusCode, String)> {
    let site = headers
        .get("sec-fetch-site")
        .and_then(|v| v.to_str().ok())
        .map(|v| v.trim().to_ascii_lowercase());
    match site.as_deref() {
        Some("cross-site") | Some("same-site") if provided_token(headers) != Some(expected) => {
            Err((
                StatusCode::FORBIDDEN,
                "Requête provenant d'un autre site refusée.".to_string(),
            ))
        }
        _ => Ok(()),
    }
}

async fn require_local_or_token(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Result<Response, (StatusCode, String)> {
    // 1. Toujours : nom d'hôte local exact (anti DNS rebinding), y compris pour /api/health et l'UI.
    check_host_header(req.headers(), req.uri(), state.port)?;
    let path = req.uri().path();
    // /api/health reste accessible à l'extension non appairée pour afficher l'état de connexion
    // (version + validité éventuelle du jeton, aucune donnée personnelle).
    if path != "/api/health" && req.method() != Method::OPTIONS {
        // 2. Requêtes intersites (img/iframe/no-cors sans Origin) : jeton obligatoire.
        check_fetch_metadata(req.headers(), &state.local_token)?;
        // 3. Origine : UI locale (port exact) sans jeton, extension Chrome avec jeton, tout le reste refusé.
        check_extension_token(req.headers(), &state.local_token, state.port)?;
    }
    Ok(next.run(req).await)
}

/// Taille maximale d'une sauvegarde restaurée. Les autres routes gardent la limite par défaut d'axum (2 Mo) ;
/// une sauvegarde réelle la dépasse (6 à 12 Ko par annonce, isochrones IGN détaillées des 63 gares).
const BACKUP_IMPORT_MAX_BYTES: usize = 64 * 1024 * 1024;

pub fn build_router(state: AppState) -> Router {
    let port = state.port;
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(move |origin, _| {
            origin
                .to_str()
                .map(|o| is_allowed_cors_origin(o, port))
                .unwrap_or(false)
        }))
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([
            header::CONTENT_TYPE,
            header::AUTHORIZATION,
            header::HeaderName::from_static("x-local-token"),
            header::HeaderName::from_static("x-maxence-client"),
            header::HeaderName::from_static("x-maxence-extension-version"),
        ]);

    Router::new()
        .route("/crawl-launch", get(serve_crawl_launch_page))
        .route("/api/health", get(api_health))
        .route("/api/bootstrap", get(api_bootstrap))
        .route("/api/profile", put(api_update_profile))
        .route("/api/baremes", get(api_get_baremes).put(api_update_baremes))
        .route("/api/baremes/sync", post(api_sync_baremes))
        .route("/api/taxe-fonciere", get(api_get_taxe_fonciere))
        .route("/api/weights", put(api_update_weights))
        .route("/api/stations/sync-isochrones", post(api_sync_isochrones))
        .route("/api/listings/ingest", post(api_ingest_listing))
        .route(
            "/api/listings/reclassify-all",
            post(api_reclassify_all_listings),
        )
        .route(
            "/api/listings/:id",
            patch(api_patch_listing).delete(api_delete_listing),
        )
        .route(
            "/api/listings/:id/resolve-address",
            post(api_resolve_listing_address),
        )
        .route("/api/listings/:id/lbp-dossier", get(api_property_dossier))
        .route("/api/dossier/feasibility", get(api_feasibility_dossier))
        .route("/api/checklist/:id", patch(api_patch_checklist))
        .route("/api/roadmap", get(api_get_roadmap).put(api_put_roadmap))
        .route(
            "/api/bank-comparison",
            get(api_get_bank_comparison).put(api_put_bank_comparison),
        )
        .route("/api/vefa", get(api_get_vefa).put(api_put_vefa))
        .route("/api/backup/export", get(api_export_backup))
        .route(
            "/api/backup/import",
            post(api_import_backup).layer(DefaultBodyLimit::max(BACKUP_IMPORT_MAX_BYTES)),
        )
        .route("/api/open-external", post(api_open_external))
        .route("/api/update/check", get(api_check_update))
        .route("/api/update/install", post(api_install_update))
        .route("/api/extension/status", get(api_extension_status))
        .route("/api/extension/sync", post(api_extension_sync))
        .route(
            "/api/extension/open-folder",
            post(api_extension_open_folder),
        )
        .route(
            "/api/extension/download.zip",
            get(api_extension_download_zip),
        )
        .route("/api/crawl/start", post(api_crawl_start))
        .route("/api/crawl/active", get(api_crawl_active))
        .route("/api/crawl/:id", get(api_crawl_get))
        .route("/api/crawl/:id/status", post(api_crawl_update_status))
        .route("/api/crawl/:id/control", post(api_crawl_control))
        .route("/api/events", get(api_sse_events))
        .fallback(serve_ui_asset)
        .layer(middleware::from_fn_with_state(
            state.clone(),
            require_local_or_token,
        ))
        .layer(cors)
        .with_state(state)
}

/// Démarre le serveur local `127.0.0.1:<port>` (utilisé en standalone et embarqué dans Tauri v2).
pub async fn start_server(
    db_path: PathBuf,
    port: u16,
) -> Result<(SocketAddr, tokio::task::JoinHandle<()>)> {
    let data_dir = match db_path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p.to_path_buf(),
        _ => std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")),
    };
    ensure_extension_synced_on_startup(&data_dir);
    let storage = Arc::new(Storage::open(db_path)?);
    let local_token = storage.get_local_token()?;
    let installed_ext =
        installed_extension_version(&data_dir).unwrap_or_else(embedded_extension_version);
    let (events_tx, _) = broadcast::channel::<String>(256);

    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let listener = tokio::net::TcpListener::bind(addr).await?;
    let bound = listener.local_addr()?;

    let state = AppState {
        storage,
        http: build_http_client(),
        events_tx,
        port: bound.port(),
        data_dir,
        local_token,
        installed_ext_version: Arc::new(StdRwLock::new(installed_ext)),
        stations_cache: Arc::new(StdRwLock::new(None)),
        bootstrap_cache: Arc::new(StdRwLock::new(None)),
        crawl_jobs: Arc::new(tokio::sync::RwLock::new(HashMap::new())),
        tax_cache: Arc::new(tokio::sync::RwLock::new(HashMap::new())),
        isochrone_sync_running: Arc::new(AtomicBool::new(false)),
        update_in_progress: Arc::new(AtomicBool::new(false)),
    };

    match state.recalculate_listings_after_upgrade() {
        Ok(true) => info!(
            "Annonces enregistrées recalculées pour la version {}",
            env!("CARGO_PKG_VERSION")
        ),
        Ok(false) => {}
        Err(e) => warn!("Recalcul des annonces après mise à jour impossible : {e}"),
    }

    let auto_sync_state = state.clone();
    let router = build_router(state);
    info!("Maxence-Immo local engine listening on http://{}", bound);

    // Synchronisation automatique et non-bloquante des barèmes officiels (BdF, ANIL, Action Logement) tous les 7 jours
    if std::env::var("MAXENCE_IMMO_SKIP_AUTO_SYNC").is_err() {
        let needs_sync = auto_sync_state
            .storage
            .get_baremes_last_sync()
            .ok()
            .flatten()
            .and_then(|ts| chrono::DateTime::parse_from_rfc3339(&ts).ok())
            .map(|dt| {
                Utc::now().signed_duration_since(dt.with_timezone(&Utc))
                    >= chrono::Duration::days(7)
            })
            .unwrap_or(true);
        if needs_sync {
            tokio::spawn(async move {
                // Délai court pour laisser le démarrage UI prioritaire à 100 %
                tokio::time::sleep(Duration::from_secs(3)).await;
                match sync_baremes_internal(&auto_sync_state).await {
                    Ok(rep) => info!(
                        "Auto-synchro barèmes officiels terminée ({} sources, BdF live={})",
                        rep.sources.len(),
                        rep.live_bdf_ok
                    ),
                    Err((_, e)) => warn!("Auto-synchro barèmes officiels ignorée : {}", e),
                }
            });
        }
    }

    let handle = tokio::spawn(async move {
        if let Err(err) = axum::serve(listener, router).await {
            warn!("Serveur HTTP arrêté : {}", err);
        }
    });

    Ok((bound, handle))
}

/// Politique de sécurité du contenu de l'interface : seuls les fichiers de l'application s'exécutent (aucun
/// script en ligne ou injecté), les données ne partent que vers le moteur local (et l'IPC Tauri), les fonds
/// de carte viennent de l'IGN et d'OpenStreetMap, et aucune page étrangère ne peut afficher l'interface.
const UI_CONTENT_SECURITY_POLICY: &str = concat!(
    "default-src 'self'; ",
    "script-src 'self'; ",
    "style-src 'self' 'unsafe-inline'; ",
    "img-src 'self' data: blob: https://data.geopf.fr https://tile.openstreetmap.org; ",
    "font-src 'self'; ",
    "connect-src 'self' ipc: http://ipc.localhost; ",
    "object-src 'none'; ",
    "base-uri 'none'; ",
    "form-action 'self'; ",
    "frame-ancestors 'none'"
);

async fn serve_ui_asset(uri: Uri) -> Response {
    let raw = uri.path().trim_start_matches('/');
    let path = if raw.is_empty() { "index.html" } else { raw };
    let security_headers = |mime: &str| {
        [
            (header::CONTENT_TYPE, mime.to_string()),
            (
                header::CONTENT_SECURITY_POLICY,
                UI_CONTENT_SECURITY_POLICY.to_string(),
            ),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
        ]
    };

    if let Some(file) = UiAssets::get(path) {
        let mime = mime_guess::from_path(path).first_or_octet_stream();
        return (security_headers(mime.as_ref()), file.data.into_owned()).into_response();
    }

    if let Some(index) = UiAssets::get("index.html") {
        return (
            security_headers("text/html; charset=utf-8"),
            index.data.into_owned(),
        )
            .into_response();
    }

    (StatusCode::NOT_FOUND, "UI asset not found").into_response()
}

fn check_extension_token(
    headers: &HeaderMap,
    expected: &str,
    port: u16,
) -> Result<(), (StatusCode, String)> {
    // 1. Si le client fournit X-Local-Token (même sans en-tête Origin), on valide TOUJOURS sa valeur exacte.
    let provided_opt = provided_token(headers);
    if let Some(provided) = provided_opt {
        if provided != expected {
            return Err((
                StatusCode::UNAUTHORIZED,
                "Jeton local X-Local-Token invalide ou manquant.".to_string(),
            ));
        }
    }

    // 2. Si le client s'identifie comme l'extension Chrome (X-Maxence-Client: chrome-extension),
    // le jeton X-Local-Token est obligatoire même si Chrome MV3 omet l'en-tête Origin sur un fetch host_permissions.
    let is_declared_extension = headers
        .get("x-maxence-client")
        .and_then(|v| v.to_str().ok())
        .map(|v| v.trim().eq_ignore_ascii_case("chrome-extension"))
        .unwrap_or(false);
    if is_declared_extension && provided_opt != Some(expected) {
        return Err((
            StatusCode::UNAUTHORIZED,
            "Jeton local X-Local-Token manquant ou invalide (extension Chrome).".to_string(),
        ));
    }

    // 3. Vérification de l'en-tête Origin :
    // - UI locale sur le port exact de ce serveur -> autorisé
    // - chrome-extension:// -> jeton obligatoire
    // - Toute autre origine (y compris une autre appli sur localhost:<autre port>) -> 403
    if let Some(origin) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
        if !is_local_ui_origin(origin, port) {
            if !origin.starts_with("chrome-extension://") {
                return Err((
                    StatusCode::FORBIDDEN,
                    "Origine externe non autorisée.".to_string(),
                ));
            }
            if provided_opt != Some(expected) {
                return Err((
                    StatusCode::UNAUTHORIZED,
                    "Jeton local X-Local-Token invalide ou manquant.".to_string(),
                ));
            }
        }
    }
    Ok(())
}

#[derive(Serialize)]
struct HealthResponse {
    ok: bool,
    app: &'static str,
    version: &'static str,
    extension_version: String,
    port: u16,
    listings_count: usize,
    token_checked: bool,
    token_valid: bool,
}

async fn api_health(State(state): State<AppState>, headers: HeaderMap) -> Json<HealthResponse> {
    let count = state.storage.count_listings().unwrap_or(0);
    let ext_ver = state
        .installed_ext_version
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| embedded_extension_version());
    let provided = headers
        .get("x-local-token")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let token_checked = provided.is_some();
    let token_valid = provided.is_some_and(|p| p == state.local_token);
    Json(HealthResponse {
        ok: true,
        app: "Maxence-Immo",
        version: env!("CARGO_PKG_VERSION"),
        extension_version: ext_ver,
        port: state.port,
        listings_count: count,
        token_checked,
        token_valid,
    })
}

#[derive(Serialize)]
struct BootstrapResponse {
    app_name: String,
    version: String,
    build_sha: String,
    port: u16,
    local_token: String,
    /// Profil effectif : hypothèses remplacées par les réponses recueillies dans la feuille de route.
    profile: BorrowerProfile,
    /// Champs du profil fixés par une réponse recueillie : en lecture seule dans l'onglet Crédit.
    profile_locks: Vec<CollectedLock>,
    baremes: Baremes2026,
    /// Plafonds de ressources des aides pour le foyer du profil (onglet Crédit, feuille de route).
    resource_caps: ResourceCaps,
    weights: ScoringWeights,
    envelopes: Vec<FinancingEnvelope>,
    station_opportunities: Vec<StationOpportunity>,
    listings: Vec<Listing>,
    checklist: Vec<ChecklistItem>,
    roadmap: RoadmapProgress,
    ign_isochrones_cached_count: usize,
}

async fn api_bootstrap(
    State(state): State<AppState>,
) -> Result<Json<BootstrapResponse>, (StatusCode, String)> {
    let (profile, profile_locks) = state.effective_profile().map_err(internal_err)?;
    let baremes = state.storage.get_baremes().map_err(internal_err)?;
    let weights = state.storage.get_weights().map_err(internal_err)?;
    let local_token = state.local_token.clone();

    let calc = {
        let cached = state.bootstrap_cache.read().ok().and_then(|g| g.clone());
        if let Some(hit) = cached {
            hit
        } else {
            let envelopes = compute_all_envelopes(&profile, &baremes);
            let stations = state.build_stations_with_cache();
            let ign_cached = stations
                .iter()
                .filter(|s| s.isochrone_source.starts_with("ign_"))
                .count();
            let station_opportunities = rank_stations_for_profile(&stations, &envelopes, &profile);
            let computed = CachedBootstrapCalc {
                envelopes,
                station_opportunities,
                ign_isochrones_cached_count: ign_cached,
            };
            if let Ok(mut guard) = state.bootstrap_cache.write() {
                *guard = Some(computed.clone());
            }
            computed
        }
    };

    let mut listings = state.storage.list_listings().map_err(internal_err)?;
    listings.sort_by_key(|a| std::cmp::Reverse(a.score.total));
    let checklist = state.storage.list_checklist().map_err(internal_err)?;

    Ok(Json(BootstrapResponse {
        app_name: "Maxence-Immo".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        build_sha: env!("MAXENCE_BUILD_SHA").to_string(),
        port: state.port,
        local_token,
        resource_caps: resource_caps(&profile, &baremes),
        profile,
        profile_locks,
        baremes,
        weights,
        envelopes: calc.envelopes,
        station_opportunities: calc.station_opportunities,
        listings,
        checklist,
        roadmap: state.storage.get_roadmap().map_err(internal_err)?,
        ign_isochrones_cached_count: calc.ign_isochrones_cached_count,
    }))
}

async fn api_update_profile(
    State(state): State<AppState>,
    Json(mut profile): Json<BorrowerProfile>,
) -> Result<Json<BootstrapResponse>, (StatusCode, String)> {
    profile.normalize_contact();
    // Un champ fixé par une réponse recueillie ne se modifie que dans la feuille de route
    state
        .storage
        .get_roadmap()
        .map_err(internal_err)?
        .apply_to_profile(&mut profile);
    profile
        .validate()
        .map_err(|e| (StatusCode::BAD_REQUEST, format!("Profil refusé : {}", e)))?;
    profile.updated_at = Utc::now();
    state.storage.save_profile(&profile).map_err(internal_err)?;
    state.invalidate_calc_cache();
    state.recalculate_all_listings().map_err(internal_err)?;
    state.emit_event("profile_updated", serde_json::json!({}));
    api_bootstrap(State(state)).await
}

async fn api_get_baremes(
    State(state): State<AppState>,
) -> Result<Json<Baremes2026>, (StatusCode, String)> {
    Ok(Json(state.storage.get_baremes().map_err(internal_err)?))
}

async fn api_update_baremes(
    State(state): State<AppState>,
    Json(baremes): Json<Baremes2026>,
) -> Result<Json<BootstrapResponse>, (StatusCode, String)> {
    baremes
        .validate()
        .map_err(|e| (StatusCode::BAD_REQUEST, format!("Barèmes refusés : {}", e)))?;
    state.storage.save_baremes(&baremes).map_err(internal_err)?;
    state.invalidate_calc_cache();
    state.recalculate_all_listings().map_err(internal_err)?;
    state.emit_event("baremes_updated", serde_json::json!({}));
    api_bootstrap(State(state)).await
}

async fn api_update_weights(
    State(state): State<AppState>,
    Json(weights): Json<ScoringWeights>,
) -> Result<Json<BootstrapResponse>, (StatusCode, String)> {
    state.storage.save_weights(&weights).map_err(internal_err)?;
    state.invalidate_calc_cache();
    state.recalculate_all_listings().map_err(internal_err)?;
    state.emit_event("weights_updated", serde_json::json!({}));
    api_bootstrap(State(state)).await
}

#[derive(Serialize)]
struct SyncIsochronesResponse {
    started: bool,
    total_stations: usize,
}

async fn api_sync_isochrones(
    State(state): State<AppState>,
) -> Result<Json<SyncIsochronesResponse>, (StatusCode, String)> {
    let (profile, _) = state.effective_profile().map_err(internal_err)?;
    let stations = default_east_paris_stations();
    let total = stations.len();
    if state
        .isochrone_sync_running
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Ok(Json(SyncIsochronesResponse {
            started: false,
            total_stations: total,
        }));
    }

    let walk_minutes = profile.max_walk_minutes.clamp(5, 15);
    let state_bg = state;

    tokio::spawn(async move {
        struct ResetFlag(Arc<AtomicBool>);
        impl Drop for ResetFlag {
            fn drop(&mut self) {
                self.0.store(false, Ordering::SeqCst);
            }
        }
        let _guard = ResetFlag(state_bg.isochrone_sync_running.clone());

        let existing_cache = state_bg
            .storage
            .list_cached_isochrones()
            .unwrap_or_default();
        let mut ign_ok = 0usize;
        for (idx, st) in stations.iter().enumerate() {
            if let Ok((geom, source)) =
                fetch_ign_pedestrian_isochrone(&state_bg.http, st.coord, walk_minutes).await
            {
                let is_ign = source.starts_with("ign_");
                if is_ign {
                    ign_ok += 1;
                }
                let already_has_valid_ign = existing_cache
                    .iter()
                    .any(|c| c.station_id == st.id && c.source.starts_with("ign_"));
                if is_ign || !already_has_valid_ign {
                    let _ = state_bg
                        .storage
                        .upsert_cached_isochrone(&CachedStationIsochrone {
                            station_id: st.id.clone(),
                            isochrone_10m_geojson: geom,
                            source,
                            updated_at: Utc::now(),
                        });
                    state_bg.invalidate_stations_cache();
                }
            }
            state_bg.emit_event(
                "isochrone_progress",
                serde_json::json!({
                    "current": idx + 1,
                    "total": total,
                    "station": st.name,
                    "ign_ok": ign_ok
                }),
            );
            // Respect strict de la limite IGN 5 req/s (260ms entre chaque appel)
            tokio::time::sleep(Duration::from_millis(260)).await;
        }
        state_bg.invalidate_stations_cache();
        state_bg.emit_event(
            "isochrone_done",
            serde_json::json!({ "total": total, "ign_ok": ign_ok }),
        );
    });

    Ok(Json(SyncIsochronesResponse {
        started: true,
        total_stations: total,
    }))
}

struct MunicipalTaxFallback {
    insee: &'static str,
    commune: &'static str,
    tfb_pct: f64,
    teom_pct: f64,
}

/// Correspondance code postal -> code INSEE + taux DGFiP de référence (2025)
/// pour les communes Est / Sud-Est Paris + Paris intra-muros.
fn postal_code_to_insee_and_fallback(postal_code: &str) -> Option<MunicipalTaxFallback> {
    let cp = postal_code.trim();
    if cp.len() == 5 && cp.starts_with("750") {
        if let Ok(arr) = cp[3..].parse::<u8>() {
            if (1..=20).contains(&arr) {
                return Some(MunicipalTaxFallback {
                    insee: "75056",
                    commune: "Paris",
                    tfb_pct: 20.50,
                    teom_pct: 6.21,
                });
            }
        }
    }
    match cp {
        "93100" => Some(MunicipalTaxFallback {
            insee: "93048",
            commune: "Montreuil",
            tfb_pct: 43.50,
            teom_pct: 7.20,
        }),
        "93110" => Some(MunicipalTaxFallback {
            insee: "93064",
            commune: "Rosny-sous-Bois",
            tfb_pct: 37.70,
            teom_pct: 7.20,
        }),
        "93130" => Some(MunicipalTaxFallback {
            insee: "93053",
            commune: "Noisy-le-Sec",
            tfb_pct: 47.90,
            teom_pct: 7.20,
        }),
        "93160" => Some(MunicipalTaxFallback {
            insee: "93051",
            commune: "Noisy-le-Grand",
            tfb_pct: 33.30,
            teom_pct: 7.20,
        }),
        "93170" => Some(MunicipalTaxFallback {
            insee: "93006",
            commune: "Bagnolet",
            tfb_pct: 48.20,
            teom_pct: 7.20,
        }),
        "93230" => Some(MunicipalTaxFallback {
            insee: "93063",
            commune: "Romainville",
            tfb_pct: 44.90,
            teom_pct: 7.20,
        }),
        "93260" => Some(MunicipalTaxFallback {
            insee: "93045",
            commune: "Les Lilas",
            tfb_pct: 39.80,
            teom_pct: 7.20,
        }),
        "93330" => Some(MunicipalTaxFallback {
            insee: "93050",
            commune: "Neuilly-sur-Marne",
            tfb_pct: 37.40,
            teom_pct: 7.20,
        }),
        "93360" => Some(MunicipalTaxFallback {
            insee: "93049",
            commune: "Neuilly-Plaisance",
            tfb_pct: 34.10,
            teom_pct: 7.20,
        }),
        "93460" => Some(MunicipalTaxFallback {
            insee: "93033",
            commune: "Gournay-sur-Marne",
            tfb_pct: 35.60,
            teom_pct: 7.20,
        }),
        "94000" => Some(MunicipalTaxFallback {
            insee: "94028",
            commune: "Créteil",
            tfb_pct: 44.61,
            teom_pct: 7.50,
        }),
        "94100" | "94210" => Some(MunicipalTaxFallback {
            insee: "94068",
            commune: "Saint-Maur-des-Fossés",
            tfb_pct: 32.45,
            teom_pct: 7.10,
        }),
        "94120" => Some(MunicipalTaxFallback {
            insee: "94033",
            commune: "Fontenay-sous-Bois",
            tfb_pct: 39.98,
            teom_pct: 7.20,
        }),
        "94130" => Some(MunicipalTaxFallback {
            insee: "94052",
            commune: "Nogent-sur-Marne",
            tfb_pct: 33.50,
            teom_pct: 7.10,
        }),
        "94140" => Some(MunicipalTaxFallback {
            insee: "94002",
            commune: "Alfortville",
            tfb_pct: 37.10,
            teom_pct: 7.50,
        }),
        "94160" => Some(MunicipalTaxFallback {
            insee: "94067",
            commune: "Saint-Mandé",
            tfb_pct: 27.90,
            teom_pct: 7.00,
        }),
        "94170" => Some(MunicipalTaxFallback {
            insee: "94058",
            commune: "Le Perreux-sur-Marne",
            tfb_pct: 34.20,
            teom_pct: 7.10,
        }),
        "94220" => Some(MunicipalTaxFallback {
            insee: "94018",
            commune: "Charenton-le-Pont",
            tfb_pct: 28.50,
            teom_pct: 7.00,
        }),
        "94300" => Some(MunicipalTaxFallback {
            insee: "94080",
            commune: "Vincennes",
            tfb_pct: 30.20,
            teom_pct: 7.00,
        }),
        "94340" => Some(MunicipalTaxFallback {
            insee: "94042",
            commune: "Joinville-le-Pont",
            tfb_pct: 35.10,
            teom_pct: 7.10,
        }),
        "94350" => Some(MunicipalTaxFallback {
            insee: "94079",
            commune: "Villiers-sur-Marne",
            tfb_pct: 38.60,
            teom_pct: 7.20,
        }),
        "94360" => Some(MunicipalTaxFallback {
            insee: "94015",
            commune: "Bry-sur-Marne",
            tfb_pct: 35.40,
            teom_pct: 7.10,
        }),
        "94370" => Some(MunicipalTaxFallback {
            insee: "94071",
            commune: "Sucy-en-Brie",
            tfb_pct: 36.90,
            teom_pct: 7.40,
        }),
        "94380" => Some(MunicipalTaxFallback {
            insee: "94011",
            commune: "Bonneuil-sur-Marne",
            tfb_pct: 39.80,
            teom_pct: 7.50,
        }),
        "94400" => Some(MunicipalTaxFallback {
            insee: "94081",
            commune: "Vitry-sur-Seine",
            tfb_pct: 35.80,
            teom_pct: 7.50,
        }),
        "94410" => Some(MunicipalTaxFallback {
            insee: "94069",
            commune: "Saint-Maurice",
            tfb_pct: 31.80,
            teom_pct: 7.00,
        }),
        "94420" => Some(MunicipalTaxFallback {
            insee: "94059",
            commune: "Le Plessis-Trévise",
            tfb_pct: 37.50,
            teom_pct: 7.30,
        }),
        "94430" => Some(MunicipalTaxFallback {
            insee: "94019",
            commune: "Chennevières-sur-Marne",
            tfb_pct: 38.10,
            teom_pct: 7.30,
        }),
        "94470" => Some(MunicipalTaxFallback {
            insee: "94004",
            commune: "Boissy-Saint-Léger",
            tfb_pct: 39.40,
            teom_pct: 7.40,
        }),
        "94490" => Some(MunicipalTaxFallback {
            insee: "94055",
            commune: "Ormesson-sur-Marne",
            tfb_pct: 36.20,
            teom_pct: 7.30,
        }),
        "94500" => Some(MunicipalTaxFallback {
            insee: "94017",
            commune: "Champigny-sur-Marne",
            tfb_pct: 35.91,
            teom_pct: 7.20,
        }),
        "94700" => Some(MunicipalTaxFallback {
            insee: "94046",
            commune: "Maisons-Alfort",
            tfb_pct: 28.60,
            teom_pct: 7.10,
        }),
        "77184" => Some(MunicipalTaxFallback {
            insee: "77169",
            commune: "Émerainville",
            tfb_pct: 40.20,
            teom_pct: 7.80,
        }),
        "77185" => Some(MunicipalTaxFallback {
            insee: "77258",
            commune: "Lognes",
            tfb_pct: 41.50,
            teom_pct: 7.80,
        }),
        "77186" => Some(MunicipalTaxFallback {
            insee: "77337",
            commune: "Noisiel",
            tfb_pct: 43.80,
            teom_pct: 7.80,
        }),
        "77200" => Some(MunicipalTaxFallback {
            insee: "77468",
            commune: "Torcy",
            tfb_pct: 42.90,
            teom_pct: 7.80,
        }),
        "77420" => Some(MunicipalTaxFallback {
            insee: "77083",
            commune: "Champs-sur-Marne",
            tfb_pct: 41.10,
            teom_pct: 7.80,
        }),
        "77500" => Some(MunicipalTaxFallback {
            insee: "77108",
            commune: "Chelles",
            tfb_pct: 39.40,
            teom_pct: 7.60,
        }),
        "77600" => Some(MunicipalTaxFallback {
            insee: "77058",
            commune: "Bussy-Saint-Georges",
            tfb_pct: 34.90,
            teom_pct: 7.40,
        }),
        "77700" => Some(MunicipalTaxFallback {
            insee: "77449",
            commune: "Serris",
            tfb_pct: 33.20,
            teom_pct: 7.20,
        }),
        _ => None,
    }
}

fn json_ci_get<'a>(
    obj: &'a serde_json::Map<String, serde_json::Value>,
    candidates: &[&str],
) -> Option<&'a serde_json::Value> {
    for target in candidates {
        for (k, v) in obj {
            if k.eq_ignore_ascii_case(target) {
                return Some(v);
            }
        }
    }
    None
}

fn json_ci_str(
    obj: &serde_json::Map<String, serde_json::Value>,
    candidates: &[&str],
) -> Option<String> {
    let v = json_ci_get(obj, candidates)?;
    match v {
        serde_json::Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("null") {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        serde_json::Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn json_ci_f64(
    obj: &serde_json::Map<String, serde_json::Value>,
    candidates: &[&str],
) -> Option<f64> {
    let v = json_ci_get(obj, candidates)?;
    match v {
        serde_json::Value::Number(n) => n.as_f64(),
        serde_json::Value::String(s) => {
            let clean = s.trim().replace(',', ".").replace(['%', ' '], "");
            clean.parse::<f64>().ok()
        }
        _ => None,
    }
}

/// Extrait les taux officiels DGFiP (TFB global, TEOM, part communale) depuis une réponse
/// JSON de l'API OpenDataSoft Explore v2.1 (`fiscalite-locale-des-particuliers`).
pub fn extract_dgfip_tax_from_json(val: &serde_json::Value) -> Option<MunicipalTaxInfo> {
    let first = val
        .get("results")
        .and_then(|r| r.as_array())
        .and_then(|arr| arr.first())
        .or_else(|| {
            val.get("records")
                .and_then(|r| r.as_array())
                .and_then(|arr| arr.first())
        })?;

    let obj = first
        .get("fields")
        .and_then(|f| f.as_object())
        .or_else(|| first.as_object())?;

    let taux_communal = json_ci_f64(obj, &["e12vote", "taux_communal_tfb", "taux_commune_tfb"])
        .filter(|v| *v > 0.0 && *v < 120.0);
    let taux_global = json_ci_f64(obj, &["taux_global_tfb", "tfb_taux_global", "taux_tfb"])
        .filter(|v| *v > 0.0 && *v < 120.0)
        .or(taux_communal)?;

    let taux_teom = json_ci_f64(obj, &["taux_plein_teom", "teom_taux", "taux_teom"])
        .filter(|v| *v > 0.0 && *v < 40.0)
        .unwrap_or(7.20);

    let year =
        json_ci_str(obj, &["exercice", "annee", "year"]).unwrap_or_else(|| "2025".to_string());
    let insee_code =
        json_ci_str(obj, &["insee_com", "insee com", "insee", "code_insee"]).unwrap_or_default();
    let commune = json_ci_str(obj, &["libcom", "commune", "nom_commune"]).unwrap_or_default();

    Some(MunicipalTaxInfo {
        insee_code,
        commune,
        postal_code: String::new(),
        year: year.clone(),
        taux_global_tfb_pct: (taux_global * 100.0).round() / 100.0,
        taux_teom_pct: (taux_teom * 100.0).round() / 100.0,
        taux_communal_tfb_pct: taux_communal.map(|v| (v * 100.0).round() / 100.0),
        live_dgfip: true,
        source_label: format!("DGFiP officiel (REI {})", year),
    })
}

/// Formule officielle DGFiP d'estimation de la Taxe Foncière annuelle et mensuelle
/// pour un appartement standard (cat. 5-6) :
/// Base = (VLC/m² × surface) / 2 ; TF = Base × TFB × 1,03 + Base × TEOM × 1,08.
pub fn estimate_annual_property_tax(
    info: &MunicipalTaxInfo,
    postal_code: &str,
    surface_m2: f64,
) -> (u32, u32) {
    let dept = postal_code.trim().get(0..2).unwrap_or("");
    let vlc_m2 = match dept {
        "75" => 128.0,
        "94" => 104.0,
        "93" => 98.0,
        "77" => 92.0,
        _ => 96.0,
    };
    let clamped_m2 = if surface_m2.is_finite() && surface_m2 > 0.0 {
        surface_m2.clamp(15.0, 200.0)
    } else {
        40.0
    };
    let base = (vlc_m2 * clamped_m2) / 2.0;
    let tfb_part = base * (info.taux_global_tfb_pct / 100.0) * 1.03;
    let teom_part = base * (info.taux_teom_pct / 100.0) * 1.08;
    let annual = (tfb_part + teom_part).round().max(150.0) as u32;
    let monthly = ((annual as f64) / 12.0).round() as u32;
    (annual, monthly)
}

async fn resolve_insee_via_geo_api(
    http: &Client,
    postal_code: &str,
    commune_hint: &str,
) -> Option<(String, String)> {
    if !is_valid_french_postal(postal_code) {
        return None;
    }
    let url = format!(
        "https://geo.api.gouv.fr/communes?codePostal={}&fields=code,nom",
        postal_code.trim()
    );
    let resp = http
        .get(&url)
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let arr: Vec<serde_json::Value> = resp.json().await.ok()?;
    if arr.is_empty() {
        return None;
    }
    let hint_low = commune_hint.trim().to_lowercase();
    let best = if !hint_low.is_empty() {
        arr.iter()
            .find(|c| {
                c.get("nom")
                    .and_then(|n| n.as_str())
                    .map(|n| {
                        let nl = n.to_lowercase();
                        nl == hint_low || nl.contains(&hint_low) || hint_low.contains(&nl)
                    })
                    .unwrap_or(false)
            })
            .unwrap_or(&arr[0])
    } else {
        &arr[0]
    };
    let code = best.get("code")?.as_str()?.trim().to_string();
    let nom = best.get("nom")?.as_str()?.trim().to_string();
    Some((code, nom))
}

const TAX_CACHE_LIVE_TTL: Duration = Duration::from_secs(24 * 3600);
const TAX_CACHE_OFFLINE_TTL: Duration = Duration::from_secs(300);
const TAX_CACHE_MAX_ENTRIES: usize = 512;

fn tax_entry_is_fresh(entry: &(MunicipalTaxInfo, Instant)) -> bool {
    let ttl = if entry.0.live_dgfip {
        TAX_CACHE_LIVE_TTL
    } else {
        TAX_CACHE_OFFLINE_TTL
    };
    entry.1.elapsed() < ttl
}

async fn resolve_municipal_taxe_fonciere(
    state: &AppState,
    postal_code: &str,
    commune: &str,
) -> MunicipalTaxInfo {
    let cp = postal_code.trim();
    let commune_key = commune.trim().to_lowercase();
    let composite_key = format!("{}::{}", cp, commune_key);
    if !cp.is_empty() {
        let cache = state.tax_cache.read().await;
        if let Some(hit) = cache.get(&composite_key).filter(|e| tax_entry_is_fresh(e)) {
            return hit.0.clone();
        }
    }

    let built_in = postal_code_to_insee_and_fallback(cp);
    let (insee_code, resolved_commune, fallback_tfb, fallback_teom) = if let Some(fb) = built_in {
        (
            fb.insee.to_string(),
            if !commune.trim().is_empty() && !is_junk_commune_name(commune) {
                commune.trim().to_string()
            } else {
                fb.commune.to_string()
            },
            fb.tfb_pct,
            fb.teom_pct,
        )
    } else {
        let dept = cp.get(0..2).unwrap_or("");
        let (dept_tfb, dept_teom) = match dept {
            "75" => (20.50, 6.21),
            "93" => (42.00, 7.20),
            "94" => (36.70, 7.20),
            "77" => (38.50, 7.50),
            _ => (38.00, 7.20),
        };
        if let Some((insee, nom)) = resolve_insee_via_geo_api(&state.http, cp, commune).await {
            (insee, nom, dept_tfb, dept_teom)
        } else {
            let fallback_name = if !commune.trim().is_empty() {
                commune.trim().to_string()
            } else {
                "Commune".to_string()
            };
            (String::new(), fallback_name, dept_tfb, dept_teom)
        }
    };

    if !insee_code.is_empty() {
        let cache = state.tax_cache.read().await;
        if let Some(hit) = cache.get(&insee_code).filter(|e| tax_entry_is_fresh(e)) {
            let mut copy = hit.0.clone();
            if !cp.is_empty() {
                copy.postal_code = cp.to_string();
            }
            return copy;
        }
    }

    // Requête officielle sans clé API vers DGFiP (data.economie.gouv.fr)
    let mut info_opt: Option<MunicipalTaxInfo> = None;
    if !insee_code.is_empty() {
        let url = format!(
            "https://data.economie.gouv.fr/api/explore/v2.1/catalog/datasets/fiscalite-locale-des-particuliers/records?where=insee_com%3D%22{}%22&order_by=exercice%20desc&limit=1",
            insee_code
        );
        match state
            .http
            .get(&url)
            .timeout(Duration::from_secs(6))
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => {
                if let Ok(json_val) = resp.json::<serde_json::Value>().await {
                    if let Some(mut parsed) = extract_dgfip_tax_from_json(&json_val) {
                        parsed.postal_code = cp.to_string();
                        if parsed.insee_code.is_empty() {
                            parsed.insee_code = insee_code.clone();
                        }
                        if !resolved_commune.is_empty() {
                            parsed.commune = resolved_commune.clone();
                        }
                        info_opt = Some(parsed);
                    }
                }
            }
            Ok(resp) => {
                warn!("API DGFiP HTTP {} pour INSEE {}", resp.status(), insee_code);
            }
            Err(err) => {
                warn!("API DGFiP indisponible pour INSEE {} : {}", insee_code, err);
            }
        }
    }

    let final_info = info_opt.unwrap_or_else(|| MunicipalTaxInfo {
        insee_code: insee_code.clone(),
        commune: resolved_commune,
        postal_code: cp.to_string(),
        year: "2025".to_string(),
        taux_global_tfb_pct: fallback_tfb,
        taux_teom_pct: fallback_teom,
        taux_communal_tfb_pct: None,
        live_dgfip: false,
        source_label: "Référentiel DGFiP 2025 (hors-ligne)".to_string(),
    });

    // Mise en cache avec TTL : 24h pour DGFiP live, 5 min pour le fallback hors-ligne (évite les timeouts en rafale)
    {
        let mut cache = state.tax_cache.write().await;
        if cache.len() >= TAX_CACHE_MAX_ENTRIES {
            cache.retain(|_, v| tax_entry_is_fresh(v));
            if cache.len() >= TAX_CACHE_MAX_ENTRIES {
                cache.clear();
            }
        }
        let now = Instant::now();
        if !cp.is_empty() {
            cache.insert(composite_key, (final_info.clone(), now));
        }
        if !final_info.insee_code.is_empty() {
            cache.insert(final_info.insee_code.clone(), (final_info.clone(), now));
        }
    }

    final_info
}

#[derive(Deserialize)]
struct TaxeFonciereQuery {
    postal_code: Option<String>,
    commune: Option<String>,
    surface_m2: Option<f64>,
    property_type: Option<String>,
}

#[derive(Serialize)]
struct TaxeFonciereEstimateResponse {
    insee_code: String,
    commune: String,
    postal_code: String,
    year: String,
    taux_global_tfb_pct: f64,
    taux_teom_pct: f64,
    taux_communal_tfb_pct: Option<f64>,
    live_dgfip: bool,
    source_label: String,
    surface_m2: f64,
    estimated_annual_eur: u32,
    estimated_monthly_eur: u32,
    formula_note: String,
    neuf_exemption_note: Option<String>,
}

async fn api_get_taxe_fonciere(
    State(state): State<AppState>,
    Query(q): Query<TaxeFonciereQuery>,
) -> Result<Json<TaxeFonciereEstimateResponse>, (StatusCode, String)> {
    let cp = q.postal_code.unwrap_or_default().trim().to_string();
    let commune = q.commune.unwrap_or_default().trim().to_string();
    let surface_m2 = q
        .surface_m2
        .filter(|s| s.is_finite() && *s > 0.0)
        .unwrap_or(40.0);

    let info = resolve_municipal_taxe_fonciere(&state, &cp, &commune).await;
    let (estimated_annual_eur, estimated_monthly_eur) =
        estimate_annual_property_tax(&info, &cp, surface_m2);

    let pt = q.property_type.unwrap_or_default().to_lowercase();
    let neuf_exemption_note = if matches!(
        pt.as_str(),
        "neuf_vefa" | "neuf_tva55" | "neuf_brs" | "neuf" | "brs"
    ) {
        Some(
            "Logement neuf : exonération possible de Taxe Foncière pendant 2 ans (hors TEOM ordures ménagères) en déposant la déclaration H2 sous 90 jours après l'achèvement."
                .to_string(),
        )
    } else {
        None
    };

    Ok(Json(TaxeFonciereEstimateResponse {
        insee_code: info.insee_code,
        commune: info.commune,
        postal_code: info.postal_code,
        year: info.year,
        taux_global_tfb_pct: info.taux_global_tfb_pct,
        taux_teom_pct: info.taux_teom_pct,
        taux_communal_tfb_pct: info.taux_communal_tfb_pct,
        live_dgfip: info.live_dgfip,
        source_label: info.source_label,
        surface_m2: (surface_m2 * 10.0).round() / 10.0,
        estimated_annual_eur,
        estimated_monthly_eur,
        formula_note: "Estimation DGFiP : (VLC/m² × surface / 2) × (TFB × 1,03 + TEOM × 1,08)"
            .to_string(),
        neuf_exemption_note,
    }))
}

#[derive(Serialize)]
struct IngestResponse {
    created: bool,
    deduplicated: bool,
    price_dropped: bool,
    listing: Listing,
}

fn strip_renovation_false_positives(raw: &str) -> String {
    let mut s = raw.to_lowercase();
    for phrase in [
        "entièrement rénové à neuf",
        "entierement renove a neuf",
        "entièrement refait à neuf",
        "entierement refait a neuf",
        "refait à neuf",
        "refaite à neuf",
        "refaits à neuf",
        "refait a neuf",
        "rénové à neuf",
        "rénovée à neuf",
        "renove a neuf",
        "renovée à neuf",
        "remis à neuf",
        "remise à neuf",
        "remis a neuf",
        "comme neuf",
        "état neuf",
        "etat neuf",
        "à neuf",
        "a neuf",
    ] {
        s = s.replace(phrase, " ");
    }
    s
}

fn contains_ascii_word(haystack: &str, word: &str) -> bool {
    let bytes = haystack.as_bytes();
    let wlen = word.len();
    let mut start = 0;
    while let Some(pos) = haystack[start..].find(word) {
        let abs = start + pos;
        let left_ok = abs == 0 || !bytes[abs - 1].is_ascii_alphanumeric();
        let right_idx = abs + wlen;
        let right_ok = right_idx >= bytes.len() || !bytes[right_idx].is_ascii_alphanumeric();
        if left_ok && right_ok {
            return true;
        }
        start = abs + wlen;
    }
    false
}

/// Évalue une annonce avec le profil courant : plan de financement, score, puis chacun de ses lots (prix et surface
/// propres, même moteur).
fn evaluate_listing_finance(
    listing: &mut Listing,
    profile: &BorrowerProfile,
    baremes: &Baremes2026,
    weights: &ScoringWeights,
) {
    let plan = compute_property_plan(profile, baremes, listing);
    listing.score = score_listing(listing, Some(&plan), profile, weights);
    listing.financing = Some(plan);
    let lot_plans: Vec<_> = listing
        .lots
        .iter()
        .map(|lot| compute_lot_financing(profile, baremes, listing, lot))
        .collect();
    for (lot, summary) in listing.lots.iter_mut().zip(lot_plans) {
        lot.financing = Some(summary);
    }
}

/// Nombre maximal de lots gardés par annonce (un programme en publie rarement plus d'une vingtaine en T2).
const MAX_LISTING_LOTS: usize = 60;

/// Lots reçus de l'extension : prix et surface plausibles, sans doublon, du moins cher au plus cher. L'évaluation de
/// financement éventuellement reçue est ignorée : seule l'application la calcule.
fn sanitize_listing_lots(lots: &[ListingLot], source_portal: &str) -> Vec<ListingLot> {
    let source = Some(source_portal.trim().to_string()).filter(|s| !s.is_empty());
    let min_price = Decimal::from(30_000);
    let max_price = Decimal::from(5_000_000);
    let mut out: Vec<ListingLot> = Vec::new();
    for lot in lots {
        if lot.price < min_price || lot.price > max_price {
            continue;
        }
        if !lot.surface_m2.is_finite() || !(9.0..=250.0).contains(&lot.surface_m2) {
            continue;
        }
        let clean = |v: &Option<String>, max: usize| -> Option<String> {
            v.as_deref()
                .map(str::trim)
                .filter(|t| !t.is_empty() && t.chars().count() <= max)
                .map(ToString::to_string)
        };
        let reference = clean(&lot.reference, 64);
        let price = lot.price.round_dp(2);
        let surface_m2 = (lot.surface_m2 * 100.0).round() / 100.0;
        let duplicate = out.iter().any(|o| match (&o.reference, &reference) {
            (Some(a), Some(b)) => a == b,
            _ => o.price == price && (o.surface_m2 - surface_m2).abs() < 0.005,
        });
        if duplicate {
            continue;
        }
        out.push(ListingLot {
            reference,
            rooms: lot.rooms.filter(|r| (1..=8).contains(r)),
            price,
            surface_m2,
            floor: clean(&lot.floor, 40),
            source_portal: source.clone(),
            financing: None,
        });
    }
    out.sort_by(|a, b| {
        a.price.cmp(&b.price).then(
            a.surface_m2
                .partial_cmp(&b.surface_m2)
                .unwrap_or(std::cmp::Ordering::Equal),
        )
    });
    out.truncate(MAX_LISTING_LOTS);
    out
}

/// Réunit les lots d'un programme vus sur plusieurs portails : la capture d'un portail remplace les lots de ce portail
/// (les lots d'avant la v0.8.4, sans portail, appartiennent au portail de la fiche), garde ceux des autres portails et
/// ne compte qu'une fois un lot publié partout (même prix, même surface).
fn merge_programme_lots(
    existing: &[ListingLot],
    existing_portal: &str,
    incoming: &[ListingLot],
    incoming_portal: &str,
) -> Vec<ListingLot> {
    let portal_of = |lot: &ListingLot| -> String {
        lot.source_portal
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(existing_portal.trim())
            .to_string()
    };
    let incoming_portal = incoming_portal.trim();
    let mut out: Vec<ListingLot> = existing
        .iter()
        .filter(|lot| !portal_of(lot).eq_ignore_ascii_case(incoming_portal))
        .map(|lot| ListingLot {
            source_portal: Some(portal_of(lot)).filter(|s| !s.is_empty()),
            ..lot.clone()
        })
        .collect();
    for lot in incoming {
        let same_flat = out
            .iter()
            .any(|o| o.price == lot.price && (o.surface_m2 - lot.surface_m2).abs() < 0.05);
        if same_flat {
            continue;
        }
        out.push(ListingLot {
            source_portal: lot
                .source_portal
                .clone()
                .or_else(|| Some(incoming_portal.to_string()).filter(|s| !s.is_empty())),
            ..lot.clone()
        });
    }
    out.sort_by(|a, b| {
        a.price.cmp(&b.price).then(
            a.surface_m2
                .partial_cmp(&b.surface_m2)
                .unwrap_or(std::cmp::Ordering::Equal),
        )
    });
    out.truncate(MAX_LISTING_LOTS);
    out
}

/// Programme neuf avec lots : le prix, la surface et l'étage affichés sont ceux du lot le moins cher, et le titre
/// « LE TRIANON — T2 40 m² · Commune » suit ce lot.
fn apply_cheapest_lot_headline(listing: &mut Listing) {
    if listing.property_type == maxence_immo_domain::PropertyType::Ancien {
        return;
    }
    let Some(cheapest) = listing.lots.first().cloned() else {
        return;
    };
    listing.price = cheapest.price;
    listing.surface_m2 = cheapest.surface_m2;
    if cheapest.floor.is_some() {
        listing.floor = cheapest.floor.clone();
    }
    let rooms = cheapest.rooms.or(listing.rooms).unwrap_or(2);
    rebuild_programme_title(listing, rooms);
}

/// Titre « LE TRIANON — T2 40 m² · Commune » d'un programme neuf nommé, au prix et à la surface affichés.
fn rebuild_programme_title(listing: &mut Listing, rooms: u8) {
    // Le nom déjà affiché garde son écriture (« LE TRIANON ») ; sinon le nom du programme enregistré
    let name = programme_name_from_title(&listing.title)
        .or_else(|| {
            listing
                .program_name
                .clone()
                .filter(|n| !n.trim().is_empty())
        })
        .or_else(|| programme_name_from_portal_title(&listing.title));
    let Some(name) = name else {
        return;
    };
    let surface = if (listing.surface_m2 - listing.surface_m2.round()).abs() < 0.05 {
        fr_num(listing.surface_m2, 0)
    } else {
        fr_num(listing.surface_m2, 1)
    };
    let place = if listing.commune.trim().is_empty() {
        listing.postal_code.trim()
    } else {
        listing.commune.trim()
    };
    listing.title = format!("{} — T{} {} m² · {}", name.trim(), rooms, surface, place);
}

/// Le prix et la surface affichés d'une fiche décrivent-ils un vrai logement ? Faux pour une fiche Logic-Immo Neuf
/// sans lot détaillé : avant la v0.8.6, l'extension y prenait le prix « à partir de » du programme (souvent un studio).
fn headline_is_reliable(
    url: Option<&str>,
    lots_len: usize,
    pt: maxence_immo_domain::PropertyType,
) -> bool {
    pt == maxence_immo_domain::PropertyType::Ancien
        || lots_len > 0
        || !url.is_some_and(is_logic_immo_programme_url)
}

/// Deux surfaces du même logement (écart d'arrondi ou de mesure) : 1 m² ou 3 % au plus.
fn surfaces_comparable(a: f64, b: f64) -> bool {
    a > 0.0 && b > 0.0 && (a - b).abs() <= f64::max(1.0, 0.03 * a.max(b))
}

/// Lot équivalent à l'annonce d'un programme neuf SANS lots détaillés (le T2 lu sur la fiche) : il garde ce prix
/// face aux lots d'un autre portail quand les deux fiches sont réunies.
#[allow(clippy::too_many_arguments)]
fn headline_lot(
    pt: maxence_immo_domain::PropertyType,
    url: Option<&str>,
    rooms: Option<u8>,
    price: Decimal,
    surface_m2: f64,
    floor: Option<&str>,
    portal: &str,
) -> Option<ListingLot> {
    if pt == maxence_immo_domain::PropertyType::Ancien
        || rooms != Some(2)
        || !headline_is_reliable(url, 0, pt)
        || price <= Decimal::ZERO
        || !(9.0..=250.0).contains(&surface_m2)
    {
        return None;
    }
    Some(ListingLot {
        reference: None,
        rooms: Some(2),
        price,
        surface_m2,
        floor: floor
            .map(str::trim)
            .filter(|f| !f.is_empty())
            .map(ToString::to_string),
        source_portal: Some(portal.trim().to_string()).filter(|s| !s.is_empty()),
        financing: None,
    })
}

/// Nom de programme reçu de l'extension : espaces normalisés, 80 caractères au plus, jamais un prix ni une surface.
fn sanitize_program_name(raw: Option<&str>) -> Option<String> {
    let name = normalize_text_spaces(raw?);
    let name = name.trim();
    if name.chars().count() < 2
        || name.chars().count() > 80
        || name.contains('€')
        || name.contains("m²")
    {
        return None;
    }
    Some(name.to_string())
}

/// Un lot déjà connu (même portail, même référence ou même surface et même étage) est-il devenu moins cher ?
fn programme_lot_price_dropped(
    before: &[ListingLot],
    listing_portal: &str,
    after: &[ListingLot],
) -> bool {
    let portal_of = |lot: &ListingLot| -> String {
        lot.source_portal
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(listing_portal.trim())
            .to_lowercase()
    };
    after.iter().any(|new_lot| {
        before.iter().any(|old| {
            let same_lot = portal_of(old) == portal_of(new_lot)
                && match (&old.reference, &new_lot.reference) {
                    (Some(a), Some(b)) => a == b,
                    _ => {
                        (old.surface_m2 - new_lot.surface_m2).abs() < 0.05
                            && old.floor == new_lot.floor
                    }
                };
            same_lot && new_lot.price < old.price
        })
    })
}

fn address_confidence_rank(c: maxence_immo_domain::AddressConfidence) -> u8 {
    match c {
        maxence_immo_domain::AddressConfidence::Exact => 4,
        maxence_immo_domain::AddressConfidence::AdemeResolved => 3,
        maxence_immo_domain::AddressConfidence::MultipleCandidates => 2,
        maxence_immo_domain::AddressConfidence::Approximate => 1,
    }
}

/// Une fiche en base vue comme une capture (pour réutiliser les règles de doublon, de fusion et de validation T2).
fn listing_to_payload(listing: &Listing) -> IngestListingPayload {
    IngestListingPayload {
        lots: listing.lots.clone(),
        crawl_job_id: None,
        program_name: listing.program_name.clone(),
        title: listing.title.clone(),
        url: listing.url.clone(),
        source_portal: listing.source_portal.clone(),
        property_type: listing.property_type,
        price: listing.price,
        surface_m2: listing.surface_m2,
        rooms: listing.rooms,
        bedrooms: listing.bedrooms,
        commune: listing.commune.clone(),
        postal_code: listing.postal_code.clone(),
        raw_address: listing.raw_address.clone(),
        coord: listing.geo.coord,
        coord_is_exact: listing.geo.confidence == maxence_immo_domain::AddressConfidence::Exact,
        dpe_letter: listing.dpe_letter.clone(),
        dpe_kwh: listing.dpe_kwh,
        ges_letter: listing.ges_letter.clone(),
        ges_kg: listing.ges_kg,
        dpe_number: listing.dpe_number.clone(),
        dpe_date: listing.dpe_date.clone(),
        floor: listing.floor.clone(),
        construction_year: listing.construction_year,
        heating_type: listing.heating_type.clone(),
        property_condition: listing.property_condition.clone(),
        delivery_date: listing.delivery_date.clone(),
        construction_stage: listing.construction_stage.clone(),
        eligibility_tags: listing.eligibility_tags.clone(),
        has_balcony_or_terrace: listing.has_balcony_or_terrace,
        has_elevator: listing.has_elevator,
        has_parking: listing.has_parking,
        monthly_copro_charges: listing.monthly_copro_charges,
        annual_property_tax: listing.annual_property_tax,
        monthly_brs_fee: listing.monthly_brs_fee,
        annual_energy_cost_min: listing.annual_energy_cost_min,
        annual_energy_cost_max: listing.annual_energy_cost_max,
        description: listing.description.clone(),
        image_url: listing.image_url.clone(),
    }
}

/// Deux fiches en base désignent-elles le même bien (même appartement ancien, ou même programme neuf) ?
/// `newer_as_capture` est la plus récente vue comme une capture (`listing_to_payload`).
fn listings_are_same_property(older: &Listing, newer_as_capture: &IngestListingPayload) -> bool {
    is_strict_duplicate(older, newer_as_capture) || is_same_programme(older, newer_as_capture)
}

/// Importance d'un statut de suivi : la fiche fusionnée garde le plus engagé (une visite prévaut sur un simple favori,
/// un « écarté » sur une fiche jamais regardée).
fn listing_status_weight(status: ListingStatus) -> u8 {
    match status {
        ListingStatus::Nouveau => 0,
        ListingStatus::Ecarte => 1,
        ListingStatus::AAppeler => 2,
        ListingStatus::Favori => 3,
        ListingStatus::Visite => 4,
    }
}

fn listing_status_label(status: ListingStatus) -> &'static str {
    match status {
        ListingStatus::Nouveau => "Nouveau",
        ListingStatus::AAppeler => "À appeler",
        ListingStatus::Visite => "Visite",
        ListingStatus::Favori => "Favori",
        ListingStatus::Ecarte => "Écarté",
    }
}

/// Fusionne dans `kept` une fiche en double déjà en base (`absorbed`, ensuite supprimée) : les compléments
/// d'information de la capture, plus ce qui n'appartient qu'aux fiches en base (historique de prix, sources, statut,
/// notes, meilleure localisation, date d'ajout la plus ancienne).
fn absorb_listing(kept: &mut Listing, absorbed: &Listing, now: chrono::DateTime<Utc>) {
    let capture = listing_to_payload(absorbed);
    let lots: Vec<ListingLot> = absorbed
        .lots
        .iter()
        .map(|lot| ListingLot {
            source_portal: lot.source_portal.clone().or_else(|| {
                Some(absorbed.source_portal.trim().to_string()).filter(|s| !s.is_empty())
            }),
            ..lot.clone()
        })
        .collect();
    let merge = merge_capture_into_listing(
        kept,
        &capture,
        &lots,
        absorbed.annual_property_tax_is_estimated,
        None,
    );
    let _ = merge.price_dropped;

    // Prix « à partir de » d'une fiche Logic-Immo d'avant la v0.8.6 (un autre logement, souvent un studio) : il ne
    // rejoint pas l'historique de prix du programme.
    let absorbed_history: &[PriceHistoryEntry] = if headline_is_reliable(
        absorbed.url.as_deref(),
        absorbed.lots.len(),
        absorbed.property_type,
    ) {
        &absorbed.price_history
    } else {
        &[]
    };
    for entry in absorbed_history {
        let known = kept.price_history.iter().any(|e| {
            e.price == entry.price && e.source == entry.source && e.observed_at == entry.observed_at
        });
        if !known {
            kept.price_history.push(entry.clone());
        }
    }
    kept.price_history.sort_by_key(|e| e.observed_at);

    for u in &absorbed.alternate_urls {
        if kept.url.as_deref() != Some(u.as_str()) && !kept.alternate_urls.contains(u) {
            kept.alternate_urls.push(u.clone());
        }
    }

    let absorbed_notes = absorbed.user_notes.trim();
    let mut note_lines: Vec<String> = Vec::new();
    // Deux statuts de suivi différents : la fiche garde le plus engagé, et la note dit lequel a été remplacé.
    let adopt_absorbed_status =
        listing_status_weight(absorbed.status) > listing_status_weight(kept.status);
    if absorbed.status != kept.status
        && absorbed.status != ListingStatus::Nouveau
        && kept.status != ListingStatus::Nouveau
    {
        note_lines.push(if adopt_absorbed_status {
            format!(
                "Statut « {} » de cette fiche remplacé par « {} » (fiche fusionnée).",
                listing_status_label(kept.status),
                listing_status_label(absorbed.status)
            )
        } else {
            format!(
                "Statut de la fiche fusionnée : {}.",
                listing_status_label(absorbed.status)
            )
        });
    }
    if !absorbed_notes.is_empty() && !kept.user_notes.contains(absorbed_notes) {
        note_lines.push(absorbed_notes.to_string());
    }
    if !note_lines.is_empty() {
        let header = format!(
            "— Fiche fusionnée ({}{}) —",
            absorbed.source_portal.trim(),
            absorbed
                .url
                .as_deref()
                .map(|u| format!(", {}", u))
                .unwrap_or_default()
        );
        let block = format!("{}\n{}", header, note_lines.join("\n"));
        kept.user_notes = if kept.user_notes.trim().is_empty() {
            block
        } else {
            format!("{}\n\n{}", kept.user_notes.trim_end(), block)
        };
    }
    if adopt_absorbed_status {
        kept.status = absorbed.status;
    }

    if address_confidence_rank(absorbed.geo.confidence)
        > address_confidence_rank(kept.geo.confidence)
    {
        kept.geo = absorbed.geo.clone();
    }
    if absorbed.created_at < kept.created_at {
        kept.created_at = absorbed.created_at;
    }
    kept.updated_at = now;
}

/// Fusionne les fiches en double déjà en base (même appartement, ou même programme vu sur deux portails). La plus
/// ancienne est gardée ; chaque paire est jugée sur les fiches d'origine (jamais sur une fiche déjà enrichie par une
/// fusion, pour ne pas enchaîner des rapprochements de proche en proche). Renvoie les fiches gardées qui ont absorbé
/// une autre fiche, et les identifiants des fiches absorbées.
fn merge_duplicate_listings(
    listings: &mut [Listing],
    now: chrono::DateTime<Utc>,
) -> (Vec<usize>, Vec<String>) {
    // Seules les fiches d'un même code postal valide peuvent désigner le même bien.
    let mut by_postal: HashMap<String, Vec<usize>> = HashMap::new();
    for (idx, l) in listings.iter().enumerate() {
        let cp = l.postal_code.trim();
        if cp.len() == 5 {
            by_postal.entry(cp.to_string()).or_default().push(idx);
        }
    }
    let mut groups: Vec<Vec<usize>> = by_postal.into_values().filter(|g| g.len() > 1).collect();
    groups.sort();
    let mut kept_changed: Vec<usize> = Vec::new();
    let mut removed_ids: Vec<String> = Vec::new();
    for mut group in groups {
        group.sort_by(|&a, &b| {
            listings[a]
                .created_at
                .cmp(&listings[b].created_at)
                .then_with(|| listings[a].id.cmp(&listings[b].id))
        });
        let originals: Vec<Listing> = group.iter().map(|&i| listings[i].clone()).collect();
        let captures: Vec<IngestListingPayload> =
            originals.iter().map(listing_to_payload).collect();
        let mut absorbed = vec![false; group.len()];
        for a in 0..group.len() {
            if absorbed[a] {
                continue;
            }
            for b in a + 1..group.len() {
                if absorbed[b]
                    || originals[a].id == originals[b].id
                    || !listings_are_same_property(&originals[a], &captures[b])
                {
                    continue;
                }
                absorb_listing(&mut listings[group[a]], &originals[b], now);
                absorbed[b] = true;
                removed_ids.push(originals[b].id.clone());
                if !kept_changed.contains(&group[a]) {
                    kept_changed.push(group[a]);
                }
            }
        }
    }
    (kept_changed, removed_ids)
}

fn property_type_short_label(pt: maxence_immo_domain::PropertyType) -> &'static str {
    use maxence_immo_domain::PropertyType;
    match pt {
        PropertyType::Ancien => "Ancien",
        PropertyType::NeufVefa => "Neuf VEFA",
        PropertyType::NeufTva55 => "Neuf TVA 5,5 %",
        PropertyType::NeufBrs => "BRS",
    }
}

fn crawl_buy_type_label(buy_type: &str) -> &'static str {
    match buy_type {
        "ancien" => "Ancien uniquement",
        "neuf" => "Tout le neuf",
        "neuf_vefa" => "Neuf VEFA + PTZ uniquement",
        "neuf_tva55" => "Neuf TVA 5,5 % uniquement",
        "neuf_brs" => "BRS uniquement",
        "brs_tva" => "TVA 5,5 % / BRS uniquement",
        _ => "Tous",
    }
}

/// Une collecte de ce type garde-t-elle un bien de cette formule ?
fn crawl_buy_type_accepts(buy_type: &str, pt: maxence_immo_domain::PropertyType) -> bool {
    use maxence_immo_domain::PropertyType;
    match buy_type {
        "ancien" => pt == PropertyType::Ancien,
        "neuf" => pt != PropertyType::Ancien,
        "neuf_vefa" => pt == PropertyType::NeufVefa,
        "neuf_tva55" => pt == PropertyType::NeufTva55,
        "neuf_brs" => pt == PropertyType::NeufBrs,
        "brs_tva" => matches!(pt, PropertyType::NeufTva55 | PropertyType::NeufBrs),
        _ => true,
    }
}

/// Contrôle final d'une fiche ouverte par une collecte assistée, avec la classification FINALE de l'application
/// (l'extension a déjà filtré avec la sienne). Renvoie le motif du refus, ou `None` si la fiche est gardée.
fn crawl_capture_rejection(
    job: &CrawlJob,
    pt: maxence_immo_domain::PropertyType,
    price: Decimal,
) -> Option<String> {
    use maxence_immo_domain::PropertyType;
    let buy_type = job.buy_type.as_deref().unwrap_or("all");
    if !crawl_buy_type_accepts(buy_type, pt) {
        return Some(format!(
            "Filtré par l'application : bien classé {} (collecte « {} »).",
            property_type_short_label(pt),
            crawl_buy_type_label(buy_type)
        ));
    }
    let caps = job.price_caps.as_ref()?;
    let cap = match pt {
        PropertyType::Ancien => caps.ancien_primo,
        PropertyType::NeufVefa => caps.neuf_vefa,
        PropertyType::NeufTva55 => caps.neuf_tva55,
        PropertyType::NeufBrs => caps.neuf_brs,
    }?;
    if cap <= 0.0 {
        return Some(format!(
            "Filtré par l'application : formule {} non éligible avec votre profil.",
            property_type_short_label(pt)
        ));
    }
    let value = rust_decimal::prelude::ToPrimitive::to_f64(&price).unwrap_or(0.0);
    if value > 0.0 && value > cap {
        return Some(format!(
            "Filtré par l'application : {} € au-delà du plafond {} ({} €).",
            fr_num(value, 0),
            property_type_short_label(pt),
            fr_num(cap, 0)
        ));
    }
    None
}

/// Version minimale de l'extension pour lancer une collecte assistée. Avant la 0.8.3 :
/// - la capture automatique enregistrait chaque fiche ouverte par la collecte avant le contrôle de formule ;
/// - les blocs « N programmes à proximité » et les cartes « Sponsorisé » étaient parcourus comme des résultats.
const MIN_CRAWL_EXTENSION_VERSION: (u32, u32, u32) = (0, 8, 3);

fn parse_version_triplet(raw: &str) -> Option<(u32, u32, u32)> {
    let mut parts = raw.trim().trim_start_matches('v').split('.');
    let mut next = |required: bool| -> Option<u32> {
        match parts.next() {
            Some(p) => {
                let digits: String = p
                    .trim()
                    .chars()
                    .take_while(|c| c.is_ascii_digit())
                    .collect();
                digits.parse().ok()
            }
            None if required => None,
            None => Some(0),
        }
    };
    Some((next(true)?, next(false)?, next(false)?))
}

/// Motif du refus d'une collecte pour la version d'extension déclarée (`None` = version suffisante). Une collecte
/// Logic-Immo Neuf (`job_url`) demande une version plus récente que les autres portails.
fn crawl_extension_version_refusal(declared: Option<&str>, job_url: &str) -> Option<String> {
    let min = if is_logic_immo_url(job_url) {
        MIN_LOGIC_IMMO_EXTENSION_VERSION
    } else {
        MIN_CRAWL_EXTENSION_VERSION
    };
    let min_txt = format!("{}.{}.{}", min.0, min.1, min.2);
    let reload = "Ouvrez chrome://extensions, cliquez sur ↻ (Recharger) sous « Maxence-Immo », puis relancez la recherche.";
    match declared.map(str::trim).filter(|v| !v.is_empty()) {
        None => Some(format!(
            "Collecte refusée : l'extension Chrome chargée est antérieure à la {min_txt}. Elle enregistre les fiches sans contrôler la formule (BRS, TVA 5,5 %, VEFA) ni le plafond de prix. {reload}"
        )),
        Some(v) => match parse_version_triplet(v) {
            Some(ver) if ver >= min => None,
            _ => Some(format!(
                "Collecte refusée : l'extension Chrome chargée est en version {v}, la collecte demande la {min_txt} ou plus récente (contrôle de la formule, programmes « à proximité » et sponsorisés écartés). {reload}"
            )),
        },
    }
}

/// Déduit ou affine le type d'opération (`NeufBrs`, `NeufTva55`, `NeufVefa`, `Ancien`)
/// à partir du titre, de la description et de l'URL :
/// - BRS si mention explicite BRS / Bail Réel Solidaire / OFS / Redevance foncière.
/// - TVA 5,5 % si mention explicite TVA 5,5 % / TVA réduite.
/// - Neuf VEFA UNIQUEMENT si la mention « neuf » / « VEFA » / « première occupation » est explicitement
///   indiquée dans la fiche (ou sur un portail neuf dédié), en ignorant « refait à neuf » / « rénové à neuf ».
/// - Sinon : strictement `Ancien`.
pub fn infer_property_type_from_text(
    current: maxence_immo_domain::PropertyType,
    title: &str,
    description: &str,
    url: Option<&str>,
    source_portal: &str,
    _construction_year: Option<u16>,
) -> maxence_immo_domain::PropertyType {
    use maxence_immo_domain::PropertyType;

    let clean_text = strip_renovation_false_positives(&format!("{} {}", title, description));
    let low_url = url.unwrap_or("").to_lowercase();
    let low_portal = source_portal.to_lowercase();
    let combined = format!("{} {} {}", clean_text, low_url, low_portal);

    // 1. BRS (toujours prioritaire)
    if current == PropertyType::NeufBrs
        || combined.contains("bail réel solidaire")
        || combined.contains("bail reel solidaire")
        || combined.contains("organisme foncier solidaire")
        || combined.contains("redevance foncière")
        || combined.contains("redevance fonciere")
        || combined.contains("redevance ofs")
        || combined.contains("redevance brs")
        || combined.contains("coopfonciere")
        || contains_ascii_word(&combined, "brs")
    {
        return PropertyType::NeufBrs;
    }

    // 2. TVA 5,5 % réduite explicite
    if current == PropertyType::NeufTva55
        || combined.contains("tva 5,5")
        || combined.contains("tva 5.5")
        || combined.contains("tva à 5,5")
        || combined.contains("tva a 5,5")
        || combined.contains("tva réduite")
        || combined.contains("tva reduite")
    {
        return PropertyType::NeufTva55;
    }

    // 3. Neuf / VEFA : uniquement si explicitement indiqué « neuf » / « VEFA » / « première occupation »
    // ou issu d'un portail exclusivement neuf. Sans mention explicite de neuf -> Ancien.
    let is_new_url = low_url.contains("selogerneuf")
        || low_portal.contains("seloger neuf")
        || low_url.contains("neuf.logic-immo.com")
        || low_portal.contains("logic-immo neuf")
        || low_url.contains("/neuf/")
        || low_url.contains("/programme-neuf")
        || low_url.contains("/programmes-neufs")
        || low_url.contains("nexity.fr")
        || low_url.contains("bouygues-immobilier")
        || low_url.contains("kaufmanbroad")
        || low_url.contains("cogedim")
        || low_url.contains("vinci-immobilier")
        || low_url.contains("eiffage-immobilier");

    let new_markers = [
        "• neuf",
        "· neuf",
        "- neuf",
        "– neuf",
        "type de vente : neuf",
        "type de vente: neuf",
        "type de vente\nneuf",
        "appartement neuf",
        "logement neuf",
        "programme neuf",
        "immobilier neuf",
        "achat neuf",
        "bien neuf",
        "immeuble neuf",
        "résidence neuve",
        "residence neuve",
        "construction neuve",
        "première occupation",
        "premiere occupation",
        "vente en l'état futur",
        "vente en l'etat futur",
    ];

    let is_new_text = new_markers.iter().any(|m| clean_text.contains(m))
        || contains_ascii_word(&clean_text, "vefa");

    if is_new_url || is_new_text {
        return PropertyType::NeufVefa;
    }

    PropertyType::Ancien
}

fn commune_for_postal_code(postal_code: &str) -> Option<&'static str> {
    match postal_code.trim() {
        "75011" => Some("Paris 11e"),
        "75012" => Some("Paris 12e"),
        "75013" => Some("Paris 13e"),
        "75019" => Some("Paris 19e"),
        "75020" => Some("Paris 20e"),
        "93100" => Some("Montreuil"),
        "93110" => Some("Rosny-sous-Bois"),
        "93130" => Some("Noisy-le-Sec"),
        "93160" => Some("Noisy-le-Grand"),
        "93170" => Some("Bagnolet"),
        "93230" => Some("Romainville"),
        "93260" => Some("Les Lilas"),
        "93330" => Some("Neuilly-sur-Marne"),
        "93360" => Some("Neuilly-Plaisance"),
        "93460" => Some("Gournay-sur-Marne"),
        "94000" => Some("Créteil"),
        "94100" | "94210" => Some("Saint-Maur-des-Fossés"),
        "94120" => Some("Fontenay-sous-Bois"),
        "94130" => Some("Nogent-sur-Marne"),
        "94140" => Some("Alfortville"),
        "94160" => Some("Saint-Mandé"),
        "94170" => Some("Le Perreux-sur-Marne"),
        "94220" => Some("Charenton-le-Pont"),
        "94300" => Some("Vincennes"),
        "94340" => Some("Joinville-le-Pont"),
        "94350" => Some("Villiers-sur-Marne"),
        "94360" => Some("Bry-sur-Marne"),
        "94370" => Some("Sucy-en-Brie"),
        "94380" => Some("Bonneuil-sur-Marne"),
        "94400" => Some("Vitry-sur-Seine"),
        "94410" => Some("Saint-Maurice"),
        "94420" => Some("Le Plessis-Trévise"),
        "94430" => Some("Chennevières-sur-Marne"),
        "94470" => Some("Boissy-Saint-Léger"),
        "94490" => Some("Ormesson-sur-Marne"),
        "94500" => Some("Champigny-sur-Marne"),
        "94700" => Some("Maisons-Alfort"),
        "94150" => Some("Rungis"),
        "94200" => Some("Ivry-sur-Seine"),
        "94240" => Some("L'Haÿ-les-Roses"),
        "94250" => Some("Gentilly"),
        "94270" => Some("Le Kremlin-Bicêtre"),
        "94310" => Some("Orly"),
        "94320" => Some("Thiais"),
        "94550" => Some("Chevilly-Larue"),
        "94600" => Some("Choisy-le-Roi"),
        "94800" => Some("Villejuif"),
        "77184" => Some("Émerainville"),
        "77185" => Some("Lognes"),
        "77186" => Some("Noisiel"),
        "77200" => Some("Torcy"),
        "77420" => Some("Champs-sur-Marne"),
        "77500" => Some("Chelles"),
        "77600" => Some("Bussy-Saint-Georges"),
        "77700" => Some("Serris"),
        _ => None,
    }
}

fn is_valid_french_postal(code: &str) -> bool {
    let trimmed = code.trim();
    if trimmed.len() != 5 || !trimmed.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    matches!(trimmed.parse::<u32>(), Ok(1000..=95999) | Ok(97100..=97699))
}

fn is_junk_commune_name(name: &str) -> bool {
    let trimmed = name.trim();
    if trimmed.len() < 2 || trimmed.len() > 48 {
        return true;
    }
    if trimmed
        .chars()
        .any(|c| c.is_ascii_digit() || c == '€' || c == '/')
    {
        return true;
    }
    let low = trimmed.to_lowercase();
    [
        "appartement",
        "maison",
        "vente",
        "achat",
        "à vendre",
        "a vendre",
        "première occupation",
        "premiere occupation",
        "île-de-france",
        "ile-de-france",
        "france",
        "neuf",
        "ancien",
        "programme",
        "pièce",
        "piece",
        "chambre",
        "étage",
        "etage",
        "seloger",
        "leboncoin",
    ]
    .iter()
    .any(|bad| low == *bad || low.contains(bad))
}

fn extract_postal_from_url(url: &str) -> Option<String> {
    let path = url
        .split('?')
        .next()
        .unwrap_or(url)
        .split('#')
        .next()
        .unwrap_or(url);
    for seg in path.split('/') {
        if let Some((_, suffix)) = seg.rsplit_once('-') {
            let digits: String = suffix.chars().take_while(|c| c.is_ascii_digit()).collect();
            if is_valid_french_postal(&digits) {
                return Some(digits);
            }
        }
    }
    None
}

/// Nom de commune réduit à son « slug » d'URL : minuscules sans accents, mots séparés par des tirets
/// (« L'Haÿ-les-Roses » → `l-hay-les-roses`).
fn commune_slug(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    let mut last_dash = true;
    for c in name.chars().flat_map(char::to_lowercase) {
        let mapped: &str = match c {
            'à' | 'â' | 'ä' | 'á' => "a",
            'ç' => "c",
            'é' | 'è' | 'ê' | 'ë' => "e",
            'î' | 'ï' | 'í' => "i",
            'ô' | 'ö' | 'ó' => "o",
            'ù' | 'û' | 'ü' | 'ú' => "u",
            'ÿ' => "y",
            'œ' => "oe",
            'æ' => "ae",
            _ => "",
        };
        if !mapped.is_empty() {
            out.push_str(mapped);
            last_dash = false;
        } else if c.is_ascii_alphanumeric() {
            out.push(c);
            last_dash = false;
        } else if !last_dash {
            out.push('-');
            last_dash = true;
        }
    }
    out.trim_end_matches('-').to_string()
}

/// Nom lisible d'une commune dont on ne connaît que le slug d'URL (« le-perreux-sur-marne » → « Le Perreux-sur-Marne »).
/// Les accents absents du slug ne peuvent pas être restitués.
fn prettify_commune_slug(slug: &str) -> String {
    const SMALL: [&str; 11] = [
        "de", "du", "des", "le", "la", "les", "sur", "sous", "en", "aux", "et",
    ];
    let words: Vec<&str> = slug.split('-').filter(|w| !w.is_empty()).collect();
    let cap = |w: &str| -> String {
        let mut cs = w.chars();
        match cs.next() {
            Some(f) => f.to_uppercase().collect::<String>() + cs.as_str(),
            None => String::new(),
        }
    };
    let mut out = String::new();
    for (i, w) in words.iter().enumerate() {
        if i == 0 {
            if words.len() > 1 && matches!(*w, "le" | "la" | "les") {
                out.push_str(&cap(w));
                out.push(' ');
                continue;
            }
            if words.len() > 1 && *w == "l" {
                out.push_str("L'");
                continue;
            }
            out.push_str(&cap(w));
            continue;
        }
        if !out.ends_with(' ') && !out.ends_with('\'') {
            out.push('-');
        }
        if SMALL.contains(w) {
            out.push_str(w);
        } else {
            out.push_str(&cap(w));
        }
    }
    out
}

fn is_lower_hex_uuid(s: &str) -> bool {
    let groups: Vec<&str> = s.split('-').collect();
    groups.len() == 5
        && groups
            .iter()
            .zip([8usize, 4, 4, 4, 12])
            .all(|(g, n)| g.len() == n && g.chars().all(|c| c.is_ascii_hexdigit()))
}

/// Slug de commune et code postal d'une fiche programme Logic-Immo Neuf
/// (`/programme-immobilier-<commune>-<code postal>-<identifiant numérique ou UUID>`).
fn logic_immo_programme_slug_and_postal(url: &str) -> Option<(String, String)> {
    let parsed = reqwest::Url::parse(url.trim()).ok()?;
    if !parsed
        .host_str()?
        .eq_ignore_ascii_case("neuf.logic-immo.com")
    {
        return None;
    }
    let path = parsed.path().trim_end_matches('/').to_ascii_lowercase();
    let rest = path.strip_prefix("/programme-immobilier-")?;
    let without_id = if rest.len() > 37 && is_lower_hex_uuid(&rest[rest.len() - 36..]) {
        rest[..rest.len() - 36].strip_suffix('-')?
    } else {
        let (head, id) = rest.rsplit_once('-')?;
        if id.is_empty() || !id.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
        head
    };
    let (slug, cp) = without_id.rsplit_once('-')?;
    if slug.is_empty()
        || !slug
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        || cp.len() != 5
        || !is_valid_french_postal(cp)
    {
        return None;
    }
    Some((slug.to_string(), cp.to_string()))
}

/// Réparations d'une fiche en base, sans appel réseau, avant de chercher ses doublons :
/// - fiche Logic-Immo Neuf : lieu du programme lu dans son URL (avant la v0.8.6, l'extension pouvait y prendre l'adresse
///   du promoteur : code postal, commune, adresse) ;
/// - programme neuf sans nom enregistré : nom tiré du titre (« Programme Sylva » → « Sylva »).
///
/// Renvoie la correction du lieu et `true` si un nom de programme a été trouvé.
fn repair_saved_programme_identity(listing: &mut Listing) -> (LogicImmoLocationFix, bool) {
    let fix = apply_logic_immo_url_location(
        listing.url.as_deref(),
        &mut listing.postal_code,
        &mut listing.commune,
        &mut listing.raw_address,
    );
    let mut name_found = false;
    if listing.program_name.is_none()
        && listing.property_type != maxence_immo_domain::PropertyType::Ancien
    {
        if let Some(name) = programme_name_from_portal_title(&listing.title) {
            listing.program_name = Some(name);
            name_found = true;
        }
    }
    (fix, name_found)
}

/// Fiche programme Logic-Immo Neuf ?
fn is_logic_immo_programme_url(url: &str) -> bool {
    logic_immo_programme_slug_and_postal(url).is_some()
}

/// Lieu d'une fiche programme Logic-Immo Neuf, lu dans son URL : code postal et commune du programme.
///
/// C'est la seule localisation sûre de ces fiches : leur texte (et leurs données structurées) donnent aussi l'adresse
/// du promoteur (« A propos de … — 5 rue …, 92200 Neuilly-sur-Seine »), qui n'est pas celle du bien.
fn logic_immo_programme_location(url: &str) -> Option<(String, String)> {
    let (slug, cp) = logic_immo_programme_slug_and_postal(url)?;
    let known = commune_for_postal_code(&cp)
        .into_iter()
        .chain(
            maxence_immo_geo::stations::LOGIC_IMMO_LOCALITIES
                .iter()
                .map(|(_, commune, _)| *commune),
        )
        .find(|name| commune_slug(name) == slug);
    let commune = known
        .map(ToString::to_string)
        .unwrap_or_else(|| prettify_commune_slug(&slug));
    Some((cp, commune))
}

/// Codes postaux à 5 chiffres cités dans un texte (adresse).
fn postal_codes_in_text(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let bytes: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            if i - start == 5 {
                let cp: String = bytes[start..i].iter().collect();
                if is_valid_french_postal(&cp) {
                    out.push(cp);
                }
            }
        } else {
            i += 1;
        }
    }
    out
}

/// Résultat de la mise en conformité du lieu d'une fiche Logic-Immo Neuf avec son URL.
#[derive(Debug, Default, PartialEq)]
struct LogicImmoLocationFix {
    /// Le code postal ou la commune ont changé.
    changed: bool,
    /// Le lieu enregistré contredisait l'URL : il venait d'une autre adresse (le promoteur), tout comme l'adresse et
    /// les coordonnées lues avec lui, qui sont écartées.
    contradicted: bool,
}

/// Aligne le lieu d'une fiche Logic-Immo Neuf sur son URL. Sans effet pour les autres portails.
fn apply_logic_immo_url_location(
    url: Option<&str>,
    postal_code: &mut String,
    commune: &mut String,
    raw_address: &mut Option<String>,
) -> LogicImmoLocationFix {
    let Some((cp, name)) = url.and_then(logic_immo_programme_location) else {
        return LogicImmoLocationFix::default();
    };
    let mut fix = LogicImmoLocationFix::default();
    if postal_code.trim() != cp {
        fix.contradicted = !postal_code.trim().is_empty();
        *postal_code = cp.clone();
        fix.changed = true;
    }
    if commune_slug(commune) != commune_slug(&name) {
        *commune = name;
        fix.changed = true;
    }
    // Adresse d'un autre code postal (celle du promoteur) : jamais l'adresse du programme
    let address_elsewhere = raw_address
        .as_deref()
        .is_some_and(|a| postal_codes_in_text(a).iter().any(|c| *c != cp));
    if fix.contradicted || address_elsewhere {
        if raw_address.is_some() {
            *raw_address = None;
            fix.changed = true;
        }
        fix.contradicted = true;
    }
    fix
}

/// Communes d'une recherche Logic-Immo Neuf (`localites=<id>,<id>…`), d'après le référentiel de l'application.
/// `Err` si le lien n'est pas une recherche à localités ou si une localité est inconnue : on ne pourrait pas vérifier
/// qu'un programme ouvert pendant la collecte appartient bien à la recherche.
fn logic_immo_search_communes(url: &str) -> Result<Vec<&'static str>, String> {
    let parsed =
        reqwest::Url::parse(url.trim()).map_err(|_| "Lien Logic-Immo illisible.".to_string())?;
    if !parsed.path().to_ascii_lowercase().starts_with("/recherche") {
        return Err("La collecte Logic-Immo Neuf part d'une page de recherche (neuf.logic-immo.com/recherche?localites=…), pas d'une fiche ni d'une page de présentation.".to_string());
    }
    let ids: Vec<String> = parsed
        .query_pairs()
        .filter(|(k, _)| k == "localites")
        .flat_map(|(_, v)| {
            v.split(',')
                .map(|id| id.trim().to_string())
                .filter(|id| !id.is_empty())
                .collect::<Vec<_>>()
        })
        .collect();
    if ids.is_empty() {
        return Err("Lien Logic-Immo Neuf sans communes (paramètre « localites ») : la collecte ne pourrait pas vérifier que chaque programme appartient à votre recherche.".to_string());
    }
    let mut out: Vec<&'static str> = Vec::new();
    let mut unknown: Vec<String> = Vec::new();
    for id in &ids {
        match maxence_immo_geo::stations::LOGIC_IMMO_LOCALITIES
            .iter()
            .find(|(_, _, li)| li == id)
        {
            Some((_, commune, _)) => {
                if !out.contains(commune) {
                    out.push(commune);
                }
            }
            None => unknown.push(id.clone()),
        }
    }
    if !unknown.is_empty() {
        return Err(format!(
            "Localité{} Logic-Immo inconnue{} de l'application ({}) : la collecte ne pourrait pas vérifier que chaque programme appartient à votre recherche. Utilisez les liens Logic-Immo de l'onglet Rechercher.",
            if unknown.len() > 1 { "s" } else { "" },
            if unknown.len() > 1 { "s" } else { "" },
            unknown.join(", ")
        ));
    }
    Ok(out)
}

/// Collecte Logic-Immo Neuf : un programme ouvert doit se trouver dans une commune de la recherche. Une carte
/// « Sponsorisé - Proche de … » ou un programme « proche de votre recherche » mal repéré sur la page de résultats est
/// ainsi refusé quelle que soit la mise en page du portail. `None` = capture acceptée.
fn crawl_capture_scope_rejection(job: &CrawlJob, capture_url: Option<&str>) -> Option<String> {
    let job_host = reqwest::Url::parse(job.url.trim())
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
        .unwrap_or_default();
    if job_host != "neuf.logic-immo.com" {
        return None;
    }
    let communes = match logic_immo_search_communes(&job.url) {
        Ok(c) => c,
        Err(reason) => return Some(reason),
    };
    let Some((slug, cp)) = capture_url.and_then(logic_immo_programme_slug_and_postal) else {
        return Some(
            "Fiche ignorée : ce n'est pas une fiche programme Logic-Immo Neuf de la recherche."
                .to_string(),
        );
    };
    let by_postal = commune_for_postal_code(&cp).map(commune_slug);
    let in_search = communes.iter().any(|c| {
        let cs = commune_slug(c);
        cs == slug || by_postal.as_deref() == Some(cs.as_str())
    });
    if in_search {
        return None;
    }
    let (_, name) = logic_immo_programme_location(capture_url.unwrap_or_default())
        .unwrap_or((cp.clone(), prettify_commune_slug(&slug)));
    Some(format!(
        "Fiche ignorée : programme à {} ({}), hors des communes de la recherche (carte sponsorisée ou programme « proche de votre recherche »).",
        name, cp
    ))
}

/// Une collecte Logic-Immo Neuf demande l'extension 0.8.6 : avant, l'extension prenait l'adresse du promoteur et le prix
/// « à partir de » (souvent un studio) des fiches, et ne lisait ni les cartes sponsorisées ni le bloc « Aucun résultat,
/// découvrez les programmes proches » des pages de résultats.
const MIN_LOGIC_IMMO_EXTENSION_VERSION: (u32, u32, u32) = (0, 8, 6);

fn is_logic_immo_url(url: &str) -> bool {
    reqwest::Url::parse(url.trim())
        .ok()
        .and_then(|u| {
            u.host_str()
                .map(|h| h.eq_ignore_ascii_case("neuf.logic-immo.com"))
        })
        .unwrap_or(false)
}

/// Capture d'une fiche Logic-Immo Neuf : refusée si l'extension est antérieure à la 0.8.6, ou sans lot T2 détaillé
/// (prix d'appel « à partir de » d'une autre typologie). `None` = capture acceptée.
fn logic_immo_capture_refusal(
    payload: &IngestListingPayload,
    declared_extension: Option<&str>,
) -> Option<String> {
    let url = payload.url.as_deref()?;
    if !is_logic_immo_programme_url(url) {
        return None;
    }
    let min = MIN_LOGIC_IMMO_EXTENSION_VERSION;
    let version_ok = declared_extension
        .and_then(parse_version_triplet)
        .is_some_and(|v| v >= min);
    if !version_ok {
        return Some(format!(
            "Fiche Logic-Immo Neuf non enregistrée : l'extension Chrome chargée ({}) lit l'adresse du promoteur et le prix « à partir de » de ces fiches. Rechargez l'extension (chrome://extensions, ↻ sous « Maxence-Immo », version {}.{}.{} ou plus) puis recapturez la fiche.",
            declared_extension
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .map(|v| format!("version {}", v))
                .unwrap_or_else(|| "version inconnue".to_string()),
            min.0,
            min.1,
            min.2
        ));
    }
    if payload.lots.is_empty() {
        return Some(
            "Fiche Logic-Immo Neuf non enregistrée : aucun lot T2 (2 pièces) avec son prix et sa surface sur la fiche. Le prix « à partir de » du programme n'est jamais utilisé."
                .to_string(),
        );
    }
    None
}

fn sanitize_commune_and_postal(
    commune: &str,
    postal_code: &str,
    url: Option<&str>,
) -> (String, String) {
    let mut clean_postal = if is_valid_french_postal(postal_code) {
        postal_code.trim().to_string()
    } else {
        String::new()
    };

    if clean_postal.is_empty()
        || (is_junk_commune_name(commune) && commune_for_postal_code(&clean_postal).is_none())
    {
        if let Some(u) = url {
            if let Some(p) = extract_postal_from_url(u) {
                clean_postal = p;
            }
        }
    }

    let clean_commune = if is_junk_commune_name(commune) {
        if let Some(mapped) = commune_for_postal_code(&clean_postal) {
            mapped.to_string()
        } else if !clean_postal.is_empty() {
            clean_postal.clone()
        } else {
            commune.trim().to_string()
        }
    } else {
        commune.trim().to_string()
    };

    (clean_commune, clean_postal)
}

fn clean_megatitle(
    raw_title: &str,
    property_type: maxence_immo_domain::PropertyType,
    rooms: Option<u8>,
    bedrooms: Option<u8>,
    surface_m2: f64,
    commune: &str,
    postal_code: &str,
) -> String {
    let collapsed = raw_title.split_whitespace().collect::<Vec<_>>().join(" ");
    let low = collapsed.to_lowercase();
    let bullet_count = collapsed.matches('•').count();
    let looks_concatenated = collapsed.is_empty()
        || collapsed.chars().count() > 92
        || low.contains("€/m²")
        || low.contains("à partir de ")
        || bullet_count >= 3
        || (low.starts_with("appartement à vendre") && collapsed.contains('€'));

    if !looks_concatenated {
        return collapsed;
    }

    let type_tag = match property_type {
        maxence_immo_domain::PropertyType::NeufBrs => "BRS",
        maxence_immo_domain::PropertyType::NeufTva55 => "Neuf TVA 5,5 %",
        maxence_immo_domain::PropertyType::NeufVefa => "Neuf",
        maxence_immo_domain::PropertyType::Ancien => "Ancien",
    };
    let typo = match rooms {
        Some(r) if r > 0 => format!("T{}", r),
        _ => "Appartement".to_string(),
    };
    let ch = match bedrooms {
        Some(b) => format!(" ({} ch.)", b),
        None => String::new(),
    };
    let surf = if (surface_m2 - surface_m2.round()).abs() < 0.05 {
        format!("{} m²", fr_num(surface_m2, 0))
    } else {
        format!("{} m²", fr_num(surface_m2, 1))
    };
    let loc = if !commune.trim().is_empty() && !is_junk_commune_name(commune) {
        commune.trim()
    } else {
        postal_code.trim()
    };
    if loc.is_empty() {
        format!("{} {} · {}{}", typo, type_tag, surf, ch)
    } else {
        format!("{} {} · {}{} — {}", typo, type_tag, surf, ch, loc)
    }
}

fn canonicalize_listing_url(raw: &str) -> String {
    let Ok(mut parsed) = reqwest::Url::parse(raw.trim()) else {
        return raw.trim().to_string();
    };
    parsed.set_fragment(None);
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    let path_low = parsed.path().to_ascii_lowercase();
    if (host.contains("seloger.com") && path_low.contains("/annonce"))
        || (host.contains("leboncoin.fr") && path_low.starts_with("/ad/"))
        // Logic-Immo Neuf : l'identifiant du programme est dans le chemin (…-94350-244391225)
        || (host == "neuf.logic-immo.com" && path_low.starts_with("/programme-immobilier-"))
    {
        parsed.set_query(None);
    } else if host.contains("bienici.com") || host.contains("selogerneuf.com") {
        let kept: Vec<(String, String)> = parsed
            .query_pairs()
            .filter(|(k, _)| {
                let kl = k.to_ascii_lowercase();
                !kl.starts_with("utm_")
                    && !kl.starts_with("at_")
                    && kl != "fbclid"
                    && kl != "gclid"
                    && kl != "xtor"
            })
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();
        if kept.is_empty() {
            parsed.set_query(None);
        } else {
            let mut pairs = parsed.query_pairs_mut();
            pairs.clear();
            for (k, v) in kept {
                pairs.append_pair(&k, &v);
            }
        }
    }
    parsed.to_string()
}

fn property_type_specificity(pt: maxence_immo_domain::PropertyType) -> u8 {
    match pt {
        maxence_immo_domain::PropertyType::Ancien => 0,
        maxence_immo_domain::PropertyType::NeufVefa => 1,
        maxence_immo_domain::PropertyType::NeufTva55 => 2,
        maxence_immo_domain::PropertyType::NeufBrs => 3,
    }
}

fn normalize_text_spaces(raw: &str) -> String {
    raw.chars()
        .map(|c| {
            if c == '\u{00A0}' || c == '\u{202F}' || c.is_whitespace() {
                ' '
            } else {
                c
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn normalize_french_number_token(tok: &str) -> String {
    // Gère le séparateur de milliers par point ("1.080" -> "1080") tout en préservant "121,50" -> "121.50"
    if tok.contains('.') && !tok.contains(',') {
        let segs: Vec<&str> = tok.split('.').collect();
        if segs.len() == 2
            && (1..=2).contains(&segs[0].len())
            && segs[1].len() == 3
            && segs.iter().all(|s| s.bytes().all(|b| b.is_ascii_digit()))
        {
            return format!("{}{}", segs[0], segs[1]);
        }
    }
    tok.replace(',', ".")
}

/// Trouve le premier montant français (ex: `1 455 €`, `1.080 €`, `3 000 €`, `595 €`, `121,50 €`)
/// dans une fenêtre de `max_bytes` octets, en ignorant les nombres non suivis de `€` (ex: année `2025`).
fn parse_next_euro_amount(slice: &str, max_bytes: usize) -> Option<(f64, usize)> {
    let limit = slice
        .char_indices()
        .take_while(|(idx, _)| *idx <= max_bytes)
        .last()
        .map(|(idx, ch)| idx + ch.len_utf8())
        .unwrap_or(0)
        .min(slice.len());
    let window = &slice[..limit];

    let mut search_from = 0;
    while let Some(rel_euro) = window[search_from..].find('€') {
        let euro_pos = search_from + rel_euro;
        let before = window[..euro_pos].trim_end();
        let mut start = before.len();
        for (idx, ch) in before.char_indices().rev() {
            if ch.is_ascii_digit() || ch == ' ' || ch == ',' || ch == '.' {
                start = idx;
            } else {
                break;
            }
        }
        let token = before[start..].trim();
        let candidate = if let Some(pos) =
            token.rfind(|c: char| !c.is_ascii_digit() && c != ' ' && c != ',' && c != '.')
        {
            token[pos + 1..].trim()
        } else {
            token
        };
        let parts: Vec<&str> = candidate.split(' ').filter(|p| !p.is_empty()).collect();
        let clean_num = if parts.len() >= 2 {
            let last = *parts.last().unwrap();
            let last_int = last.split([',', '.']).next().unwrap_or("");
            let prev = parts[parts.len() - 2];
            if last_int.len() == 3
                && (1..=2).contains(&prev.len())
                && prev.bytes().all(|b| b.is_ascii_digit())
            {
                format!("{}{}", prev, last).replace(',', ".")
            } else {
                normalize_french_number_token(last)
            }
        } else if parts.len() == 1 {
            normalize_french_number_token(parts[0])
        } else {
            String::new()
        };

        if let Ok(val) = clean_num.parse::<f64>() {
            if val.is_finite() && val > 0.0 {
                return Some((val, euro_pos + '€'.len_utf8()));
            }
        }
        search_from = euro_pos + '€'.len_utf8();
    }
    None
}

fn parse_french_number_prefix(slice: &str) -> Option<(f64, usize)> {
    let trimmed_start = slice.len() - slice.trim_start().len();
    let s = &slice[trimmed_start..];
    let bytes = s.as_bytes();
    if bytes.is_empty() || !bytes[0].is_ascii_digit() {
        return None;
    }
    let mut i = 0;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i <= 2
        && i + 4 <= bytes.len()
        && bytes[i] == b' '
        && bytes[i + 1].is_ascii_digit()
        && bytes[i + 2].is_ascii_digit()
        && bytes[i + 3].is_ascii_digit()
        && (i + 4 == bytes.len() || !bytes[i + 4].is_ascii_digit())
    {
        i += 4;
    }
    let raw = s[..i].replace(' ', "");
    let val = raw.parse::<f64>().ok()?;
    Some((val, trimmed_start + i))
}

/// Extrait la fourchette annuelle estimée de facture énergétique DPE (€ / an) depuis un texte
/// SeLoger / Leboncoin / description ALUR (ex: `entre 590 et 810 €/an`, `entre 1 030 et 1 440 € / an`).
pub fn extract_energy_bill_from_text(raw: &str) -> Option<(Decimal, Decimal)> {
    let norm = normalize_text_spaces(raw);
    let low = norm.to_lowercase();
    let anchors = [
        "estimation de la facture énergétique",
        "estimation de la facture energetique",
        "facture énergétique",
        "facture energetique",
        "dépenses annuelles d'énergie",
        "depenses annuelles d'energie",
        "dépenses théoriques annuelles d'énergie",
        "depenses theoriques annuelles d'energie",
        "coût annuel d'énergie",
        "cout annuel d'energie",
    ];

    for anchor in anchors {
        let mut offset = 0;
        while let Some(pos) = low[offset..].find(anchor) {
            let start = offset + pos + anchor.len();
            let end = (start + 150).min(low.len());
            let mut safe_end = end;
            while safe_end > start && !low.is_char_boundary(safe_end) {
                safe_end -= 1;
            }
            let win = &low[start..safe_end];
            let range_start = win
                .find("entre ")
                .map(|i| i + "entre ".len())
                .or_else(|| win.find(" de ").map(|i| i + " de ".len()));
            if let Some(rs) = range_start {
                let after_kw = &win[rs..];
                if let Some((lo, consumed1)) = parse_french_number_prefix(after_kw) {
                    let rest = after_kw[consumed1..]
                        .trim_start()
                        .trim_start_matches('€')
                        .trim_start();
                    let sep_len = if rest.starts_with("et ") {
                        3
                    } else if rest.starts_with("à ") {
                        "à ".len()
                    } else if rest.starts_with("a ") {
                        2
                    } else if rest.starts_with('-') {
                        1
                    } else if rest.starts_with('–') {
                        '–'.len_utf8()
                    } else {
                        0
                    };
                    if sep_len > 0 {
                        let after_sep = &rest[sep_len..];
                        if let Some((hi, consumed2)) = parse_french_number_prefix(after_sep) {
                            let tail = after_sep[consumed2..].trim_start();
                            if tail.starts_with('€')
                                && lo >= 150.0
                                && hi >= lo
                                && hi <= 6000.0
                                && hi <= lo * 3.5
                            {
                                return Some((
                                    Decimal::from(lo.round() as i64),
                                    Decimal::from(hi.round() as i64),
                                ));
                            }
                        }
                    }
                }
            }
            offset = start;
        }
    }
    None
}

/// Extrait les charges de copropriété mensuelles (€ / mois) depuis une description ou fiche portail.
pub fn extract_monthly_copro_from_text(raw: &str) -> Option<Decimal> {
    let norm = normalize_text_spaces(raw);
    let low = norm.to_lowercase();
    let anchors: &[(&str, &str)] = &[
        ("charges annuelles de copropriété", "annual"),
        ("charges annuelles de copropriete", "annual"),
        ("quote-part annuelle", "annual"),
        ("quote-part du budget prévisionnel", "annual"),
        ("quote-part du budget previsionnel", "annual"),
        ("montant moyen annuel de la quote-part", "annual"),
        ("charges mensuelles de copropriété", "monthly"),
        ("charges mensuelles de copropriete", "monthly"),
        ("charges mensuelles", "monthly"),
        ("charges courantes de copropriété", "auto"),
        ("charges courantes de copropriete", "auto"),
        ("charges de copropriété", "auto"),
        ("charges de copropriete", "auto"),
    ];

    for (anchor, hint) in anchors {
        let mut offset = 0;
        while let Some(pos) = low[offset..].find(anchor) {
            let start = offset + pos + anchor.len();
            let win = &low[start..];
            if let Some((amt, after_idx)) = parse_next_euro_amount(win, 75) {
                let tail_end = (after_idx + 45).min(win.len());
                let mut safe_tail_end = tail_end;
                while safe_tail_end > after_idx && !win.is_char_boundary(safe_tail_end) {
                    safe_tail_end -= 1;
                }
                let tail = win[after_idx..safe_tail_end].trim_start();

                // 1. Format explicite double : "1 455 € soit 121 €/mois"
                if let Some(soit_pos) = tail.find("soit ") {
                    let after_soit = &tail[soit_pos + 5..];
                    if let Some((mo_amt, mo_after)) = parse_next_euro_amount(after_soit, 30) {
                        let mo_tail = after_soit[mo_after..].trim_start();
                        if (mo_tail.starts_with("/mois")
                            || mo_tail.starts_with("/ mois")
                            || mo_tail.starts_with("par mois")
                            || mo_tail.starts_with("mensuel"))
                            && (20.0..=900.0).contains(&mo_amt)
                        {
                            return Some(Decimal::from(mo_amt.round() as i64));
                        }
                    }
                }

                // 2. Unité explicite après € ou libellé explicite
                let is_annual = *hint == "annual"
                    || tail.starts_with("/an")
                    || tail.starts_with("/ an")
                    || tail.starts_with("par an")
                    || tail.starts_with("annuel");
                let is_quarterly = tail.starts_with("/trim")
                    || tail.starts_with("/ trim")
                    || tail.starts_with("par trim");
                let is_monthly = *hint == "monthly"
                    || tail.starts_with("/mois")
                    || tail.starts_with("/ mois")
                    || tail.starts_with("par mois")
                    || tail.starts_with("mensuel");

                if is_annual && (240.0..=10800.0).contains(&amt) {
                    return Some(Decimal::from((amt / 12.0).round() as i64));
                }
                if is_quarterly && (60.0..=2700.0).contains(&amt) {
                    return Some(Decimal::from((amt / 3.0).round() as i64));
                }
                if is_monthly && (20.0..=900.0).contains(&amt) {
                    return Some(Decimal::from(amt.round() as i64));
                }
                if *hint == "auto" {
                    if (650.0..=9000.0).contains(&amt) {
                        return Some(Decimal::from((amt / 12.0).round() as i64));
                    }
                    if (30.0..=450.0).contains(&amt) {
                        return Some(Decimal::from(amt.round() as i64));
                    }
                }
            }
            offset = start;
        }
    }
    None
}

/// Extrait la taxe foncière annuelle (€ / an) sans jamais confondre l'année (`2025`) avec le montant.
pub fn extract_annual_tax_from_text(raw: &str) -> Option<Decimal> {
    let norm = normalize_text_spaces(raw);
    let low = norm.to_lowercase();
    for anchor in ["taxe foncière", "taxe fonciere"] {
        let mut offset = 0;
        while let Some(pos) = low[offset..].find(anchor) {
            let start = offset + pos + anchor.len();
            let mut slice = &low[start..];
            for stop in ["charges", "copro", "loyer", "facture"] {
                if let Some(stop_pos) = slice.find(stop) {
                    slice = &slice[..stop_pos];
                }
            }
            if let Some((amt, _)) = parse_next_euro_amount(slice, 55) {
                if (200.0..=5500.0).contains(&amt) {
                    return Some(Decimal::from(amt.round() as i64));
                }
            }
            offset = start;
        }
    }
    None
}

/// Extrait l'année de construction du bâtiment (ex: "Année de construction : 1968", "Immeuble de 1930", "Construit en 1974")
/// depuis un texte ou une description, en évitant les faux positifs (taxe foncière 2025, DPE 2024, RE 2020, loi Alur 2014).
pub fn extract_construction_year_from_text(raw: &str) -> Option<u16> {
    let lower = raw.to_lowercase();
    let anchors = [
        "année de construction",
        "annee de construction",
        "année construction",
        "annee construction",
        "construit en",
        "construite en",
        "construction en",
        "construction :",
        "bâti en",
        "bati en",
        "immeuble construit",
        "immeuble datant de",
        "immeuble de ",
        "immeuble des années ",
        "immeuble des annees ",
        "résidence construite",
        "residence construite",
        "résidence de ",
        "residence de ",
        "copropriété construite",
        "copropriete construite",
        "copropriété de ",
        "copropriete de ",
        "datant de ",
    ];

    for anchor in anchors {
        let mut offset = 0usize;
        while let Some(pos) = lower[offset..].find(anchor) {
            let start = offset + pos + anchor.len();
            let tail = &lower[start..];
            let max_end = tail
                .char_indices()
                .nth(48)
                .map(|(i, _)| i)
                .unwrap_or(tail.len());
            let mut slice = &tail[..max_end];
            // Coupe au premier changement de phrase ou de rubrique explicite
            for stop in [".", ";", "€", "m²", "m2", "kwh", "dpe", "taxe"] {
                if let Some(p) = slice.find(stop) {
                    slice = &slice[..p];
                }
            }
            let bytes = slice.as_bytes();
            let mut i = 0usize;
            while i + 4 <= bytes.len() {
                if bytes[i..i + 4].iter().all(|b| b.is_ascii_digit()) {
                    let prev_ok = i == 0 || !bytes[i - 1].is_ascii_digit();
                    let next_ok = i + 4 == bytes.len() || !bytes[i + 4].is_ascii_digit();
                    if prev_ok && next_ok {
                        if let Ok(year) = slice[i..i + 4].parse::<u16>() {
                            if (1800..=2030).contains(&year) {
                                return Some(year);
                            }
                        }
                    }
                    i += 4;
                } else {
                    i += 1;
                }
            }
            offset = start;
        }
    }
    None
}

/// Extrait le système de chauffage normalisé (mode + énergie, ex: "Collectif · Gaz", "Individuel · Électricité",
/// "Collectif · Chauffage urbain") depuis un texte d'annonce ou une description.
pub fn extract_heating_from_text(raw: &str) -> Option<String> {
    let lower = raw.to_lowercase();
    let norm = lower
        .replace(['é', 'è', 'ê'], "e")
        .replace('à', "a")
        .replace('ô', "o")
        .replace('î', "i")
        .replace('û', "u")
        .replace('ç', "c");

    let mut mode: Option<&'static str> = None;
    let mut energy: Option<&'static str> = None;

    let anchors = [
        "type de chauffage",
        "mode de chauffage",
        "systeme de chauffage",
        "sources d'energie",
        "source d'energie",
        "chauffage",
        "chaudiere",
        "radiateur",
        "convecteur",
        "pompe a chaleur",
        "reseau de chaleur",
        "cpcu",
        "geothermie",
        "plancher chauffant",
        "tout electrique",
    ];

    for anchor in anchors {
        let mut offset = 0usize;
        while let Some(pos) = norm[offset..].find(anchor) {
            let abs = offset + pos;
            let ctx_start = norm[..abs]
                .char_indices()
                .rev()
                .nth(18)
                .map(|(i, _)| i)
                .unwrap_or(0);
            let tail = &norm[abs..];
            let max_end = tail
                .char_indices()
                .nth(75)
                .map(|(i, _)| i)
                .unwrap_or(tail.len());
            let mut forward = &tail[..max_end];
            // Ne pas déborder sur l'eau chaude ou la phrase suivante
            for stop in [
                ".",
                ";",
                "eau chaude",
                "ecs",
                "diagnostic",
                "dpe",
                "charges",
            ] {
                if let Some(p) = forward.find(stop) {
                    if p > 4 {
                        forward = &forward[..p];
                    }
                }
            }
            let window = format!("{} {}", &norm[ctx_start..abs], forward);

            if mode.is_none() {
                if window.contains("mixte") {
                    mode = Some("Mixte");
                } else if window.contains("collectif")
                    || window.contains("collective")
                    || window.contains("central")
                {
                    mode = Some("Collectif");
                } else if window.contains("individuel")
                    || window.contains("individuelle")
                    || window.contains("autonome")
                {
                    mode = Some("Individuel");
                }
            }

            if energy.is_none() {
                if window.contains("urbain")
                    || window.contains("reseau de chaleur")
                    || window.contains("cpcu")
                    || window.contains("geothermie")
                {
                    energy = Some("Chauffage urbain");
                } else if window.contains("pompe a chaleur")
                    || window.contains("pac air")
                    || window.contains("pac eau")
                {
                    energy = Some("Pompe à chaleur");
                } else if window.contains("fioul")
                    || window.contains("fuel")
                    || window.contains("mazout")
                {
                    energy = Some("Fioul");
                } else if window.contains("bois")
                    || window.contains("granule")
                    || window.contains("pellet")
                    || window.contains("poele")
                {
                    energy = Some("Bois");
                } else if window.contains("gaz") {
                    energy = Some("Gaz");
                } else if window.contains("electri")
                    || window.contains("convecteur")
                    || window.contains("inertie")
                    || window.contains("rayonnant")
                    || window.contains("tout electrique")
                {
                    energy = Some("Électricité");
                }
            }

            if mode.is_some() && energy.is_some() {
                break;
            }
            offset = abs + anchor.len();
        }
        if mode.is_some() && energy.is_some() {
            break;
        }
    }

    match (mode, energy) {
        (Some(m), Some(e)) => Some(format!("{} · {}", m, e)),
        (Some(m), None) => Some(m.to_string()),
        (None, Some(e)) => Some(e.to_string()),
        (None, None) => None,
    }
}

fn canonicalize_property_condition(raw: &str) -> Option<String> {
    let cleaned = raw
        .trim()
        .trim_matches(|c: char| matches!(c, ':' | '-' | '–' | '•' | '.' | ',' | ';'));
    if cleaned.is_empty() || cleaned.chars().count() > 64 {
        return None;
    }
    let low = cleaned
        .to_lowercase()
        .replace(['é', 'è', 'ê', 'ë'], "e")
        .replace(['à', 'â', 'ä'], "a")
        .replace(['î', 'ï'], "i")
        .replace(['ô', 'ö'], "o")
        .replace(['ù', 'û', 'ü'], "u");

    // Rejette explicitement les libellés légaux/administratifs qui commencent par "État ..."
    if low.contains("risques")
        || low.contains("pollution")
        || low.contains("georisques")
        || low.contains("hypothec")
        || low.contains("descriptif")
        || low.contains("futur")
        || low.contains("parasit")
        || low.contains("lieux")
        || low.contains("civil")
    {
        return None;
    }

    if low.contains("renovation necessaire")
        || low.contains("renovation complete")
        || low.contains("renovation totale")
        || low.contains("renovation integrale")
    {
        return Some("Rénovation nécessaire".to_string());
    }
    if low.contains("a renover")
        || low.contains("travaux a prevoir")
        || low.contains("gros travaux")
        || low.contains("a refaire")
        || low.contains("renovation a prevoir")
        || low.contains("renovation lourde")
        || low.contains("travaux de renovation")
    {
        return Some("Travaux à prévoir".to_string());
    }
    if low.contains("mauvais etat") || low.contains("vetuste") || low.contains("delabre") {
        return Some("Mauvais état".to_string());
    }
    if low.contains("a rafraichir")
        || low.contains("rafraichissement")
        || low.contains("petits travaux")
        || low.contains("travaux legers")
    {
        return Some("À rafraîchir".to_string());
    }
    if low.contains("etat moyen") || low.contains("etat correct") || low == "moyen" {
        return Some("État moyen".to_string());
    }
    if low.contains("refait a neuf")
        || low.contains("entierement renove")
        || low.contains("renove a neuf")
        || low == "renove"
    {
        return Some("Refait à neuf".to_string());
    }
    if low.contains("tres bon") || low.contains("excellent") || low.contains("comme neuf") {
        return Some("Très bon état".to_string());
    }
    if low.contains("bon etat") || low == "bon" {
        return Some("Bon état".to_string());
    }
    if low == "neuf" || low == "etat neuf" {
        return Some("Neuf".to_string());
    }
    None
}

/// Extrait l'état du bien (ex: bloc SeLoger « Performance énergétique → État : Rénovation nécessaire »,
/// ou champ Leboncoin « État général : Travaux à prévoir ») en ignorant les faux positifs légaux
/// (« État des risques », « État futur d'achèvement », etc.).
/// Valeur d'une ligne « Libellé : valeur » (séparateur `:`, `-` ou `–`), sans espaces autour.
/// Le séparateur est sauté selon sa longueur réelle : `–` occupe 3 octets en UTF-8.
fn value_after_label_separator(line: &str) -> Option<&str> {
    let (idx, sep) = line
        .char_indices()
        .find(|(_, c)| matches!(c, ':' | '-' | '–'))?;
    Some(line[idx + sep.len_utf8()..].trim())
}

pub fn extract_property_condition_from_text(raw: &str) -> Option<String> {
    let lines: Vec<&str> = raw
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();

    for (idx, line) in lines.iter().enumerate() {
        let low = line
            .to_lowercase()
            .replace(['é', 'è', 'ê', 'ë'], "e")
            .replace(['à', 'â', 'ä'], "a");

        // 1. Ligne libellé seule (format SeLoger : "État" puis ligne suivante "Rénovation nécessaire")
        if matches!(
            low.trim_end_matches(':').trim(),
            "etat" | "etat du bien" | "etat general" | "etat interieur"
        ) {
            if let Some(next_line) = lines.get(idx + 1) {
                if let Some(canon) = canonicalize_property_condition(next_line) {
                    return Some(canon);
                }
            }
            continue;
        }

        // 2. Ligne "État : <valeur>" ou "État du bien : <valeur>" ou "État général : <valeur>"
        for prefix in ["etat du bien", "etat general", "etat interieur", "etat"] {
            if let Some(rest) = low.strip_prefix(prefix) {
                let rest_trim = rest.trim_start();
                if rest_trim.starts_with(':')
                    || rest_trim.starts_with('-')
                    || rest_trim.starts_with('–')
                {
                    // Extrait la portion originale correspondante après le séparateur
                    if let Some(val) = value_after_label_separator(line) {
                        if let Some(canon) = canonicalize_property_condition(val) {
                            return Some(canon);
                        }
                    }
                }
            }
        }
    }

    // 3. Repli prudent sur la description libre : uniquement mentions explicites de rénovation / travaux
    let norm = raw
        .to_lowercase()
        .replace(['é', 'è', 'ê', 'ë'], "e")
        .replace(['à', 'â', 'ä'], "a")
        .replace(['î', 'ï'], "i")
        .replace(['ô', 'ö'], "o");

    if norm.contains("renovation necessaire")
        || norm.contains("renovation complete a prevoir")
        || norm.contains("renovation totale a prevoir")
    {
        return Some("Rénovation nécessaire".to_string());
    }
    if !norm.contains("sans travaux")
        && !norm.contains("aucun travaux")
        && !norm.contains("pas de travaux")
        && (norm.contains("travaux de renovation a prevoir")
            || norm.contains("gros travaux a prevoir")
            || norm.contains("appartement a renover")
            || norm.contains("bien a renover")
            || norm.contains("a renover entierement")
            || norm.contains("a renover completement"))
    {
        return Some("Travaux à prévoir".to_string());
    }
    if norm.contains("a rafraichir") || norm.contains("rafraichissement a prevoir") {
        return Some("À rafraîchir".to_string());
    }

    None
}

/// Extrait la redevance foncière mensuelle BRS (€/mois) depuis le texte d'une annonce :
/// - Mensuelle directe : "Redevance foncière : 85 €/mois", "Redevance mensuelle OFS : 72,50 €"
/// - Au m²/mois : "Redevance : 1,85 €/m²/mois" -> multipliée automatiquement par `surface_m2`
/// - Annuelle : "Redevance BRS annuelle : 960 €/an" -> divisée par 12
pub fn extract_monthly_brs_fee_from_text(raw: &str, surface_m2: f64) -> Option<Decimal> {
    let lower = raw.to_lowercase();
    let anchors = [
        "redevance foncière mensuelle",
        "redevance fonciere mensuelle",
        "redevance mensuelle brs",
        "redevance mensuelle ofs",
        "redevance mensuelle",
        "redevance foncière annuelle",
        "redevance fonciere annuelle",
        "redevance annuelle",
        "redevance foncière",
        "redevance fonciere",
        "redevance brs",
        "redevance ofs",
        "redevance bail réel",
        "redevance bail reel",
        "loyer foncier",
        "loyer du terrain",
        "redevance :",
        "redevance de ",
    ];

    for anchor in anchors {
        let mut offset = 0usize;
        while let Some(pos) = lower[offset..].find(anchor) {
            let start = offset + pos + anchor.len();
            let tail = &lower[start..];
            let max_end = tail
                .char_indices()
                .nth(70)
                .map(|(i, _)| i)
                .unwrap_or(tail.len());
            let mut slice = &tail[..max_end];
            if let Some(nl) = slice.find('\n') {
                if nl > 28 {
                    slice = &slice[..nl];
                }
            }
            if let Some((amt, after_euro)) = parse_next_euro_amount(slice, 50) {
                let after = slice[after_euro..].trim_start();
                let is_per_m2 = after.starts_with("/m2")
                    || after.starts_with("/m²")
                    || after.starts_with("/ m2")
                    || after.starts_with("/ m²")
                    || after.starts_with("par m2")
                    || after.starts_with("par m²")
                    || after.starts_with("au m2")
                    || after.starts_with("au m²");
                let is_annual = anchor.contains("annuelle")
                    || after.starts_with("/an")
                    || after.starts_with("/ an")
                    || after.starts_with("par an")
                    || after.starts_with("annuel");

                if is_per_m2 && (0.4..=6.5).contains(&amt) {
                    let surf = if surface_m2.is_finite() && surface_m2 >= 15.0 {
                        surface_m2
                    } else {
                        42.0
                    };
                    let monthly = amt * surf;
                    if (15.0..=500.0).contains(&monthly) {
                        return Some(Decimal::from_i128_with_scale(
                            (monthly * 100.0).round() as i128,
                            2,
                        ));
                    }
                } else if is_annual && (200.0..=5400.0).contains(&amt) {
                    let monthly = amt / 12.0;
                    return Some(Decimal::from_i128_with_scale(
                        (monthly * 100.0).round() as i128,
                        2,
                    ));
                } else if (15.0..=450.0).contains(&amt) {
                    return Some(Decimal::from_i128_with_scale(
                        (amt * 100.0).round() as i128,
                        2,
                    ));
                }
            }
            offset = start;
        }
    }
    None
}

fn normalize_eligibility_tag(raw: &str) -> Option<String> {
    let clean = raw.trim();
    if clean.is_empty() || clean.chars().count() > 40 {
        return None;
    }
    let low = clean
        .to_lowercase()
        .replace(['é', 'è', 'ê'], "e")
        .replace('à', "a");
    if low.contains("tva 5,5") || low.contains("tva 5.5") || low.contains("tva reduite") {
        return Some("TVA 5,5%".to_string());
    }
    if low == "brs" || low.contains("bail reel solidaire") {
        return Some("BRS".to_string());
    }
    if low == "ptz" || low.contains("pret a taux zero") {
        return Some("PTZ".to_string());
    }
    if low == "lmnp" {
        return Some("LMNP".to_string());
    }
    if low == "lli" || low.contains("logement locatif intermediaire") {
        return Some("LLI".to_string());
    }
    if low.contains("jeanbrun") {
        return Some("Jeanbrun".to_string());
    }
    if low.contains("pinel") {
        return Some("Pinel".to_string());
    }
    if low.contains("re 2020") || low.contains("re2020") {
        return Some("RE 2020".to_string());
    }
    if low.contains("nf habitat") {
        return Some("NF Habitat".to_string());
    }
    if low.contains("denormandie") {
        return Some("Denormandie".to_string());
    }
    if low.contains("malraux") {
        return Some("Malraux".to_string());
    }
    Some(clean.to_string())
}

pub fn extract_delivery_date_from_text(raw: &str) -> Option<String> {
    let lines: Vec<&str> = raw
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    for (idx, line) in lines.iter().enumerate() {
        let low = line.to_lowercase();
        if low.trim_end_matches(':').trim() == "livraison"
            || low.trim_end_matches(':').trim() == "date de livraison"
        {
            if let Some(next) = lines.get(idx + 1) {
                if next.chars().count() >= 3 && next.chars().count() <= 45 {
                    return Some((*next).to_string());
                }
            }
        } else if let Some(rest) = low
            .strip_prefix("livraison")
            .or_else(|| low.strip_prefix("date de livraison"))
        {
            let trimmed = rest.trim_start();
            if trimmed.starts_with(':') || trimmed.starts_with('-') || trimmed.starts_with('–') {
                if let Some(val) = value_after_label_separator(line) {
                    if val.chars().count() >= 3 && val.chars().count() <= 45 {
                        return Some(val.to_string());
                    }
                }
            }
        }
    }
    None
}

pub fn extract_construction_stage_from_text(raw: &str) -> Option<String> {
    let lines: Vec<&str> = raw
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    for (idx, line) in lines.iter().enumerate() {
        let low = line.to_lowercase();
        if low.trim_end_matches(':').trim() == "avancement" {
            if let Some(next) = lines.get(idx + 1) {
                if next.chars().count() >= 3 && next.chars().count() <= 45 {
                    return Some((*next).to_string());
                }
            }
        } else if let Some(rest) = low.strip_prefix("avancement") {
            let trimmed = rest.trim_start();
            if trimmed.starts_with(':') || trimmed.starts_with('-') || trimmed.starts_with('–') {
                if let Some(val) = value_after_label_separator(line) {
                    if val.chars().count() >= 3 && val.chars().count() <= 45 {
                        return Some(val.to_string());
                    }
                }
            }
        }
    }
    None
}

pub fn extract_eligibility_tags_from_text(raw: &str) -> Vec<String> {
    let mut tags: Vec<String> = Vec::new();
    let lines: Vec<&str> = raw
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    for (idx, line) in lines.iter().enumerate() {
        let low = line.to_lowercase().replace(['é', 'è', 'ê'], "e");
        let block = if low.trim_end_matches(':').trim() == "eligibilite"
            || low.trim_end_matches(':').trim() == "dispositifs"
        {
            lines
                .iter()
                .skip(idx + 1)
                .take(6)
                .copied()
                .collect::<Vec<_>>()
                .join(" | ")
        } else if let Some(rest) = low.strip_prefix("eligibilite") {
            if rest.trim_start().starts_with(':') {
                line.split_once(':')
                    .map(|(_, r)| r.to_string())
                    .unwrap_or_default()
            } else {
                continue;
            }
        } else {
            continue;
        };

        let low_b = block
            .to_lowercase()
            .replace(['é', 'è', 'ê'], "e")
            .replace('à', "a");
        for (needle, label) in [
            ("tva 5,5", "TVA 5,5%"),
            ("tva 5.5", "TVA 5,5%"),
            ("tva reduite", "TVA 5,5%"),
            ("bail reel solidaire", "BRS"),
            ("lmnp", "LMNP"),
            ("jeanbrun", "Jeanbrun"),
            ("pinel", "Pinel"),
            ("re 2020", "RE 2020"),
            ("re2020", "RE 2020"),
            ("nf habitat", "NF Habitat"),
            ("denormandie", "Denormandie"),
            ("malraux", "Malraux"),
        ] {
            if low_b.contains(needle) && !tags.iter().any(|t| t == label) {
                tags.push(label.to_string());
            }
        }
        if contains_ascii_word(&low_b, "brs") && !tags.iter().any(|t| t == "BRS") {
            tags.push("BRS".to_string());
        }
        if contains_ascii_word(&low_b, "ptz") && !tags.iter().any(|t| t == "PTZ") {
            tags.push("PTZ".to_string());
        }
        if contains_ascii_word(&low_b, "lli") && !tags.iter().any(|t| t == "LLI") {
            tags.push("LLI".to_string());
        }
        if !tags.is_empty() {
            break;
        }
    }
    tags
}

/// Résultat de la fusion d'une capture dans une fiche existante.
struct CaptureMerge {
    price_dropped: bool,
    /// Un indice d'adresse s'est ajouté : la localisation mérite d'être recalculée.
    geo_needs_refresh: bool,
    /// Charge utile équivalente à la fiche fusionnée (pour la validation T2 et la localisation).
    merged_synth: IngestListingPayload,
}

/// Fusionne une capture (nouvelle, ou une fiche en double déjà en base) dans `prev` : prix le plus bas, URL ajoutée aux
/// sources, champs manquants complétés, lots réunis par portail, formule la plus précise. `observed_at` date
/// l'observation de prix d'une nouvelle capture ; `None` pour une fusion de fiches existantes.
fn merge_capture_into_listing(
    prev: &mut Listing,
    payload: &IngestListingPayload,
    incoming_lots: &[ListingLot],
    tax_is_estimated: bool,
    observed_at: Option<chrono::DateTime<Utc>>,
) -> CaptureMerge {
    let mut dropped = false;
    // Fiche Logic-Immo Neuf enregistrée avec le lieu du promoteur (avant la v0.8.6) : lieu repris de son URL, et
    // localisation à recalculer sans les coordonnées lues avec ce lieu.
    let own_fix = apply_logic_immo_url_location(
        prev.url.as_deref(),
        &mut prev.postal_code,
        &mut prev.commune,
        &mut prev.raw_address,
    );
    if own_fix.contradicted {
        prev.geo.coord = None;
        prev.geo.confidence = maxence_immo_domain::AddressConfidence::Approximate;
    }
    // Prix et surface affichés AVANT la fusion : le T2 de la fiche, s'il devient un lot (voir plus bas)
    let (prev_headline_price, prev_headline_surface) = (prev.price, prev.surface_m2);
    if payload.price > Decimal::ZERO {
        // Une baisse se mesure portail par portail : le prix plus bas d'une autre agence ou d'un autre portail
        // complète la fiche (prix le plus bas retenu) sans être une « baisse de prix ».
        let last_from_source = prev
            .price_history
            .iter()
            .rev()
            .find(|e| e.source == payload.source_portal)
            .map(|e| e.price);
        dropped = last_from_source.is_some_and(|last| payload.price < last);
        // Une nouvelle capture est une observation datée ; la fusion de deux fiches déjà en base réunit plutôt
        // leurs historiques (voir `absorb_listing`).
        if let Some(observed_at) = observed_at.filter(|_| {
            headline_is_reliable(
                payload.url.as_deref(),
                incoming_lots.len(),
                payload.property_type,
            )
        }) {
            if last_from_source != Some(payload.price) {
                prev.price_history.push(PriceHistoryEntry {
                    price: payload.price,
                    observed_at,
                    source: payload.source_portal.clone(),
                });
            }
        }
        // On conserve le prix le plus bas observé entre agences, pour le MÊME logement : en neuf, le prix d'un autre
        // lot (autre surface) ne remplace jamais celui affiché (les lots sont réunis plus bas).
        let incoming_reliable = headline_is_reliable(
            payload.url.as_deref(),
            incoming_lots.len(),
            payload.property_type,
        );
        let both_ancien = prev.property_type == maxence_immo_domain::PropertyType::Ancien
            && payload.property_type == maxence_immo_domain::PropertyType::Ancien;
        if payload.price < prev.price
            && incoming_reliable
            && (both_ancien || surfaces_comparable(prev.surface_m2, payload.surface_m2))
        {
            prev.price = payload.price;
        }
    }
    if let Some(u) = payload.url.as_ref() {
        if prev.url.as_deref() != Some(u.as_str()) && !prev.alternate_urls.contains(u) {
            prev.alternate_urls.push(u.clone());
        }
    }
    // Enrichissement des champs manquants ou moins précis si la nouvelle capture est meilleure
    let mut geo_needs_refresh = own_fix.changed;
    let prev_is_resolved = matches!(
        prev.geo.confidence,
        maxence_immo_domain::AddressConfidence::Exact
            | maxence_immo_domain::AddressConfidence::AdemeResolved
    );
    // Lots du programme : la dernière capture d'un portail remplace les lots de CE portail (lots vendus retirés, prix
    // mis à jour) ; ceux vus sur un autre portail restent.
    // Une fiche sans lots détaillés compte son T2 affiché comme un lot dès qu'elle rejoint une fiche qui en a : le
    // programme affiche alors le T2 le moins cher de tous les portails.
    let prev_headline_reliable =
        headline_is_reliable(prev.url.as_deref(), prev.lots.len(), prev.property_type);
    let mut incoming_lots: Vec<ListingLot> = incoming_lots.to_vec();
    let incoming_portal_known = prev.lots.iter().any(|l| {
        l.source_portal
            .as_deref()
            .unwrap_or(prev.source_portal.as_str())
            .trim()
            .eq_ignore_ascii_case(payload.source_portal.trim())
    });
    if incoming_lots.is_empty() && !prev.lots.is_empty() && !incoming_portal_known {
        incoming_lots.extend(headline_lot(
            payload.property_type,
            payload.url.as_deref(),
            payload.rooms,
            payload.price,
            payload.surface_m2,
            payload.floor.as_deref(),
            &payload.source_portal,
        ));
    }
    if !incoming_lots.is_empty() && prev.lots.is_empty() {
        let seed = headline_lot(
            prev.property_type,
            prev.url.as_deref(),
            prev.rooms,
            prev_headline_price,
            prev_headline_surface,
            prev.floor.as_deref(),
            &prev.source_portal,
        );
        prev.lots.extend(seed);
    }
    if !incoming_lots.is_empty() {
        let before = prev.lots.clone();
        prev.lots = merge_programme_lots(
            &prev.lots,
            &prev.source_portal,
            &incoming_lots,
            &payload.source_portal,
        );
        // Programme : une « baisse de prix » est un lot déjà connu devenu moins cher, pas le lot d'appel d'un autre
        // portail ou un autre lot plus petit.
        dropped = programme_lot_price_dropped(&before, &prev.source_portal, &prev.lots);
    }
    // Fiche au prix « à partir de » non fiable (Logic-Immo avant la v0.8.6) : le T2 fiable de l'autre portail le
    // remplace.
    if prev.lots.is_empty()
        && !prev_headline_reliable
        && payload.price > Decimal::ZERO
        && headline_is_reliable(
            payload.url.as_deref(),
            incoming_lots.len(),
            payload.property_type,
        )
    {
        prev.price = payload.price;
        prev.surface_m2 = payload.surface_m2;
        if payload.floor.is_some() {
            prev.floor = payload.floor.clone();
        }
        if payload.rooms.is_some() {
            prev.rooms = payload.rooms;
        }
        prev.title = payload.title.clone();
    }
    if property_type_specificity(payload.property_type)
        > property_type_specificity(prev.property_type)
    {
        prev.property_type = payload.property_type;
    }
    if is_junk_commune_name(&prev.commune) && !is_junk_commune_name(&payload.commune) {
        prev.commune = payload.commune.clone();
        geo_needs_refresh = true;
    }
    let postal_improved = (!is_valid_french_postal(&prev.postal_code)
        || (commune_for_postal_code(&prev.postal_code).is_none()
            && commune_for_postal_code(&payload.postal_code).is_some()))
        && is_valid_french_postal(&payload.postal_code);
    if postal_improved {
        prev.postal_code = payload.postal_code.clone();
        if !is_junk_commune_name(&payload.commune) {
            prev.commune = payload.commune.clone();
        }
        geo_needs_refresh = true;
    }
    if prev.title.len() > 92 || prev.title.contains("€/m²") {
        prev.title = payload.title.clone();
    }
    if prev.dpe_letter.is_none() && payload.dpe_letter.is_some() {
        prev.dpe_letter = payload.dpe_letter.as_ref().map(|s| s.trim().to_uppercase());
        geo_needs_refresh = true;
    }
    if prev.dpe_kwh.is_none() && payload.dpe_kwh.is_some() {
        prev.dpe_kwh = payload.dpe_kwh;
        geo_needs_refresh = true;
    }
    if prev.ges_letter.is_none() && payload.ges_letter.is_some() {
        prev.ges_letter = payload.ges_letter.as_ref().map(|s| s.trim().to_uppercase());
        if !prev_is_resolved {
            geo_needs_refresh = true;
        }
    }
    if prev.ges_kg.is_none() && payload.ges_kg.is_some() {
        prev.ges_kg = payload.ges_kg;
        geo_needs_refresh = true;
    }
    if prev.dpe_number.is_none() && payload.dpe_number.is_some() {
        prev.dpe_number = payload.dpe_number.clone();
        geo_needs_refresh = true;
    }
    if prev.dpe_date.is_none() && payload.dpe_date.is_some() {
        prev.dpe_date = payload.dpe_date.clone();
    }
    if prev.rooms.is_none() && payload.rooms.is_some() {
        prev.rooms = payload.rooms;
    }
    if prev.bedrooms.is_none() && payload.bedrooms.is_some() {
        prev.bedrooms = payload.bedrooms;
    }
    if prev.floor.is_none() && payload.floor.is_some() {
        prev.floor = payload.floor.clone();
        if !prev_is_resolved {
            geo_needs_refresh = true;
        }
    }
    if prev.construction_year.is_none() && payload.construction_year.is_some() {
        prev.construction_year = payload.construction_year;
        if !prev_is_resolved {
            geo_needs_refresh = true;
        }
    }
    let incoming_heat = payload
        .heating_type
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let prev_heat_len = prev.heating_type.as_deref().map_or(0, str::len);
    if let Some(h) = incoming_heat {
        if prev.heating_type.is_none() || h.len() > prev_heat_len {
            prev.heating_type = Some(h.to_string());
            if !prev_is_resolved {
                geo_needs_refresh = true;
            }
        }
    }
    if prev.property_condition.is_none() && payload.property_condition.is_some() {
        prev.property_condition = payload.property_condition.clone();
    }
    if prev.delivery_date.is_none() && payload.delivery_date.is_some() {
        prev.delivery_date = payload.delivery_date.clone();
    }
    if prev.construction_stage.is_none() && payload.construction_stage.is_some() {
        prev.construction_stage = payload.construction_stage.clone();
    }
    for tag in &payload.eligibility_tags {
        if !prev
            .eligibility_tags
            .iter()
            .any(|t| t.eq_ignore_ascii_case(tag))
        {
            prev.eligibility_tags.push(tag.clone());
        }
    }
    if !prev.has_balcony_or_terrace && payload.has_balcony_or_terrace {
        prev.has_balcony_or_terrace = true;
    }
    if prev.has_elevator.is_none() && payload.has_elevator.is_some() {
        prev.has_elevator = payload.has_elevator;
    }
    if !prev.has_parking && payload.has_parking {
        prev.has_parking = true;
    }
    if prev.monthly_copro_charges.is_none() && payload.monthly_copro_charges.is_some() {
        prev.monthly_copro_charges = payload.monthly_copro_charges;
    }
    if payload.annual_property_tax.is_some()
        && (prev.annual_property_tax.is_none()
            || (prev.annual_property_tax_is_estimated && !tax_is_estimated))
    {
        prev.annual_property_tax = payload.annual_property_tax;
        prev.annual_property_tax_is_estimated = tax_is_estimated;
    }
    if prev.monthly_brs_fee.is_none() && payload.monthly_brs_fee.is_some() {
        prev.monthly_brs_fee = payload.monthly_brs_fee;
    }
    if prev.annual_energy_cost_min.is_none() && payload.annual_energy_cost_min.is_some() {
        prev.annual_energy_cost_min = payload.annual_energy_cost_min;
    }
    if prev.annual_energy_cost_max.is_none() && payload.annual_energy_cost_max.is_some() {
        prev.annual_energy_cost_max = payload.annual_energy_cost_max;
    }
    if prev.description.as_deref().map_or(0, str::len)
        < payload.description.as_deref().map_or(0, str::len)
    {
        prev.description = payload.description.clone();
    }
    if prev.image_url.is_none() && payload.image_url.is_some() {
        prev.image_url = payload.image_url.clone();
    }
    if prev.raw_address.is_none() && payload.raw_address.is_some() {
        prev.raw_address = payload.raw_address.clone();
        geo_needs_refresh = true;
    }
    if payload.coord.is_some()
        && (!prev_is_resolved
            || (prev.geo.confidence != maxence_immo_domain::AddressConfidence::Exact
                && payload.coord_is_exact))
    {
        geo_needs_refresh = true;
    }

    if prev.program_name.is_none() {
        prev.program_name = payload
            .program_name
            .clone()
            .or_else(|| programme_name_from_portal_title(&prev.title))
            .or_else(|| programme_name_from_portal_title(&payload.title));
    }
    // Neuf avec lots : l'annonce affiche toujours le lot le moins cher parmi tous les portails (jamais le prix d'une
    // capture sans lots qui décrirait un autre logement).
    if !prev.lots.is_empty() {
        apply_cheapest_lot_headline(prev);
    }

    // Recalcule l'empreinte et la validation T2 (1 chambre) à partir des champs fusionnés
    let merged_synth = IngestListingPayload {
        lots: Vec::new(),
        crawl_job_id: None,
        program_name: None,
        title: prev.title.clone(),
        url: prev.url.clone(),
        source_portal: prev.source_portal.clone(),
        property_type: prev.property_type,
        price: prev.price,
        surface_m2: prev.surface_m2,
        rooms: prev.rooms,
        bedrooms: prev.bedrooms,
        commune: prev.commune.clone(),
        postal_code: prev.postal_code.clone(),
        raw_address: prev.raw_address.clone(),
        coord: if payload.coord_is_exact || !prev_is_resolved {
            payload.coord.or(prev.geo.coord)
        } else {
            prev.geo.coord
        },
        coord_is_exact: payload.coord_is_exact
            || prev.geo.confidence == maxence_immo_domain::AddressConfidence::Exact,
        dpe_letter: prev.dpe_letter.clone(),
        dpe_kwh: prev.dpe_kwh,
        ges_letter: prev.ges_letter.clone(),
        ges_kg: prev.ges_kg,
        dpe_number: prev.dpe_number.clone(),
        dpe_date: prev.dpe_date.clone(),
        floor: prev.floor.clone(),
        construction_year: prev.construction_year,
        heating_type: prev.heating_type.clone(),
        property_condition: prev.property_condition.clone(),
        delivery_date: prev.delivery_date.clone(),
        construction_stage: prev.construction_stage.clone(),
        eligibility_tags: prev.eligibility_tags.clone(),
        has_balcony_or_terrace: prev.has_balcony_or_terrace,
        has_elevator: prev.has_elevator,
        has_parking: prev.has_parking,
        monthly_copro_charges: prev.monthly_copro_charges,
        annual_property_tax: prev.annual_property_tax,
        monthly_brs_fee: prev.monthly_brs_fee,
        annual_energy_cost_min: prev.annual_energy_cost_min,
        annual_energy_cost_max: prev.annual_energy_cost_max,
        description: prev.description.clone(),
        image_url: prev.image_url.clone(),
    };
    let (merged_1b, merged_1b_note) = evaluate_one_bedroom(&merged_synth);
    prev.is_valid_one_bedroom = merged_1b;
    prev.one_bedroom_note = merged_1b_note;
    prev.fingerprint = compute_dedup_fingerprint(
        &prev.postal_code,
        prev.surface_m2,
        prev.rooms,
        prev.dpe_letter.as_deref(),
    );
    CaptureMerge {
        price_dropped: dropped,
        geo_needs_refresh,
        merged_synth,
    }
}

async fn api_ingest_listing(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Result<Json<IngestResponse>, (StatusCode, String)> {
    let mut payload: IngestListingPayload = serde_json::from_slice(&body)
        .map_err(|e| (StatusCode::BAD_REQUEST, format!("JSON invalide : {}", e)))?;

    if let Some(u) = payload.url.as_deref() {
        payload.url = Some(canonicalize_listing_url(u));
    }

    // Logic-Immo Neuf : extension récente et lots T2 détaillés exigés, puis lieu du programme lu dans l'URL (le texte
    // de la fiche donne aussi l'adresse du promoteur).
    let declared_extension = headers
        .get("x-maxence-extension-version")
        .and_then(|v| v.to_str().ok());
    if let Some(reason) = logic_immo_capture_refusal(&payload, declared_extension) {
        return Err((StatusCode::UNPROCESSABLE_ENTITY, reason));
    }
    let location_fix = apply_logic_immo_url_location(
        payload.url.as_deref(),
        &mut payload.postal_code,
        &mut payload.commune,
        &mut payload.raw_address,
    );
    if location_fix.contradicted {
        payload.coord = None;
        payload.coord_is_exact = false;
    }

    // Normalise les tags d'éligibilité fournis (et complète depuis la description si absents)
    let mut clean_tags: Vec<String> = Vec::new();
    for raw_tag in &payload.eligibility_tags {
        if let Some(norm) = normalize_eligibility_tag(raw_tag) {
            if !clean_tags.iter().any(|t| t.eq_ignore_ascii_case(&norm)) {
                clean_tags.push(norm);
            }
        }
    }
    if clean_tags.is_empty() {
        if let Some(desc) = payload.description.as_deref() {
            clean_tags = extract_eligibility_tags_from_text(desc);
        }
    }
    payload.eligibility_tags = clean_tags;

    let is_manual = payload
        .source_portal
        .eq_ignore_ascii_case("Saisie manuelle");
    if !is_manual {
        let tags_joined = payload.eligibility_tags.join(" ");
        let desc_with_tags = format!(
            "{} {}",
            payload.description.as_deref().unwrap_or(""),
            tags_joined
        );
        payload.property_type = infer_property_type_from_text(
            payload.property_type,
            &payload.title,
            &desc_with_tags,
            payload.url.as_deref(),
            &payload.source_portal,
            payload.construction_year,
        );
    }

    let (clean_commune, clean_postal) = sanitize_commune_and_postal(
        &payload.commune,
        &payload.postal_code,
        payload.url.as_deref(),
    );
    payload.commune = clean_commune;
    if !clean_postal.is_empty() {
        payload.postal_code = clean_postal;
    }

    if !is_manual {
        payload.title = clean_megatitle(
            &payload.title,
            payload.property_type,
            payload.rooms,
            payload.bedrooms,
            payload.surface_m2,
            &payload.commune,
            &payload.postal_code,
        );
    }

    // Extraction serveur complémentaire depuis la description si non déjà fournie par l'extension
    if let Some(desc) = payload.description.as_deref() {
        if payload.monthly_copro_charges.is_none() {
            payload.monthly_copro_charges = extract_monthly_copro_from_text(desc);
        }
        if payload.annual_property_tax.is_none() {
            payload.annual_property_tax = extract_annual_tax_from_text(desc);
        }
        if payload.monthly_brs_fee.is_none() {
            if let Some(brs_fee) = extract_monthly_brs_fee_from_text(desc, payload.surface_m2) {
                payload.monthly_brs_fee = Some(brs_fee);
                if !is_manual {
                    payload.property_type = maxence_immo_domain::PropertyType::NeufBrs;
                }
            }
        }
        if payload.annual_energy_cost_min.is_none() || payload.annual_energy_cost_max.is_none() {
            if let Some((lo, hi)) = extract_energy_bill_from_text(desc) {
                payload.annual_energy_cost_min = Some(lo);
                payload.annual_energy_cost_max = Some(hi);
            }
        }
        if payload.construction_year.is_none() {
            payload.construction_year = extract_construction_year_from_text(desc);
        }
        if payload
            .delivery_date
            .as_deref()
            .map(|s| s.trim().is_empty())
            .unwrap_or(true)
        {
            payload.delivery_date = extract_delivery_date_from_text(desc);
        }
        if payload
            .construction_stage
            .as_deref()
            .map(|s| s.trim().is_empty())
            .unwrap_or(true)
        {
            payload.construction_stage = extract_construction_stage_from_text(desc);
        }
        if payload
            .heating_type
            .as_deref()
            .map(|s| s.trim().is_empty())
            .unwrap_or(true)
        {
            payload.heating_type = extract_heating_from_text(desc);
        }
        if payload
            .property_condition
            .as_deref()
            .map(|s| s.trim().is_empty())
            .unwrap_or(true)
        {
            payload.property_condition = extract_property_condition_from_text(desc);
        }
    }
    payload.delivery_date = payload
        .delivery_date
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    payload.construction_stage = payload
        .construction_stage
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    if let Some(raw_cond) = payload
        .property_condition
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        payload.property_condition =
            Some(canonicalize_property_condition(raw_cond).unwrap_or_else(|| raw_cond.to_string()));
    } else {
        payload.property_condition = None;
    }

    // Fiche ouverte par une collecte assistée : contrôle final de la formule et du plafond de prix avec la
    // classification FINALE de l'application (l'extension a filtré avec la sienne, qui peut différer).
    if let Some(job_id) = payload
        .crawl_job_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let job = {
            let jobs = state.crawl_jobs.read().await;
            jobs.get(job_id).cloned()
        };
        let Some(job) = job else {
            return Err((
                StatusCode::CONFLICT,
                "Collecte inconnue (application redémarrée ?) : fiche non enregistrée.".to_string(),
            ));
        };
        if let Some(reason) = crawl_capture_scope_rejection(&job, payload.url.as_deref()) {
            return Err((StatusCode::UNPROCESSABLE_ENTITY, reason));
        }
        if let Some(reason) = crawl_capture_rejection(&job, payload.property_type, payload.price) {
            return Err((StatusCode::UNPROCESSABLE_ENTITY, reason));
        }
    }
    let clean_lots = sanitize_listing_lots(&payload.lots, &payload.source_portal);
    payload.program_name = sanitize_program_name(payload.program_name.as_deref());
    if payload.program_name.is_none()
        && payload.property_type != maxence_immo_domain::PropertyType::Ancien
    {
        payload.program_name = programme_name_from_portal_title(&payload.title);
    }

    let mut tax_is_estimated = false;
    if payload.annual_property_tax.is_none() && !is_manual && !payload.postal_code.trim().is_empty()
    {
        let tax_info =
            resolve_municipal_taxe_fonciere(&state, &payload.postal_code, &payload.commune).await;
        let (est_annual, _) =
            estimate_annual_property_tax(&tax_info, &payload.postal_code, payload.surface_m2);
        payload.annual_property_tax = Some(Decimal::from(est_annual));
        tax_is_estimated = true;
    }

    let (profile, _) = state.effective_profile().map_err(internal_err)?;
    let baremes = state.storage.get_baremes().map_err(internal_err)?;
    let weights = state.storage.get_weights().map_err(internal_err)?;
    let stations = state.build_stations_with_cache();

    let (is_valid_1b, one_b_note) = evaluate_one_bedroom(&payload);
    let fingerprint = compute_dedup_fingerprint(
        &payload.postal_code,
        payload.surface_m2,
        payload.rooms,
        payload.dpe_letter.as_deref(),
    );

    let mut existing = if let Some(u) = payload.url.as_deref().filter(|s| !s.trim().is_empty()) {
        state.storage.find_listing_by_url(u).map_err(internal_err)?
    } else {
        None
    };

    if existing.is_none() && !payload.postal_code.trim().is_empty() {
        let same_cp = state
            .storage
            .list_listings_by_postal_code(&payload.postal_code)
            .map_err(internal_err)?;
        // Même appartement (règle stricte), sinon même programme neuf publié sur un autre portail : la capture
        // complète la fiche existante au lieu d'en créer une seconde.
        existing = match same_cp
            .iter()
            .position(|cand| is_strict_duplicate(cand, &payload))
            .or_else(|| {
                same_cp
                    .iter()
                    .position(|cand| is_same_programme(cand, &payload))
            }) {
            Some(idx) => same_cp.into_iter().nth(idx),
            None => None,
        };
    }

    // Programme neuf sans lieu sûr : jamais un lieu deviné (l'adresse du promoteur, par exemple). La capture ne fait
    // que compléter la fiche du même programme déjà en base, si une seule fiche répond.
    if existing.is_none()
        && payload.postal_code.trim().is_empty()
        && payload.property_type != maxence_immo_domain::PropertyType::Ancien
        && !is_manual
    {
        let all = state.storage.list_listings().map_err(internal_err)?;
        let mut matches: Vec<Listing> = all
            .into_iter()
            .filter(|cand| is_same_programme_without_location(cand, &payload))
            .collect();
        match matches.len() {
            1 => existing = matches.pop(),
            0 => {
                return Err((
                    StatusCode::UNPROCESSABLE_ENTITY,
                    format!(
                        "Programme {}non enregistré : la fiche ne donne pas le lieu du programme, et aucune fiche du même programme n'existe déjà pour le compléter.",
                        payload
                            .program_name
                            .as_deref()
                            .map(|n| format!("« {} » ", n))
                            .unwrap_or_default()
                    ),
                ))
            }
            n => {
                return Err((
                    StatusCode::UNPROCESSABLE_ENTITY,
                    format!(
                        "Programme non enregistré : la fiche ne donne pas le lieu du programme et {} fiches portent ce nom dans des lieux différents.",
                        n
                    ),
                ))
            }
        }
    }

    let now = Utc::now();
    let (mut listing, created, deduplicated, price_dropped) = if let Some(mut prev) = existing {
        let merge = merge_capture_into_listing(
            &mut prev,
            &payload,
            &clean_lots,
            tax_is_estimated,
            Some(now),
        );
        let geo_needs_refresh = merge.geo_needs_refresh;
        let merged_synth = merge.merged_synth;
        let dropped = merge.price_dropped;
        if geo_needs_refresh {
            let candidate_geo = resolve_listing_geo(
                &state.http,
                &merged_synth,
                &stations,
                profile.walking_speed_kmh,
                profile.max_walk_minutes,
            )
            .await;
            if address_confidence_rank(candidate_geo.confidence)
                >= address_confidence_rank(prev.geo.confidence)
            {
                prev.geo = candidate_geo;
            }
        }
        prev.updated_at = now;
        (prev, false, true, dropped)
    } else {
        let geo = resolve_listing_geo(
            &state.http,
            &payload,
            &stations,
            profile.walking_speed_kmh,
            profile.max_walk_minutes,
        )
        .await;

        let new_listing = Listing {
            lots: clean_lots.clone(),
            program_name: payload
                .program_name
                .clone()
                .or_else(|| programme_name_from_portal_title(&payload.title)),
            id: Uuid::new_v4().to_string(),
            fingerprint,
            title: payload.title.clone(),
            url: payload.url.clone(),
            source_portal: payload.source_portal.clone(),
            property_type: payload.property_type,
            price: payload.price,
            surface_m2: payload.surface_m2,
            rooms: payload.rooms,
            bedrooms: payload.bedrooms,
            is_valid_one_bedroom: is_valid_1b,
            one_bedroom_note: one_b_note,
            commune: payload.commune.clone(),
            postal_code: payload.postal_code.clone(),
            raw_address: payload.raw_address.clone(),
            dpe_letter: payload.dpe_letter.as_ref().map(|s| s.trim().to_uppercase()),
            dpe_kwh: payload.dpe_kwh,
            ges_letter: payload.ges_letter.as_ref().map(|s| s.trim().to_uppercase()),
            ges_kg: payload.ges_kg,
            dpe_number: payload.dpe_number.clone(),
            dpe_date: payload.dpe_date.clone(),
            floor: payload.floor.clone(),
            construction_year: payload.construction_year,
            heating_type: payload
                .heating_type
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string),
            property_condition: payload.property_condition.clone(),
            delivery_date: payload.delivery_date.clone(),
            construction_stage: payload.construction_stage.clone(),
            eligibility_tags: payload.eligibility_tags.clone(),
            has_balcony_or_terrace: payload.has_balcony_or_terrace,
            has_elevator: payload.has_elevator,
            has_parking: payload.has_parking,
            monthly_copro_charges: payload.monthly_copro_charges,
            annual_property_tax: payload.annual_property_tax,
            annual_property_tax_is_estimated: tax_is_estimated,
            monthly_brs_fee: payload.monthly_brs_fee,
            annual_energy_cost_min: payload.annual_energy_cost_min,
            annual_energy_cost_max: payload.annual_energy_cost_max,
            description: payload.description.clone(),
            image_url: payload.image_url.clone(),
            status: ListingStatus::Nouveau,
            user_notes: String::new(),
            price_history: vec![PriceHistoryEntry {
                price: payload.price,
                observed_at: now,
                source: payload.source_portal.clone(),
            }],
            alternate_urls: Vec::new(),
            dvf_local_median_m2: None,
            dvf_diff_pct: None,
            geo,
            financing: None,
            score: maxence_immo_domain::ListingScore {
                total: 0,
                transit_score: 0,
                finance_score: 0,
                dvf_score: 0,
                quality_score: 0,
                risk_score: 0,
                verdict: String::new(),
                strengths: Vec::new(),
                warnings: Vec::new(),
                phone_questions: Vec::new(),
            },
            created_at: now,
            updated_at: now,
        };
        (new_listing, true, false, false)
    };

    if let Some(st_id) = listing.geo.nearest_station_id.as_deref() {
        if let Some(st) = stations.iter().find(|s| s.id == st_id) {
            listing.dvf_local_median_m2 = Some(st.median_t2_price_per_m2);
            listing.dvf_diff_pct =
                compute_dvf_diff_pct(listing.price, listing.surface_m2, st.median_t2_price_per_m2);
        }
    }

    evaluate_listing_finance(&mut listing, &profile, &baremes, &weights);

    state
        .storage
        .upsert_listing(&listing)
        .map_err(internal_err)?;
    state.emit_event(
        "listing_ingested",
        serde_json::json!({
            "id": listing.id,
            "title": listing.title,
            "score": listing.score.total,
            "created": created,
            "price_dropped": price_dropped
        }),
    );

    Ok(Json(IngestResponse {
        created,
        deduplicated,
        price_dropped,
        listing,
    }))
}

#[derive(Serialize)]
struct ReclassifyAllResponse {
    bootstrap: BootstrapResponse,
    updated_count: usize,
    total_count: usize,
    /// Fiches en double absorbées par la fiche du même bien (puis supprimées).
    merged_count: usize,
    message: String,
}

async fn api_reclassify_all_listings(
    State(state): State<AppState>,
) -> Result<Json<ReclassifyAllResponse>, (StatusCode, String)> {
    let (profile, _) = state.effective_profile().map_err(internal_err)?;
    let baremes = state.storage.get_baremes().map_err(internal_err)?;
    let weights = state.storage.get_weights().map_err(internal_err)?;
    let stations = state.build_stations_with_cache();
    let stations_by_id: HashMap<&str, &Station> =
        stations.iter().map(|s| (s.id.as_str(), s)).collect();
    let listings = state.storage.list_listings().map_err(internal_err)?;
    let total_count = listings.len();
    let mut all_listings: Vec<Listing> = Vec::with_capacity(total_count);
    let mut changed_flags: Vec<bool> = Vec::with_capacity(total_count);

    for mut listing in listings {
        let mut changed = false;
        let is_manual = listing
            .source_portal
            .eq_ignore_ascii_case("Saisie manuelle");

        if let Some(u) = listing.url.as_deref() {
            let canon = canonicalize_listing_url(u);
            if canon != u {
                listing.url = Some(canon);
                changed = true;
            }
        }

        if !is_manual {
            let inferred_pt = infer_property_type_from_text(
                listing.property_type,
                &listing.title,
                listing.description.as_deref().unwrap_or(""),
                listing.url.as_deref(),
                &listing.source_portal,
                listing.construction_year,
            );
            if inferred_pt != listing.property_type {
                if inferred_pt == maxence_immo_domain::PropertyType::Ancien
                    && listing.title.contains(" Neuf · ")
                {
                    listing.title = listing.title.replace(" Neuf · ", " Ancien · ");
                }
                listing.property_type = inferred_pt;
                changed = true;
            }
        }

        let (clean_commune, clean_postal) = sanitize_commune_and_postal(
            &listing.commune,
            &listing.postal_code,
            listing.url.as_deref(),
        );
        if clean_commune != listing.commune && !clean_commune.is_empty() {
            listing.commune = clean_commune;
            changed = true;
        }
        if !clean_postal.is_empty() && clean_postal != listing.postal_code {
            listing.postal_code = clean_postal;
            changed = true;
        }
        let (location_fix, name_found) = repair_saved_programme_identity(&mut listing);
        if location_fix.changed || name_found {
            changed = true;
        }

        if !is_manual {
            let cleaned_title = clean_megatitle(
                &listing.title,
                listing.property_type,
                listing.rooms,
                listing.bedrooms,
                listing.surface_m2,
                &listing.commune,
                &listing.postal_code,
            );
            if cleaned_title != listing.title {
                listing.title = cleaned_title;
                changed = true;
            }
        }

        let mut ademe_clues_improved = false;
        if let Some(desc) = listing.description.as_deref() {
            if listing.monthly_copro_charges.is_none() {
                if let Some(c) = extract_monthly_copro_from_text(desc) {
                    listing.monthly_copro_charges = Some(c);
                    changed = true;
                }
            }
            if listing.annual_property_tax.is_none() || listing.annual_property_tax_is_estimated {
                if let Some(real_tax) = extract_annual_tax_from_text(desc) {
                    if listing.annual_property_tax != Some(real_tax)
                        || listing.annual_property_tax_is_estimated
                    {
                        listing.annual_property_tax = Some(real_tax);
                        listing.annual_property_tax_is_estimated = false;
                        changed = true;
                    }
                }
            }
            if listing.monthly_brs_fee.is_none() {
                if let Some(brs_fee) = extract_monthly_brs_fee_from_text(desc, listing.surface_m2) {
                    listing.monthly_brs_fee = Some(brs_fee);
                    if !is_manual
                        && listing.property_type != maxence_immo_domain::PropertyType::NeufBrs
                    {
                        listing.property_type = maxence_immo_domain::PropertyType::NeufBrs;
                    }
                    changed = true;
                }
            }
            if listing.annual_energy_cost_min.is_none() || listing.annual_energy_cost_max.is_none()
            {
                if let Some((lo, hi)) = extract_energy_bill_from_text(desc) {
                    listing.annual_energy_cost_min = Some(lo);
                    listing.annual_energy_cost_max = Some(hi);
                    changed = true;
                }
            }
            if listing.construction_year.is_none() {
                if let Some(year) = extract_construction_year_from_text(desc) {
                    listing.construction_year = Some(year);
                    changed = true;
                    ademe_clues_improved = true;
                }
            }
            if listing
                .heating_type
                .as_deref()
                .map(|s| s.trim().is_empty())
                .unwrap_or(true)
            {
                if let Some(heat) = extract_heating_from_text(desc) {
                    listing.heating_type = Some(heat);
                    changed = true;
                    ademe_clues_improved = true;
                }
            }
            if listing
                .property_condition
                .as_deref()
                .map(|s| s.trim().is_empty())
                .unwrap_or(true)
            {
                if let Some(cond) = extract_property_condition_from_text(desc) {
                    listing.property_condition = Some(cond);
                    changed = true;
                }
            }
            if listing
                .delivery_date
                .as_deref()
                .map(|s| s.trim().is_empty())
                .unwrap_or(true)
            {
                if let Some(deliv) = extract_delivery_date_from_text(desc) {
                    listing.delivery_date = Some(deliv);
                    changed = true;
                }
            }
            if listing
                .construction_stage
                .as_deref()
                .map(|s| s.trim().is_empty())
                .unwrap_or(true)
            {
                if let Some(stage) = extract_construction_stage_from_text(desc) {
                    listing.construction_stage = Some(stage);
                    changed = true;
                }
            }
            if listing.eligibility_tags.is_empty() {
                let tags = extract_eligibility_tags_from_text(desc);
                if !tags.is_empty() {
                    listing.eligibility_tags = tags;
                    changed = true;
                }
            }
        }

        // Recalcule la validation "1 chambre minimum" (permet de valider les 2 chambres / T3 existants)
        let synth_for_eval = IngestListingPayload {
            lots: Vec::new(),
            crawl_job_id: None,
            program_name: None,
            title: listing.title.clone(),
            url: listing.url.clone(),
            source_portal: listing.source_portal.clone(),
            property_type: listing.property_type,
            price: listing.price,
            surface_m2: listing.surface_m2,
            rooms: listing.rooms,
            bedrooms: listing.bedrooms,
            commune: listing.commune.clone(),
            postal_code: listing.postal_code.clone(),
            raw_address: listing.raw_address.clone(),
            coord: listing.geo.coord,
            coord_is_exact: false,
            dpe_letter: listing.dpe_letter.clone(),
            dpe_kwh: listing.dpe_kwh,
            ges_letter: listing.ges_letter.clone(),
            ges_kg: listing.ges_kg,
            dpe_number: listing.dpe_number.clone(),
            dpe_date: listing.dpe_date.clone(),
            floor: listing.floor.clone(),
            construction_year: listing.construction_year,
            heating_type: listing.heating_type.clone(),
            property_condition: listing.property_condition.clone(),
            delivery_date: listing.delivery_date.clone(),
            construction_stage: listing.construction_stage.clone(),
            eligibility_tags: listing.eligibility_tags.clone(),
            has_balcony_or_terrace: listing.has_balcony_or_terrace,
            has_elevator: listing.has_elevator,
            has_parking: listing.has_parking,
            monthly_copro_charges: listing.monthly_copro_charges,
            annual_property_tax: listing.annual_property_tax,
            monthly_brs_fee: listing.monthly_brs_fee,
            annual_energy_cost_min: listing.annual_energy_cost_min,
            annual_energy_cost_max: listing.annual_energy_cost_max,
            description: listing.description.clone(),
            image_url: listing.image_url.clone(),
        };
        let (valid_1b, note_1b) = evaluate_one_bedroom(&synth_for_eval);
        if valid_1b != listing.is_valid_one_bedroom || note_1b != listing.one_bedroom_note {
            listing.is_valid_one_bedroom = valid_1b;
            listing.one_bedroom_note = note_1b;
            changed = true;
        }

        if location_fix.contradicted
            || (ademe_clues_improved
                && !matches!(
                    listing.geo.confidence,
                    maxence_immo_domain::AddressConfidence::Exact
                        | maxence_immo_domain::AddressConfidence::AdemeResolved
                ))
        {
            let mut synth = synth_for_eval;
            if location_fix.contradicted {
                // Coordonnées lues avec le lieu du promoteur : jamais réutilisées
                synth.coord = None;
                synth.coord_is_exact = false;
            }
            let candidate_geo = resolve_listing_geo(
                &state.http,
                &synth,
                &stations,
                profile.walking_speed_kmh,
                profile.max_walk_minutes,
            )
            .await;
            let conf_rank = |c: maxence_immo_domain::AddressConfidence| match c {
                maxence_immo_domain::AddressConfidence::Exact => 4,
                maxence_immo_domain::AddressConfidence::AdemeResolved => 3,
                maxence_immo_domain::AddressConfidence::MultipleCandidates => 2,
                maxence_immo_domain::AddressConfidence::Approximate => 1,
            };
            if location_fix.contradicted
                || conf_rank(candidate_geo.confidence) >= conf_rank(listing.geo.confidence)
            {
                listing.geo = candidate_geo;
            }
        }

        // Taxe foncière estimée pour la commune du promoteur : estimée de nouveau pour celle du programme
        if (listing.annual_property_tax.is_none()
            || (location_fix.changed && listing.annual_property_tax_is_estimated))
            && !is_manual
            && !listing.postal_code.trim().is_empty()
        {
            let tax_info =
                resolve_municipal_taxe_fonciere(&state, &listing.postal_code, &listing.commune)
                    .await;
            let (est_annual, _) =
                estimate_annual_property_tax(&tax_info, &listing.postal_code, listing.surface_m2);
            listing.annual_property_tax = Some(Decimal::from(est_annual));
            listing.annual_property_tax_is_estimated = true;
            changed = true;
        }

        if listing.geo.coord.is_some()
            && refresh_geo_nearest_station(
                &state.http,
                &mut listing.geo,
                &stations,
                profile.walking_speed_kmh,
                profile.max_walk_minutes,
            )
            .await
        {
            changed = true;
            tokio::time::sleep(Duration::from_millis(250)).await;
        }

        if changed {
            if let Some(st_id) = listing.geo.nearest_station_id.as_deref() {
                if let Some(st) = stations_by_id.get(st_id) {
                    listing.dvf_local_median_m2 = Some(st.median_t2_price_per_m2);
                    listing.dvf_diff_pct = compute_dvf_diff_pct(
                        listing.price,
                        listing.surface_m2,
                        st.median_t2_price_per_m2,
                    );
                }
            }
            evaluate_listing_finance(&mut listing, &profile, &baremes, &weights);
            listing.updated_at = Utc::now();
        }
        all_listings.push(listing);
        changed_flags.push(changed);
    }

    // Fiches en double (même appartement, ou même programme neuf vu sur deux portails) : la plus ancienne absorbe les
    // autres, qui sont supprimées dans la même transaction.
    let (merged_into, removed_ids) = merge_duplicate_listings(&mut all_listings, Utc::now());
    for &idx in &merged_into {
        let listing = &mut all_listings[idx];
        if let Some(st_id) = listing.geo.nearest_station_id.as_deref() {
            if let Some(st) = stations_by_id.get(st_id) {
                listing.dvf_local_median_m2 = Some(st.median_t2_price_per_m2);
                listing.dvf_diff_pct = compute_dvf_diff_pct(
                    listing.price,
                    listing.surface_m2,
                    st.median_t2_price_per_m2,
                );
            }
        }
        evaluate_listing_finance(listing, &profile, &baremes, &weights);
        changed_flags[idx] = true;
    }
    let updated_listings: Vec<Listing> = all_listings
        .into_iter()
        .zip(changed_flags)
        .filter(|(l, changed)| *changed && !removed_ids.contains(&l.id))
        .map(|(l, _)| l)
        .collect();
    let updated_count = updated_listings.len();
    let merged_count = removed_ids.len();
    if !updated_listings.is_empty() || !removed_ids.is_empty() {
        state
            .storage
            .apply_listing_changes(&updated_listings, &removed_ids)
            .map_err(internal_err)?;
    }

    let Json(bootstrap) = api_bootstrap(State(state)).await?;
    let mut message = if updated_count > 0 {
        format!(
            "{} annonce{} reclassifiée{} / enrichie{} (Neuf/TVA/BRS, copro, facture énergie, taxe foncière, année/chauffage ADEME & plans LBP recalculés) !",
            updated_count,
            if updated_count > 1 { "s" } else { "" },
            if updated_count > 1 { "s" } else { "" },
            if updated_count > 1 { "s" } else { "" }
        )
    } else if merged_count == 0 {
        "Toutes vos annonces sont déjà proprement classifiées et enrichies.".to_string()
    } else {
        String::new()
    };
    if merged_count > 0 {
        let s = if merged_count > 1 { "s" } else { "" };
        let merged_text = format!(
            "{} fiche{} en double fusionnée{} avec la fiche du même bien (sources, lots et informations réunis).",
            merged_count, s, s
        );
        message = if message.is_empty() {
            merged_text
        } else {
            format!("{} {}", message, merged_text)
        };
    }

    Ok(Json(ReclassifyAllResponse {
        bootstrap,
        updated_count,
        total_count,
        merged_count,
        message,
    }))
}

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: serde::Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Ok(Some(Option::deserialize(deserializer)?))
}

#[derive(Deserialize)]
struct PatchListingRequest {
    status: Option<ListingStatus>,
    user_notes: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    monthly_copro_charges: Option<Option<Decimal>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    annual_property_tax: Option<Option<Decimal>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    monthly_brs_fee: Option<Option<Decimal>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    annual_energy_cost_min: Option<Option<Decimal>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    annual_energy_cost_max: Option<Option<Decimal>>,
    price: Option<Decimal>,
    property_type: Option<maxence_immo_domain::PropertyType>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    property_condition: Option<Option<String>>,
    title: Option<String>,
    commune: Option<String>,
    postal_code: Option<String>,
}

async fn api_patch_listing(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<PatchListingRequest>,
) -> Result<Json<Listing>, (StatusCode, String)> {
    let mut listing = state
        .storage
        .get_listing(&id)
        .map_err(internal_err)?
        .ok_or((StatusCode::NOT_FOUND, "Annonce introuvable".to_string()))?;

    if let Some(s) = req.status {
        listing.status = s;
    }
    if let Some(n) = req.user_notes {
        listing.user_notes = n;
    }
    if let Some(v) = req.monthly_copro_charges {
        listing.monthly_copro_charges = v;
    }
    if let Some(v) = req.annual_property_tax {
        listing.annual_property_tax = v;
        listing.annual_property_tax_is_estimated = false;
    }
    if let Some(v) = req.monthly_brs_fee {
        listing.monthly_brs_fee = v;
    }
    if let Some(v) = req.annual_energy_cost_min {
        listing.annual_energy_cost_min = v;
    }
    if let Some(v) = req.annual_energy_cost_max {
        listing.annual_energy_cost_max = v;
    }
    if let Some(p) = req.price {
        if p > Decimal::ZERO && p != listing.price {
            listing.price = p;
            listing.price_history.push(PriceHistoryEntry {
                price: p,
                observed_at: Utc::now(),
                source: "Modification manuelle".to_string(),
            });
        }
    }
    if let Some(pt) = req.property_type {
        listing.property_type = pt;
    }
    if let Some(opt_cond) = req.property_condition {
        listing.property_condition = opt_cond.and_then(|s| {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(
                    canonicalize_property_condition(trimmed).unwrap_or_else(|| trimmed.to_string()),
                )
            }
        });
    }
    if let Some(t) = req.title.filter(|s| !s.trim().is_empty()) {
        listing.title = t.trim().to_string();
    }
    if let Some(c) = req.commune.filter(|s| !s.trim().is_empty()) {
        listing.commune = c.trim().to_string();
    }
    if let Some(cp) = req.postal_code.filter(|s| is_valid_french_postal(s)) {
        listing.postal_code = cp.trim().to_string();
    }

    let (profile, _) = state.effective_profile().map_err(internal_err)?;
    let baremes = state.storage.get_baremes().map_err(internal_err)?;
    let weights = state.storage.get_weights().map_err(internal_err)?;
    if let Some(med) = listing.dvf_local_median_m2 {
        listing.dvf_diff_pct = compute_dvf_diff_pct(listing.price, listing.surface_m2, med);
    }
    evaluate_listing_finance(&mut listing, &profile, &baremes, &weights);
    listing.updated_at = Utc::now();

    state
        .storage
        .upsert_listing(&listing)
        .map_err(internal_err)?;
    state.emit_event("listing_updated", serde_json::json!({ "id": listing.id }));
    Ok(Json(listing))
}

#[derive(Deserialize)]
struct ResolveAddressRequest {
    #[serde(default, deserialize_with = "deserialize_double_option")]
    raw_address: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    dpe_number: Option<Option<String>>,
}

async fn api_resolve_listing_address(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<ResolveAddressRequest>,
) -> Result<Json<Listing>, (StatusCode, String)> {
    let mut listing = state
        .storage
        .get_listing(&id)
        .map_err(internal_err)?
        .ok_or((StatusCode::NOT_FOUND, "Annonce introuvable".to_string()))?;

    let (profile, _) = state.effective_profile().map_err(internal_err)?;
    let baremes = state.storage.get_baremes().map_err(internal_err)?;
    let weights = state.storage.get_weights().map_err(internal_err)?;
    let stations = state.build_stations_with_cache();

    if let Some(addr_opt) = req.raw_address {
        listing.raw_address = addr_opt.and_then(|s| {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        });
    }
    if let Some(dpe_opt) = req.dpe_number {
        listing.dpe_number = dpe_opt.and_then(|s| {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        });
    }

    let synth = IngestListingPayload {
        lots: Vec::new(),
        crawl_job_id: None,
        program_name: None,
        title: listing.title.clone(),
        url: listing.url.clone(),
        source_portal: listing.source_portal.clone(),
        property_type: listing.property_type,
        price: listing.price,
        surface_m2: listing.surface_m2,
        rooms: listing.rooms,
        bedrooms: listing.bedrooms,
        commune: listing.commune.clone(),
        postal_code: listing.postal_code.clone(),
        raw_address: listing.raw_address.clone(),
        coord: None,
        coord_is_exact: false,
        dpe_letter: listing.dpe_letter.clone(),
        dpe_kwh: listing.dpe_kwh,
        ges_letter: listing.ges_letter.clone(),
        ges_kg: listing.ges_kg,
        dpe_number: listing.dpe_number.clone(),
        dpe_date: listing.dpe_date.clone(),
        floor: listing.floor.clone(),
        construction_year: listing.construction_year,
        heating_type: listing.heating_type.clone(),
        property_condition: listing.property_condition.clone(),
        delivery_date: listing.delivery_date.clone(),
        construction_stage: listing.construction_stage.clone(),
        eligibility_tags: listing.eligibility_tags.clone(),
        has_balcony_or_terrace: listing.has_balcony_or_terrace,
        has_elevator: listing.has_elevator,
        has_parking: listing.has_parking,
        monthly_copro_charges: listing.monthly_copro_charges,
        annual_property_tax: listing.annual_property_tax,
        monthly_brs_fee: listing.monthly_brs_fee,
        annual_energy_cost_min: listing.annual_energy_cost_min,
        annual_energy_cost_max: listing.annual_energy_cost_max,
        description: listing.description.clone(),
        image_url: listing.image_url.clone(),
    };

    listing.geo = resolve_listing_geo(
        &state.http,
        &synth,
        &stations,
        profile.walking_speed_kmh,
        profile.max_walk_minutes,
    )
    .await;

    if let Some(st_id) = listing.geo.nearest_station_id.as_deref() {
        if let Some(st) = stations.iter().find(|s| s.id == st_id) {
            listing.dvf_local_median_m2 = Some(st.median_t2_price_per_m2);
            listing.dvf_diff_pct =
                compute_dvf_diff_pct(listing.price, listing.surface_m2, st.median_t2_price_per_m2);
        }
    }

    evaluate_listing_finance(&mut listing, &profile, &baremes, &weights);
    listing.updated_at = Utc::now();

    state
        .storage
        .upsert_listing(&listing)
        .map_err(internal_err)?;
    state.emit_event("listing_updated", serde_json::json!({ "id": listing.id }));
    Ok(Json(listing))
}

async fn api_delete_listing(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, (StatusCode, String)> {
    let deleted = state.storage.delete_listing(&id).map_err(internal_err)?;
    if deleted {
        state.emit_event("listing_deleted", serde_json::json!({ "id": id }));
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err((StatusCode::NOT_FOUND, "Annonce introuvable".to_string()))
    }
}

async fn api_feasibility_dossier(
    State(state): State<AppState>,
) -> Result<Html<String>, (StatusCode, String)> {
    let (profile, _) = state.effective_profile().map_err(internal_err)?;
    let baremes = state.storage.get_baremes().map_err(internal_err)?;
    let envelopes = compute_all_envelopes(&profile, &baremes);
    let checklist = state.storage.list_checklist().map_err(internal_err)?;
    Ok(Html(render_feasibility_dossier_html(
        &profile, &envelopes, &checklist, None,
    )))
}

async fn api_property_dossier(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Html<String>, (StatusCode, String)> {
    let (profile, _) = state.effective_profile().map_err(internal_err)?;
    let baremes = state.storage.get_baremes().map_err(internal_err)?;
    let envelopes = compute_all_envelopes(&profile, &baremes);
    let checklist = state.storage.list_checklist().map_err(internal_err)?;
    let listing = state
        .storage
        .get_listing(&id)
        .map_err(internal_err)?
        .ok_or((StatusCode::NOT_FOUND, "Annonce introuvable".to_string()))?;
    let plan = compute_property_plan(&profile, &baremes, &listing);
    Ok(Html(render_feasibility_dossier_html(
        &profile,
        &envelopes,
        &checklist,
        Some((&listing, &plan)),
    )))
}

#[derive(Deserialize)]
struct PatchChecklistRequest {
    completed: bool,
    note: String,
}

async fn api_patch_checklist(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<PatchChecklistRequest>,
) -> Result<Json<ChecklistItem>, (StatusCode, String)> {
    let updated = state
        .storage
        .update_checklist_item(&id, req.completed, req.note)
        .map_err(internal_err)?
        .ok_or((StatusCode::NOT_FOUND, "Pièce introuvable".to_string()))?;
    Ok(Json(updated))
}

#[derive(Serialize)]
struct BankComparisonResponse {
    /// Carnet enregistré, ou offre La Banque Postale préremplie (non enregistrée) si le carnet est vide.
    book: BankOffersBook,
    comparison: BankComparison,
}

fn bank_comparison_response(
    state: &AppState,
    stored: BankOffersBook,
) -> Result<BankComparisonResponse, (StatusCode, String)> {
    let (profile, _) = state.effective_profile().map_err(internal_err)?;
    let baremes = state.storage.get_baremes().map_err(internal_err)?;
    let envelopes = state
        .bootstrap_cache
        .read()
        .ok()
        .and_then(|g| g.as_ref().map(|c| c.envelopes.clone()))
        .unwrap_or_else(|| compute_all_envelopes(&profile, &baremes));
    let mut book = stored;
    if book.offers.is_empty() {
        let env = maxence_immo_finance::bank_compare::pick_envelope(&envelopes, book.envelope_kind);
        book.offers = vec![maxence_immo_finance::bank_compare::default_reference_offer(
            &profile, &baremes, env,
        )];
    }
    let comparison = maxence_immo_finance::bank_compare::compare_bank_offers(
        &profile, &baremes, &envelopes, &book,
    );
    Ok(BankComparisonResponse { book, comparison })
}

async fn api_get_bank_comparison(
    State(state): State<AppState>,
) -> Result<Json<BankComparisonResponse>, (StatusCode, String)> {
    let stored = state.storage.get_bank_offers().map_err(internal_err)?;
    Ok(Json(bank_comparison_response(&state, stored)?))
}

async fn api_put_bank_comparison(
    State(state): State<AppState>,
    Json(mut book): Json<BankOffersBook>,
) -> Result<Json<BankComparisonResponse>, (StatusCode, String)> {
    book.validate()
        .map_err(|msg| (StatusCode::BAD_REQUEST, format!("Offres refusées : {msg}")))?;
    book.updated_at = Some(Utc::now());
    state
        .storage
        .save_bank_offers(&book)
        .map_err(internal_err)?;
    Ok(Json(bank_comparison_response(&state, book)?))
}

#[derive(Serialize)]
struct VefaResponse {
    /// Réglages enregistrés, complétés par un calendrier par défaut si des mois manquent (non enregistré).
    settings: VefaSettings,
    /// Champs fixés par le lot recueilli dans la feuille de route : en lecture seule dans le simulateur.
    locks: Vec<CollectedLock>,
    /// Prix simulé quand le champ prix est vide : prix maximal de l'enveloppe « neuf » du profil.
    default_price: Decimal,
    simulation: VefaSimulation,
}

/// Calendrier par défaut : réservation le mois prochain, acte 3 mois plus tard, livraison 18 mois après l'acte.
fn vefa_with_default_months(mut settings: VefaSettings, today_index: i32) -> VefaSettings {
    // Mois manquants proposés sans contredire ceux qui sont connus (dates reçues dans la feuille de route) :
    // réservation au plus tard le mois de l'acte, acte avant la livraison.
    let known_acte = vefa_month_index(&settings.acte_month);
    let known_delivery = vefa_month_index(&settings.delivery_month);
    if vefa_month_index(&settings.reservation_month).is_none() {
        let r = known_acte.map_or(today_index + 1, |a| a.min(today_index + 1));
        settings.reservation_month = vefa_month_label(r);
    }
    let reservation = vefa_month_index(&settings.reservation_month).unwrap_or(today_index + 1);
    if known_acte.is_none() {
        let mut a = reservation + 3;
        if let Some(d) = known_delivery {
            if a >= d {
                a = (d - 1).max(reservation);
            }
        }
        settings.acte_month = vefa_month_label(a);
    }
    let acte = vefa_month_index(&settings.acte_month).unwrap_or(reservation + 3);
    if vefa_month_index(&settings.delivery_month).is_none() {
        settings.delivery_month = vefa_month_label(acte + 18);
    }
    settings
}

fn vefa_response(
    state: &AppState,
    mut stored: VefaSettings,
) -> Result<VefaResponse, (StatusCode, String)> {
    let (profile, _) = state.effective_profile().map_err(internal_err)?;
    let baremes = state.storage.get_baremes().map_err(internal_err)?;
    let locks = state
        .storage
        .get_roadmap()
        .map_err(internal_err)?
        .apply_to_vefa_and_reconcile(&mut stored);
    let today = Utc::now().date_naive();
    let today_index = today.year() * 12 + today.month0() as i32;
    let settings = vefa_with_default_months(stored, today_index);
    let default_price =
        maxence_immo_finance::vefa::default_vefa_price(&profile, &baremes, settings.reduced_vat);
    let simulation = maxence_immo_finance::vefa::simulate_vefa(&profile, &baremes, &settings);
    Ok(VefaResponse {
        settings,
        locks,
        default_price,
        simulation,
    })
}

async fn api_get_vefa(
    State(state): State<AppState>,
) -> Result<Json<VefaResponse>, (StatusCode, String)> {
    let stored = state.storage.get_vefa_settings().map_err(internal_err)?;
    Ok(Json(vefa_response(&state, stored)?))
}

async fn api_put_vefa(
    State(state): State<AppState>,
    Json(mut settings): Json<VefaSettings>,
) -> Result<Json<VefaResponse>, (StatusCode, String)> {
    // Prix, TVA et dates du lot recueillis dans la feuille de route : non modifiables ici
    state
        .storage
        .get_roadmap()
        .map_err(internal_err)?
        .apply_to_vefa(&mut settings);
    settings
        .validate()
        .map_err(|msg| (StatusCode::BAD_REQUEST, format!("Réglages refusés : {msg}")))?;
    settings.updated_at = Some(Utc::now());
    state
        .storage
        .save_vefa_settings(&settings)
        .map_err(internal_err)?;
    Ok(Json(vefa_response(&state, settings)?))
}

async fn api_get_roadmap(
    State(state): State<AppState>,
) -> Result<Json<RoadmapProgress>, (StatusCode, String)> {
    Ok(Json(state.storage.get_roadmap().map_err(internal_err)?))
}

async fn api_put_roadmap(
    State(state): State<AppState>,
    Json(mut roadmap): Json<RoadmapProgress>,
) -> Result<Json<RoadmapProgress>, (StatusCode, String)> {
    roadmap
        .validate()
        .map_err(|msg| (StatusCode::BAD_REQUEST, msg))?;
    // Les réponses recueillies s'écrivent dans le profil et le simulateur d'achat sur plan : elles y restent
    // si l'information est ensuite effacée (le champ redevient modifiable avec la dernière valeur connue).
    let stored_profile = state.storage.get_profile().map_err(internal_err)?;
    let mut profile = stored_profile.clone();
    roadmap.apply_to_profile(&mut profile);
    profile.validate().map_err(|e| {
        (
            StatusCode::BAD_REQUEST,
            format!("Profil (onglet Crédit) : {e}"),
        )
    })?;
    let stored_vefa = state.storage.get_vefa_settings().map_err(internal_err)?;
    let mut vefa = stored_vefa.clone();
    roadmap.apply_to_vefa_and_reconcile(&mut vefa);
    vefa.validate().map_err(|e| {
        (
            StatusCode::BAD_REQUEST,
            format!("Simulateur Achat sur plan (onglet Crédit) : {e}"),
        )
    })?;
    let profile_changed = serde_json::to_value(&profile).map_err(internal_err)?
        != serde_json::to_value(&stored_profile).map_err(internal_err)?;
    roadmap.updated_at = Some(Utc::now());
    state.storage.save_roadmap(&roadmap).map_err(internal_err)?;
    if vefa != stored_vefa {
        state
            .storage
            .save_vefa_settings(&vefa)
            .map_err(internal_err)?;
    }
    if profile_changed {
        profile.updated_at = Utc::now();
        state.storage.save_profile(&profile).map_err(internal_err)?;
        state.invalidate_calc_cache();
        state.recalculate_all_listings().map_err(internal_err)?;
        state.emit_event("profile_updated", serde_json::json!({}));
    }
    Ok(Json(roadmap))
}

async fn api_export_backup(
    State(state): State<AppState>,
) -> Result<Response, (StatusCode, String)> {
    let bundle = state.storage.export_backup().map_err(internal_err)?;
    let body = serde_json::to_string_pretty(&bundle).map_err(internal_err)?;
    let filename = format!("maxence-immo-backup-{}.json", Utc::now().format("%Y-%m-%d"));
    Ok((
        [
            (
                header::CONTENT_TYPE,
                "application/json; charset=utf-8".to_string(),
            ),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{}\"", filename),
            ),
        ],
        body,
    )
        .into_response())
}

async fn api_import_backup(
    State(state): State<AppState>,
    Json(mut bundle): Json<BackupBundle>,
) -> Result<Json<BootstrapResponse>, (StatusCode, String)> {
    bundle.profile.normalize_contact();
    bundle.profile.validate().map_err(|e| {
        (
            StatusCode::BAD_REQUEST,
            format!("Sauvegarde refusée (profil) : {}", e),
        )
    })?;
    bundle.baremes.validate().map_err(|e| {
        (
            StatusCode::BAD_REQUEST,
            format!("Sauvegarde refusée (barèmes) : {}", e),
        )
    })?;
    bundle.roadmap.validate().map_err(|e| {
        (
            StatusCode::BAD_REQUEST,
            format!("Sauvegarde refusée (feuille de route) : {}", e),
        )
    })?;
    bundle.bank_offers.validate().map_err(|e| {
        (
            StatusCode::BAD_REQUEST,
            format!("Sauvegarde refusée (offres bancaires) : {}", e),
        )
    })?;
    bundle.vefa_settings.validate().map_err(|e| {
        (
            StatusCode::BAD_REQUEST,
            format!("Sauvegarde refusée (simulateur VEFA) : {}", e),
        )
    })?;
    // Réponses recueillies appliquées : le profil et le simulateur qui en résultent doivent rester valides
    let mut effective_profile = bundle.profile.clone();
    bundle.roadmap.apply_to_profile(&mut effective_profile);
    effective_profile.validate().map_err(|e| {
        (
            StatusCode::BAD_REQUEST,
            format!("Sauvegarde refusée (profil après les informations recueillies) : {e}"),
        )
    })?;
    let mut effective_vefa = bundle.vefa_settings.clone();
    bundle
        .roadmap
        .apply_to_vefa_and_reconcile(&mut effective_vefa);
    effective_vefa.validate().map_err(|e| {
        (
            StatusCode::BAD_REQUEST,
            format!(
                "Sauvegarde refusée (simulateur VEFA après les informations recueillies) : {e}"
            ),
        )
    })?;
    // Comme après une saisie dans la feuille de route : le profil et le simulateur enregistrés portent les valeurs
    // reçues, qui y restent si l'information est effacée ensuite.
    bundle.profile = effective_profile;
    bundle.vefa_settings = effective_vefa;
    state.storage.import_backup(&bundle).map_err(internal_err)?;
    state.invalidate_stations_cache();
    state.recalculate_all_listings().map_err(internal_err)?;
    state.emit_event("backup_restored", serde_json::json!({}));
    api_bootstrap(State(state)).await
}

#[derive(Deserialize)]
struct OpenExternalRequest {
    url: String,
}

#[derive(Serialize)]
struct OpenExternalResponse {
    opened: bool,
    url: String,
}

/// Sites officiels cités par la feuille de route et l'onglet Banques (sources réglementaires, outils publics,
/// grilles tarifaires publiées par les banques). Domaines exacts : aucun sous-domaine n'est accepté.
const OFFICIAL_INFO_HOSTS: &[&str] = &[
    "www.service-public.gouv.fr",
    "www.anil.org",
    "www.actionlogement.fr",
    "www.banque-france.fr",
    "www.georisques.gouv.fr",
    "app.dvf.etalab.gouv.fr",
    "www.impots.gouv.fr",
    "bofip.impots.gouv.fr",
    "www.registre-coproprietes.gouv.fr",
    "www.geoportail.gouv.fr",
    "france-renov.gouv.fr",
    "www.economie.gouv.fr",
    // Registre public des intermédiaires (vérification d'un courtier, mode courtier)
    "www.orias.fr",
    // Textes de loi cités par le guide courtier (Code monétaire et financier, Code de la consommation)
    "www.legifrance.gouv.fr",
    // Grilles tarifaires et offres officielles citées par l'annuaire des banques (onglet Banques)
    "www.labanquepostale.fr",
    "www.caisse-epargne.fr",
    "www.banquepopulaire.fr",
    "www.casden.fr",
    "www.ca-paris.fr",
    "www.lcl.fr",
    "particuliers.sg.fr",
    "www.cic.fr",
    "www.creditlogement.fr",
];

const ALLOWED_PORTAL_HOSTS: &[&str] = &[
    "seloger.com",
    "www.seloger.com",
    "selogerneuf.com",
    "www.selogerneuf.com",
    "bienici.com",
    "www.bienici.com",
    "leboncoin.fr",
    "www.leboncoin.fr",
    "pap.fr",
    "www.pap.fr",
    "immobilier.notaires.fr",
    "www.immobilier.notaires.fr",
    "logic-immo.com",
    "www.logic-immo.com",
    "neuf.logic-immo.com",
    "immobilier.lefigaro.fr",
    "www.immobilier.lefigaro.fr",
    "moteurimmo.fr",
    "www.moteurimmo.fr",
    "orpi.com",
    "www.orpi.com",
    "century21.fr",
    "www.century21.fr",
    "laforet.com",
    "www.laforet.com",
    "guy-hoquet.com",
    "www.guy-hoquet.com",
    "foncia.com",
    "www.foncia.com",
    "nexity.fr",
    "www.nexity.fr",
    "bouygues-immobilier.com",
    "www.bouygues-immobilier.com",
    "kaufmanbroad.fr",
    "www.kaufmanbroad.fr",
    "cogedim.com",
    "www.cogedim.com",
    "coopfonciere.com",
    "www.coopfonciere.com",
    "icade-immobilier.com",
    "www.icade-immobilier.com",
    "vinci-immobilier.com",
    "www.vinci-immobilier.com",
    "eiffage-immobilier.fr",
    "www.eiffage-immobilier.fr",
];

const GITHUB_REPO: &str = "Maxezify/PL";

/// Valide qu'une URL externe est autorisée (portails immobiliers HTTPS, page releases GitHub
/// officielle du projet, ou dossier LBP local sur `127.0.0.1:<local_port>`).
pub fn validate_portal_url_with_port(raw: &str, local_port: u16) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return Err("URL vide ou trop longue.".to_string());
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("L'URL contient des caractères invalides.".to_string());
    }
    let parsed = reqwest::Url::parse(trimmed).map_err(|_| "URL mal formée.".to_string())?;
    let host = parsed
        .host_str()
        .map(|h| h.to_ascii_lowercase())
        .ok_or_else(|| "Hôte manquant dans l'URL.".to_string())?;

    // Autoriser l'ouverture du dossier LBP généré localement dans le navigateur externe (impression PDF)
    if parsed.scheme() == "http" && local_port > 0 && (host == "127.0.0.1" || host == "localhost") {
        if parsed.port() == Some(local_port) {
            let p = parsed.path();
            let is_local_dossier = p == "/api/dossier/feasibility"
                || (p.starts_with("/api/listings/") && p.ends_with("/lbp-dossier"));
            if is_local_dossier {
                return Ok(parsed.to_string());
            }
        }
        return Err("Chemin local non autorisé.".to_string());
    }

    if parsed.scheme() != "https" {
        return Err("Seul le protocole HTTPS est autorisé.".to_string());
    }
    // Ni identifiants (`https://user:mdp@…`) ni port explicite : un lien de portail n'en porte jamais
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("L'URL ne doit pas contenir d'identifiants.".to_string());
    }
    if parsed.port().is_some() {
        return Err("L'URL ne doit pas préciser de port.".to_string());
    }

    if host == "github.com" {
        let path_lower = parsed.path().to_ascii_lowercase();
        if path_lower.starts_with("/maxezify/pl/") || path_lower == "/maxezify/pl" {
            return Ok(parsed.to_string());
        }
        return Err("Seul le dépôt officiel Maxezify/PL est autorisé sur GitHub.".to_string());
    }

    if !ALLOWED_PORTAL_HOSTS.contains(&host.as_str())
        && !OFFICIAL_INFO_HOSTS.contains(&host.as_str())
    {
        return Err(format!("Domaine non autorisé : {}", host));
    }
    Ok(parsed.to_string())
}

/// Raccourci de validation stricte pour les portails externes HTTPS (sans dossier local).
pub fn validate_portal_url(raw: &str) -> Result<String, String> {
    validate_portal_url_with_port(raw, 0)
}

/// URL de départ d'une collecte : un portail immobilier où l'extension lit les pages (pas une page
/// d'information officielle ni GitHub, où la collecte attendrait une page de résultats qui n'existe pas).
pub fn validate_crawl_url(raw: &str) -> Result<String, String> {
    let clean = validate_portal_url(raw)?;
    let host = reqwest::Url::parse(&clean)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
        .unwrap_or_default();
    if !ALLOWED_PORTAL_HOSTS.contains(&host.as_str()) {
        return Err(format!(
            "La collecte ne s'applique qu'aux portails immobiliers (SeLoger, SeLoger Neuf, Bien'ici…) : {} n'en est pas un.",
            host
        ));
    }
    // Logic-Immo Neuf : seulement une recherche par localités connues, pour vérifier que chaque programme ouvert est
    // dans une commune de la recherche (voir `crawl_capture_scope_rejection`).
    if host == "neuf.logic-immo.com" {
        logic_immo_search_communes(&clean)?;
    }
    Ok(clean)
}

async fn api_open_external(
    State(state): State<AppState>,
    Json(req): Json<OpenExternalRequest>,
) -> Result<Json<OpenExternalResponse>, (StatusCode, String)> {
    let clean_url = validate_portal_url_with_port(&req.url, state.port)
        .map_err(|msg| (StatusCode::BAD_REQUEST, msg))?;

    #[cfg(target_os = "windows")]
    let spawn_res = std::process::Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", &clean_url])
        .spawn();

    #[cfg(target_os = "macos")]
    let spawn_res = std::process::Command::new("open").arg(&clean_url).spawn();

    #[cfg(all(unix, not(target_os = "macos")))]
    let spawn_res = std::process::Command::new("xdg-open")
        .arg(&clean_url)
        .spawn();

    let opened = spawn_res.is_ok();
    Ok(Json(OpenExternalResponse {
        opened,
        url: clean_url,
    }))
}

#[derive(Deserialize)]
struct GitHubReleaseAsset {
    name: String,
    browser_download_url: String,
}

#[derive(Deserialize)]
struct GitHubReleasePayload {
    tag_name: String,
    name: Option<String>,
    html_url: String,
    body: Option<String>,
    published_at: Option<String>,
    assets: Vec<GitHubReleaseAsset>,
}

#[derive(Deserialize)]
struct UpdateManifest {
    version: Option<String>,
    commit: Option<String>,
    published_at: Option<String>,
    #[serde(default)]
    installer_name: Option<String>,
    /// Empreinte SHA-256 (hex minuscule) de l'installeur, calculée par la CI au moment de la publication.
    #[serde(default)]
    installer_sha256: Option<String>,
    /// Signature Ed25519 (base64) du message `update_signing_message(version, commit, installer_sha256)`.
    #[serde(default)]
    signature: Option<String>,
}

/// Clé publique Ed25519 de vérification des mises à jour, embarquée à la compilation.
/// Sans bloc PEM de clé publique dans ce fichier, seule l'empreinte SHA-256 est vérifiée.
const UPDATE_SIGNING_PUBLIC_KEY_PEM: &str = include_str!("../../../keys/update-signing-public.pem");

/// Extrait la clé Ed25519 brute (32 octets) d'un PEM « PUBLIC KEY » (SubjectPublicKeyInfo produit par OpenSSL).
pub fn parse_ed25519_public_key_pem(pem: &str) -> Option<[u8; 32]> {
    use base64::Engine;
    // Marqueurs exacts sur leur propre ligne (un commentaire qui les cite ne doit jamais activer la vérification)
    let body: String = pem
        .lines()
        .map(str::trim)
        .skip_while(|l| *l != "-----BEGIN PUBLIC KEY-----")
        .skip(1)
        .take_while(|l| *l != "-----END PUBLIC KEY-----")
        .collect();
    if body.is_empty() {
        return None;
    }
    let der = base64::engine::general_purpose::STANDARD
        .decode(body)
        .ok()?;
    // SEQUENCE { SEQUENCE { OID 1.3.101.112 (Ed25519) } BIT STRING (32 octets) }
    const SPKI_PREFIX: [u8; 12] = [
        0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
    ];
    if der.len() != 44 || der[..12] != SPKI_PREFIX {
        return None;
    }
    der[12..].try_into().ok()
}

/// Message signé par la CI : lie la version, le commit et l'empreinte exacte de l'installeur.
pub fn update_signing_message(version: &str, commit: &str, installer_sha256: &str) -> String {
    format!(
        "maxence-immo-update:v1:{}:{}:{}",
        version.trim().trim_start_matches('v'),
        commit.trim(),
        installer_sha256.trim().to_ascii_lowercase()
    )
}

/// Vérifie une signature Ed25519 (base64) sur le message de mise à jour.
pub fn verify_update_signature(
    public_key: &[u8; 32],
    message: &str,
    signature_b64: &str,
) -> Result<(), String> {
    use base64::Engine;
    let sig = base64::engine::general_purpose::STANDARD
        .decode(signature_b64.trim())
        .map_err(|_| "Signature de mise à jour illisible (base64 invalide).".to_string())?;
    if sig.len() != 64 {
        return Err("Signature de mise à jour invalide (longueur incorrecte).".to_string());
    }
    ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, public_key)
        .verify(message.as_bytes(), &sig)
        .map_err(|_| {
            "Signature de mise à jour invalide : installeur rejeté et non exécuté.".to_string()
        })
}

/// Anti-retour arrière : jamais d'installation automatique d'une version antérieure à celle en cours.
pub fn is_downgrade(current_version: &str, candidate_version: &str) -> bool {
    matches!(
        (parse_semver_tuple(current_version), parse_semver_tuple(candidate_version)),
        (Some(cur), Some(cand)) if cand < cur
    )
}

/// Empreinte SHA-256 en hexadécimal minuscule.
pub fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{:02x}", b))
        .collect()
}

/// Vérifie l'installeur téléchargé contre l'empreinte publiée dans le manifeste de la release.
/// Sans empreinte valide, l'installation automatique est refusée (téléchargement manuel uniquement).
pub fn verify_installer_digest(bytes: &[u8], expected_sha256: Option<&str>) -> Result<(), String> {
    let expected = expected_sha256
        .map(|e| e.trim().to_ascii_lowercase())
        .filter(|e| e.len() == 64 && e.chars().all(|c| c.is_ascii_hexdigit()))
        .ok_or_else(|| {
            "Le manifeste de mise à jour ne contient pas d'empreinte SHA-256 valide : installation automatique refusée, téléchargez l'installeur depuis la page des releases.".to_string()
        })?;
    let actual = sha256_hex(bytes);
    if actual != expected {
        return Err(format!(
            "Empreinte SHA-256 de l'installeur invalide (attendue {}…, obtenue {}…) : fichier rejeté et non exécuté.",
            &expected[..12],
            &actual[..12]
        ));
    }
    Ok(())
}

#[derive(Serialize)]
struct UpdateCheckResponse {
    /// Vrai si une clé publique est embarquée : seules les mises à jour signées seront installées.
    signature_enforced: bool,
    status: String,
    current_version: String,
    current_commit: String,
    latest_version: Option<String>,
    latest_commit: Option<String>,
    update_available: bool,
    release_name: Option<String>,
    release_url: String,
    installer_url: Option<String>,
    installer_name: Option<String>,
    extension_url: Option<String>,
    published_at: Option<String>,
    notes: String,
    message: String,
}

#[derive(Serialize)]
struct UpdateInstallResponse {
    started: bool,
    version: String,
    installer_path: String,
    backup_path: Option<String>,
    message: String,
}

pub fn parse_semver_tuple(raw: &str) -> Option<(u64, u64, u64)> {
    let clean = raw.trim().trim_start_matches('v').trim_start_matches('V');
    let core = clean.split(['-', '+']).next().unwrap_or(clean);
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

pub fn is_update_available(
    current_version: &str,
    current_commit: &str,
    latest_version: &str,
    latest_commit: Option<&str>,
) -> bool {
    match (
        parse_semver_tuple(current_version),
        parse_semver_tuple(latest_version),
    ) {
        (Some(cur), Some(lat)) => {
            if lat > cur {
                return true;
            }
            if lat < cur {
                return false;
            }
        }
        _ => {
            if latest_version.trim_start_matches('v') != current_version.trim_start_matches('v') {
                return true;
            }
        }
    }

    if let Some(lat_sha) = latest_commit {
        let cur_sha = current_commit.trim();
        let lat_sha = lat_sha.trim();
        if !cur_sha.is_empty()
            && !lat_sha.is_empty()
            && cur_sha != "local"
            && lat_sha != "local"
            && !lat_sha.eq_ignore_ascii_case(cur_sha)
        {
            return true;
        }
    }
    false
}

async fn fetch_latest_github_release(http: &Client) -> Result<GitHubReleasePayload, String> {
    let api_url = format!(
        "https://api.github.com/repos/{}/releases/latest",
        GITHUB_REPO
    );
    let resp = http
        .get(&api_url)
        .header(header::ACCEPT, "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .await
        .map_err(|e| format!("Impossible de contacter GitHub : {}", e))?;

    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        return Err("NO_RELEASE".to_string());
    }
    if !resp.status().is_success() {
        return Err(format!("GitHub API a répondu HTTP {}", resp.status()));
    }
    resp.json::<GitHubReleasePayload>()
        .await
        .map_err(|e| format!("Réponse GitHub illisible : {}", e))
}

fn find_release_assets(
    release: &GitHubReleasePayload,
) -> (
    Option<&GitHubReleaseAsset>,
    Option<&GitHubReleaseAsset>,
    Option<&GitHubReleaseAsset>,
) {
    let installer = release
        .assets
        .iter()
        .find(|a| a.name.eq_ignore_ascii_case("Maxence-Immo-Setup-x64.exe"))
        .or_else(|| {
            release
                .assets
                .iter()
                .find(|a| a.name.to_ascii_lowercase().ends_with("-setup.exe"))
        })
        .or_else(|| {
            release
                .assets
                .iter()
                .find(|a| a.name.to_ascii_lowercase().ends_with(".exe"))
        });

    let extension = release
        .assets
        .iter()
        .find(|a| a.name.to_ascii_lowercase().contains("extension") && a.name.ends_with(".zip"));

    let manifest = release
        .assets
        .iter()
        .find(|a| a.name.eq_ignore_ascii_case("update-manifest.json"));

    (installer, extension, manifest)
}

async fn api_check_update(State(state): State<AppState>) -> Json<UpdateCheckResponse> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let current_commit = env!("MAXENCE_BUILD_SHA").to_string();
    let fallback_releases_url = format!("https://github.com/{}/releases", GITHUB_REPO);

    let release = match fetch_latest_github_release(&state.http).await {
        Ok(r) => r,
        Err(code) if code == "NO_RELEASE" => {
            return Json(UpdateCheckResponse {
        signature_enforced: parse_ed25519_public_key_pem(UPDATE_SIGNING_PUBLIC_KEY_PEM).is_some(),
                status: "no_release".to_string(),
                current_version,
                current_commit,
                latest_version: None,
                latest_commit: None,
                update_available: false,
                release_name: None,
                release_url: fallback_releases_url,
                installer_url: None,
                installer_name: None,
                extension_url: None,
                published_at: None,
                notes: String::new(),
                message: "Aucune release publiée pour le moment sur GitHub (build en cours ou premier déploiement).".to_string(),
            });
        }
        Err(err_msg) => {
            return Json(UpdateCheckResponse {
                signature_enforced: parse_ed25519_public_key_pem(UPDATE_SIGNING_PUBLIC_KEY_PEM)
                    .is_some(),
                status: "offline".to_string(),
                current_version,
                current_commit,
                latest_version: None,
                latest_commit: None,
                update_available: false,
                release_name: None,
                release_url: fallback_releases_url,
                installer_url: None,
                installer_name: None,
                extension_url: None,
                published_at: None,
                notes: String::new(),
                message: err_msg,
            });
        }
    };

    let (installer, extension, manifest_asset) = find_release_assets(&release);
    let mut latest_version = release.tag_name.trim_start_matches('v').to_string();
    let mut latest_commit: Option<String> = None;
    let mut published_at = release.published_at.clone();

    if let Some(m_asset) = manifest_asset {
        if m_asset.browser_download_url.starts_with(&format!(
            "https://github.com/{}/releases/download/",
            GITHUB_REPO
        )) {
            if let Ok(resp) = state.http.get(&m_asset.browser_download_url).send().await {
                if resp.status().is_success() {
                    if let Ok(manifest) = resp.json::<UpdateManifest>().await {
                        if let Some(v) = manifest.version.filter(|v| !v.trim().is_empty()) {
                            latest_version = v.trim_start_matches('v').to_string();
                        }
                        if let Some(c) = manifest.commit.filter(|c| !c.trim().is_empty()) {
                            latest_commit = Some(c.chars().take(7).collect());
                        }
                        if manifest.published_at.is_some() {
                            published_at = manifest.published_at;
                        }
                    }
                }
            }
        }
    }

    let update_available = is_update_available(
        &current_version,
        &current_commit,
        &latest_version,
        latest_commit.as_deref(),
    );

    let message = if update_available {
        format!(
            "Nouvelle version v{} disponible (installée : v{}).",
            latest_version, current_version
        )
    } else {
        format!(
            "Vous utilisez déjà la dernière version (v{}).",
            current_version
        )
    };

    let installer_url = installer.map(|a| a.browser_download_url.clone());
    let installer_name = installer.map(|a| a.name.clone());
    let extension_url = extension.map(|a| a.browser_download_url.clone());

    Json(UpdateCheckResponse {
        signature_enforced: parse_ed25519_public_key_pem(UPDATE_SIGNING_PUBLIC_KEY_PEM).is_some(),
        status: if update_available {
            "update_available".to_string()
        } else {
            "up_to_date".to_string()
        },
        current_version,
        current_commit,
        latest_version: Some(latest_version),
        latest_commit,
        update_available,
        release_name: release.name,
        release_url: release.html_url,
        installer_url,
        installer_name,
        extension_url,
        published_at,
        notes: release.body.unwrap_or_default(),
        message,
    })
}

async fn api_install_update(
    State(state): State<AppState>,
) -> Result<Json<UpdateInstallResponse>, (StatusCode, String)> {
    if state
        .update_in_progress
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err((
            StatusCode::CONFLICT,
            "Une mise à jour est déjà en cours de téléchargement.".to_string(),
        ));
    }
    struct UpdateGuard(Arc<AtomicBool>);
    impl Drop for UpdateGuard {
        fn drop(&mut self) {
            self.0.store(false, Ordering::SeqCst);
        }
    }
    let _guard = UpdateGuard(state.update_in_progress.clone());

    let release = fetch_latest_github_release(&state.http)
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, e))?;

    let (installer, _, manifest_asset) = find_release_assets(&release);
    let installer = installer.ok_or_else(|| {
        (
            StatusCode::NOT_FOUND,
            "Aucun installeur Windows (.exe) trouvé dans la dernière release GitHub.".to_string(),
        )
    })?;

    let expected_prefix = format!("https://github.com/{}/releases/download/", GITHUB_REPO);
    if !installer.browser_download_url.starts_with(&expected_prefix)
        || !installer.name.to_ascii_lowercase().ends_with(".exe")
    {
        return Err((
            StatusCode::BAD_REQUEST,
            "URL d'installeur GitHub invalide.".to_string(),
        ));
    }

    // Manifeste OBLIGATOIRE : il porte l'empreinte SHA-256 de l'installeur publiée par la CI.
    let manifest_asset = manifest_asset
        .filter(|m| m.browser_download_url.starts_with(&expected_prefix))
        .ok_or_else(|| {
            (
                StatusCode::BAD_GATEWAY,
                "Manifeste de mise à jour introuvable : installation automatique refusée, téléchargez l'installeur depuis la page des releases.".to_string(),
            )
        })?;
    let manifest = state
        .http
        .get(&manifest_asset.browser_download_url)
        .send()
        .await
        .map_err(|e| {
            (
                StatusCode::BAD_GATEWAY,
                format!("Manifeste injoignable : {}", e),
            )
        })?
        .json::<UpdateManifest>()
        .await
        .map_err(|e| {
            (
                StatusCode::BAD_GATEWAY,
                format!("Manifeste illisible : {}", e),
            )
        })?;
    if let Some(name) = manifest.installer_name.as_deref() {
        if !name.eq_ignore_ascii_case(&installer.name) {
            return Err((
                StatusCode::BAD_GATEWAY,
                format!(
                    "Le manifeste décrit « {} » mais la release propose « {} » : installation refusée.",
                    name, installer.name
                ),
            ));
        }
    }
    let mut version = release.tag_name.trim_start_matches('v').to_string();
    if let Some(v) = manifest.version.as_deref().filter(|v| !v.trim().is_empty()) {
        version = v.trim_start_matches('v').to_string();
    }

    // 1. Sauvegarde automatique de sécurité avant la mise à jour (toutes vos données locales)
    let backup_path = match state.storage.export_backup() {
        Ok(bundle) => {
            let backups_dir = state.data_dir.join("backups");
            let _ = tokio::fs::create_dir_all(&backups_dir).await;
            let file_name = format!(
                "auto-before-update-{}.json",
                Utc::now().format("%Y%m%d-%H%M%S")
            );
            let target = backups_dir.join(file_name);
            if let Ok(json_str) = serde_json::to_string_pretty(&bundle) {
                if tokio::fs::write(&target, json_str).await.is_ok() {
                    Some(target.to_string_lossy().to_string())
                } else {
                    None
                }
            } else {
                None
            }
        }
        Err(_) => None,
    };

    // 2. Téléchargement de l'installeur officiel depuis GitHub Releases (timeout 180s sur le client partagé)
    let resp = state
        .http
        .get(&installer.browser_download_url)
        .timeout(Duration::from_secs(180))
        .send()
        .await
        .map_err(|e| {
            (
                StatusCode::BAD_GATEWAY,
                format!("Échec du téléchargement de la mise à jour : {}", e),
            )
        })?;

    if !resp.status().is_success() {
        return Err((
            StatusCode::BAD_GATEWAY,
            format!("Téléchargement refusé (HTTP {})", resp.status()),
        ));
    }

    let bytes = resp.bytes().await.map_err(|e| {
        (
            StatusCode::BAD_GATEWAY,
            format!("Flux de téléchargement interrompu : {}", e),
        )
    })?;

    if bytes.len() < 100_000 {
        return Err((
            StatusCode::BAD_GATEWAY,
            "Fichier téléchargé incomplet ou invalide.".to_string(),
        ));
    }
    // Intégrité : l'installeur n'est écrit sur disque et lancé que si son empreinte correspond au manifeste
    verify_installer_digest(&bytes, manifest.installer_sha256.as_deref())
        .map_err(|e| (StatusCode::BAD_GATEWAY, e))?;
    if is_downgrade(env!("CARGO_PKG_VERSION"), &version) {
        return Err((
            StatusCode::BAD_GATEWAY,
            format!(
                "La release proposée (v{}) est antérieure à la version installée (v{}) : installation refusée.",
                version,
                env!("CARGO_PKG_VERSION")
            ),
        ));
    }
    // Authenticité : si une clé publique est embarquée, la signature Ed25519 de la CI est obligatoire
    if let Some(public_key) = parse_ed25519_public_key_pem(UPDATE_SIGNING_PUBLIC_KEY_PEM) {
        let signed_version = manifest.version.as_deref().unwrap_or_default();
        let signed_commit = manifest.commit.as_deref().unwrap_or_default();
        let signature = manifest.signature.as_deref().ok_or_else(|| {
            (
                StatusCode::BAD_GATEWAY,
                "Mise à jour non signée alors que la vérification de signature est activée : installation refusée.".to_string(),
            )
        })?;
        let message = update_signing_message(signed_version, signed_commit, &sha256_hex(&bytes));
        verify_update_signature(&public_key, &message, signature)
            .map_err(|e| (StatusCode::BAD_GATEWAY, e))?;
    }

    let safe_stem = installer
        .name
        .trim_end_matches(".exe")
        .trim_end_matches(".EXE")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect::<String>();
    let unique_name = format!(
        "{}-{}.exe",
        if safe_stem.is_empty() {
            "Maxence-Immo-Setup-x64"
        } else {
            &safe_stem
        },
        Utc::now().format("%Y%m%d-%H%M%S")
    );
    let target_exe = std::env::temp_dir().join(unique_name);

    tokio::fs::write(&target_exe, &bytes).await.map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Impossible d'écrire l'installeur temporaire : {}", e),
        )
    })?;

    // 3. Lancement direct de l'installeur NSIS sous Windows (conserve 100 % la base SQLite)
    #[cfg(target_os = "windows")]
    let started = std::process::Command::new(&target_exe).spawn().is_ok();

    #[cfg(not(target_os = "windows"))]
    let started = false;

    let message = if started {
        format!(
            "Installeur Maxence-Immo v{} téléchargé et lancé ! Suivez l'assistant Windows : toutes vos données locales ont été sauvegardées.",
            version
        )
    } else {
        format!(
            "Installeur Maxence-Immo v{} téléchargé dans {}.",
            version,
            target_exe.display()
        )
    };

    Ok(Json(UpdateInstallResponse {
        started,
        version,
        installer_path: target_exe.to_string_lossy().to_string(),
        backup_path,
        message,
    }))
}

#[derive(Deserialize)]
struct RemoteBaremesDocument {
    period_label: Option<String>,
    sources: Option<Vec<String>>,
    baremes: Baremes2026,
}

#[derive(Serialize)]
struct BaremesSyncReport {
    live_bdf_ok: bool,
    live_official_json_ok: bool,
    period_label: String,
    sources: Vec<String>,
    synced_at: String,
    /// Champs saisis manuellement et conservés (non écrasés par la synchronisation).
    preserved_manual_fields: Vec<String>,
    /// Valeurs en ligne rejetées par les contrôles de plausibilité.
    rejected: Vec<String>,
}

/// Fusionne de nouvelles valeurs officielles avec les barèmes courants : tout champ que l'utilisateur a modifié
/// depuis la dernière synchronisation (valeur courante ≠ instantané officiel précédent) est conservé.
pub fn merge_official_baremes(
    current: &Baremes2026,
    last_official: &Baremes2026,
    new_official: &Baremes2026,
) -> (Baremes2026, Vec<String>) {
    let to_map = |b: &Baremes2026| match serde_json::to_value(b) {
        Ok(serde_json::Value::Object(m)) => m,
        _ => serde_json::Map::new(),
    };
    let cur = to_map(current);
    let last = to_map(last_official);
    let mut merged = to_map(new_official);
    let mut preserved = Vec::new();
    for (key, cur_val) in &cur {
        if last.get(key) != Some(cur_val) && merged.get(key) != Some(cur_val) {
            merged.insert(key.clone(), cur_val.clone());
            preserved.push(key.clone());
        }
    }
    let merged = serde_json::from_value(serde_json::Value::Object(merged))
        .unwrap_or_else(|_| new_official.clone());
    (merged, preserved)
}

fn within_abs(new: Decimal, reference: Decimal, max_delta: Decimal) -> bool {
    (new - reference).abs() <= max_delta
}

fn within_rel(new: Decimal, reference: Decimal, max_ratio: Decimal) -> bool {
    reference > Decimal::ZERO && ((new - reference).abs() / reference) <= max_ratio
}

#[derive(Serialize)]
struct BaremesSyncResponse {
    bootstrap: BootstrapResponse,
    sync: BaremesSyncReport,
}

fn strip_html_to_normalized_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len() / 2);
    let mut in_tag = false;
    for ch in html.chars() {
        match ch {
            '<' => {
                in_tag = true;
                out.push(' ');
            }
            '>' => {
                in_tag = false;
                out.push(' ');
            }
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    let decoded = out
        .replace("&nbsp;", " ")
        .replace("&#160;", " ")
        .replace(['\u{00A0}', '\u{202F}'], " ")
        .replace("&rsquo;", "'")
        .replace("&#039;", "'")
        .replace("&eacute;", "é")
        .replace("&egrave;", "è")
        .replace("&ecirc;", "ê")
        .replace("&agrave;", "à")
        .replace("&amp;", "&");
    decoded.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn extract_percentages_from_slice(slice: &str) -> Vec<Decimal> {
    let bytes = slice.as_bytes();
    let mut found = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            if i < bytes.len() && (bytes[i] == b',' || bytes[i] == b'.') {
                let sep = i;
                i += 1;
                let frac_start = i;
                while i < bytes.len() && bytes[i].is_ascii_digit() {
                    i += 1;
                }
                if i > frac_start && (i - frac_start) <= 2 && (sep - start) <= 2 {
                    let mut j = i;
                    while j < bytes.len() && bytes[j] == b' ' {
                        j += 1;
                    }
                    if j < bytes.len() && bytes[j] == b'%' {
                        let num_str = slice[start..i].replace(',', ".");
                        if let Ok(val) = num_str.parse::<Decimal>() {
                            if val >= Decimal::new(150, 2) && val <= Decimal::new(1500, 2) {
                                found.push(val);
                            }
                        }
                        i = j + 1;
                        continue;
                    }
                }
            }
        }
        i += 1;
    }
    found
}

fn find_rates_after_markers(
    text_lower: &str,
    markers: &[&str],
    stop_markers: &[&str],
) -> Vec<Decimal> {
    for marker in markers {
        let mut search_from = 0usize;
        while let Some(rel_idx) = text_lower[search_from..].find(marker) {
            let after_start = search_from + rel_idx + marker.len();
            if after_start >= text_lower.len() {
                break;
            }
            let max_end = text_lower.len().min(after_start + 180);
            let mut safe_end = max_end;
            while safe_end > after_start && !text_lower.is_char_boundary(safe_end) {
                safe_end -= 1;
            }
            let mut window = &text_lower[after_start..safe_end];
            for stop in stop_markers {
                if let Some(stop_pos) = window.find(stop) {
                    window = &window[..stop_pos];
                }
            }
            let pcts = extract_percentages_from_slice(window);
            if !pcts.is_empty() {
                return pcts;
            }
            search_from = after_start;
        }
    }
    Vec::new()
}

fn find_rate_after_markers(
    text_lower: &str,
    markers: &[&str],
    stop_markers: &[&str],
) -> Option<Decimal> {
    find_rates_after_markers(text_lower, markers, stop_markers)
        .into_iter()
        .max()
}

/// Extrait les seuils d'usure immobiliers officiels (20 ans et plus, 10 à < 20 ans, < 10 ans)
/// ainsi que le taux effectif moyen pratiqué officiel (≥ 20 ans) depuis Banque de France / economie.gouv.fr.
pub fn extract_bdf_usury_and_avg_rates(
    html: &str,
) -> Option<(Decimal, Decimal, Option<Decimal>, Decimal)> {
    let text = strip_html_to_normalized_text(html).to_lowercase();
    let pcts_20p = find_rates_after_markers(
        &text,
        &[
            "durée de 20 ans et plus",
            "duree de 20 ans et plus",
            "20 ans et plus",
        ],
        &[
            "taux variable",
            "prêts relais",
            "prets relais",
            "crédits à la consommation",
        ],
    );
    let r_20p = pcts_20p.iter().copied().max()?;
    // Sur le tableau officiel Banque de France, la 1re colonne est le taux effectif moyen pratiqué (≈ 3/4 du seuil d'usure)
    let avg_20p = pcts_20p
        .iter()
        .copied()
        .filter(|v| *v < r_20p && *v >= Decimal::new(150, 2))
        .min()
        .unwrap_or_else(|| (r_20p * Decimal::new(75, 2)).round_dp(2));

    let r_10_20 = find_rate_after_markers(
        &text,
        &[
            "entre 10 ans et moins de 20 ans",
            "10 ans et moins de 20 ans",
            "de 10 ans à moins de 20 ans",
        ],
        &["20 ans et plus", "taux variable"],
    )?;
    let r_u10 = find_rate_after_markers(
        &text,
        &[
            "inférieure à 10 ans",
            "inferieure a 10 ans",
            "entre 2 ans et moins de 10 ans",
            "moins de 10 ans",
        ],
        &["10 ans et moins de 20 ans", "20 ans et plus"],
    );
    Some((r_20p, r_10_20, r_u10, avg_20p))
}

/// Extrait les seuils d'usure immobiliers officiels (20 ans et plus, 10 à < 20 ans, < 10 ans).
pub fn extract_bdf_usury_rates(html: &str) -> Option<(Decimal, Decimal, Option<Decimal>)> {
    let (r20, r10, ru10, _) = extract_bdf_usury_and_avg_rates(html)?;
    Some((r20, r10, ru10))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AnilBrsCeilings {
    pub cap_1p: Decimal,
    pub cap_2p: Decimal,
    pub cap_3p: Decimal,
    pub cap_4p: Decimal,
    pub cap_5p: Decimal,
    pub cap_6p: Decimal,
    pub cap_extra: Option<Decimal>,
    pub price_cap_ht_m2_zone_a: Option<Decimal>,
    pub price_cap_ht_m2_zone_abis: Option<Decimal>,
}

/// Extrait le premier entier euro (format "38.844", "38 844", "38844") dans `[min_v, max_v]` après un marqueur.
fn extract_euro_int_after(
    text_lower: &str,
    markers: &[&str],
    min_v: i64,
    max_v: i64,
    window_bytes: usize,
) -> Option<Decimal> {
    for marker in markers {
        let mut search_from = 0usize;
        while let Some(rel_idx) = text_lower[search_from..].find(marker) {
            let after_start = search_from + rel_idx + marker.len();
            if after_start >= text_lower.len() {
                break;
            }
            let mut safe_end = text_lower.len().min(after_start + window_bytes);
            while safe_end > after_start && !text_lower.is_char_boundary(safe_end) {
                safe_end -= 1;
            }
            let window = &text_lower[after_start..safe_end];
            let bytes = window.as_bytes();
            let mut i = 0usize;
            while i < bytes.len() {
                if bytes[i].is_ascii_digit() {
                    let mut digits = String::new();
                    let mut j = i;
                    while j < bytes.len() {
                        let b = bytes[j];
                        if b.is_ascii_digit() {
                            digits.push(b as char);
                            j += 1;
                        } else if (b == b' ' || b == b'.')
                            && digits.len() <= 3
                            && j + 3 < bytes.len()
                            && bytes[j + 1].is_ascii_digit()
                            && bytes[j + 2].is_ascii_digit()
                            && bytes[j + 3].is_ascii_digit()
                            && (j + 4 >= bytes.len() || !bytes[j + 4].is_ascii_digit())
                        {
                            j += 1;
                        } else {
                            break;
                        }
                    }
                    if let Ok(val) = digits.parse::<i64>() {
                        if val >= min_v && val <= max_v {
                            return Some(Decimal::from(val));
                        }
                    }
                    i = j;
                } else {
                    i += 1;
                }
            }
            search_from = after_start;
        }
    }
    None
}

/// Extrait les plafonds officiels BRS / PSLA / TVA 5,5 % (Zone A / A bis) depuis ANIL ou BoRiS (beta.gouv.fr).
pub fn extract_anil_psla_brs_ceilings(html: &str) -> Option<AnilBrsCeilings> {
    let text = strip_html_to_normalized_text(html).to_lowercase();
    let cap_1p = extract_euro_int_after(
        &text,
        &[
            "une personne seule",
            "1 personne seule",
            "cat. 1 - 1 personne",
        ],
        28_000,
        65_000,
        140,
    )?;
    let cap_2p = extract_euro_int_after(
        &text,
        &[
            "deux personnes ne comportant",
            "2 personnes sans personne",
            "cat. 2 - 2 personnes",
        ],
        42_000,
        95_000,
        220,
    )?;
    let cap_3p = extract_euro_int_after(
        &text,
        &[
            "trois personnes ou une pers",
            "3 personnes, ou 1 personne",
            "cat. 3 - 3 personnes",
        ],
        55_000,
        125_000,
        260,
    )?;
    let cap_4p = extract_euro_int_after(
        &text,
        &[
            "quatre personnes ou une pers",
            "4 personnes, ou 1 personne",
            "cat. 4 - 4 personnes",
        ],
        65_000,
        150_000,
        260,
    )?;
    let cap_5p = extract_euro_int_after(
        &text,
        &[
            "cinq personnes ou une pers",
            "5 personnes, ou 1 personne",
            "cat. 5 - 5 personnes",
        ],
        75_000,
        180_000,
        260,
    )?;
    let cap_6p = extract_euro_int_after(
        &text,
        &[
            "six personnes ou une pers",
            "6 personnes, ou 1 personne",
            "cat. 6 - 6 personnes",
        ],
        85_000,
        210_000,
        260,
    )?;
    if !(cap_1p < cap_2p
        && cap_2p < cap_3p
        && cap_3p < cap_4p
        && cap_4p < cap_5p
        && cap_5p < cap_6p)
    {
        return None;
    }
    let cap_extra = extract_euro_int_after(
        &text,
        &["personne supplémentaire", "personne supplementaire"],
        8_000,
        25_000,
        100,
    );
    let price_cap_ht_m2_zone_abis = extract_euro_int_after(&text, &["a bis"], 4_500, 8_500, 60);
    let price_cap_ht_m2_zone_a = extract_zone_a_price_cap(&text);
    Some(AnilBrsCeilings {
        cap_1p,
        cap_2p,
        cap_3p,
        cap_4p,
        cap_5p,
        cap_6p,
        cap_extra,
        price_cap_ht_m2_zone_a,
        price_cap_ht_m2_zone_abis,
    })
}

/// Plafond de prix HT/m² en zone A : marqueur « zone a » strict, en excluant « zone a bis »
/// (l'ancien marqueur " a " capturait le premier nombre suivant n'importe quel « a » du texte).
fn extract_zone_a_price_cap(text_lower: &str) -> Option<Decimal> {
    let marker = "zone a";
    let mut from = 0usize;
    while let Some(rel) = text_lower[from..].find(marker) {
        let after = from + rel + marker.len();
        let rest = text_lower[after..].trim_start_matches([' ', ':', '\u{a0}']);
        let next_is_letter = text_lower[after..]
            .chars()
            .next()
            .is_some_and(|c| c.is_alphabetic());
        if !rest.starts_with("bis") && !next_is_letter {
            let mut end = text_lower.len().min(after + 50);
            while end > after && !text_lower.is_char_boundary(end) {
                end -= 1;
            }
            // Sentinelle non vide : un marqueur vide ferait boucler extract_euro_int_after indéfiniment
            let probe = format!("§{}", &text_lower[after..end]);
            if let Some(v) = extract_euro_int_after(&probe, &["§"], 3_500, 6_500, 60) {
                return Some(v);
            }
        }
        from = after;
    }
    None
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActionLogementTerms {
    pub max_eur: Decimal,
    pub rate_pct: Decimal,
    pub max_months: u16,
}

/// Extrait en direct les caractéristiques du Prêt Accession depuis actionlogement.fr/le-pret-accession.
pub fn extract_action_logement_terms(html: &str) -> Option<ActionLogementTerms> {
    let text = strip_html_to_normalized_text(html).to_lowercase();
    let max_eur = extract_euro_int_after(
        &text,
        &[
            "montant maximum du prêt",
            "montant maximum du pret",
            "jusqu'à",
        ],
        15_000,
        60_000,
        60,
    )?;
    let rate_pct = find_rate_after_markers(
        &text,
        &[
            "taux d'intérêt nominal annuel",
            "taux d'interet nominal annuel",
            "taux fixe de",
        ],
        &["taeg", "assurance", "utilisation"],
    )
    .filter(|r| *r >= Decimal::new(25, 2) && *r <= Decimal::new(400, 2))
    .or_else(|| {
        // Recherche dédiée "taux fixe de 1 %" (non capturé par le filtre >= 1.50 % des taux d'usure)
        for marker in [
            "taux fixe de",
            "taux d'intérêt nominal annuel",
            "taux d'interet nominal annuel",
        ] {
            if let Some(pos) = text.find(marker) {
                let start = pos + marker.len();
                let mut end = text.len().min(start + 60);
                while end > start && !text.is_char_boundary(end) {
                    end -= 1;
                }
                let win = &text[start..end];
                let mut i = 0usize;
                let b = win.as_bytes();
                while i < b.len() {
                    if b[i].is_ascii_digit() {
                        let s = i;
                        while i < b.len() && (b[i].is_ascii_digit() || b[i] == b',' || b[i] == b'.')
                        {
                            i += 1;
                        }
                        let mut j = i;
                        while j < b.len() && b[j] == b' ' {
                            j += 1;
                        }
                        if j < b.len() && b[j] == b'%' {
                            if let Ok(v) = win[s..i].replace(',', ".").parse::<Decimal>() {
                                if v >= Decimal::new(25, 2) && v <= Decimal::new(400, 2) {
                                    return Some(v);
                                }
                            }
                        }
                    } else {
                        i += 1;
                    }
                }
            }
        }
        None
    })?;
    let max_years = extract_euro_int_after(
        &text,
        &["dans la limite de", "durée du prêt", "duree du pret"],
        10,
        25,
        50,
    )
    .and_then(|d| d.to_string().parse::<u16>().ok())
    .unwrap_or(25);
    Some(ActionLogementTerms {
        max_eur,
        rate_pct,
        max_months: max_years * 12,
    })
}

async fn fetch_live_bdf_usury(
    http: &Client,
) -> Option<(String, Decimal, Decimal, Option<Decimal>, Decimal)> {
    let now = Utc::now();
    let y = now.year();
    let q = ((now.month() - 1) / 3) + 1;
    let (next_y, next_q) = if q == 4 { (y + 1, 1) } else { (y, q + 1) };
    let (prev_y, prev_q) = if q == 1 { (y - 1, 4) } else { (y, q - 1) };

    let candidates = vec![
        (
            format!("Banque de France ({}-T{})", next_y, next_q),
            format!(
                "https://www.banque-france.fr/fr/statistiques/taux-et-cours/taux-dusure-{}-q{}",
                next_y, next_q
            ),
        ),
        (
            format!("Banque de France ({}-T{})", y, q),
            format!(
                "https://www.banque-france.fr/fr/statistiques/taux-et-cours/taux-dusure-{}-q{}",
                y, q
            ),
        ),
        (
            format!("Banque de France ({}-T{})", prev_y, prev_q),
            format!(
                "https://www.banque-france.fr/fr/statistiques/taux-et-cours/taux-dusure-{}-q{}",
                prev_y, prev_q
            ),
        ),
        // Pas de repli vers des pages de vulgarisation (economie.gouv, service-public) : elles peuvent afficher
        // les seuils d'un trimestre précédent. À défaut de page Banque de France, le référentiel JSON fait foi.
    ];

    for (label, url) in candidates {
        if let Ok(resp) = http.get(&url).timeout(Duration::from_secs(7)).send().await {
            if resp.status().is_success() {
                if let Ok(html) = resp.text().await {
                    if let Some((r20, r10, ru10, avg20)) = extract_bdf_usury_and_avg_rates(&html) {
                        return Some((label, r20, r10, ru10, avg20));
                    }
                }
            }
        }
    }
    None
}

async fn fetch_live_anil_brs_ceilings(http: &Client) -> Option<(String, AnilBrsCeilings)> {
    let y = Utc::now().year();
    let candidates = vec![
        (
            format!("ANIL (Plafonds BRS/PSLA/TVA 5,5 % {})", y),
            format!(
                "https://www.anil.org/aj-accession-sociale-psla-zones-anru-plafonds-{}/",
                y
            ),
        ),
        (
            format!("BoRiS beta.gouv.fr (Plafonds BRS {})", y),
            format!(
                "https://boris.beta.gouv.fr/blog/plafonds-de-revenus-brs-{}-tableau-complet-par-zone-et-composition-de-menage",
                y
            ),
        ),
        (
            format!("ANIL (Plafonds BRS/PSLA/TVA 5,5 % {})", y - 1),
            format!(
                "https://www.anil.org/aj-accession-sociale-psla-zones-anru-plafonds-{}/",
                y - 1
            ),
        ),
    ];
    for (label, url) in candidates {
        if let Ok(resp) = http.get(&url).timeout(Duration::from_secs(7)).send().await {
            if resp.status().is_success() {
                if let Ok(html) = resp.text().await {
                    if let Some(ceilings) = extract_anil_psla_brs_ceilings(&html) {
                        return Some((label, ceilings));
                    }
                }
            }
        }
    }
    None
}

async fn fetch_live_action_logement_terms(http: &Client) -> Option<(String, ActionLogementTerms)> {
    let url = "https://www.actionlogement.fr/le-pret-accession";
    if let Ok(resp) = http.get(url).timeout(Duration::from_secs(7)).send().await {
        if resp.status().is_success() {
            if let Ok(html) = resp.text().await {
                if let Some(terms) = extract_action_logement_terms(&html) {
                    return Some((
                        "Action Logement (Prêt Accession officiel)".to_string(),
                        terms,
                    ));
                }
            }
        }
    }
    None
}

async fn sync_baremes_internal(
    state: &AppState,
) -> Result<BaremesSyncReport, (StatusCode, String)> {
    let current = state.storage.get_baremes().unwrap_or_default();
    let mut sources: Vec<String> = Vec::new();
    let mut period_label = "Barèmes actuels conservés (mode hors-ligne)".to_string();
    let mut live_official_json_ok = false;
    let mut live_bdf_ok = false;
    let mut any_live_update = false;

    let official_json_url = format!(
        "https://raw.githubusercontent.com/{}/main/data/baremes-officiels.json",
        GITHUB_REPO
    );
    let json_fut = async {
        match state
            .http
            .get(&official_json_url)
            .timeout(Duration::from_secs(7))
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => {
                resp.json::<RemoteBaremesDocument>().await.ok()
            }
            _ => None,
        }
    };

    // Requêtes parallèles sur toutes les sources officielles (sans clé API) :
    // 1. Référentiel JSON maintenu, 2. Banque de France, 3. ANIL / BoRiS (BRS/TVA 5,5%), 4. Action Logement
    let (json_doc, bdf_res, anil_res, al_res) = tokio::join!(
        json_fut,
        fetch_live_bdf_usury(&state.http),
        fetch_live_anil_brs_ceilings(&state.http),
        fetch_live_action_logement_terms(&state.http)
    );

    let mut rejected: Vec<String> = Vec::new();
    // Référence = dernières valeurs officielles connues (ou barèmes courants au premier passage)
    let last_official = state
        .storage
        .get_baremes_official_snapshot()
        .ok()
        .flatten()
        .unwrap_or_else(|| current.clone());
    let mut official = last_official.clone();

    if let Some(doc) = json_doc {
        match doc.baremes.validate() {
            Ok(()) => {
                official = doc.baremes;
                live_official_json_ok = true;
                any_live_update = true;
                if let Some(lbl) = doc.period_label {
                    period_label = lbl;
                }
                if let Some(srcs) = doc.sources {
                    sources.extend(srcs);
                } else {
                    sources.push("Référentiel officiel DMTO / BRS / Action Logement".to_string());
                }
            }
            Err(e) => rejected.push(format!(
                "Référentiel JSON en ligne incohérent ignoré : {}",
                e
            )),
        }
    }

    if let Some((bdf_label, r_20p, r_10_20, r_u10, avg_20p)) = bdf_res {
        // Plausibilité : variation trimestrielle ≤ 1,5 pt et taux moyen < seuil d'usure
        let max_delta = Decimal::new(150, 2);
        let plausible = within_abs(r_20p, official.usury_20y_plus_pct, max_delta)
            && within_abs(r_10_20, official.usury_10_to_20y_pct, max_delta)
            && r_u10.is_none_or(|u| within_abs(u, official.usury_under_10y_pct, max_delta))
            && avg_20p < r_20p;
        if plausible {
            official.usury_20y_plus_pct = r_20p;
            official.usury_10_to_20y_pct = r_10_20;
            if let Some(u10) = r_u10 {
                official.usury_under_10y_pct = u10;
            }
            official.bdf_avg_rate_20y_plus_pct = avg_20p;
            live_bdf_ok = true;
            any_live_update = true;
            sources.insert(
                0,
                format!(
                    "{} (en direct : usure ≥20 ans = {} %, 10–20 ans = {} %, taux moyen = {} %)",
                    bdf_label,
                    fr_dec(r_20p, 2),
                    fr_dec(r_10_20, 2),
                    fr_dec(avg_20p, 2)
                ),
            );
            if !live_official_json_ok {
                period_label = format!("{} + sources officielles en direct", bdf_label);
            }
        } else {
            rejected.push(format!(
                "{} : seuils lus ({} % / {} %) trop éloignés des valeurs connues ({} % / {} %) — ignorés.",
                bdf_label,
                r_20p,
                r_10_20,
                official.usury_20y_plus_pct,
                official.usury_10_to_20y_pct
            ));
        }
    }

    if let Some((anil_label, ceilings)) = anil_res {
        // Plausibilité : plafonds de ressources à ±15 % des valeurs connues
        let max_ratio = Decimal::new(15, 2);
        let plausible = within_rel(ceilings.cap_1p, official.brs_rfr_cap_1p, max_ratio)
            && within_rel(ceilings.cap_2p, official.brs_rfr_cap_2p, max_ratio)
            && within_rel(ceilings.cap_3p, official.brs_rfr_cap_3p, max_ratio)
            && within_rel(ceilings.cap_4p, official.brs_rfr_cap_4p, max_ratio)
            && within_rel(ceilings.cap_5p, official.brs_rfr_cap_5p, max_ratio)
            && within_rel(ceilings.cap_6p, official.brs_rfr_cap_6p, max_ratio);
        if plausible {
            official.brs_rfr_cap_1p = ceilings.cap_1p;
            official.brs_rfr_cap_2p = ceilings.cap_2p;
            official.brs_rfr_cap_3p = ceilings.cap_3p;
            official.brs_rfr_cap_4p = ceilings.cap_4p;
            official.brs_rfr_cap_5p = ceilings.cap_5p;
            official.brs_rfr_cap_6p = ceilings.cap_6p;
            if let Some(ext) = ceilings
                .cap_extra
                .filter(|e| within_rel(*e, official.brs_rfr_cap_extra, max_ratio))
            {
                official.brs_rfr_cap_extra = ext;
            }
            official.tva55_rfr_cap_1p = ceilings.cap_1p;
            official.tva55_rfr_cap_2p = ceilings.cap_2p;
            // Plafonds de prix : retenus seulement s'ils sont cohérents entre eux (zone A < zone A bis)
            match (
                ceilings.price_cap_ht_m2_zone_a,
                ceilings.price_cap_ht_m2_zone_abis,
            ) {
                (Some(pa), Some(pabis))
                    if pa < pabis
                        && within_rel(pa, official.brs_price_cap_ht_m2_zone_a, max_ratio)
                        && within_rel(pabis, official.brs_price_cap_ht_m2_zone_abis, max_ratio) =>
                {
                    official.brs_price_cap_ht_m2_zone_a = pa;
                    official.brs_price_cap_ht_m2_zone_abis = pabis;
                }
                (None, None) => {}
                _ => rejected.push(format!(
                    "{} : plafonds de prix HT/m² incohérents ignorés.",
                    anil_label
                )),
            }
            any_live_update = true;
            sources.insert(
                if live_bdf_ok { 1 } else { 0 },
                format!(
                    "{} (en direct : 1p = {} €, 2p = {} €, 3p = {} €)",
                    anil_label, ceilings.cap_1p, ceilings.cap_2p, ceilings.cap_3p
                ),
            );
        } else {
            rejected.push(format!(
                "{} : plafonds de ressources lus trop éloignés des valeurs connues — ignorés.",
                anil_label
            ));
        }
    }

    if let Some((al_label, terms)) = al_res {
        let plausible = within_rel(
            terms.max_eur,
            official.action_logement_max_eur,
            Decimal::new(50, 2),
        ) && within_abs(
            terms.rate_pct,
            official.action_logement_rate_pct,
            Decimal::new(200, 2),
        ) && (120..=300).contains(&terms.max_months);
        if plausible {
            official.action_logement_max_eur = terms.max_eur;
            official.action_logement_rate_pct = terms.rate_pct;
            official.action_logement_max_months = terms.max_months;
            any_live_update = true;
            sources.push(format!(
                "{} (en direct : {} € à {} %, max {} ans)",
                al_label,
                terms.max_eur,
                fr_dec(terms.rate_pct, 2),
                terms.max_months / 12
            ));
        } else {
            rejected.push(format!(
                "{} : conditions lues incohérentes ({} € à {} %, {} mois) — ignorées.",
                al_label, terms.max_eur, terms.rate_pct, terms.max_months
            ));
        }
    }

    let synced_at = Utc::now().to_rfc3339();
    let mut preserved_manual_fields = Vec::new();
    if any_live_update {
        if let Err(e) = official.validate() {
            rejected.push(format!(
                "Barèmes synchronisés incohérents, rien n'a été modifié : {}",
                e
            ));
        } else {
            let (merged, preserved) = merge_official_baremes(&current, &last_official, &official);
            preserved_manual_fields = preserved;
            merged.validate().map_err(|e| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!(
                        "Fusion des barèmes incohérente, rien n'a été modifié : {}",
                        e
                    ),
                )
            })?;
            state.storage.save_baremes(&merged).map_err(internal_err)?;
            state
                .storage
                .set_baremes_official_snapshot(&official)
                .map_err(internal_err)?;
            let _ = state.storage.set_baremes_last_sync(&synced_at);
            state.invalidate_calc_cache();
            state.recalculate_all_listings().map_err(internal_err)?;
            state.emit_event(
                "baremes_synced",
                serde_json::json!({ "live_bdf_ok": live_bdf_ok, "synced_at": synced_at }),
            );
            if !preserved_manual_fields.is_empty() {
                sources.push(format!(
                    "Valeurs saisies manuellement conservées : {}",
                    preserved_manual_fields.join(", ")
                ));
            }
        }
    } else if sources.is_empty() {
        sources.push(
            "Sources en ligne indisponibles — vos barèmes enregistrés ont été conservés intacts."
                .to_string(),
        );
    }
    for r in &rejected {
        sources.push(format!("⚠ {}", r));
    }

    Ok(BaremesSyncReport {
        live_bdf_ok,
        live_official_json_ok,
        period_label,
        sources,
        synced_at,
        preserved_manual_fields,
        rejected,
    })
}

async fn api_sync_baremes(
    State(state): State<AppState>,
) -> Result<Json<BaremesSyncResponse>, (StatusCode, String)> {
    let sync = sync_baremes_internal(&state).await?;
    let Json(bootstrap) = api_bootstrap(State(state)).await?;
    Ok(Json(BaremesSyncResponse { bootstrap, sync }))
}

const EXTENSION_FILES: &[&str] = &[
    "manifest.json",
    "background.js",
    "content.js",
    "popup.html",
    "popup.css",
    "popup.js",
    "icons/icon16.png",
    "icons/icon48.png",
    "icons/icon128.png",
];

fn extension_install_dir(data_dir: &FsPath) -> PathBuf {
    data_dir.join("chrome-extension")
}

pub fn extract_manifest_version(bytes: &[u8]) -> Option<String> {
    let val: serde_json::Value = serde_json::from_slice(bytes).ok()?;
    val.get("version")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn embedded_extension_version() -> String {
    ExtensionAssets::get("manifest.json")
        .and_then(|f| extract_manifest_version(&f.data))
        .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string())
}

fn installed_extension_version(data_dir: &FsPath) -> Option<String> {
    let manifest_path = extension_install_dir(data_dir).join("manifest.json");
    let bytes = std::fs::read(manifest_path).ok()?;
    extract_manifest_version(&bytes)
}

fn write_extension_files_to_dir(target_dir: &FsPath, files: &[(String, Vec<u8>)]) -> Result<usize> {
    std::fs::create_dir_all(target_dir)?;
    let mut written = 0usize;
    for (rel_path, content) in files {
        let clean = rel_path.trim_start_matches('/');
        if clean.is_empty() || clean.contains('\\') {
            continue;
        }
        let rel = FsPath::new(clean);
        let mut has_normal = false;
        let all_normal = rel.components().all(|c| {
            if matches!(c, Component::Normal(_)) {
                has_normal = true;
                true
            } else {
                false
            }
        });
        if !has_normal || !all_normal {
            continue;
        }
        let dest = target_dir.join(rel);
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(&dest, content)?;
        written += 1;
    }
    Ok(written)
}

fn sync_embedded_extension_to_dir(target_dir: &FsPath) -> Result<usize> {
    let mut files = Vec::new();
    for path in ExtensionAssets::iter() {
        if let Some(asset) = ExtensionAssets::get(path.as_ref()) {
            files.push((path.as_ref().to_string(), asset.data.into_owned()));
        }
    }
    write_extension_files_to_dir(target_dir, &files)
}

/// Maintient automatiquement le dossier local `<data_dir>/chrome-extension` à jour au démarrage
/// de l'application Windows (crée le dossier au premier lancement et le met à jour automatiquement
/// après chaque mise à jour de l'application, sans jamais rétrograder une version GitHub plus récente).
pub fn ensure_extension_synced_on_startup(data_dir: &FsPath) {
    let target_dir = extension_install_dir(data_dir);
    let embedded_ver = embedded_extension_version();
    let should_sync = match installed_extension_version(data_dir) {
        None => true,
        Some(disk_ver) => {
            match (
                parse_semver_tuple(&embedded_ver),
                parse_semver_tuple(&disk_ver),
            ) {
                (Some(emb), Some(disk)) => emb > disk,
                _ => embedded_ver != disk_ver,
            }
        }
    };
    if should_sync {
        if let Err(err) = sync_embedded_extension_to_dir(&target_dir) {
            warn!(
                "Impossible de synchroniser le dossier extension au démarrage : {}",
                err
            );
        } else {
            info!(
                "Dossier Extension Web Chrome synchronisé (v{}) → {}",
                embedded_ver,
                target_dir.display()
            );
        }
    }
}

fn crc32_ieee(data: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

/// Construit une archive ZIP standard (méthode STORED, compatible Windows Explorer, macOS, Linux et Chrome).
pub fn build_stored_zip(files: &[(String, Vec<u8>)]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central_dir = Vec::new();
    let mut count: u16 = 0;

    for (raw_name, content) in files {
        let name = raw_name
            .replace('\\', "/")
            .trim_start_matches('/')
            .to_string();
        if name.is_empty() {
            continue;
        }
        let name_bytes = name.as_bytes();
        let crc = crc32_ieee(content);
        let size = content.len() as u32;
        let local_offset = out.len() as u32;

        // Local File Header
        out.extend_from_slice(&0x0403_4B50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes()); // version needed
        out.extend_from_slice(&0x0800u16.to_le_bytes()); // UTF-8 filename flag
        out.extend_from_slice(&0u16.to_le_bytes()); // method 0 = STORED
        out.extend_from_slice(&0u16.to_le_bytes()); // mod time
        out.extend_from_slice(&0x5C21u16.to_le_bytes()); // mod date
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // extra len
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(content);

        // Central Directory Header
        central_dir.extend_from_slice(&0x0201_4B50u32.to_le_bytes());
        central_dir.extend_from_slice(&20u16.to_le_bytes()); // version made by
        central_dir.extend_from_slice(&20u16.to_le_bytes()); // version needed
        central_dir.extend_from_slice(&0x0800u16.to_le_bytes()); // UTF-8 flag
        central_dir.extend_from_slice(&0u16.to_le_bytes()); // method 0 = STORED
        central_dir.extend_from_slice(&0u16.to_le_bytes()); // mod time
        central_dir.extend_from_slice(&0x5C21u16.to_le_bytes()); // mod date
        central_dir.extend_from_slice(&crc.to_le_bytes());
        central_dir.extend_from_slice(&size.to_le_bytes());
        central_dir.extend_from_slice(&size.to_le_bytes());
        central_dir.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes()); // extra len
        central_dir.extend_from_slice(&0u16.to_le_bytes()); // comment len
        central_dir.extend_from_slice(&0u16.to_le_bytes()); // disk number
        central_dir.extend_from_slice(&0u16.to_le_bytes()); // internal attrs
        central_dir.extend_from_slice(&0u32.to_le_bytes()); // external attrs
        central_dir.extend_from_slice(&local_offset.to_le_bytes());
        central_dir.extend_from_slice(name_bytes);

        count = count.saturating_add(1);
    }

    let cd_offset = out.len() as u32;
    let cd_size = central_dir.len() as u32;
    out.extend_from_slice(&central_dir);

    // End of Central Directory Record
    out.extend_from_slice(&0x0605_4B50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes()); // disk num
    out.extend_from_slice(&0u16.to_le_bytes()); // cd start disk
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes()); // comment len

    out
}

fn collect_extension_files(data_dir: &FsPath) -> (String, Vec<(String, Vec<u8>)>) {
    let target_dir = extension_install_dir(data_dir);
    let mut files = Vec::new();
    let mut from_disk_ok = true;

    for rel in EXTENSION_FILES {
        if let Ok(bytes) = std::fs::read(target_dir.join(rel)) {
            files.push(((*rel).to_string(), bytes));
        } else {
            from_disk_ok = false;
            break;
        }
    }

    if from_disk_ok && !files.is_empty() {
        let ver = installed_extension_version(data_dir).unwrap_or_else(embedded_extension_version);
        return (ver, files);
    }

    let mut embedded = Vec::new();
    for path in ExtensionAssets::iter() {
        if let Some(asset) = ExtensionAssets::get(path.as_ref()) {
            embedded.push((path.as_ref().to_string(), asset.data.into_owned()));
        }
    }
    (embedded_extension_version(), embedded)
}

async fn fetch_remote_extension_manifest_version(http: &Client) -> Option<String> {
    let url = format!(
        "https://raw.githubusercontent.com/{}/main/extension/manifest.json",
        GITHUB_REPO
    );
    let resp = http.get(&url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let bytes = resp.bytes().await.ok()?;
    extract_manifest_version(&bytes)
}

async fn download_remote_extension_files(
    http: &Client,
) -> Result<(String, Vec<(String, Vec<u8>)>)> {
    let mut staged = Vec::with_capacity(EXTENSION_FILES.len());
    let mut remote_version: Option<String> = None;

    for rel in EXTENSION_FILES {
        let url = format!(
            "https://raw.githubusercontent.com/{}/main/extension/{}",
            GITHUB_REPO, rel
        );
        let resp = http.get(&url).send().await?;
        if !resp.status().is_success() {
            anyhow::bail!(
                "GitHub a répondu HTTP {} pour extension/{}",
                resp.status(),
                rel
            );
        }
        let bytes = resp.bytes().await?.to_vec();
        if *rel == "manifest.json" {
            remote_version = extract_manifest_version(&bytes);
            if remote_version.is_none() {
                anyhow::bail!("manifest.json distant invalide.");
            }
        }
        staged.push(((*rel).to_string(), bytes));
    }

    Ok((
        remote_version.unwrap_or_else(embedded_extension_version),
        staged,
    ))
}

#[derive(Deserialize, Default)]
struct ExtensionStatusQuery {
    check_remote: Option<bool>,
}

#[derive(Serialize)]
struct ExtensionStatusResponse {
    installed_dir: String,
    installed_exists: bool,
    installed_version: String,
    embedded_version: String,
    latest_remote_version: Option<String>,
    remote_update_available: bool,
    files_count: usize,
    auto_sync_enabled: bool,
}

async fn build_extension_status(state: &AppState, check_remote: bool) -> ExtensionStatusResponse {
    let target_dir = extension_install_dir(&state.data_dir);
    let embedded_ver = embedded_extension_version();
    let installed_ver_opt = installed_extension_version(&state.data_dir);
    let installed_exists = installed_ver_opt.is_some();
    let installed_version = installed_ver_opt.unwrap_or_else(|| embedded_ver.clone());

    let latest_remote_version = if check_remote {
        fetch_remote_extension_manifest_version(&state.http).await
    } else {
        None
    };

    let remote_update_available = latest_remote_version
        .as_deref()
        .map(|rv| is_update_available(&installed_version, "local", rv, None))
        .unwrap_or(false);

    let files_count = EXTENSION_FILES
        .iter()
        .filter(|rel| target_dir.join(rel).exists())
        .count();

    ExtensionStatusResponse {
        installed_dir: target_dir.to_string_lossy().to_string(),
        installed_exists,
        installed_version,
        embedded_version: embedded_ver,
        latest_remote_version,
        remote_update_available,
        files_count,
        auto_sync_enabled: true,
    }
}

async fn api_extension_status(
    State(state): State<AppState>,
    Query(query): Query<ExtensionStatusQuery>,
) -> Json<ExtensionStatusResponse> {
    Json(build_extension_status(&state, query.check_remote.unwrap_or(false)).await)
}

#[derive(Deserialize, Default)]
struct ExtensionSyncRequest {
    source: Option<String>,
}

#[derive(Serialize)]
struct ExtensionSyncResponse {
    status: ExtensionStatusResponse,
    source_used: String,
    files_written: usize,
    message: String,
}

async fn api_extension_sync(
    State(state): State<AppState>,
    payload: Option<Json<ExtensionSyncRequest>>,
) -> Result<Json<ExtensionSyncResponse>, (StatusCode, String)> {
    let mode = payload
        .and_then(|p| p.0.source)
        .unwrap_or_else(|| "auto".to_string());
    let target_dir = extension_install_dir(&state.data_dir);
    let embedded_ver = embedded_extension_version();

    let (source_used, files_written, message) = if mode == "embedded" {
        let n = sync_embedded_extension_to_dir(&target_dir).map_err(internal_err)?;
        (
            "embedded".to_string(),
            n,
            format!(
                "Extension Web Chrome v{} installée/synchronisée dans {}.",
                embedded_ver,
                target_dir.display()
            ),
        )
    } else {
        // Mode "auto" ou "github" : tente la mise à jour en direct depuis GitHub si plus récente (ou si demandé)
        let remote_ver = fetch_remote_extension_manifest_version(&state.http).await;
        let current_disk = installed_extension_version(&state.data_dir);
        let should_fetch_remote = match (&remote_ver, &current_disk) {
            (Some(rv), Some(dv)) => mode == "github" || is_update_available(dv, "local", rv, None),
            (Some(rv), None) => {
                mode == "github" || is_update_available(&embedded_ver, "local", rv, None)
            }
            (None, _) => false,
        };

        if should_fetch_remote {
            match download_remote_extension_files(&state.http).await {
                Ok((ver, files)) => {
                    let n =
                        write_extension_files_to_dir(&target_dir, &files).map_err(internal_err)?;
                    (
                        "github".to_string(),
                        n,
                        format!(
                            "Extension Web Chrome mise à jour en v{} depuis GitHub ! Cliquez sur ↻ dans le popup de l'extension (ou chrome://extensions) pour l'activer.",
                            ver
                        ),
                    )
                }
                Err(err) if mode == "github" => {
                    return Err((
                        StatusCode::BAD_GATEWAY,
                        format!("Téléchargement GitHub impossible : {}", err),
                    ));
                }
                Err(_) => {
                    let n = sync_embedded_extension_to_dir(&target_dir).map_err(internal_err)?;
                    (
                        "embedded".to_string(),
                        n,
                        format!(
                            "Extension Web Chrome v{} synchronisée localement (GitHub inaccessible).",
                            embedded_ver
                        ),
                    )
                }
            }
        } else {
            let all_files_present = EXTENSION_FILES
                .iter()
                .all(|rel| target_dir.join(rel).exists());
            let disk_is_newer_or_equal = current_disk.as_deref().is_some_and(|dv| {
                match (parse_semver_tuple(dv), parse_semver_tuple(&embedded_ver)) {
                    (Some(d), Some(e)) => d >= e,
                    _ => dv == embedded_ver,
                }
            });
            if all_files_present && disk_is_newer_or_equal {
                let dv = current_disk.unwrap_or_else(|| embedded_ver.clone());
                (
                    "disk".to_string(),
                    0usize,
                    format!(
                        "Extension Web Chrome v{} déjà à jour dans votre dossier local (aucun fichier écrasé).",
                        dv
                    ),
                )
            } else {
                let n = sync_embedded_extension_to_dir(&target_dir).map_err(internal_err)?;
                (
                    "embedded".to_string(),
                    n,
                    format!(
                        "Extension Web Chrome v{} à jour et synchronisée dans votre dossier local !",
                        embedded_ver
                    ),
                )
            }
        }
    };

    state.refresh_installed_ext_version();
    state.emit_event(
        "extension_synced",
        serde_json::json!({ "source": source_used, "files_written": files_written }),
    );
    let status = build_extension_status(&state, false).await;

    Ok(Json(ExtensionSyncResponse {
        status,
        source_used,
        files_written,
        message,
    }))
}

#[derive(Serialize)]
struct OpenFolderResponse {
    opened: bool,
    path: String,
}

async fn api_extension_open_folder(
    State(state): State<AppState>,
) -> Result<Json<OpenFolderResponse>, (StatusCode, String)> {
    let target_dir = extension_install_dir(&state.data_dir);
    if !target_dir.join("manifest.json").exists() {
        sync_embedded_extension_to_dir(&target_dir).map_err(internal_err)?;
    }

    #[cfg(target_os = "windows")]
    let opened = std::process::Command::new("explorer")
        .arg(&target_dir)
        .spawn()
        .is_ok();

    #[cfg(target_os = "macos")]
    let opened = std::process::Command::new("open")
        .arg(&target_dir)
        .spawn()
        .is_ok();

    #[cfg(all(unix, not(target_os = "macos")))]
    let opened = std::process::Command::new("xdg-open")
        .arg(&target_dir)
        .spawn()
        .is_ok();

    Ok(Json(OpenFolderResponse {
        opened,
        path: target_dir.to_string_lossy().to_string(),
    }))
}

async fn api_extension_download_zip(
    State(state): State<AppState>,
) -> Result<Response, (StatusCode, String)> {
    let (version, files) = collect_extension_files(&state.data_dir);
    if files.is_empty() {
        return Err((
            StatusCode::INTERNAL_SERVER_ERROR,
            "Aucun fichier d'extension disponible.".to_string(),
        ));
    }
    let zip_bytes = build_stored_zip(&files);
    let filename = format!("maxence-immo-chrome-extension-v{}.zip", version);
    Ok((
        [
            (header::CONTENT_TYPE, "application/zip".to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{}\"", filename),
            ),
        ],
        zip_bytes,
    )
        .into_response())
}

#[derive(Deserialize)]
struct CrawlStartRequest {
    url: String,
    portal: Option<String>,
    #[serde(default)]
    buy_type: Option<String>,
    #[serde(default)]
    price_caps: Option<CrawlPriceCaps>,
    max_listings: Option<usize>,
    max_pages: Option<usize>,
    close_when_done: Option<bool>,
    skip_known: Option<bool>,
}

#[derive(Serialize)]
struct CrawlStartResponse {
    job: CrawlJob,
    browser_launched: bool,
    launch_url: String,
}

#[derive(Serialize)]
struct CrawlJobDetailResponse {
    job: CrawlJob,
    local_token: String,
    known_urls: Vec<String>,
}

#[derive(Deserialize)]
struct CrawlStatusUpdateRequest {
    status: Option<String>,
    captured_count: Option<usize>,
    merged_count: Option<usize>,
    skipped_count: Option<usize>,
    pages_done: Option<usize>,
    current_page: Option<usize>,
    current_action: Option<String>,
}

#[derive(Deserialize)]
struct CrawlControlRequest {
    action: String, // "stop" | "pause" | "resume"
}

#[derive(Deserialize, Default)]
struct CrawlLaunchQuery {
    job: Option<String>,
}

fn spawn_local_browser_url(url: &str) -> bool {
    #[cfg(target_os = "windows")]
    let res = std::process::Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", url])
        .spawn();

    #[cfg(target_os = "macos")]
    let res = std::process::Command::new("open").arg(url).spawn();

    #[cfg(all(unix, not(target_os = "macos")))]
    let res = std::process::Command::new("xdg-open").arg(url).spawn();

    res.is_ok()
}

fn html_escape_minimal(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

async fn serve_crawl_launch_page(
    State(state): State<AppState>,
    Query(query): Query<CrawlLaunchQuery>,
) -> Html<String> {
    let job_id = query.job.unwrap_or_default();
    let job_opt = {
        let jobs = state.crawl_jobs.read().await;
        jobs.get(&job_id).cloned()
    };

    // N'expose le jeton local que pour une collecte légitime en attente (pending)
    let (portal_lbl, target_url, safe_job_id, exposed_token) = match job_opt {
        Some(j) => {
            let tok = if j.status == "pending" {
                state.local_token.clone()
            } else {
                String::new()
            };
            (j.portal, j.url, j.id, tok)
        }
        None => (
            "Portail".to_string(),
            String::new(),
            String::new(),
            String::new(),
        ),
    };

    let html = format!(
        r#"<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8" />
  <title>Maxence-Immo — Lancement de la collecte assistée</title>
  <style>
    :root {{ color-scheme: light dark; }}
    body {{ margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center; background:#f6f5f0; color:#132338; font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif; padding:24px; }}
    .card {{ max-width:520px; width:100%; background:#fff; border:1.5px solid #132338; border-radius:14px; padding:26px 28px; box-shadow:0 16px 40px rgba(16,30,48,0.12); }}
    .kicker {{ display:inline-block; background:#101e30; color:#dfb675; font-size:11px; font-weight:700; letter-spacing:0.08em; text-transform:uppercase; padding:3px 10px; border-radius:99px; }}
    h1 {{ margin:12px 0 8px; font-size:20px; }}
    p {{ margin:0 0 12px; font-size:13.5px; color:#4a5b70; line-height:1.5; }}
    .fallback {{ display:none; margin-top:16px; padding:14px; background:#fdf9f0; border:1px solid rgba(223,182,117,0.7); border-radius:10px; font-size:12.5px; color:#132338; }}
    .btn {{ display:inline-block; margin-top:10px; padding:9px 15px; border-radius:8px; background:#132338; color:#fff; text-decoration:none; font-weight:600; font-size:13px; border:none; cursor:pointer; }}
    .btn-ghost {{ background:#fff; color:#132338; border:1px solid #132338; margin-left:6px; }}
    code {{ font-family:ui-monospace,Consolas,monospace; background:#eeece5; padding:1px 5px; border-radius:4px; }}
    @media (prefers-color-scheme: dark) {{
      body {{ background:#0d131c; color:#e6ecf5; }}
      .card {{ background:#141d2b; border-color:#2a3a52; box-shadow:0 16px 40px rgba(0,0,0,0.45); }}
      p {{ color:#a7b6c9; }}
      .fallback {{ background:#1f1c14; border-color:rgba(223,182,117,0.45); color:#e6ecf5; }}
      .btn {{ background:#dfb675; color:#101e30; }}
      .btn-ghost {{ background:transparent; color:#e6ecf5; border-color:#3a4f6d; }}
      code {{ background:#1d283a; color:#f1d39f; }}
    }}
  </style>
</head>
<body>
  <div class="card" data-maxence-crawl-job="{job_id}" data-maxence-local-token="{local_token}">
    <span class="kicker">Maxence-Immo · Collecte assistée</span>
    <h1>Ouverture de la fenêtre dédiée ({portal})…</h1>
    <p id="status-msg">Transmission de la recherche à votre Extension Web Chrome. Cet onglet se fermera automatiquement dès que la fenêtre de collecte s'ouvre.</p>
    <div class="fallback" id="fallback-box">
      <strong>L'Extension Web Chrome v{ver} n'a pas encore répondu.</strong>
      <p style="margin:6px 0 8px;">Vérifiez que l'extension est installée et rechargée en <strong>v{ver}</strong> dans <code>chrome://extensions</code> (icône ↻), puis cliquez sur Réessayer :</p>
      <button class="btn" onclick="window.location.reload()">Réessayer</button>
      {manual_link}
    </div>
  </div>
  <script>
    setTimeout(() => {{
      const fb = document.getElementById('fallback-box');
      if (fb) fb.style.display = 'block';
    }}, 3500);
  </script>
</body>
</html>"#,
        ver = env!("CARGO_PKG_VERSION"),
        job_id = html_escape_minimal(&safe_job_id),
        local_token = html_escape_minimal(&exposed_token),
        portal = html_escape_minimal(&portal_lbl),
        manual_link = if !target_url.is_empty() {
            format!(
                r#" <a class="btn btn-ghost" href="{}">Ouvrir la recherche manuellement ↗</a>"#,
                html_escape_minimal(&target_url)
            )
        } else {
            String::new()
        }
    );

    Html(html)
}

fn is_crawl_active_status(status: &str) -> bool {
    matches!(status, "pending" | "running" | "paused" | "paused_captcha")
}

async fn api_crawl_start(
    State(state): State<AppState>,
    Json(req): Json<CrawlStartRequest>,
) -> Result<Json<CrawlStartResponse>, (StatusCode, String)> {
    let clean_url = validate_crawl_url(&req.url).map_err(|msg| (StatusCode::BAD_REQUEST, msg))?;

    let job_id = Uuid::new_v4().to_string();
    // 0 = illimité (capture toutes les annonces possibles sur chaque page)
    let max_listings = req.max_listings.unwrap_or(0);
    // 0 = toutes les pages disponibles (l'extension s'arrête d'elle-même à 200 pages) ; une limite explicite est
    // bornée à 50 pages
    let max_pages = req.max_pages.unwrap_or(0).min(50);
    let portal = req
        .portal
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "Portail".to_string());
    let buy_type = Some(
        normalize_crawl_buy_type(req.buy_type.as_deref())
            .map_err(|msg| (StatusCode::BAD_REQUEST, msg))?,
    );
    let price_caps = validate_crawl_price_caps(req.price_caps.clone())
        .map_err(|msg| (StatusCode::BAD_REQUEST, msg))?;

    let job = {
        let mut jobs = state.crawl_jobs.write().await;
        // 1. Arrête d'abord toute collecte précédente encore en attente/cours AVANT d'horodater le nouveau job
        let stop_ts = Utc::now().to_rfc3339();
        for prev in jobs.values_mut() {
            if is_crawl_active_status(&prev.status) {
                prev.status = "stopped".to_string();
                prev.updated_at = stop_ts.clone();
            }
        }
        // Purge les vieux jobs terminés au-delà de 20 pour borner la mémoire
        if jobs.len() > 20 {
            let mut finished: Vec<(String, String)> = jobs
                .iter()
                .filter(|(_, j)| !is_crawl_active_status(&j.status))
                .map(|(k, j)| (k.clone(), j.updated_at.clone()))
                .collect();
            finished.sort_by(|a, b| a.1.cmp(&b.1));
            let to_remove = jobs.len().saturating_sub(20);
            for (k, _) in finished.into_iter().take(to_remove) {
                jobs.remove(&k);
            }
        }

        let now = Utc::now().to_rfc3339();
        let new_job = CrawlJob {
            id: job_id.clone(),
            portal: portal.clone(),
            url: clean_url,
            buy_type,
            price_caps,
            max_listings,
            max_pages,
            close_when_done: req.close_when_done.unwrap_or(true),
            skip_known: req.skip_known.unwrap_or(true),
            status: "pending".to_string(),
            captured_count: 0,
            merged_count: 0,
            skipped_count: 0,
            pages_done: 0,
            current_page: 1,
            current_action: format!("Ouverture de la fenêtre dédiée {}…", portal),
            created_at: now.clone(),
            updated_at: now,
        };
        jobs.insert(job_id.clone(), new_job.clone());
        new_job
    };

    state.emit_event(
        "crawl_status",
        serde_json::to_value(&job).unwrap_or_default(),
    );

    let launch_url = format!(
        "http://127.0.0.1:{}/crawl-launch?job={}",
        state.port, job_id
    );
    let browser_launched = spawn_local_browser_url(&launch_url);

    Ok(Json(CrawlStartResponse {
        job,
        browser_launched,
        launch_url,
    }))
}

async fn api_crawl_active(State(state): State<AppState>) -> Json<Option<CrawlJob>> {
    let jobs = state.crawl_jobs.read().await;
    // Priorité absolue aux collectes actives (pending/running/paused) sur les collectes terminées
    let latest_active = jobs
        .values()
        .filter(|j| is_crawl_active_status(&j.status))
        .max_by(|a, b| a.updated_at.cmp(&b.updated_at))
        .cloned();
    if latest_active.is_some() {
        return Json(latest_active);
    }
    let latest = jobs
        .values()
        .max_by(|a, b| a.updated_at.cmp(&b.updated_at))
        .cloned();
    Json(latest)
}

async fn api_crawl_get(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<CrawlJobDetailResponse>, (StatusCode, String)> {
    let job = {
        let jobs = state.crawl_jobs.read().await;
        jobs.get(&id).cloned()
    }
    .ok_or_else(|| (StatusCode::NOT_FOUND, "Collecte introuvable.".to_string()))?;

    // Seule l'extension lit une collecte : une extension trop ancienne la ferait sans contrôle de formule
    let declared = headers
        .get("x-maxence-extension-version")
        .and_then(|v| v.to_str().ok());
    if let Some(reason) = crawl_extension_version_refusal(declared, &job.url) {
        let updated = {
            let mut jobs = state.crawl_jobs.write().await;
            jobs.get_mut(&id).map(|j| {
                if is_crawl_active_status(&j.status) {
                    j.status = "error".to_string();
                    j.current_action = reason.clone();
                    j.updated_at = Utc::now().to_rfc3339();
                }
                j.clone()
            })
        };
        if let Some(j) = updated {
            state.emit_event("crawl_status", serde_json::to_value(&j).unwrap_or_default());
        }
        return Err((StatusCode::UPGRADE_REQUIRED, reason));
    }

    let local_token = state.local_token.clone();
    let known_urls: Vec<String> = state
        .storage
        .list_known_urls()
        .unwrap_or_default()
        .into_iter()
        .map(|u| canonicalize_listing_url(&u))
        .collect();

    Ok(Json(CrawlJobDetailResponse {
        job,
        local_token,
        known_urls,
    }))
}

async fn api_crawl_update_status(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<CrawlStatusUpdateRequest>,
) -> Result<Json<CrawlJob>, (StatusCode, String)> {
    let updated = {
        let mut jobs = state.crawl_jobs.write().await;
        let job = jobs
            .get_mut(&id)
            .ok_or_else(|| (StatusCode::NOT_FOUND, "Collecte introuvable.".to_string()))?;

        // Ne jamais écraser un arrêt demandé par l'utilisateur sauf pour confirmer "stopped"
        if job.status != "stopped" {
            if let Some(s) = req.status {
                job.status = s;
            }
        }
        if let Some(c) = req.captured_count {
            job.captured_count = c;
        }
        if let Some(m) = req.merged_count {
            job.merged_count = m;
        }
        if let Some(sk) = req.skipped_count {
            job.skipped_count = sk;
        }
        if let Some(pd) = req.pages_done {
            job.pages_done = pd;
        }
        if let Some(cp) = req.current_page {
            job.current_page = cp;
        }
        if let Some(act) = req.current_action {
            job.current_action = act;
        }
        job.updated_at = Utc::now().to_rfc3339();
        job.clone()
    };

    state.emit_event(
        "crawl_status",
        serde_json::to_value(&updated).unwrap_or_default(),
    );
    Ok(Json(updated))
}

async fn api_crawl_control(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<CrawlControlRequest>,
) -> Result<Json<CrawlJob>, (StatusCode, String)> {
    let updated = {
        let mut jobs = state.crawl_jobs.write().await;
        let job = jobs
            .get_mut(&id)
            .ok_or_else(|| (StatusCode::NOT_FOUND, "Collecte introuvable.".to_string()))?;

        match req.action.as_str() {
            "stop" => {
                job.status = "stopped".to_string();
                job.current_action = "Arrêt demandé par l'utilisateur.".to_string();
            }
            "pause" => {
                if job.status == "running" || job.status == "pending" {
                    job.status = "paused".to_string();
                    job.current_action = "Collecte mise en pause.".to_string();
                }
            }
            "resume" => {
                if job.status == "paused" || job.status == "paused_captcha" {
                    job.status = "running".to_string();
                    job.current_action = "Reprise de la collecte…".to_string();
                }
            }
            _ => {
                return Err((
                    StatusCode::BAD_REQUEST,
                    "Action de contrôle inconnue.".to_string(),
                ));
            }
        }
        job.updated_at = Utc::now().to_rfc3339();
        job.clone()
    };

    state.emit_event(
        "crawl_status",
        serde_json::to_value(&updated).unwrap_or_default(),
    );
    Ok(Json(updated))
}

async fn api_sse_events(
    State(state): State<AppState>,
) -> Sse<impl tokio_stream::Stream<Item = Result<Event, Infallible>>> {
    let rx = state.events_tx.subscribe();
    let stream = BroadcastStream::new(rx).filter_map(|msg| match msg {
        Ok(data) => Some(Ok(Event::default().data(data))),
        Err(BroadcastStreamRecvError::Lagged(skipped)) => {
            let resync = serde_json::json!({
                "kind": "resync_required",
                "payload": { "skipped": skipped },
                "ts": Utc::now().to_rfc3339()
            })
            .to_string();
            Some(Ok(Event::default().data(resync)))
        }
    });
    Sse::new(stream).keep_alive(KeepAlive::default())
}

fn internal_err<E: std::fmt::Display>(err: E) -> (StatusCode, String) {
    (StatusCode::INTERNAL_SERVER_ERROR, err.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_whitelisted_portal_urls() {
        let ok = validate_portal_url(
            "https://www.seloger.com/classified-search?distributionTypes=Buy&estateTypes=Apartment&locations=AD08FR36688,AD08FR36657&priceMax=250000&spaceMin=34&numberOfRoomsMin=2&numberOfBedroomsMin=1&order=DateDesc",
        );
        assert!(ok.is_ok());

        let ok_lbc = validate_portal_url(
            "https://www.leboncoin.fr/recherche?category=9&real_estate_type=2&locations=Fontenay-sous-Bois_94120__48.8542_2.4892_1000_1000&price=min-250000&rooms=2-3&square=34-max",
        );
        assert!(ok_lbc.is_ok());

        let ok_bienici = validate_portal_url(
            "https://www.bienici.com/recherche/achat/fontenay-sous-bois-94120/appartement/2-pieces?prix-max=250000&surface-min=34&tri=publication-desc",
        );
        assert!(ok_bienici.is_ok());

        let ok_gh = validate_portal_url("https://github.com/Maxezify/PL/releases");
        assert!(ok_gh.is_ok());

        let ok_dossier =
            validate_portal_url_with_port("http://127.0.0.1:8787/api/dossier/feasibility", 8787);
        assert!(ok_dossier.is_ok());

        let ok_prop_dossier = validate_portal_url_with_port(
            "http://127.0.0.1:8787/api/listings/abc-123/lbp-dossier",
            8787,
        );
        assert!(ok_prop_dossier.is_ok());
    }

    #[test]
    fn rejects_non_https_or_untrusted_hosts() {
        assert!(validate_portal_url("http://www.seloger.com/").is_err());
        assert!(validate_portal_url("https://evil.example.com/phish").is_err());
        assert!(validate_portal_url("https://github.com/other/repo").is_err());
        assert!(validate_portal_url_with_port("http://127.0.0.1:8787/api/profile", 8787).is_err());
        assert!(validate_portal_url_with_port(
            "http://127.0.0.1:9999/api/dossier/feasibility",
            8787
        )
        .is_err());
        assert!(validate_portal_url("javascript:alert(1)").is_err());
        assert!(validate_portal_url("file:///C:/Windows/System32/cmd.exe").is_err());
        assert!(validate_portal_url("https://www.seloger.com/test\nwhoami").is_err());
        // Identifiants ou port explicite : jamais dans un lien de portail
        assert!(validate_portal_url("https://user:pw@www.selogerneuf.com/recherche").is_err());
        assert!(validate_portal_url("https://user@www.seloger.com/").is_err());
        assert!(validate_portal_url("https://www.seloger.com@evil.example.com/").is_err());
        assert!(validate_portal_url("https://www.seloger.com:8443/").is_err());
        // Le port HTTPS par défaut est normalisé (pas un port explicite)
        assert!(validate_portal_url("https://www.seloger.com:443/").is_ok());
    }

    #[test]
    fn crawls_start_only_from_real_estate_portals() {
        assert!(validate_crawl_url("https://www.selogerneuf.com/recherche/?nb_pieces=2").is_ok());
        assert!(validate_crawl_url("https://www.leboncoin.fr/recherche?category=9").is_ok());
        // Liens autorisés à l'ouverture, mais où aucune collecte n'a de sens
        assert!(validate_portal_url("https://github.com/Maxezify/PL/releases").is_ok());
        assert!(validate_crawl_url("https://github.com/Maxezify/PL/releases").is_err());
        let info = OFFICIAL_INFO_HOSTS[0];
        assert!(validate_portal_url(&format!("https://{info}/")).is_ok());
        assert!(validate_crawl_url(&format!("https://{info}/")).is_err());
        assert!(validate_crawl_url("https://user:pw@www.selogerneuf.com/recherche").is_err());
        // Logic-Immo Neuf : recherche au format relevé sur le site (10 localités au plus, 2 pièces), collecte
        // autorisée seulement si chaque localité est connue (contrôle de la commune de chaque programme ouvert).
        let logic = "https://neuf.logic-immo.com/recherche?localites=33052_2,22653_2&tdb=appartement-maison&budget=0-190000&nbRooms=2&order=selection";
        assert!(validate_portal_url(logic).is_ok());
        assert!(validate_crawl_url(logic).is_ok());
        let unknown = validate_crawl_url(
            "https://neuf.logic-immo.com/recherche?localites=33052_2,99999_2&nbRooms=2",
        )
        .unwrap_err();
        assert!(unknown.contains("99999_2"), "{unknown}");
        let no_locality =
            validate_crawl_url("https://neuf.logic-immo.com/recherche?nbRooms=2").unwrap_err();
        assert!(no_locality.contains("localites"), "{no_locality}");
        let programme = validate_crawl_url(
            "https://neuf.logic-immo.com/programme-immobilier-bussy-saint-georges-77600-244391225",
        )
        .unwrap_err();
        assert!(programme.contains("page de recherche"), "{programme}");
        assert!(validate_crawl_url("https://neuf.logic-immo.com.evil.example/recherche").is_err());
    }

    #[test]
    fn logic_immo_location_comes_from_the_programme_url() {
        let sylva =
            "https://neuf.logic-immo.com/programme-immobilier-bussy-saint-georges-77600-244391225";
        assert_eq!(
            logic_immo_programme_location(sylva),
            Some(("77600".to_string(), "Bussy-Saint-Georges".to_string()))
        );
        // Identifiant UUID, commune hors du dictionnaire des codes postaux (accents du référentiel des gares)
        assert_eq!(
            logic_immo_programme_location(
                "https://neuf.logic-immo.com/programme-immobilier-creteil-94000-e21ad50f-97dc-972c-57fd-e1a47c1e437b/"
            ),
            Some(("94000".to_string(), "Créteil".to_string()))
        );
        assert_eq!(
            logic_immo_programme_location(
                "https://neuf.logic-immo.com/programme-immobilier-l-hay-les-roses-94240-1"
            ),
            Some(("94240".to_string(), "L'Haÿ-les-Roses".to_string()))
        );
        // Commune inconnue de l'application : nom tiré du slug
        assert_eq!(
            logic_immo_programme_location(
                "https://neuf.logic-immo.com/programme-immobilier-roissy-en-brie-77680-5"
            ),
            Some(("77680".to_string(), "Roissy-en-Brie".to_string()))
        );
        assert_eq!(
            logic_immo_programme_location(
                "https://neuf.logic-immo.com/programme-immobilier-la-queue-en-brie-94510-5"
            ),
            Some(("94510".to_string(), "La Queue-en-Brie".to_string()))
        );
        // Pas une fiche programme, autre domaine, code postal invalide
        for bad in [
            "https://neuf.logic-immo.com/recherche?localites=35401_2",
            "https://neuf.logic-immo.com.evil.example/programme-immobilier-bussy-saint-georges-77600-1",
            "https://www.selogerneuf.com/program/123/",
            "https://neuf.logic-immo.com/programme-immobilier-bussy-saint-georges-00000-1",
            "https://neuf.logic-immo.com/programme-immobilier-bussy-saint-georges-77600-abc",
        ] {
            assert_eq!(logic_immo_programme_location(bad), None, "{bad}");
        }

        // Lieu du promoteur enregistré (« Villas Sohana », « Sylva ») : remplacé, adresse écartée
        let mut cp = "35136".to_string();
        let mut commune = "Saint Jacques De La Lande".to_string();
        let mut addr = Some("5 rue Beffroy, 35136 Saint-Jacques-de-la-Lande".to_string());
        let fix = apply_logic_immo_url_location(Some(sylva), &mut cp, &mut commune, &mut addr);
        assert_eq!(
            fix,
            LogicImmoLocationFix {
                changed: true,
                contradicted: true
            }
        );
        assert_eq!(
            (cp.as_str(), commune.as_str(), addr),
            ("77600", "Bussy-Saint-Georges", None)
        );
        // Même code postal, mais adresse d'un autre code postal (le promoteur) : adresse écartée
        let mut cp = "77600".to_string();
        let mut commune = "Bussy-Saint-Georges".to_string();
        let mut addr = Some("5 Rue Beffroyx 92200 Neuilly-Sur-Seine".to_string());
        let fix = apply_logic_immo_url_location(Some(sylva), &mut cp, &mut commune, &mut addr);
        assert!(fix.contradicted && fix.changed);
        assert_eq!(addr, None);
        // Lieu déjà juste, adresse du programme : rien ne change
        let mut addr = Some("12 avenue Charles de Gaulle, 77600 Bussy-Saint-Georges".to_string());
        let fix = apply_logic_immo_url_location(Some(sylva), &mut cp, &mut commune, &mut addr);
        assert_eq!(fix, LogicImmoLocationFix::default());
        assert!(addr.is_some());
        // Autres portails : jamais modifiés
        let mut cp = "35136".to_string();
        let fix = apply_logic_immo_url_location(
            Some("https://www.selogerneuf.com/program/123/"),
            &mut cp,
            &mut commune,
            &mut addr,
        );
        assert_eq!(fix, LogicImmoLocationFix::default());
        assert_eq!(cp, "35136");
    }

    fn logic_crawl_job(url: &str) -> CrawlJob {
        CrawlJob {
            id: "job".to_string(),
            portal: "Logic-Immo Neuf".to_string(),
            url: url.to_string(),
            buy_type: Some("neuf".to_string()),
            price_caps: None,
            max_listings: 0,
            max_pages: 0,
            close_when_done: false,
            skip_known: false,
            status: "running".to_string(),
            captured_count: 0,
            merged_count: 0,
            skipped_count: 0,
            pages_done: 0,
            current_page: 1,
            current_action: String::new(),
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    #[test]
    fn logic_immo_crawl_keeps_only_programmes_of_the_searched_communes() {
        // Recherche Bussy-Saint-Georges + Torcy (identifiants du référentiel)
        let job = logic_crawl_job(
            "https://neuf.logic-immo.com/recherche?localites=5251_2,33052_2&nbRooms=2&order=selection",
        );
        assert_eq!(
            crawl_capture_scope_rejection(
                &job,
                Some("https://neuf.logic-immo.com/programme-immobilier-bussy-saint-georges-77600-244391225")
            ),
            None
        );
        assert_eq!(
            crawl_capture_scope_rejection(
                &job,
                Some("https://neuf.logic-immo.com/programme-immobilier-torcy-77200-1")
            ),
            None
        );
        // Carte « Sponsorisé - Proche de BUSSY SAINT GEORGES » : VILLA HARMONIA, Roissy-en-Brie (77680)
        let sponsored = crawl_capture_scope_rejection(
            &job,
            Some("https://neuf.logic-immo.com/programme-immobilier-roissy-en-brie-77680-123"),
        )
        .expect("hors recherche");
        assert!(sponsored.contains("Roissy-en-Brie (77680)"), "{sponsored}");
        // Autre portail ou lien illisible pendant une collecte Logic-Immo : refusé
        assert!(crawl_capture_scope_rejection(
            &job,
            Some("https://www.selogerneuf.com/program/1/")
        )
        .is_some());
        assert!(crawl_capture_scope_rejection(&job, None).is_some());
        // Collectes des autres portails : pas de contrôle de commune ici
        let seloger = logic_crawl_job("https://www.selogerneuf.com/recherche/?nb_pieces=2");
        assert_eq!(
            crawl_capture_scope_rejection(
                &seloger,
                Some("https://neuf.logic-immo.com/programme-immobilier-roissy-en-brie-77680-123")
            ),
            None
        );
    }

    #[test]
    fn logic_immo_captures_need_a_recent_extension_and_t2_lots() {
        let mut payload = IngestListingPayload {
            lots: Vec::new(),
            crawl_job_id: None,
            program_name: Some("Sylva".to_string()),
            title: "Sylva — T2 38,9 m² · Bussy-Saint-Georges".to_string(),
            url: Some(
                "https://neuf.logic-immo.com/programme-immobilier-bussy-saint-georges-77600-244391225"
                    .to_string(),
            ),
            source_portal: "Logic-Immo Neuf".to_string(),
            property_type: maxence_immo_domain::PropertyType::NeufVefa,
            price: Decimal::from(188_700),
            surface_m2: 38.85,
            rooms: Some(2),
            bedrooms: Some(1),
            commune: "Bussy-Saint-Georges".to_string(),
            postal_code: "77600".to_string(),
            raw_address: None,
            coord: None,
            coord_is_exact: false,
            dpe_letter: None,
            dpe_kwh: None,
            ges_letter: None,
            ges_kg: None,
            dpe_number: None,
            dpe_date: None,
            floor: None,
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
        };
        // Extension d'avant la 0.8.6 (adresse du promoteur, prix « à partir de ») ou inconnue : refusée
        for old in [None, Some("0.8.5"), Some("0.8.3")] {
            let r = logic_immo_capture_refusal(&payload, old).expect("refus");
            assert!(r.contains("0.8.6"), "{r}");
        }
        // Extension récente mais aucun lot T2 : refusée (jamais le prix « à partir de »)
        let r = logic_immo_capture_refusal(&payload, Some("0.8.6")).expect("sans lots");
        assert!(r.contains("aucun lot T2"), "{r}");
        payload.lots = vec![ListingLot {
            reference: None,
            rooms: Some(2),
            price: Decimal::from(188_700),
            surface_m2: 38.85,
            floor: None,
            source_portal: None,
            financing: None,
        }];
        assert_eq!(logic_immo_capture_refusal(&payload, Some("0.8.6")), None);
        // Les autres portails ne passent pas par ce contrôle
        payload.url = Some("https://www.selogerneuf.com/program/1/".to_string());
        payload.lots.clear();
        assert_eq!(logic_immo_capture_refusal(&payload, None), None);
    }

    #[test]
    fn logic_immo_neuf_programme_links_are_canonical_and_new_build() {
        assert_eq!(
            canonicalize_listing_url(
                "https://neuf.logic-immo.com/programme-immobilier-villiers-sur-marne-94350-244391225?utm_source=x&xtor=y#lots"
            ),
            "https://neuf.logic-immo.com/programme-immobilier-villiers-sur-marne-94350-244391225"
        );
        // Une page de recherche garde ses paramètres
        let search = "https://neuf.logic-immo.com/recherche?localites=35401_2&budget=0-190000";
        assert_eq!(canonicalize_listing_url(search), search);
        // Sans mention « neuf » dans le texte, un programme Logic-Immo Neuf reste du neuf
        assert_eq!(
            infer_property_type_from_text(
                maxence_immo_domain::PropertyType::Ancien,
                "LE TRIANON — T2 43 m² · Villiers-sur-Marne",
                "Résidence de 32 logements, livraison 2028.",
                Some("https://neuf.logic-immo.com/programme-immobilier-villiers-sur-marne-94350-244391225"),
                "Logic-Immo Neuf",
                None,
            ),
            maxence_immo_domain::PropertyType::NeufVefa
        );
    }

    #[test]
    fn compares_semver_and_commit_sha_for_updates() {
        assert!(is_update_available(
            "0.1.0",
            "abc1234",
            "0.2.0",
            Some("abc1234")
        ));
        assert!(!is_update_available(
            "0.2.0",
            "abc1234",
            "0.2.0",
            Some("abc1234")
        ));
        assert!(is_update_available(
            "0.2.0",
            "abc1234",
            "0.2.0",
            Some("def5678")
        ));
        assert!(!is_update_available(
            "0.2.0",
            "local",
            "0.2.0",
            Some("def5678")
        ));
        assert!(!is_update_available(
            "0.3.0",
            "abc1234",
            "0.2.0",
            Some("def5678")
        ));
    }

    #[test]
    fn extracts_banque_de_france_usury_rates_from_html() {
        let sample_bdf_html = r#"
            <table>
              <tr><td>Prêts à taux fixe d'une durée inférieure à 10 ans</td><td>3,07 %</td><td>4,09 %</td></tr>
              <tr><td>Prêts à taux fixe d'une durée comprise entre 10 ans et moins de 20 ans</td><td>3,51 %</td><td>4,68 %</td></tr>
              <tr><td>Prêts à taux fixe d'une durée de 20 ans et plus</td><td>4,05 %</td><td>5,40 %</td></tr>
            </table>
        "#;
        let parsed = extract_bdf_usury_rates(sample_bdf_html).expect("Doit extraire les taux BdF");
        assert_eq!(parsed.0, Decimal::new(540, 2));
        assert_eq!(parsed.1, Decimal::new(468, 2));
        assert_eq!(parsed.2, Some(Decimal::new(409, 2)));
    }

    #[test]
    fn embeds_chrome_extension_and_builds_valid_zip() {
        let manifest = ExtensionAssets::get("manifest.json").expect("manifest.json embarqué");
        let ver = extract_manifest_version(&manifest.data).expect("version manifest valide");
        assert_eq!(ver, env!("CARGO_PKG_VERSION"));

        let mut files = Vec::new();
        for path in ExtensionAssets::iter() {
            let asset = ExtensionAssets::get(path.as_ref()).unwrap();
            files.push((path.as_ref().to_string(), asset.data.into_owned()));
        }
        assert!(
            files.len() >= 9,
            "Tous les fichiers de l'extension doivent être embarqués"
        );

        let zip = build_stored_zip(&files);
        assert_eq!(&zip[0..4], b"PK\x03\x04");
        let eocd_sig = [0x50, 0x4B, 0x05, 0x06];
        assert!(
            zip.windows(4).any(|w| w == eocd_sig),
            "L'archive ZIP doit contenir un EOCD valide"
        );
        // Vérifie aussi la valeur CRC32 IEEE standard sur "123456789" (0xCBF43926)
        assert_eq!(crc32_ieee(b"123456789"), 0xCBF4_3926);
    }

    #[test]
    fn classifies_neuf_brs_tva_and_cleans_seloger_scrapes() {
        use maxence_immo_domain::PropertyType;

        // Cas réel remonté par l'utilisateur : SeLoger "• neuf" classé à tort en Ancien
        let seloger_title = "Appartement à vendre • neuf 161 767 € 161 767 € 4 494 €/m² À partir de 859 €/mois 2 pièces • 1 chambre • 36 m² • 5ème étage Petit Noisy, Noisy-le-Sec (9313";
        let seloger_url = "https://www.seloger.com/annonce/achat/ile-de-france/seine-saint-denis-93/noisy-le-sec-93130/26X2U84VAQT3?serp_view=list&search=foo#ln=test";

        let inferred = infer_property_type_from_text(
            PropertyType::Ancien,
            seloger_title,
            "Première occupation, résidence RE 2020",
            Some(seloger_url),
            "SeLoger",
            None,
        );
        assert_eq!(inferred, PropertyType::NeufVefa);

        // Si TVA 5,5 % mentionnée dans la fiche -> NeufTva55
        let inferred_tva = infer_property_type_from_text(
            PropertyType::Ancien,
            seloger_title,
            "Éligible TVA 5,5 % en zone ANRU",
            Some(seloger_url),
            "SeLoger",
            None,
        );
        assert_eq!(inferred_tva, PropertyType::NeufTva55);

        // Faux positif ancien rénové : "refait à neuf" DOIT rester Ancien
        let renovated = infer_property_type_from_text(
            PropertyType::Ancien,
            "T2 40 m² entièrement refait à neuf",
            "Appartement rénové à neuf dans immeuble 1970",
            Some("https://www.seloger.com/annonce/achat/ile-de-france/val-de-marne-94/vincennes-94300/ABC123"),
            "SeLoger",
            Some(1970),
        );
        assert_eq!(renovated, PropertyType::Ancien);

        // Nettoyage URL canonique SeLoger (retire ?serp_view & #ln)
        assert_eq!(
            canonicalize_listing_url(seloger_url),
            "https://www.seloger.com/annonce/achat/ile-de-france/seine-saint-denis-93/noisy-le-sec-93130/26X2U84VAQT3"
        );

        // Récupération commune/CP pollués ("Île-de-France" / "20120") depuis URL Montreuil
        let (commune, cp) = sanitize_commune_and_postal(
            "Île-de-France",
            "20120",
            Some("https://www.selogerneuf.com/annonces/neuf/programme/montreuil-93100/123456/"),
        );
        assert_eq!(commune, "Montreuil");
        assert_eq!(cp, "93100");

        // Nettoyage méga-titre SeLoger
        let clean_title = clean_megatitle(
            seloger_title,
            PropertyType::NeufVefa,
            Some(2),
            Some(1),
            36.0,
            "Noisy-le-Sec",
            "93130",
        );
        assert_eq!(clean_title, "T2 Neuf · 36 m² (1 ch.) — Noisy-le-Sec");
    }

    #[test]
    fn parses_dgfip_json_and_estimates_municipal_property_tax() {
        let sample = serde_json::json!({
            "total_count": 1,
            "results": [{
                "exercice": "2025",
                "insee_com": "93048",
                "libcom": "MONTREUIL",
                "taux_global_tfb": 43.5,
                "taux_plein_teom": 7.2,
                "e12vote": 43.5
            }]
        });

        let parsed = extract_dgfip_tax_from_json(&sample).expect("Doit parser le JSON DGFiP");
        assert_eq!(parsed.insee_code, "93048");
        assert_eq!(parsed.year, "2025");
        assert_eq!(parsed.taux_global_tfb_pct, 43.5);
        assert_eq!(parsed.taux_teom_pct, 7.2);
        assert!(parsed.live_dgfip);

        // 40 m² à Montreuil (93) : VLC 98 €/m² -> base 1960 € -> ~1 031 €/an (~86 €/mois)
        let (annual, monthly) = estimate_annual_property_tax(&parsed, "93100", 40.0);
        assert!((980..=1080).contains(&annual), "annual={}", annual);
        assert!((80..=92).contains(&monthly), "monthly={}", monthly);

        // Vérifie la correspondance code postal -> INSEE pour Paris & communes Est Paris
        let paris = postal_code_to_insee_and_fallback("75020").expect("Paris 20e");
        assert_eq!(paris.insee, "75056");
        let noisy = postal_code_to_insee_and_fallback("93130").expect("Noisy-le-Sec");
        assert_eq!(noisy.insee, "93053");
        assert!(noisy.tfb_pct > paris.tfb_pct);
    }

    #[test]
    fn extracts_energy_bill_copro_and_tax_from_real_portal_texts() {
        // Capture 1 (SeLoger — Détails du prix avec retours à la ligne)
        let seloger_block = "Détails du prix\nPrix du bien 128 923 €\nÀ partir de 685 €/mois\nEstimation de la facture\nénergétique\nentre 590 et 810\n€/an";
        assert_eq!(
            extract_energy_bill_from_text(seloger_block),
            Some((Decimal::from(590), Decimal::from(810)))
        );
        // Ne doit PAS confondre "À partir de 685 €/mois" avec des charges de copro !
        assert_eq!(extract_monthly_copro_from_text(seloger_block), None);

        // Capture 2 (Description libre avec année 2025 + séparateur milliers + "soit 121 €/mois")
        let desc_block = "- Taxe Foncière 2025 : 595 €\n\n- Charges de copropriété 2025 : 1 455 € soit 121 €/mois\n";
        assert_eq!(
            extract_annual_tax_from_text(desc_block),
            Some(Decimal::from(595))
        );
        assert_eq!(
            extract_monthly_copro_from_text(desc_block),
            Some(Decimal::from(121))
        );

        // Capture 3 (Leboncoin — Charges futures du bien avec espaces insécables)
        let lbc_block = "Charges futures du bien\nCharges annuelles de copropriété\n3\u{202F}000 € / an\nEstimation de la facture énergétique\nentre 1\u{00A0}030 et 1\u{00A0}440 € / an";
        assert_eq!(
            extract_monthly_copro_from_text(lbc_block),
            Some(Decimal::from(250))
        );
        assert_eq!(
            extract_energy_bill_from_text(lbc_block),
            Some((Decimal::from(1030), Decimal::from(1440)))
        );

        // Cas piégeux : Taxe foncière >= 1 000 € avec année 2025 + quote-part ALUR + trimestriel
        assert_eq!(
            extract_annual_tax_from_text("Taxe foncière 2025 : 1 080 €"),
            Some(Decimal::from(1080))
        );
        assert_eq!(
            extract_monthly_copro_from_text(
                "Montant moyen annuel de la quote-part du budget prévisionnel : 1 800 €"
            ),
            Some(Decimal::from(150))
        );
        assert_eq!(
            extract_monthly_copro_from_text("Charges de copropriété : 480 € / trimestre"),
            Some(Decimal::from(160))
        );
        // Ne doit PAS confondre les années d'indexation DPE ("entre 2021 et 2023") avec une facture !
        assert_eq!(
            extract_energy_bill_from_text("Prix moyens des énergies indexés entre 2021 et 2023."),
            None
        );
    }

    #[test]
    fn enforces_extension_token_even_without_origin() {
        let expected = "secret-token-123";

        // 1. Requête UI locale (127.0.0.1) sans jeton -> OK
        let mut h_local = HeaderMap::new();
        h_local.insert(header::ORIGIN, "http://127.0.0.1:8787".parse().unwrap());
        assert!(check_extension_token(&h_local, expected, 8787).is_ok());

        // 2. Requête avec mauvais X-Local-Token SANS Origin -> DOIT échouer (401)
        let mut h_bad_no_origin = HeaderMap::new();
        h_bad_no_origin.insert("x-local-token", "wrong-token".parse().unwrap());
        assert_eq!(
            check_extension_token(&h_bad_no_origin, expected, 8787)
                .unwrap_err()
                .0,
            StatusCode::UNAUTHORIZED
        );

        // 3. Requête déclarée comme extension Chrome (X-Maxence-Client) SANS Origin et SANS jeton -> DOIT échouer (401)
        let mut h_ext_missing = HeaderMap::new();
        h_ext_missing.insert("x-maxence-client", "chrome-extension".parse().unwrap());
        assert_eq!(
            check_extension_token(&h_ext_missing, expected, 8787)
                .unwrap_err()
                .0,
            StatusCode::UNAUTHORIZED
        );

        // 4. Requête extension Chrome SANS Origin mais AVEC le bon jeton -> OK
        let mut h_ext_ok = HeaderMap::new();
        h_ext_ok.insert("x-maxence-client", "chrome-extension".parse().unwrap());
        h_ext_ok.insert("x-local-token", expected.parse().unwrap());
        assert!(check_extension_token(&h_ext_ok, expected, 8787).is_ok());

        // 5. Origine chrome-extension:// sans jeton -> 401
        let mut h_chrome_no_tok = HeaderMap::new();
        h_chrome_no_tok.insert(
            header::ORIGIN,
            "chrome-extension://abcdefghijklmnop".parse().unwrap(),
        );
        assert_eq!(
            check_extension_token(&h_chrome_no_tok, expected, 8787)
                .unwrap_err()
                .0,
            StatusCode::UNAUTHORIZED
        );

        // 6. Origine externe malveillante -> 403
        let mut h_evil = HeaderMap::new();
        h_evil.insert(header::ORIGIN, "https://evil.example.com".parse().unwrap());
        h_evil.insert("x-local-token", expected.parse().unwrap());
        assert_eq!(
            check_extension_token(&h_evil, expected, 8787)
                .unwrap_err()
                .0,
            StatusCode::FORBIDDEN
        );

        // 7. Autre application locale (serveur de dev sur un autre port, autre appli Tauri) -> 403
        for foreign in [
            "http://localhost:3000",
            "http://127.0.0.1:9999",
            "tauri://localhost",
            "http://tauri.localhost",
            "null",
        ] {
            let mut h = HeaderMap::new();
            h.insert(header::ORIGIN, foreign.parse().unwrap());
            assert_eq!(
                check_extension_token(&h, expected, 8787).unwrap_err().0,
                StatusCode::FORBIDDEN,
                "origine {} acceptée à tort",
                foreign
            );
        }
    }

    #[test]
    fn sync_keeps_manual_edits_and_updates_untouched_fields() {
        let last_official = Baremes2026::default();
        let mut current = last_official.clone();
        // L'utilisateur a saisi sa propre restitution FMG (issue de son offre LBP)
        current.credit_logement_refund_rate_pct = Decimal::new(72, 0);
        let mut new_official = last_official.clone();
        new_official.usury_20y_plus_pct = Decimal::new(529, 2);
        new_official.credit_logement_refund_rate_pct = Decimal::new(60, 0);

        let (merged, preserved) = merge_official_baremes(&current, &last_official, &new_official);
        assert_eq!(
            merged.usury_20y_plus_pct,
            Decimal::new(529, 2),
            "champ non modifié : mis à jour"
        );
        assert_eq!(
            merged.credit_logement_refund_rate_pct,
            Decimal::new(72, 0),
            "saisie manuelle conservée"
        );
        assert_eq!(
            preserved,
            vec!["credit_logement_refund_rate_pct".to_string()]
        );
    }

    #[test]
    fn sync_keeps_the_broker_fee_estimate_absent_from_the_official_file() {
        // Fichier officiel sans les champs du courtier (ils n'y figurent pas) : valeurs par défaut à la lecture
        let official: Baremes2026 = serde_json::from_value({
            let mut v = serde_json::to_value(Baremes2026::default()).unwrap();
            let m = v.as_object_mut().unwrap();
            for k in ["broker_fee_pct", "broker_fee_min_eur", "broker_fee_max_eur"] {
                m.remove(k);
            }
            v
        })
        .unwrap();
        assert_eq!(official.broker_fee_pct, Decimal::new(100, 2));
        assert_eq!(official.broker_fee_min_eur, Decimal::new(1500, 0));
        assert_eq!(official.broker_fee_max_eur, Decimal::new(5000, 0));
        // Votre estimation (1,2 %, plafond 4 000 €) survit à la synchronisation
        let mut current = official.clone();
        current.broker_fee_pct = Decimal::new(12, 1);
        current.broker_fee_max_eur = Decimal::new(4000, 0);
        let (merged, preserved) = merge_official_baremes(&current, &official, &official);
        assert_eq!(merged.broker_fee_pct, Decimal::new(12, 1));
        assert_eq!(merged.broker_fee_max_eur, Decimal::new(4000, 0));
        assert_eq!(merged.broker_fee_min_eur, Decimal::new(1500, 0));
        assert!(preserved.contains(&"broker_fee_pct".to_string()));
        assert!(merged.validate().is_ok());
    }

    #[test]
    fn anil_zone_a_price_cap_ignores_zone_a_bis_and_random_words() {
        let html = "<p>Il a 4 200 adhérents.</p><table><tr><td>Zone A bis</td><td>5 837 €</td></tr><tr><td>Zone A</td><td>4 423 €</td></tr></table>";
        let text = strip_html_to_normalized_text(html).to_lowercase();
        assert_eq!(extract_zone_a_price_cap(&text), Some(Decimal::new(4423, 0)));
        let no_zone = strip_html_to_normalized_text("<p>Il a 4 200 adhérents.</p>").to_lowercase();
        assert_eq!(extract_zone_a_price_cap(&no_zone), None);
    }

    /// Vecteur de test produit avec OpenSSL 3 (clé de TEST jetable, jamais utilisée en production) :
    /// openssl pkeyutl -sign -inkey test.pem -rawin -in message.txt
    #[test]
    fn ed25519_update_signature_from_openssl_is_verified() {
        let pem = "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAk7S9hOJwuZ5SUA162b0ZnEnjjPE/NECeuN8pd01Z+hM=\n-----END PUBLIC KEY-----\n";
        let key = parse_ed25519_public_key_pem(pem).expect("clé Ed25519 valide");
        let sha = "133b5f714cd964b1f8c41ac0a8960a3080658aaa4ae836fbda0d8b60d15c110b";
        let msg = update_signing_message("v0.4.1", "cb11d2b", sha);
        assert_eq!(msg, format!("maxence-immo-update:v1:0.4.1:cb11d2b:{}", sha));
        let sig = "lb/gK40SQXbSIDd9/EBzpr5XHP2HnUv4GfcvDwHqRoXLBXpXzwB6ICDiNeSzZ5ZMsaLPfl6LVDrW6v29xC9dBQ==";
        assert!(verify_update_signature(&key, &msg, sig).is_ok());
        // Installeur, version ou commit différents : refus
        let other = update_signing_message("0.4.1", "cb11d2b", &"0".repeat(64));
        assert!(verify_update_signature(&key, &other, sig).is_err());
        assert!(verify_update_signature(
            &key,
            &update_signing_message("0.4.2", "cb11d2b", sha),
            sig
        )
        .is_err());
        assert!(verify_update_signature(&key, &msg, "pas-une-signature").is_err());
    }

    #[test]
    fn placeholder_key_file_disables_signature_but_never_parses_garbage() {
        assert!(parse_ed25519_public_key_pem("# aucune clé").is_none());
        assert!(parse_ed25519_public_key_pem(
            "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----"
        )
        .is_none());
        // Le fichier livré dans le dépôt doit être soit vide de clé, soit une clé Ed25519 valide
        let has_block = UPDATE_SIGNING_PUBLIC_KEY_PEM
            .lines()
            .any(|l| l.trim() == "-----BEGIN PUBLIC KEY-----");
        assert_eq!(
            has_block,
            parse_ed25519_public_key_pem(UPDATE_SIGNING_PUBLIC_KEY_PEM).is_some()
        );
    }

    #[test]
    fn published_v0_4_1_release_is_accepted_by_the_embedded_key() {
        // Manifeste réel de la release v0.4.1 (premier build signé par la CI avec scripts/sign-update.mjs)
        let key = parse_ed25519_public_key_pem(UPDATE_SIGNING_PUBLIC_KEY_PEM)
            .expect("la clé publique de signature doit être active");
        let sha = "8f4c28b3b1532359a5e24d3a2eb5cefd4655586dcf691332ea6cf229f1866b12";
        let sig = "50NNduEvVFNUQYn9JTA2fDs2yBUHuqu6Pn2BScVhMc+5K7kUJG2P/arSDoqvWTWqRoUzQQEndrYmtp5mhZRjCA==";
        assert!(verify_update_signature(
            &key,
            &update_signing_message("0.4.1", "17b0f35", sha),
            sig
        )
        .is_ok());
        // Même signature, autre installeur ou autre commit : refus
        let tampered = format!("{}0", &sha[..63]);
        assert!(verify_update_signature(
            &key,
            &update_signing_message("0.4.1", "17b0f35", &tampered),
            sig
        )
        .is_err());
        assert!(verify_update_signature(
            &key,
            &update_signing_message("0.4.1", "c24257c", sha),
            sig
        )
        .is_err());
    }

    #[test]
    fn neuf_premium_used_by_scoring_matches_generated_dvf_ratio() {
        // Le score suppose neuf = ancien × NEUF_PREMIUM_OVER_ANCIEN (logement seul). Les ventes VEFA DVF incluent
        // souvent un parking (≈ +5 %) : leur ratio médian doit rester proche de prime × 1,05.
        let observed = maxence_immo_geo::dvf_stats::DVF_VEFA_OVER_ANCIEN_RATIO;
        let expected = maxence_immo_scoring::NEUF_PREMIUM_OVER_ANCIEN * 1.05;
        assert!(
            (observed - expected).abs() <= 0.08,
            "Ratio VEFA/ancien DVF {:.3} trop éloigné de la prime du score ({:.3}) : mettre à jour NEUF_PREMIUM_OVER_ANCIEN",
            observed,
            expected
        );
    }

    #[test]
    fn crawl_buy_type_keeps_each_new_build_formula_apart() {
        assert_eq!(
            normalize_crawl_buy_type(Some("neuf_vefa")).as_deref(),
            Ok("neuf_vefa")
        );
        assert_eq!(
            normalize_crawl_buy_type(Some(" VEFA ")).as_deref(),
            Ok("neuf_vefa")
        );
        assert_eq!(
            normalize_crawl_buy_type(Some("neuf_tva55")).as_deref(),
            Ok("neuf_tva55")
        );
        assert_eq!(
            normalize_crawl_buy_type(Some("tva55")).as_deref(),
            Ok("neuf_tva55")
        );
        assert_eq!(
            normalize_crawl_buy_type(Some("neuf_brs")).as_deref(),
            Ok("neuf_brs")
        );
        assert_eq!(
            normalize_crawl_buy_type(Some("brs")).as_deref(),
            Ok("neuf_brs")
        );
        assert_eq!(
            normalize_crawl_buy_type(Some("neuf")).as_deref(),
            Ok("neuf")
        );
        assert_eq!(
            normalize_crawl_buy_type(Some("ancien")).as_deref(),
            Ok("ancien")
        );
        assert_eq!(
            normalize_crawl_buy_type(Some("brs_tva")).as_deref(),
            Ok("brs_tva")
        );
        assert!(normalize_crawl_buy_type(Some("inconnu")).is_err());
        assert!(normalize_crawl_buy_type(Some("BRS seulement")).is_err());
        assert_eq!(normalize_crawl_buy_type(None).as_deref(), Ok("all"));
        assert_eq!(normalize_crawl_buy_type(Some("  ")).as_deref(), Ok("all"));
        assert_eq!(normalize_crawl_buy_type(Some("ALL")).as_deref(), Ok("all"));
    }

    fn dd(v: &str) -> Decimal {
        v.parse().expect("décimal")
    }

    fn brs_crawl_job(id: &str) -> CrawlJob {
        let now = Utc::now().to_rfc3339();
        CrawlJob {
            id: id.to_string(),
            portal: "SeLoger Neuf".to_string(),
            url: "https://www.selogerneuf.com/recherche?localities=1".to_string(),
            buy_type: Some("neuf_brs".to_string()),
            price_caps: Some(CrawlPriceCaps {
                neuf_vefa: Some(226_781.0),
                neuf_tva55: Some(226_598.0),
                neuf_brs: Some(211_768.0),
                ..CrawlPriceCaps::default()
            }),
            max_listings: 0,
            max_pages: 0,
            close_when_done: true,
            skip_known: true,
            status: "pending".to_string(),
            captured_count: 0,
            merged_count: 0,
            skipped_count: 0,
            pages_done: 0,
            current_page: 1,
            current_action: String::new(),
            created_at: now.clone(),
            updated_at: now,
        }
    }

    #[test]
    fn crawl_capture_is_rechecked_with_the_final_formula_and_its_cap() {
        use maxence_immo_domain::PropertyType;
        let job = brs_crawl_job("j");
        // Collecte « BRS uniquement » : TVA 5,5 %, VEFA et ancien refusés, quel que soit leur prix
        for pt in [
            PropertyType::NeufTva55,
            PropertyType::NeufVefa,
            PropertyType::Ancien,
        ] {
            let reason = crawl_capture_rejection(&job, pt, dd("150000")).expect("refusé");
            assert!(reason.contains("BRS uniquement"), "{}", reason);
            assert!(reason.contains(property_type_short_label(pt)), "{}", reason);
        }
        assert_eq!(
            crawl_capture_rejection(&job, PropertyType::NeufBrs, dd("211768")),
            None
        );
        let over =
            crawl_capture_rejection(&job, PropertyType::NeufBrs, dd("211769")).expect("refusé");
        assert!(over.contains("plafond BRS"), "{}", over);
        // Prix inconnu : gardé (l'onglet Annonces l'évaluera)
        assert_eq!(
            crawl_capture_rejection(&job, PropertyType::NeufBrs, Decimal::ZERO),
            None
        );
        // « Tout le neuf » : chaque formule à son plafond ; formule non éligible (plafond 0) refusée
        let mut neuf = brs_crawl_job("n");
        neuf.buy_type = Some("neuf".to_string());
        neuf.price_caps.as_mut().unwrap().neuf_tva55 = Some(0.0);
        assert_eq!(
            crawl_capture_rejection(&neuf, PropertyType::NeufVefa, dd("226781")),
            None
        );
        assert!(
            crawl_capture_rejection(&neuf, PropertyType::NeufTva55, dd("150000"))
                .unwrap()
                .contains("non éligible")
        );
        assert!(crawl_capture_rejection(&neuf, PropertyType::Ancien, dd("150000")).is_some());
        // Lien collé (sans plafond) en « Tous » : tout est gardé
        let mut all = brs_crawl_job("a");
        all.buy_type = Some("all".to_string());
        all.price_caps = None;
        for pt in [
            PropertyType::Ancien,
            PropertyType::NeufVefa,
            PropertyType::NeufTva55,
            PropertyType::NeufBrs,
        ] {
            assert_eq!(crawl_capture_rejection(&all, pt, dd("990000")), None);
        }
        // Chaque type de collecte normalisé est compris
        for (bt, pt, ok) in [
            ("ancien", PropertyType::Ancien, true),
            ("ancien", PropertyType::NeufVefa, false),
            ("neuf_vefa", PropertyType::NeufVefa, true),
            ("neuf_vefa", PropertyType::NeufBrs, false),
            ("neuf_tva55", PropertyType::NeufTva55, true),
            ("brs_tva", PropertyType::NeufTva55, true),
            ("brs_tva", PropertyType::NeufVefa, false),
        ] {
            assert_eq!(crawl_buy_type_accepts(bt, pt), ok, "{} {:?}", bt, pt);
        }
    }

    #[test]
    fn crawl_requires_extension_0_8_3_or_newer() {
        let seloger = "https://www.selogerneuf.com/recherche/?localities=AD08FR36705";
        assert!(crawl_extension_version_refusal(None, seloger).is_some());
        assert!(crawl_extension_version_refusal(Some("  "), seloger).is_some());
        for old in ["0.8.2", "0.8.1", "0.7.9", "0.8", "abc"] {
            let r = crawl_extension_version_refusal(Some(old), seloger).expect(old);
            assert!(r.contains("chrome://extensions"), "{}", r);
        }
        for ok in ["0.8.3", "0.8.10", "0.9.0", "1.0.0", "v0.8.3"] {
            assert_eq!(
                crawl_extension_version_refusal(Some(ok), seloger),
                None,
                "{}",
                ok
            );
        }
        // Logic-Immo Neuf : 0.8.6 au moins (lieu du promoteur, prix « à partir de », cartes sponsorisées)
        let logic = "https://neuf.logic-immo.com/recherche?localites=35401_2&nbRooms=2";
        for old in ["0.8.3", "0.8.5", "0.7.9"] {
            let r = crawl_extension_version_refusal(Some(old), logic).expect(old);
            assert!(r.contains("0.8.6"), "{}", r);
        }
        for ok in ["0.8.6", "0.8.10", "0.9.0"] {
            assert_eq!(crawl_extension_version_refusal(Some(ok), logic), None);
        }
        // La version minimale ne dépasse jamais celle de l'extension embarquée
        let embedded =
            parse_version_triplet(&embedded_extension_version()).expect("version embarquée");
        assert!(embedded >= MIN_CRAWL_EXTENSION_VERSION);
        assert!(embedded >= MIN_LOGIC_IMMO_EXTENSION_VERSION);
    }

    #[test]
    fn listing_lots_are_cleaned_deduplicated_and_sorted() {
        let lot = |reference: Option<&str>, price: Decimal, surface: f64| ListingLot {
            reference: reference.map(ToString::to_string),
            rooms: Some(2),
            price,
            surface_m2: surface,
            floor: Some("  ".to_string()),
            source_portal: Some("Ignoré".to_string()),
            financing: Some(maxence_immo_domain::LotFinancingSummary {
                envelope_kind: maxence_immo_domain::EnvelopeKind::NeufBrs,
                financeable: true,
                budget_ok: true,
                total_project_cost: Decimal::ZERO,
                monthly_credit_with_insurance: Decimal::ZERO,
                total_monthly_housing_cost: Decimal::ZERO,
                debt_ratio_pct: Decimal::ZERO,
                reste_a_vivre: Decimal::ZERO,
                charges_prorated: false,
            }),
        };
        let clean = sanitize_listing_lots(
            &[
                lot(Some("B12"), dd("198000"), 44.1),
                lot(Some("A03"), dd("176900"), 43.9),
                lot(Some("A03"), dd("176900"), 43.9),
                lot(None, dd("182500.456"), 42.555),
                lot(None, dd("182500.456"), 42.555),
                lot(Some("X"), dd("12000"), 40.0),
                lot(Some("Y"), dd("190000"), f64::NAN),
                lot(Some("Z"), dd("190000"), 400.0),
            ],
            "SeLoger Neuf",
        );
        let got: Vec<(Option<&str>, Decimal, f64)> = clean
            .iter()
            .map(|l| (l.reference.as_deref(), l.price, l.surface_m2))
            .collect();
        assert_eq!(
            got,
            vec![
                (Some("A03"), dd("176900"), 43.9),
                (None, dd("182500.46"), 42.56),
                (Some("B12"), dd("198000"), 44.1),
            ]
        );
        // Évaluation reçue ignorée, étage vide retiré, portail de la capture (jamais celui envoyé par la page)
        assert!(clean.iter().all(|l| l.financing.is_none()
            && l.floor.is_none()
            && l.source_portal.as_deref() == Some("SeLoger Neuf")));
        let many: Vec<ListingLot> = (0..100)
            .map(|i| lot(None, Decimal::from(150_000 + i * 1_000), 40.0))
            .collect();
        assert_eq!(
            sanitize_listing_lots(&many, "SeLoger Neuf").len(),
            MAX_LISTING_LOTS
        );
    }

    fn merge_lot(
        price: &str,
        surface_m2: f64,
        floor: Option<&str>,
        portal: Option<&str>,
    ) -> ListingLot {
        ListingLot {
            reference: None,
            rooms: Some(2),
            price: dd(price),
            surface_m2,
            floor: floor.map(String::from),
            source_portal: portal.map(String::from),
            financing: None,
        }
    }

    /// Au premier démarrage d'une nouvelle version, les annonces déjà enregistrées sont recalculées une fois
    /// (plan de financement, avertissements, score) : une règle ou un texte corrigés dans le moteur s'appliquent
    /// aussi aux annonces notées avant la mise à jour, sans attendre un enregistrement du profil.
    #[test]
    fn stored_listings_are_recalculated_once_after_an_upgrade() {
        let storage = Arc::new(Storage::open_in_memory().unwrap());
        let mut stale = merge_fixture(
            "l1",
            "SeLoger",
            maxence_immo_domain::PropertyType::Ancien,
            "200000",
            42.0,
            "T2 lumineux",
            "https://www.seloger.com/annonces/achat/appartement/exemple/1.htm",
            3,
        );
        stale.financing = None;
        storage.upsert_listing(&stale).unwrap();
        let token = storage.get_local_token().unwrap();
        let (events_tx, _) = broadcast::channel::<String>(8);
        let state = AppState {
            storage: storage.clone(),
            http: build_http_client(),
            events_tx,
            port: 8787,
            data_dir: std::env::temp_dir(),
            local_token: token,
            installed_ext_version: Arc::new(StdRwLock::new("test".to_string())),
            stations_cache: Arc::new(StdRwLock::new(None)),
            bootstrap_cache: Arc::new(StdRwLock::new(None)),
            crawl_jobs: Arc::new(tokio::sync::RwLock::new(HashMap::new())),
            tax_cache: Arc::new(tokio::sync::RwLock::new(HashMap::new())),
            isochrone_sync_running: Arc::new(AtomicBool::new(false)),
            update_in_progress: Arc::new(AtomicBool::new(false)),
        };
        assert!(state.recalculate_listings_after_upgrade().unwrap());
        let after = storage.get_listing("l1").unwrap().unwrap();
        assert!(after.financing.is_some(), "plan de financement recalculé");
        assert_eq!(
            storage.get_listings_evaluated_version().unwrap().as_deref(),
            Some(env!("CARGO_PKG_VERSION"))
        );
        // Une seule fois par version : le démarrage suivant ne touche à rien
        assert!(!state.recalculate_listings_after_upgrade().unwrap());
        assert_eq!(
            storage.get_listing("l1").unwrap().unwrap().updated_at,
            after.updated_at
        );
    }

    #[allow(clippy::too_many_arguments)]
    fn merge_fixture(
        id: &str,
        portal: &str,
        pt: maxence_immo_domain::PropertyType,
        price: &str,
        surface_m2: f64,
        title: &str,
        url: &str,
        days_ago: i64,
    ) -> Listing {
        use maxence_immo_domain::{AddressConfidence, GeoResolution, ListingScore};
        let at = Utc::now() - chrono::Duration::days(days_ago);
        Listing {
            lots: Vec::new(),
            program_name: None,
            id: id.to_string(),
            fingerprint: "fp".to_string(),
            title: title.to_string(),
            url: Some(url.to_string()),
            source_portal: portal.to_string(),
            property_type: pt,
            price: dd(price),
            surface_m2,
            rooms: Some(2),
            bedrooms: Some(1),
            is_valid_one_bedroom: true,
            one_bedroom_note: String::new(),
            commune: "Noisy-le-Grand".to_string(),
            postal_code: "93160".to_string(),
            raw_address: None,
            dpe_letter: None,
            dpe_kwh: None,
            ges_letter: None,
            ges_kg: None,
            dpe_number: None,
            dpe_date: None,
            floor: None,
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
            annual_property_tax: Some(dd("900")),
            annual_property_tax_is_estimated: true,
            monthly_brs_fee: None,
            annual_energy_cost_min: None,
            annual_energy_cost_max: None,
            description: None,
            image_url: None,
            status: ListingStatus::Nouveau,
            user_notes: String::new(),
            price_history: vec![PriceHistoryEntry {
                price: dd(price),
                observed_at: at,
                source: portal.to_string(),
            }],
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
                total: 0,
                transit_score: 0,
                finance_score: 0,
                dvf_score: 0,
                quality_score: 0,
                risk_score: 0,
                verdict: String::new(),
                strengths: Vec::new(),
                warnings: Vec::new(),
                phone_questions: Vec::new(),
            },
            created_at: at,
            updated_at: at,
        }
    }

    #[test]
    fn programme_lots_are_merged_per_portal_and_lot_drops_are_real_drops() {
        let seloger = vec![
            merge_lot("215000", 41.0, Some("2e"), None),
            merge_lot("230000", 44.0, None, None),
        ];
        // Logic-Immo : un lot de plus, et le lot de 44 m² déjà vu sur SeLoger (compté une seule fois)
        let logic = vec![
            merge_lot("199000", 39.5, Some("1er"), Some("Logic-Immo Neuf")),
            merge_lot("230000", 44.0, None, Some("Logic-Immo Neuf")),
        ];
        let merged = merge_programme_lots(&seloger, "SeLoger Neuf", &logic, "Logic-Immo Neuf");
        let got: Vec<(Decimal, f64, Option<&str>)> = merged
            .iter()
            .map(|l| (l.price, l.surface_m2, l.source_portal.as_deref()))
            .collect();
        assert_eq!(
            got,
            vec![
                (dd("199000"), 39.5, Some("Logic-Immo Neuf")),
                (dd("215000"), 41.0, Some("SeLoger Neuf")),
                (dd("230000"), 44.0, Some("SeLoger Neuf")),
            ]
        );
        // Nouvelle capture SeLoger : le lot de 44 m² est vendu, celui de 41 m² baisse. Le lot Logic-Immo reste.
        let recapture = vec![merge_lot("210000", 41.0, Some("2e"), None)];
        let after = merge_programme_lots(&merged, "SeLoger Neuf", &recapture, "SeLoger Neuf");
        assert_eq!(
            after
                .iter()
                .map(|l| (l.price, l.source_portal.as_deref()))
                .collect::<Vec<_>>(),
            vec![
                (dd("199000"), Some("Logic-Immo Neuf")),
                (dd("210000"), Some("SeLoger Neuf")),
            ]
        );
        assert!(programme_lot_price_dropped(&merged, "SeLoger Neuf", &after));
        // Un lot moins cher qui apparaît n'est pas une baisse de prix.
        let new_cheaper = vec![merge_lot("185000", 38.0, None, Some("Logic-Immo Neuf"))];
        let with_new =
            merge_programme_lots(&after, "SeLoger Neuf", &new_cheaper, "Logic-Immo Neuf");
        assert!(!programme_lot_price_dropped(
            &after,
            "SeLoger Neuf",
            &with_new
        ));
        assert_eq!(
            with_new.len(),
            2,
            "le lot Logic-Immo de 199 000 € a disparu de Logic-Immo"
        );
    }

    #[test]
    fn same_programme_capture_completes_the_listing_from_the_other_portal() {
        use maxence_immo_domain::PropertyType;
        let mut prev = merge_fixture(
            "a",
            "SeLoger Neuf",
            PropertyType::NeufVefa,
            "215000",
            41.0,
            "LE TRIANON — T2 41 m² · Noisy-le-Grand",
            "https://www.selogerneuf.com/annonces/neuf/programme/noisy-le-grand-93/1/",
            3,
        );
        prev.lots = vec![
            merge_lot("215000", 41.0, Some("2e"), None),
            merge_lot("230000", 44.0, None, None),
        ];
        let mut capture = listing_to_payload(&prev);
        capture.source_portal = "Logic-Immo Neuf".to_string();
        capture.url = Some(
            "https://neuf.logic-immo.com/programme-immobilier-noisy-le-grand-93160-1".to_string(),
        );
        capture.title = "Le Trianon — T2 39.5 m² · Noisy-le-Grand".to_string();
        capture.program_name = sanitize_program_name(Some("  Le   Trianon "));
        capture.price = dd("199000");
        capture.surface_m2 = 39.5;
        capture.delivery_date = Some("4e trimestre 2027".to_string());
        capture.has_parking = true;
        capture.description =
            Some("Résidence de 32 logements avec parking en sous-sol.".to_string());
        let lots = sanitize_listing_lots(
            &[merge_lot("199000", 39.5, Some("1er"), None)],
            "Logic-Immo Neuf",
        );
        assert!(maxence_immo_scoring::is_same_programme(&prev, &capture));

        let merge = merge_capture_into_listing(&mut prev, &capture, &lots, true, Some(Utc::now()));
        assert!(!merge.price_dropped, "un autre lot, pas une baisse");
        assert_eq!(prev.lots.len(), 3);
        assert_eq!(prev.price, dd("199000"));
        assert_eq!(prev.surface_m2, 39.5);
        assert_eq!(prev.floor.as_deref(), Some("1er"));
        assert_eq!(prev.title, "LE TRIANON — T2 39,5 m² · Noisy-le-Grand");
        assert_eq!(prev.program_name.as_deref(), Some("Le Trianon"));
        assert_eq!(prev.delivery_date.as_deref(), Some("4e trimestre 2027"));
        assert!(prev.has_parking);
        assert_eq!(prev.source_portal, "SeLoger Neuf");
        assert_eq!(
            prev.alternate_urls,
            vec![
                "https://neuf.logic-immo.com/programme-immobilier-noisy-le-grand-93160-1"
                    .to_string()
            ]
        );
        assert_eq!(
            prev.price_history
                .last()
                .map(|e| (e.price, e.source.as_str())),
            Some((dd("199000"), "Logic-Immo Neuf"))
        );

        assert_eq!(sanitize_program_name(Some("T2 40 m² à 199 000 €")), None);
        assert_eq!(sanitize_program_name(Some(" ")), None);
    }

    /// Les deux cartes de l'écran de l'utilisateur : « Programme Sylva » (Logic-Immo, capturée avant la v0.8.6 avec le
    /// lieu du promoteur et le prix d'appel d'un studio) et « Sylva — T2 38.85 m² » (SeLoger Neuf, 1 lot T2).
    fn sylva_pair(logic_days_ago: i64, seloger_days_ago: i64) -> (Listing, Listing) {
        use maxence_immo_domain::PropertyType;
        let mut logic = merge_fixture(
            "logic-sylva",
            "Logic-Immo Neuf",
            PropertyType::NeufVefa,
            "157000",
            29.0,
            "Programme Sylva",
            "https://neuf.logic-immo.com/programme-immobilier-bussy-saint-georges-77600-244391225",
            logic_days_ago,
        );
        logic.postal_code = "35136".to_string();
        logic.commune = "Saint Jacques De La Lande".to_string();
        logic.raw_address = Some("2 rue de la Pierre, 35136 Saint-Jacques-de-la-Lande".to_string());
        logic.delivery_date = Some("2028-T4".to_string());
        logic.rooms = Some(2);
        let mut seloger = merge_fixture(
            "seloger-sylva",
            "SeLoger Neuf",
            PropertyType::NeufVefa,
            "188700",
            38.85,
            "Sylva — T2 38.85 m² · Bussy-Saint-Georges",
            "https://www.selogerneuf.com/program/261405/",
            seloger_days_ago,
        );
        seloger.postal_code = "77600".to_string();
        seloger.commune = "Bussy-Saint-Georges".to_string();
        seloger.program_name = Some("Sylva".to_string());
        seloger.delivery_date = Some("4e trimestre 2028".to_string());
        seloger.lots = vec![merge_lot("188700", 38.85, None, None)];
        (logic, seloger)
    }

    #[test]
    fn sylva_cards_from_logic_immo_and_seloger_neuf_are_merged_with_the_t2_price() {
        for (logic_age, seloger_age) in [(5, 2), (2, 5)] {
            let (mut logic, mut seloger) = sylva_pair(logic_age, seloger_age);
            // Avant réparation : codes postaux différents, aucune fusion possible
            let mut before = vec![logic.clone(), seloger.clone()];
            let (_, removed) = merge_duplicate_listings(&mut before, Utc::now());
            assert!(removed.is_empty());

            // Réparation de « Reclasser tout » : lieu lu dans l'URL Logic-Immo, nom tiré du titre
            let (fix, named) = repair_saved_programme_identity(&mut logic);
            assert!(fix.contradicted && fix.changed);
            assert!(named);
            assert_eq!(logic.postal_code, "77600");
            assert_eq!(logic.commune, "Bussy-Saint-Georges");
            assert_eq!(logic.raw_address, None);
            assert_eq!(logic.program_name.as_deref(), Some("Sylva"));
            let (fix_seloger, _) = repair_saved_programme_identity(&mut seloger);
            assert_eq!(fix_seloger, LogicImmoLocationFix::default());

            let mut all = vec![logic.clone(), seloger.clone()];
            let (kept, removed) = merge_duplicate_listings(&mut all, Utc::now());
            assert_eq!(
                removed.len(),
                1,
                "une seule fiche reste ({logic_age}/{seloger_age})"
            );
            let merged = &all[kept[0]];
            // Prix et surface du lot T2, jamais le prix d'appel du studio (157 000 € pour 29 m²)
            assert_eq!(merged.price, dd("188700"));
            assert_eq!(merged.surface_m2, 38.85);
            assert_eq!(merged.lots.len(), 1);
            assert_eq!(merged.postal_code, "77600");
            assert_eq!(merged.commune, "Bussy-Saint-Georges");
            assert!(merged.title.starts_with("Sylva — T2 "), "{}", merged.title);
            assert!(
                merged.title.ends_with("· Bussy-Saint-Georges"),
                "{}",
                merged.title
            );
            if merged.id == "seloger-sylva" {
                assert!(
                    !merged.price_history.iter().any(|e| e.price == dd("157000")),
                    "le prix d'appel du studio ne rejoint pas l'historique du programme"
                );
            }
            let urls: Vec<&str> = merged
                .url
                .iter()
                .map(String::as_str)
                .chain(merged.alternate_urls.iter().map(String::as_str))
                .collect();
            assert_eq!(urls.len(), 2, "{urls:?}");
        }
    }

    #[test]
    fn a_capture_never_lowers_the_price_with_another_flat() {
        use maxence_immo_domain::PropertyType;
        // Programme neuf sans lots : un prix plus bas pour une autre surface (autre lot) ne remplace pas l'affiché
        let mut prev = merge_fixture(
            "p",
            "SeLoger",
            PropertyType::NeufVefa,
            "215000",
            41.0,
            "T2 Neuf · 41 m² — Noisy-le-Grand",
            "https://www.seloger.com/annonces/neuf/programme/noisy-le-grand-93/1.htm",
            3,
        );
        let mut studio = listing_to_payload(&prev);
        studio.source_portal = "Bien'ici".to_string();
        studio.url = Some("https://www.bienici.com/annonce/vente/x".to_string());
        studio.price = dd("157000");
        studio.surface_m2 = 29.0;
        studio.rooms = Some(1);
        merge_capture_into_listing(&mut prev, &studio, &[], false, Some(Utc::now()));
        assert_eq!((prev.price, prev.surface_m2), (dd("215000"), 41.0));
        // Même logement (surface à 1 m² près) moins cher ailleurs : prix le plus bas retenu
        let mut same_flat = studio.clone();
        same_flat.price = dd("210000");
        same_flat.surface_m2 = 40.6;
        same_flat.rooms = Some(2);
        merge_capture_into_listing(&mut prev, &same_flat, &[], false, Some(Utc::now()));
        assert_eq!((prev.price, prev.surface_m2), (dd("210000"), 41.0));

        // Fiche avec lots + capture T2 sans lots d'un autre portail : son T2 devient un lot, l'affiché suit le moins cher
        let mut with_lots = merge_fixture(
            "q",
            "SeLoger Neuf",
            PropertyType::NeufVefa,
            "215000",
            41.0,
            "LE TRIANON — T2 41 m² · Noisy-le-Grand",
            "https://www.selogerneuf.com/program/1/",
            3,
        );
        with_lots.lots = vec![merge_lot("215000", 41.0, None, None)];
        let mut t2 = listing_to_payload(&with_lots);
        t2.source_portal = "Bien'ici".to_string();
        t2.url = Some("https://www.bienici.com/annonce/vente/y".to_string());
        t2.lots.clear();
        t2.price = dd("205000");
        t2.surface_m2 = 39.0;
        t2.rooms = Some(2);
        merge_capture_into_listing(&mut with_lots, &t2, &[], false, Some(Utc::now()));
        assert_eq!(with_lots.lots.len(), 2);
        assert_eq!(
            (with_lots.price, with_lots.surface_m2),
            (dd("205000"), 39.0)
        );
        assert_eq!(with_lots.title, "LE TRIANON — T2 39 m² · Noisy-le-Grand");
        // Une capture sans lots d'un studio (1 pièce) ne devient jamais un lot T2
        let mut studio_in = t2.clone();
        studio_in.source_portal = "PAP".to_string();
        studio_in.url = Some("https://www.pap.fr/annonces/appartement-z".to_string());
        studio_in.price = dd("150000");
        studio_in.surface_m2 = 25.0;
        studio_in.rooms = Some(1);
        merge_capture_into_listing(&mut with_lots, &studio_in, &[], false, Some(Utc::now()));
        assert_eq!(with_lots.lots.len(), 2);
        assert_eq!(with_lots.price, dd("205000"));

        // Fiche sans lots + capture avec lots d'un autre portail : le T2 de la fiche reste parmi les lots
        let mut no_lots = merge_fixture(
            "r",
            "SeLoger Neuf",
            PropertyType::NeufVefa,
            "195000",
            40.0,
            "LE TRIANON — T2 40 m² · Noisy-le-Grand",
            "https://www.selogerneuf.com/program/2/",
            3,
        );
        let mut lots_in = listing_to_payload(&no_lots);
        lots_in.source_portal = "Logic-Immo Neuf".to_string();
        lots_in.url = Some(
            "https://neuf.logic-immo.com/programme-immobilier-noisy-le-grand-93160-9".to_string(),
        );
        let incoming = sanitize_listing_lots(
            &[
                merge_lot("199000", 39.5, None, None),
                merge_lot("221000", 45.0, None, None),
            ],
            "Logic-Immo Neuf",
        );
        lots_in.price = dd("199000");
        lots_in.surface_m2 = 39.5;
        merge_capture_into_listing(&mut no_lots, &lots_in, &incoming, false, Some(Utc::now()));
        assert_eq!(no_lots.lots.len(), 3);
        assert_eq!((no_lots.price, no_lots.surface_m2), (dd("195000"), 40.0));
        assert_eq!(
            no_lots.lots[0].source_portal.as_deref(),
            Some("SeLoger Neuf")
        );
    }

    #[test]
    fn a_price_drop_is_measured_portal_by_portal() {
        use maxence_immo_domain::PropertyType;
        let mut prev = merge_fixture(
            "flat",
            "SeLoger",
            PropertyType::Ancien,
            "199000",
            40.0,
            "T2 Ancien · 40 m² — Noisy-le-Grand",
            "https://www.seloger.com/annonces/achat/appartement/noisy-le-grand-93/1.htm",
            5,
        );
        // Une autre agence publie le même bien moins cher : prix le plus bas retenu, pas une baisse
        let mut other_agency = listing_to_payload(&prev);
        other_agency.source_portal = "Bien'ici".to_string();
        other_agency.url = Some("https://www.bienici.com/annonce/vente/x".to_string());
        other_agency.price = dd("195000");
        let m = merge_capture_into_listing(&mut prev, &other_agency, &[], false, Some(Utc::now()));
        assert!(!m.price_dropped);
        assert_eq!(prev.price, dd("195000"));
        assert_eq!(prev.price_history.len(), 2);
        // SeLoger republie au même prix : rien de nouveau dans l'historique
        let same = listing_to_payload(&merge_fixture(
            "flat",
            "SeLoger",
            PropertyType::Ancien,
            "199000",
            40.0,
            "T2 Ancien · 40 m² — Noisy-le-Grand",
            "https://www.seloger.com/annonces/achat/appartement/noisy-le-grand-93/1.htm",
            0,
        ));
        let m = merge_capture_into_listing(&mut prev, &same, &[], false, Some(Utc::now()));
        assert!(!m.price_dropped);
        assert_eq!(prev.price_history.len(), 2);
        // SeLoger baisse à 197 000 € : vraie baisse (même si Bien'ici reste moins cher)
        let mut lower = same.clone();
        lower.price = dd("197000");
        let m = merge_capture_into_listing(&mut prev, &lower, &[], false, Some(Utc::now()));
        assert!(m.price_dropped);
        assert_eq!(prev.price, dd("195000"));
        assert_eq!(prev.price_history.len(), 3);
    }

    #[test]
    fn saved_duplicates_are_merged_once_into_the_oldest_listing() {
        use maxence_immo_domain::PropertyType;
        let mut seloger = merge_fixture(
            "seloger",
            "SeLoger Neuf",
            PropertyType::NeufVefa,
            "215000",
            41.0,
            "LE TRIANON — T2 41 m² · Noisy-le-Grand",
            "https://www.selogerneuf.com/annonces/neuf/programme/noisy-le-grand-93/1/",
            10,
        );
        seloger.status = ListingStatus::Favori;
        seloger.user_notes = "Appeler le promoteur".to_string();
        seloger.lots = vec![merge_lot("215000", 41.0, None, None)];
        let mut logic = merge_fixture(
            "logic",
            "Logic-Immo Neuf",
            PropertyType::NeufVefa,
            "199000",
            39.5,
            "Le Trianon — T2 39.5 m² · Noisy-le-Grand",
            "https://neuf.logic-immo.com/programme-immobilier-noisy-le-grand-93160-1",
            2,
        );
        logic.program_name = Some("Le Trianon".to_string());
        logic.status = ListingStatus::Ecarte;
        logic.user_notes = "Trop loin ?".to_string();
        logic.lots = vec![merge_lot("199000", 39.5, None, Some("Logic-Immo Neuf"))];
        logic.alternate_urls = vec![
            "https://neuf.logic-immo.com/programme-immobilier-noisy-le-grand-93160-1?v=2"
                .to_string(),
        ];
        let other_programme = merge_fixture(
            "terrasses",
            "Logic-Immo Neuf",
            PropertyType::NeufVefa,
            "205000",
            41.0,
            "Les Terrasses — T2 41 m² · Noisy-le-Grand",
            "https://neuf.logic-immo.com/programme-immobilier-noisy-le-grand-93160-2",
            1,
        );
        // Même appartement ancien sur deux portails (DPE identique), et un appartement voisin distinct
        let mut flat_a = merge_fixture(
            "flat-a",
            "SeLoger",
            PropertyType::Ancien,
            "195000",
            40.0,
            "T2 Ancien · 40 m² — Noisy-le-Grand",
            "https://www.seloger.com/annonces/achat/appartement/noisy-le-grand-93/1.htm",
            5,
        );
        flat_a.dpe_letter = Some("D".to_string());
        let mut flat_a_bis = merge_fixture(
            "flat-a-bis",
            "Bien'ici",
            PropertyType::Ancien,
            "198000",
            40.2,
            "T2 Ancien · 40,2 m² — Noisy-le-Grand",
            "https://www.bienici.com/annonce/vente/noisy-le-grand/appartement/2pieces/x",
            4,
        );
        flat_a_bis.dpe_letter = Some("D".to_string());
        let mut flat_b = merge_fixture(
            "flat-b",
            "Bien'ici",
            PropertyType::Ancien,
            "219000",
            41.0,
            "T2 Ancien · 41 m² — Noisy-le-Grand",
            "https://www.bienici.com/annonce/vente/noisy-le-grand/appartement/2pieces/y",
            3,
        );
        flat_b.dpe_letter = Some("D".to_string());

        let storage = Storage::open_in_memory().unwrap();
        let mut all = vec![
            logic.clone(),
            other_programme,
            flat_a_bis,
            seloger.clone(),
            flat_b,
            flat_a,
        ];
        storage.upsert_listings_batch(&all).unwrap();

        let (kept_idx, removed) = merge_duplicate_listings(&mut all, Utc::now());
        let mut removed_sorted = removed.clone();
        removed_sorted.sort();
        assert_eq!(
            removed_sorted,
            vec!["flat-a-bis".to_string(), "logic".to_string()]
        );
        let kept_ids: Vec<&str> = kept_idx.iter().map(|&i| all[i].id.as_str()).collect();
        assert!(kept_ids.contains(&"seloger") && kept_ids.contains(&"flat-a"));

        let kept = all.iter().find(|l| l.id == "seloger").unwrap();
        assert_eq!(kept.status, ListingStatus::Favori);
        assert!(kept.user_notes.starts_with("Appeler le promoteur"));
        assert!(kept
            .user_notes
            .contains("Statut de la fiche fusionnée : Écarté."));
        assert!(kept.user_notes.contains("Trop loin ?"));
        assert_eq!(kept.created_at, seloger.created_at);
        assert_eq!(kept.alternate_urls.len(), 2);
        assert_eq!(kept.price_history.len(), 2);
        assert!(kept.price_history[0].observed_at <= kept.price_history[1].observed_at);
        assert_eq!(kept.lots.len(), 2);
        assert_eq!(kept.price, dd("199000"));
        assert_eq!(kept.program_name.as_deref(), Some("Le Trianon"));

        // Une seconde passe ne fusionne plus rien
        let mut survivors: Vec<Listing> = all
            .iter()
            .filter(|l| !removed.contains(&l.id))
            .cloned()
            .collect();
        let (again, removed_again) = merge_duplicate_listings(&mut survivors, Utc::now());
        assert!(again.is_empty() && removed_again.is_empty());

        // Enregistrement : une transaction, les URL de la fiche absorbée mènent à la fiche gardée
        let updated: Vec<Listing> = kept_idx.iter().map(|&i| all[i].clone()).collect();
        storage.apply_listing_changes(&updated, &removed).unwrap();
        assert_eq!(storage.list_listings().unwrap().len(), 4);
        let found = storage
            .find_listing_by_url(
                "https://neuf.logic-immo.com/programme-immobilier-noisy-le-grand-93160-1",
            )
            .unwrap()
            .expect("URL absorbée retrouvée");
        assert_eq!(found.id, "seloger");
        let found_alt = storage
            .find_listing_by_url(
                "https://neuf.logic-immo.com/programme-immobilier-noisy-le-grand-93160-1?v=2",
            )
            .unwrap()
            .expect("URL alternative absorbée retrouvée");
        assert_eq!(found_alt.id, "seloger");
    }

    #[tokio::test]
    async fn logic_immo_capture_merges_into_the_seloger_programme_with_its_own_location() {
        use axum::body::Body;
        use tower::ServiceExt;
        let storage = Arc::new(Storage::open_in_memory().unwrap());
        let token = storage.get_local_token().unwrap();
        let (events_tx, _) = broadcast::channel::<String>(8);
        let crawl_jobs = Arc::new(tokio::sync::RwLock::new(HashMap::new()));
        let state = AppState {
            storage: storage.clone(),
            http: build_http_client(),
            events_tx,
            port: 8787,
            data_dir: std::env::temp_dir(),
            local_token: token.clone(),
            installed_ext_version: Arc::new(StdRwLock::new("test".to_string())),
            stations_cache: Arc::new(StdRwLock::new(None)),
            bootstrap_cache: Arc::new(StdRwLock::new(None)),
            crawl_jobs: crawl_jobs.clone(),
            tax_cache: Arc::new(tokio::sync::RwLock::new(HashMap::new())),
            isochrone_sync_running: Arc::new(AtomicBool::new(false)),
            update_in_progress: Arc::new(AtomicBool::new(false)),
        };
        crawl_jobs.write().await.insert(
            "job-logic".to_string(),
            logic_crawl_job(
                "https://neuf.logic-immo.com/recherche?localites=5251_2,33052_2&nbRooms=2&order=selection",
            ),
        );
        let app = build_router(state);
        let post = |body: serde_json::Value, version: Option<&str>| {
            let mut b = Request::builder()
                .method(Method::POST)
                .uri("/api/listings/ingest")
                .header("host", "127.0.0.1:8787")
                .header("x-maxence-client", "chrome-extension")
                .header("x-local-token", token.as_str())
                .header("content-type", "application/json");
            if let Some(v) = version {
                b = b.header("x-maxence-extension-version", v);
            }
            b.body(Body::from(body.to_string())).unwrap()
        };
        let text = |res: axum::response::Response| async move {
            let bytes = axum::body::to_bytes(res.into_body(), 1 << 20)
                .await
                .unwrap();
            String::from_utf8_lossy(&bytes).to_string()
        };
        let logic_url =
            "https://neuf.logic-immo.com/programme-immobilier-bussy-saint-georges-77600-244391225";

        // 1. SeLoger Neuf : Sylva, 1 lot T2
        let res = app
            .clone()
            .oneshot(post(
                serde_json::json!({
                    "title": "Sylva — T2 38.85 m² · Bussy-Saint-Georges",
                    "url": "https://www.selogerneuf.com/program/261405/",
                    "source_portal": "SeLoger Neuf",
                    "property_type": "neuf_vefa",
                    "price": "188700",
                    "surface_m2": 38.85,
                    "rooms": 2,
                    "bedrooms": 1,
                    "commune": "Bussy-Saint-Georges",
                    "postal_code": "77600",
                    "annual_property_tax": "900",
                    "delivery_date": "4e trimestre 2028",
                    "program_name": "Sylva",
                    "lots": [{"rooms": 2, "price": "188700", "surface_m2": 38.85}],
                }),
                Some("0.8.6"),
            ))
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);

        // 2. Fiche Logic-Immo : lieu du promoteur dans la capture (92200 Neuilly-sur-Seine), lots T2 détaillés
        let logic_capture = |version_lots: bool| {
            serde_json::json!({
                "title": "Sylva — T2 40 m² · Neuilly-sur-Seine",
                "url": format!("{}?xtor=AL-1", logic_url),
                "source_portal": "Logic-Immo Neuf",
                "property_type": "neuf_vefa",
                "price": "192000",
                "surface_m2": 40.0,
                "rooms": 2,
                "bedrooms": 1,
                "commune": "Neuilly-sur-Seine",
                "postal_code": "92200",
                "raw_address": "5 Rue Beffroyx 92200 Neuilly-Sur-Seine",
                "coord": {"lat": 48.885, "lon": 2.268},
                "coord_is_exact": true,
                "annual_property_tax": "900",
                "delivery_date": "2028-T4",
                "program_name": "SYLVA",
                "lots": if version_lots {
                    serde_json::json!([
                        {"rooms": 2, "price": "188700", "surface_m2": 38.85},
                        {"rooms": 2, "price": "192000", "surface_m2": 40.0}
                    ])
                } else {
                    serde_json::json!([])
                },
            })
        };
        // Extension 0.8.5 : refusée (elle lisait l'adresse du promoteur et le prix « à partir de »)
        let res = app
            .clone()
            .oneshot(post(logic_capture(true), Some("0.8.5")))
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::UNPROCESSABLE_ENTITY);
        assert!(text(res).await.contains("0.8.6"));
        // Sans lot T2 : refusée
        let res = app
            .clone()
            .oneshot(post(logic_capture(false), Some("0.8.6")))
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::UNPROCESSABLE_ENTITY);
        assert!(text(res).await.contains("aucun lot T2"));
        assert_eq!(storage.list_listings().unwrap().len(), 1);

        // Extension 0.8.6 avec lots : réunie à la fiche SeLoger, lieu de l'URL (77600), adresse du promoteur écartée
        let res = app
            .clone()
            .oneshot(post(logic_capture(true), Some("0.8.6")))
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let body: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
        assert_eq!(body["created"], false);
        assert_eq!(body["deduplicated"], true);
        let all = storage.list_listings().unwrap();
        assert_eq!(all.len(), 1);
        let merged = &all[0];
        assert_eq!(merged.postal_code, "77600");
        assert_eq!(merged.commune, "Bussy-Saint-Georges");
        assert_eq!(merged.raw_address, None);
        assert_eq!(merged.lots.len(), 2, "lot commun compté une fois");
        assert_eq!(merged.price, Decimal::from(188_700));
        assert_eq!(merged.surface_m2, 38.85);
        assert_eq!(merged.alternate_urls, vec![logic_url.to_string()]);

        // 3. Pendant une collecte Logic-Immo (Bussy + Torcy), un programme de Roissy-en-Brie est refusé
        let mut sponsored = logic_capture(true);
        sponsored["url"] = serde_json::json!(
            "https://neuf.logic-immo.com/programme-immobilier-roissy-en-brie-77680-77"
        );
        sponsored["program_name"] = serde_json::json!("Villa Harmonia");
        sponsored["crawl_job_id"] = serde_json::json!("job-logic");
        let res = app
            .clone()
            .oneshot(post(sponsored, Some("0.8.6")))
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::UNPROCESSABLE_ENTITY);
        assert!(text(res)
            .await
            .contains("hors des communes de la recherche"));

        // 4. Capture sans lieu : réunie à la seule fiche du même programme, sinon refusée (jamais un lieu deviné)
        let no_location = |name: &str, url: &str| {
            serde_json::json!({
                "title": format!("{} — T2 39 m² · ", name),
                "url": url,
                "source_portal": "Bien'ici",
                "property_type": "neuf_vefa",
                "price": "189500",
                "surface_m2": 39.0,
                "rooms": 2,
                "bedrooms": 1,
                "commune": "",
                "postal_code": "",
                "annual_property_tax": "900",
                "description": "Programme neuf, appartements du studio au 4 pièces, livraison 2028.",
                "program_name": name,
            })
        };
        let res = app
            .clone()
            .oneshot(post(
                no_location(
                    "Sylva",
                    "https://www.bienici.com/annonce/vente/programme-sylva",
                ),
                Some("0.8.6"),
            ))
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let all = storage.list_listings().unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].postal_code, "77600");
        assert_eq!(all[0].lots.len(), 3, "le T2 de Bien'ici rejoint les lots");
        let res = app
            .clone()
            .oneshot(post(
                no_location(
                    "Les Hauts de Torcy",
                    "https://www.bienici.com/annonce/vente/autre",
                ),
                Some("0.8.6"),
            ))
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::UNPROCESSABLE_ENTITY);
        assert!(text(res).await.contains("ne donne pas le lieu"));
        assert_eq!(storage.list_listings().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn crawl_endpoints_refuse_old_extensions_and_off_formula_captures() {
        use axum::body::Body;
        use tower::ServiceExt;
        let storage = Arc::new(Storage::open_in_memory().unwrap());
        let token = storage.get_local_token().unwrap();
        let (events_tx, _) = broadcast::channel::<String>(8);
        let crawl_jobs = Arc::new(tokio::sync::RwLock::new(HashMap::new()));
        let state = AppState {
            storage: storage.clone(),
            http: build_http_client(),
            events_tx,
            port: 8787,
            data_dir: std::env::temp_dir(),
            local_token: token.clone(),
            installed_ext_version: Arc::new(StdRwLock::new("test".to_string())),
            stations_cache: Arc::new(StdRwLock::new(None)),
            bootstrap_cache: Arc::new(StdRwLock::new(None)),
            crawl_jobs: crawl_jobs.clone(),
            tax_cache: Arc::new(tokio::sync::RwLock::new(HashMap::new())),
            isochrone_sync_running: Arc::new(AtomicBool::new(false)),
            update_in_progress: Arc::new(AtomicBool::new(false)),
        };
        crawl_jobs
            .write()
            .await
            .insert("job-brs".to_string(), brs_crawl_job("job-brs"));
        let app = build_router(state);
        let ext_req = |method: Method, uri: &str, body: Option<String>, version: Option<&str>| {
            let mut b = Request::builder()
                .method(method)
                .uri(uri)
                .header("host", "127.0.0.1:8787")
                .header("x-maxence-client", "chrome-extension")
                .header("x-local-token", token.as_str())
                .header("content-type", "application/json");
            if let Some(v) = version {
                b = b.header("x-maxence-extension-version", v);
            }
            b.body(body.map(Body::from).unwrap_or_else(Body::empty))
                .unwrap()
        };
        let text = |res: axum::response::Response| async move {
            let bytes = axum::body::to_bytes(res.into_body(), 1 << 20)
                .await
                .unwrap();
            String::from_utf8_lossy(&bytes).to_string()
        };

        // 1. Extension 0.8.2 (ou sans version) : collecte refusée, motif écrit dans la collecte pour l'application
        for version in [Some("0.8.2"), None] {
            let res = app
                .clone()
                .oneshot(ext_req(Method::GET, "/api/crawl/job-brs", None, version))
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::UPGRADE_REQUIRED);
            assert!(text(res).await.contains("chrome://extensions"));
            let job = crawl_jobs.read().await.get("job-brs").cloned().unwrap();
            assert_eq!(job.status, "error");
            assert!(job.current_action.contains("Collecte refusée"));
            crawl_jobs.write().await.get_mut("job-brs").unwrap().status = "pending".to_string();
        }
        // 2. Extension 0.8.3 : collecte servie
        let res = app
            .clone()
            .oneshot(ext_req(
                Method::GET,
                "/api/crawl/job-brs",
                None,
                Some("0.8.3"),
            ))
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);

        // 3. Fiche TVA 5,5 % pendant une collecte « BRS uniquement » : refusée AVANT tout enregistrement
        let ingest = |pt: &str, price: u32, desc: &str, job: &str| {
            serde_json::json!({
                "title": "Programme test — T2 43 m² · Bondy",
                "url": format!("https://www.selogerneuf.com/program/{}/", price),
                "source_portal": "SeLoger Neuf",
                "property_type": pt,
                "price": price.to_string(),
                "surface_m2": 43.0,
                "rooms": 2,
                "bedrooms": 1,
                "commune": "Bondy",
                "postal_code": "93140",
                "description": desc,
                "crawl_job_id": job,
            })
            .to_string()
        };
        let res = app
            .clone()
            .oneshot(ext_req(
                Method::POST,
                "/api/listings/ingest",
                Some(ingest(
                    "neuf_tva55",
                    179_900,
                    "Programme neuf éligible TVA 5,5 % (QPV).",
                    "job-brs",
                )),
                Some("0.8.3"),
            ))
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::UNPROCESSABLE_ENTITY);
        let msg = text(res).await;
        assert!(
            msg.contains("Neuf TVA 5,5 %") && msg.contains("BRS uniquement"),
            "{}",
            msg
        );
        // 4. L'extension croyait à de la VEFA, l'application trouve une redevance BRS : formule BRS, mais 220 000 €
        //    dépasse le plafond BRS (211 768 €) -> refusée
        let res = app
            .clone()
            .oneshot(ext_req(
                Method::POST,
                "/api/listings/ingest",
                Some(ingest(
                    "neuf_vefa",
                    220_000,
                    "Logement neuf. Redevance foncière : 90 €/mois.",
                    "job-brs",
                )),
                Some("0.8.3"),
            ))
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::UNPROCESSABLE_ENTITY);
        assert!(text(res).await.contains("plafond BRS"));
        // 5. Collecte inconnue : refusée
        let res = app
            .clone()
            .oneshot(ext_req(
                Method::POST,
                "/api/listings/ingest",
                Some(ingest(
                    "neuf_brs",
                    170_000,
                    "Bail réel solidaire.",
                    "job-inconnu",
                )),
                Some("0.8.3"),
            ))
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::CONFLICT);
        // Rien n'a été enregistré
        assert_eq!(storage.list_listings().unwrap().len(), 0);
    }

    #[test]
    fn crawl_price_caps_are_validated_and_rounded() {
        assert_eq!(validate_crawl_price_caps(None), Ok(None));
        assert_eq!(
            validate_crawl_price_caps(Some(CrawlPriceCaps::default())),
            Ok(None)
        );
        let caps = validate_crawl_price_caps(Some(CrawlPriceCaps {
            neuf_vefa: Some(226_780.6),
            neuf_brs: Some(0.0),
            ..CrawlPriceCaps::default()
        }))
        .expect("valide")
        .expect("présent");
        assert_eq!(caps.neuf_vefa, Some(226_781.0));
        assert_eq!(caps.neuf_brs, Some(0.0));
        assert_eq!(caps.ancien_primo, None);
        for bad in [-1.0, f64::NAN, f64::INFINITY, 25_000_000.0] {
            let res = validate_crawl_price_caps(Some(CrawlPriceCaps {
                neuf_tva55: Some(bad),
                ..CrawlPriceCaps::default()
            }));
            assert!(res.is_err(), "{} accepté", bad);
        }
        // Clé inconnue (ancien mode combiné) refusée plutôt qu'ignorée en silence
        let parsed: Result<CrawlPriceCaps, _> = serde_json::from_str(r#"{"brs_tva": 200000}"#);
        assert!(parsed.is_err());
        let parsed: CrawlPriceCaps = serde_json::from_str(
            r#"{"neuf_vefa": 226780, "neuf_tva55": 226598, "neuf_brs": 211768}"#,
        )
        .expect("json");
        assert_eq!(parsed.neuf_brs, Some(211_768.0));
        // Sérialisation vers l'extension : seules les formules transmises apparaissent
        let json = serde_json::to_value(CrawlPriceCaps {
            neuf_brs: Some(0.0),
            ..CrawlPriceCaps::default()
        })
        .expect("json");
        assert_eq!(json, serde_json::json!({ "neuf_brs": 0.0 }));
    }

    #[test]
    fn station_surfaces_are_computed_formula_by_formula() {
        use maxence_immo_domain::EnvelopeKind;
        use rust_decimal::prelude::ToPrimitive;
        let profile = BorrowerProfile::default();
        let baremes = Baremes2026::default();
        let envelopes = compute_all_envelopes(&profile, &baremes);
        let budget = |k: EnvelopeKind| {
            envelopes
                .iter()
                .find(|e| e.kind == k && e.eligible)
                .map(|e| e.max_purchase_price.to_f64().unwrap_or(0.0))
        };
        let vefa = budget(EnvelopeKind::NeufVefa).expect("VEFA finançable");
        let tva55 = budget(EnvelopeKind::NeufTva55);
        let ops = rank_stations_for_profile(&default_east_paris_stations(), &envelopes, &profile);
        let min_m2 = profile.min_surface_m2.max(28.0);
        for op in &ops {
            let m2 = op
                .station
                .median_t2_price_per_m2
                .to_f64()
                .unwrap()
                .max(1500.0);
            let vefa_m2 = m2 * maxence_immo_scoring::NEUF_PREMIUM_OVER_ANCIEN;
            let expected_vefa = (vefa / vefa_m2 * 10.0).round() / 10.0;
            assert!(
                (op.buyable_m2_vefa - expected_vefa).abs() < 1e-9,
                "{}",
                op.station.id
            );
            assert_eq!(
                op.accessible_vefa,
                op.buyable_m2_vefa >= min_m2,
                "{}",
                op.station.id
            );
            // La meilleure formule neuve (score) n'est jamais en dessous de la VEFA seule
            assert!(
                op.buyable_m2_neuf + 1e-9 >= op.buyable_m2_vefa,
                "{}",
                op.station.id
            );
            if op.station.has_anru_tva55_or_brs {
                let expected = tva55.map(|b| {
                    (b / (vefa_m2 * maxence_immo_scoring::TVA_55_OVER_TVA_20) * 10.0).round() / 10.0
                });
                assert_eq!(op.buyable_m2_tva55, expected, "{}", op.station.id);
            } else {
                assert_eq!(op.buyable_m2_tva55, None, "{}", op.station.id);
                assert!(!op.accessible_tva55, "{}", op.station.id);
            }
        }

        // Foyer au-dessus des plafonds de ressources : plus aucune surface TVA 5,5 % ni BRS, la VEFA reste
        let rich = BorrowerProfile {
            rfr_n_minus_2: Some(Decimal::from(150_000)),
            ..BorrowerProfile::default()
        };
        let envelopes = compute_all_envelopes(&rich, &baremes);
        assert!(envelopes
            .iter()
            .filter(|e| matches!(e.kind, EnvelopeKind::NeufTva55 | EnvelopeKind::NeufBrs))
            .all(|e| !e.eligible));
        let ops = rank_stations_for_profile(&default_east_paris_stations(), &envelopes, &rich);
        assert!(ops
            .iter()
            .all(|o| o.buyable_m2_tva55.is_none() && !o.accessible_tva55));
        assert!(ops
            .iter()
            .all(|o| o.buyable_m2_brs.is_none() && !o.accessible_brs));
        assert!(ops.iter().any(|o| o.buyable_m2_vefa > 0.0));
    }

    #[test]
    fn rer_c_and_rer_d_stations_are_ranked_without_promising_a_gpe_line() {
        let profile = BorrowerProfile::default();
        let envelopes = compute_all_envelopes(&profile, &Baremes2026::default());
        let ops = rank_stations_for_profile(&default_east_paris_stations(), &envelopes, &profile);
        assert_eq!(ops.len(), 63);
        // Temps mesurés sur le GTFS IDFM (médiane, mardi, départs 7 h – 9 h 30).
        for (id, minutes) in [
            ("ivry-sur-seine", 10),
            ("vitry-sur-seine", 13),
            ("choisy-le-roi", 17),
            ("creteil-pompadour", 17),
            ("les-ardoines", 16),
            ("le-vert-de-maisons", 13),
        ] {
            let op = ops
                .iter()
                .find(|o| o.station.id == id)
                .unwrap_or_else(|| panic!("{} absente du classement", id));
            assert_eq!(op.station.minutes_to_paris_center, minutes, "{}", id);
            if !op.station.has_gpe {
                assert!(
                    op.highlights.iter().all(|h| !h.contains("GPE")),
                    "{} n'a pas de ligne GPE prévue : {:?}",
                    id,
                    op.highlights
                );
                assert!(op
                    .highlights
                    .iter()
                    .any(|h| h.starts_with("Desservie aujourd'hui")));
                assert_eq!(
                    op.station.flood_risk,
                    maxence_immo_domain::FloodRiskLevel::Modere
                );
                assert!(op.station.flood_note.contains("Géorisques"));
            }
        }
    }

    #[test]
    fn older_releases_are_never_installed() {
        assert!(is_downgrade("0.4.0", "0.3.2"));
        assert!(!is_downgrade("0.4.0", "0.4.0"));
        assert!(!is_downgrade("0.4.0", "0.4.1"));
        assert!(!is_downgrade("0.4.0", "inconnue"));
    }

    #[test]
    fn installer_is_rejected_without_matching_sha256() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        let payload = b"installeur";
        let good = sha256_hex(payload);
        assert!(verify_installer_digest(payload, Some(&good)).is_ok());
        assert!(verify_installer_digest(payload, Some(&good.to_uppercase())).is_ok());
        assert!(verify_installer_digest(b"installeur modifie", Some(&good)).is_err());
        assert!(verify_installer_digest(payload, None).is_err());
        assert!(verify_installer_digest(payload, Some("abc")).is_err());
    }

    #[test]
    fn host_header_must_be_this_local_server() {
        assert!(is_allowed_host("127.0.0.1:8787", 8787));
        assert!(is_allowed_host("localhost:8787", 8787));
        assert!(is_allowed_host("LOCALHOST:8787", 8787));
        // DNS rebinding : le navigateur envoie le nom de domaine de l'attaquant
        assert!(!is_allowed_host("evil.example:8787", 8787));
        assert!(!is_allowed_host("127.0.0.1.evil.example:8787", 8787));
        assert!(!is_allowed_host("127.0.0.1:3000", 8787));
        assert!(!is_allowed_host("127.0.0.1", 8787));
        assert!(!is_allowed_host("", 8787));
    }

    #[test]
    fn cross_site_requests_require_the_local_token() {
        let expected = "secret-token-123";
        for site in ["cross-site", "same-site", "Cross-Site"] {
            let mut h = HeaderMap::new();
            h.insert("sec-fetch-site", site.parse().unwrap());
            assert_eq!(
                check_fetch_metadata(&h, expected).unwrap_err().0,
                StatusCode::FORBIDDEN
            );
            h.insert("x-local-token", expected.parse().unwrap());
            assert!(check_fetch_metadata(&h, expected).is_ok());
        }
        for site in ["same-origin", "none"] {
            let mut h = HeaderMap::new();
            h.insert("sec-fetch-site", site.parse().unwrap());
            assert!(check_fetch_metadata(&h, expected).is_ok());
        }
        assert!(check_fetch_metadata(&HeaderMap::new(), expected).is_ok());
    }

    #[tokio::test]
    async fn roadmap_api_saves_valid_progress_and_rejects_malformed_payloads() {
        use axum::body::Body;
        use tower::ServiceExt;

        let storage = Arc::new(Storage::open_in_memory().unwrap());
        let token = storage.get_local_token().unwrap();
        let (events_tx, _) = broadcast::channel::<String>(8);
        let state = AppState {
            storage: storage.clone(),
            http: build_http_client(),
            events_tx,
            port: 8787,
            data_dir: std::env::temp_dir(),
            local_token: token,
            installed_ext_version: Arc::new(StdRwLock::new("test".to_string())),
            stations_cache: Arc::new(StdRwLock::new(None)),
            bootstrap_cache: Arc::new(StdRwLock::new(None)),
            crawl_jobs: Arc::new(tokio::sync::RwLock::new(HashMap::new())),
            tax_cache: Arc::new(tokio::sync::RwLock::new(HashMap::new())),
            isochrone_sync_running: Arc::new(AtomicBool::new(false)),
            update_in_progress: Arc::new(AtomicBool::new(false)),
        };
        let app = build_router(state);
        let put = |body: &str| {
            Request::builder()
                .method(Method::PUT)
                .uri("/api/roadmap")
                .header("host", "127.0.0.1:8787")
                .header("sec-fetch-site", "same-origin")
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .unwrap()
        };

        let ok = r#"{"target_date":"2027-07-15","route":"ancien","steps":{"rdv-banque":{"done":true,"done_at":"2026-12-12","note":"ok"}}}"#;
        let res = app.clone().oneshot(put(ok)).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let saved = storage.get_roadmap().unwrap();
        assert_eq!(saved.route.as_deref(), Some("ancien"));
        assert!(saved.steps["rdv-banque"].done);
        assert!(saved.updated_at.is_some());

        for bad in [
            r#"{"target_date":"15/07/2027"}"#,
            r#"{"route":"viager"}"#,
            r#"{"steps":{"Bad Id":{"done":true}}}"#,
        ] {
            let res = app.clone().oneshot(put(bad)).await.unwrap();
            assert_eq!(res.status(), StatusCode::BAD_REQUEST, "{}", bad);
        }
        // Rien n'a été écrasé par les requêtes refusées
        assert_eq!(storage.get_roadmap().unwrap(), saved);

        // Requête intersite (page web tierce) : refusée par le middleware avant même la validation
        let mut cross = put(ok);
        cross
            .headers_mut()
            .insert("sec-fetch-site", "cross-site".parse().unwrap());
        cross
            .headers_mut()
            .insert("origin", "https://evil.example".parse().unwrap());
        assert_eq!(
            app.clone().oneshot(cross).await.unwrap().status(),
            StatusCode::FORBIDDEN
        );
    }

    /// Coordonnées (téléphone, e-mail) : mises en forme, vérifiées à l'enregistrement et gardées dans les sauvegardes.
    #[tokio::test]
    async fn contact_details_are_tidied_checked_and_kept_in_backups() {
        use axum::body::Body;
        use tower::ServiceExt;

        let storage = Arc::new(Storage::open_in_memory().unwrap());
        let token = storage.get_local_token().unwrap();
        let (events_tx, _) = broadcast::channel::<String>(8);
        let state = AppState {
            storage: storage.clone(),
            http: build_http_client(),
            events_tx,
            port: 8787,
            data_dir: std::env::temp_dir(),
            local_token: token,
            installed_ext_version: Arc::new(StdRwLock::new("test".to_string())),
            stations_cache: Arc::new(StdRwLock::new(None)),
            bootstrap_cache: Arc::new(StdRwLock::new(None)),
            crawl_jobs: Arc::new(tokio::sync::RwLock::new(HashMap::new())),
            tax_cache: Arc::new(tokio::sync::RwLock::new(HashMap::new())),
            isochrone_sync_running: Arc::new(AtomicBool::new(false)),
            update_in_progress: Arc::new(AtomicBool::new(false)),
        };
        let app = build_router(state);
        let call = |method: Method, uri: &'static str, body: String| {
            let app = app.clone();
            async move {
                let req = Request::builder()
                    .method(method)
                    .uri(uri)
                    .header("host", "127.0.0.1:8787")
                    .header("sec-fetch-site", "same-origin")
                    .header("content-type", "application/json")
                    .body(Body::from(body))
                    .unwrap();
                let res = app.oneshot(req).await.unwrap();
                let status = res.status();
                let bytes = axum::body::to_bytes(res.into_body(), 1 << 23)
                    .await
                    .unwrap();
                (status, String::from_utf8_lossy(&bytes).into_owned())
            }
        };
        // Saisie libre : mise en forme par le serveur (numéro réservé à la fiction, domaine d'exemple)
        let mut profile = serde_json::to_value(storage.get_profile().unwrap()).unwrap();
        profile["contact_email"] = serde_json::json!("  prenom.nom@example.com ");
        profile["contact_phone"] = serde_json::json!("+33 (0)6.39.98.06.25");
        let (st, msg) = call(Method::PUT, "/api/profile", profile.to_string()).await;
        assert_eq!(st, StatusCode::OK, "{msg}");
        let saved = storage.get_profile().unwrap();
        assert_eq!(saved.contact_email, "prenom.nom@example.com");
        assert_eq!(saved.contact_phone, "+33 6 39 98 06 25");
        // Adresse illisible : refusée, rien n'est écrasé
        profile["contact_email"] = serde_json::json!("prenom.nom@example");
        let (st, msg) = call(Method::PUT, "/api/profile", profile.to_string()).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
        assert!(msg.contains("adresse e-mail"), "{msg}");
        assert_eq!(
            storage.get_profile().unwrap().contact_email,
            "prenom.nom@example.com"
        );
        // Sauvegarde : exportée, puis restaurée (avec mise en forme)
        let mut bundle = storage.export_backup().unwrap();
        assert_eq!(bundle.profile.contact_phone, "+33 6 39 98 06 25");
        bundle.profile.contact_phone = "0199001034".into();
        let (st, msg) = call(
            Method::POST,
            "/api/backup/import",
            serde_json::to_string(&bundle).unwrap(),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{msg}");
        assert_eq!(
            storage.get_profile().unwrap().contact_phone,
            "01 99 00 10 34"
        );
    }

    /// Réponses recueillies dans la feuille de route : elles remplacent les hypothèses du profil et du
    /// simulateur, verrouillent les champs concernés et restent la seule voie pour les modifier.
    #[tokio::test]
    async fn collected_facts_fill_the_profile_and_simulator_which_cannot_override_them() {
        use axum::body::Body;
        use tower::ServiceExt;

        let storage = Arc::new(Storage::open_in_memory().unwrap());
        let token = storage.get_local_token().unwrap();
        let (events_tx, _) = broadcast::channel::<String>(8);
        let state = AppState {
            storage: storage.clone(),
            http: build_http_client(),
            events_tx,
            port: 8787,
            data_dir: std::env::temp_dir(),
            local_token: token,
            installed_ext_version: Arc::new(StdRwLock::new("test".to_string())),
            stations_cache: Arc::new(StdRwLock::new(None)),
            bootstrap_cache: Arc::new(StdRwLock::new(None)),
            crawl_jobs: Arc::new(tokio::sync::RwLock::new(HashMap::new())),
            tax_cache: Arc::new(tokio::sync::RwLock::new(HashMap::new())),
            isochrone_sync_running: Arc::new(AtomicBool::new(false)),
            update_in_progress: Arc::new(AtomicBool::new(false)),
        };
        let app = build_router(state);
        let req = |method: Method, uri: &str, body: String| {
            Request::builder()
                .method(method)
                .uri(uri)
                .header("host", "127.0.0.1:8787")
                .header("sec-fetch-site", "same-origin")
                .header("content-type", "application/json")
                .body(Body::from(body))
                .unwrap()
        };
        let call = |method: Method, uri: &'static str, body: String| {
            let app = app.clone();
            async move {
                let res = app.oneshot(req(method, uri, body)).await.unwrap();
                let status = res.status();
                let bytes = axum::body::to_bytes(res.into_body(), 1 << 23)
                    .await
                    .unwrap();
                let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap_or_else(|_| {
                    serde_json::Value::String(String::from_utf8_lossy(&bytes).into_owned())
                });
                (status, json)
            }
        };

        // Hypothèses de départ, sans réponse recueillie : rien n'est verrouillé
        let (st, boot) = call(Method::GET, "/api/bootstrap", String::new()).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(boot["profile_locks"], serde_json::json!([]));
        // Plafonds de ressources du foyer, pour l'onglet Crédit et la feuille de route
        assert_eq!(boot["resource_caps"]["ptz_cap"].as_f64(), Some(49000.0));
        assert_eq!(boot["resource_caps"]["brs_cap"].as_f64(), Some(38844.0));
        assert_eq!(
            boot["resource_caps"]["action_logement_cap"].as_f64(),
            Some(44344.0)
        );
        let base_rate = boot["profile"]["lbp_nominal_rate_pct"].clone();
        let base_borrowed = boot["envelopes"][0]["total_borrowed"].as_f64().unwrap();

        // Accord de principe noté dans la feuille de route
        let roadmap = serde_json::json!({
            "steps": {},
            "facts": {
                "bank-accord-date": "2027-01-12",
                "bank-accord-rate": "4.4",
                "bank-accord-dossier-fees": "350",
                "bank-accord-guarantee": "hypotheque_ppd",
                "bank-accord-amount": "180000"
            }
        });
        let (st, _) = call(Method::PUT, "/api/roadmap", roadmap.to_string()).await;
        assert_eq!(st, StatusCode::OK);
        let stored = storage.get_profile().unwrap();
        assert_eq!(stored.lbp_nominal_rate_pct, Decimal::new(44, 1));
        assert_eq!(stored.lbp_dossier_fees, Decimal::from(350));
        assert!(stored.lbp_dossier_fees_negotiated);
        assert_eq!(
            stored.guarantee_type,
            maxence_immo_domain::GuaranteeType::HypothequePpd
        );

        let (_, boot) = call(Method::GET, "/api/bootstrap", String::new()).await;
        assert_eq!(boot["profile"]["lbp_nominal_rate_pct"].as_f64(), Some(4.4));
        assert_ne!(boot["profile"]["lbp_nominal_rate_pct"], base_rate);
        // Le calcul suit : à mensualité maximale égale, un taux plus élevé réduit le montant empruntable
        assert!(boot["envelopes"][0]["total_borrowed"].as_f64().unwrap() < base_borrowed);
        let locks: Vec<(String, String)> = boot["profile_locks"]
            .as_array()
            .unwrap()
            .iter()
            .map(|l| {
                (
                    l["field"].as_str().unwrap().to_string(),
                    l["fact"].as_str().unwrap().to_string(),
                )
            })
            .collect();
        assert!(locks.contains(&("lbp_nominal_rate_pct".into(), "bank-accord-rate".into())));
        assert!(locks.contains(&(
            "lbp_dossier_fees_negotiated".into(),
            "bank-accord-dossier-fees".into()
        )));
        assert!(locks.contains(&("guarantee_type".into(), "bank-accord-guarantee".into())));
        assert_eq!(locks.len(), 4, "{locks:?}");

        // L'onglet Crédit ne peut pas écraser une réponse recueillie, mais modifie le reste
        let mut profile = boot["profile"].clone();
        profile["lbp_nominal_rate_pct"] = "2.1".into();
        profile["guarantee_type"] = "credit_logement_auto".into();
        profile["monthly_net_before_tax"] = "3500".into();
        let (st, after) = call(Method::PUT, "/api/profile", profile.to_string()).await;
        assert_eq!(st, StatusCode::OK, "{after}");
        assert_eq!(after["profile"]["lbp_nominal_rate_pct"].as_f64(), Some(4.4));
        assert_eq!(after["profile"]["guarantee_type"], "hypotheque_ppd");
        assert_eq!(
            after["profile"]["monthly_net_before_tax"].as_f64(),
            Some(3500.0)
        );
        assert_eq!(
            storage.get_profile().unwrap().lbp_nominal_rate_pct,
            Decimal::new(44, 1)
        );

        // Offre de prêt de la banque de référence : son taux remplace celui de l'accord
        let mut roadmap = roadmap.clone();
        roadmap["facts"]["loan-offer-bank"] = "reference".into();
        roadmap["facts"]["loan-offer-rate"] = "3.95".into();
        let (st, _) = call(Method::PUT, "/api/roadmap", roadmap.to_string()).await;
        assert_eq!(st, StatusCode::OK);
        let (_, boot) = call(Method::GET, "/api/bootstrap", String::new()).await;
        assert_eq!(boot["profile"]["lbp_nominal_rate_pct"].as_f64(), Some(3.95));
        assert!(boot["profile_locks"]
            .as_array()
            .unwrap()
            .iter()
            .any(|l| l["fact"] == "loan-offer-rate"));

        // Frais de garantie écrits : ceux de l'offre de la banque de référence remplacent l'accord et l'estimation
        // des barèmes dans tous les budgets ; l'onglet Crédit ne peut plus les modifier
        roadmap["facts"]["bank-accord-guarantee-fees"] = "2600".into();
        roadmap["facts"]["loan-offer-guarantee-fees"] = "2702.40".into();
        let (st, _) = call(Method::PUT, "/api/roadmap", roadmap.to_string()).await;
        assert_eq!(st, StatusCode::OK);
        let (_, boot) = call(Method::GET, "/api/bootstrap", String::new()).await;
        assert_eq!(boot["profile"]["guarantee_fees_eur"].as_f64(), Some(2702.4));
        assert_eq!(boot["profile"]["guarantee_fees_negotiated"], true);
        let mut checked = 0;
        for env in boot["envelopes"].as_array().unwrap() {
            if env["total_borrowed"].as_f64().unwrap() > 0.0 {
                assert_eq!(env["guarantee_upfront"].as_f64(), Some(2702.4), "{env}");
                checked += 1;
            }
        }
        assert!(checked > 0);
        let mut profile = boot["profile"].clone();
        profile["guarantee_fees_eur"] = "100".into();
        profile["guarantee_fees_negotiated"] = false.into();
        let (st, after) = call(Method::PUT, "/api/profile", profile.to_string()).await;
        assert_eq!(st, StatusCode::OK, "{after}");
        assert_eq!(
            after["profile"]["guarantee_fees_eur"].as_f64(),
            Some(2702.4)
        );
        assert_eq!(after["profile"]["guarantee_fees_negotiated"], true);
        assert!(boot["profile_locks"]
            .as_array()
            .unwrap()
            .iter()
            .any(
                |l| l["field"] == "guarantee_fees_eur" && l["fact"] == "loan-offer-guarantee-fees"
            ));

        // Information effacée : le champ redevient modifiable et garde la dernière valeur connue
        let (st, _) = call(
            Method::PUT,
            "/api/roadmap",
            serde_json::json!({ "steps": {}, "facts": {} }).to_string(),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let (_, boot) = call(Method::GET, "/api/bootstrap", String::new()).await;
        assert_eq!(boot["profile_locks"], serde_json::json!([]));
        assert_eq!(boot["profile"]["lbp_nominal_rate_pct"].as_f64(), Some(3.95));
        let mut profile = boot["profile"].clone();
        profile["lbp_nominal_rate_pct"] = "3.5".into();
        let (st, after) = call(Method::PUT, "/api/profile", profile.to_string()).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(after["profile"]["lbp_nominal_rate_pct"].as_f64(), Some(3.5));

        // Information inconnue ou mal formée : refusée, rien n'est écrit
        let before = storage.get_roadmap().unwrap();
        for facts in [
            serde_json::json!({ "inconnue": "1" }),
            serde_json::json!({ "bank-accord-rate": "3,1" }),
            serde_json::json!({ "bank-accord-dossier-fees": "25000" }),
        ] {
            let body = serde_json::json!({ "steps": {}, "facts": facts }).to_string();
            let (st, _) = call(Method::PUT, "/api/roadmap", body.clone()).await;
            assert_eq!(st, StatusCode::BAD_REQUEST, "{body}");
        }
        assert_eq!(storage.get_roadmap().unwrap(), before);

        // Lot recueilli : prix, TVA et dates fixés dans le simulateur d'achat sur plan
        let lot = serde_json::json!({
            "steps": {},
            "facts": {
                "lot-price": "238000",
                "lot-vat": "reduced",
                "reservation-date": "2027-02-10",
                "lot-acte-month": "2027-06",
                "lot-delivery-month": "2028-12"
            }
        });
        let (st, _) = call(Method::PUT, "/api/roadmap", lot.to_string()).await;
        assert_eq!(st, StatusCode::OK);
        let (st, vefa) = call(Method::GET, "/api/vefa", String::new()).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(vefa["settings"]["price"].as_f64(), Some(238000.0));
        assert_eq!(vefa["settings"]["reduced_vat"], true);
        assert_eq!(vefa["settings"]["reservation_month"], "2027-02");
        assert_eq!(vefa["settings"]["acte_month"], "2027-06");
        assert_eq!(vefa["settings"]["delivery_month"], "2028-12");
        assert_eq!(vefa["locks"].as_array().unwrap().len(), 5);
        assert_eq!(vefa["simulation"]["price"].as_f64(), Some(238000.0));

        // Le simulateur ne peut pas les modifier, mais garde ses autres réglages
        let mut settings = vefa["settings"].clone();
        settings["price"] = "300000".into();
        settings["delivery_month"] = "2029-06".into();
        settings["delay_months"] = 3.into();
        let (st, after) = call(Method::PUT, "/api/vefa", settings.to_string()).await;
        assert_eq!(st, StatusCode::OK, "{after}");
        assert_eq!(after["settings"]["price"].as_f64(), Some(238000.0));
        assert_eq!(after["settings"]["delivery_month"], "2028-12");
        assert_eq!(after["settings"]["delay_months"], 3);

        // Dates incohérentes avec le simulateur : refusées avec un message qui dit où corriger
        let mut bad = lot.clone();
        bad["facts"]["lot-delivery-month"] = "2027-03".into();
        let (st, msg) = call(Method::PUT, "/api/roadmap", bad.to_string()).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
        assert!(
            msg.as_str()
                .unwrap()
                .starts_with("Simulateur Achat sur plan (onglet Crédit) :"),
            "{msg}"
        );
        assert_eq!(
            storage.get_roadmap().unwrap().fact("lot-delivery-month"),
            Some("2028-12")
        );

        // Audit du recueil : une date reçue n'est jamais refusée à cause d'une hypothèse. Informations du lot
        // effacées (le simulateur garde 2027-02 / 2027-06 / 2028-12, désormais simples hypothèses), puis contrat
        // de réservation réellement signé en août 2027, après l'acte supposé : accepté, l'acte supposé est recalculé.
        let mut cleared = lot.clone();
        cleared["facts"] = serde_json::json!({});
        let (st, msg) = call(Method::PUT, "/api/roadmap", cleared.to_string()).await;
        assert_eq!(st, StatusCode::OK, "{msg}");
        let mut late = lot.clone();
        late["facts"] = serde_json::json!({ "reservation-date": "2027-08-03" });
        let (st, msg) = call(Method::PUT, "/api/roadmap", late.to_string()).await;
        assert_eq!(st, StatusCode::OK, "{msg}");
        let (_, vefa) = call(Method::GET, "/api/vefa", String::new()).await;
        assert_eq!(vefa["settings"]["reservation_month"], "2027-08");
        assert_eq!(vefa["settings"]["acte_month"], "2027-11");
        assert_eq!(vefa["settings"]["delivery_month"], "2028-12");
        // Dans le simulateur, une hypothèse saisie qui contredit la date reçue est refusée (pas effacée en silence)
        let mut typed = vefa["settings"].clone();
        typed["acte_month"] = serde_json::json!("2027-06");
        let (st, msg) = call(Method::PUT, "/api/vefa", typed.to_string()).await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "{msg}");
        let (_, vefa) = call(Method::GET, "/api/vefa", String::new()).await;
        assert_eq!(vefa["settings"]["acte_month"], "2027-11");

        // Restauration d'une sauvegarde : le profil enregistré reprend les valeurs reçues, comme après une saisie
        // dans la feuille de route (la dernière valeur reste si l'information est effacée ensuite).
        let mut bundle = storage.export_backup().unwrap();
        bundle.profile.lbp_nominal_rate_pct = Decimal::new(30, 1);
        bundle.roadmap.facts.clear();
        bundle
            .roadmap
            .facts
            .insert("bank-accord-rate".into(), "3.21".into());
        let (st, msg) = call(
            Method::POST,
            "/api/backup/import",
            serde_json::to_string(&bundle).unwrap(),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{msg}");
        assert_eq!(
            storage.get_profile().unwrap().lbp_nominal_rate_pct,
            Decimal::new(321, 2)
        );
    }

    #[tokio::test]
    async fn vefa_api_prefills_dates_validates_and_simulates() {
        use axum::body::Body;
        use tower::ServiceExt;

        let storage = Arc::new(Storage::open_in_memory().unwrap());
        let token = storage.get_local_token().unwrap();
        let (events_tx, _) = broadcast::channel::<String>(8);
        let state = AppState {
            storage: storage.clone(),
            http: build_http_client(),
            events_tx,
            port: 8787,
            data_dir: std::env::temp_dir(),
            local_token: token,
            installed_ext_version: Arc::new(StdRwLock::new("test".to_string())),
            stations_cache: Arc::new(StdRwLock::new(None)),
            bootstrap_cache: Arc::new(StdRwLock::new(None)),
            crawl_jobs: Arc::new(tokio::sync::RwLock::new(HashMap::new())),
            tax_cache: Arc::new(tokio::sync::RwLock::new(HashMap::new())),
            isochrone_sync_running: Arc::new(AtomicBool::new(false)),
            update_in_progress: Arc::new(AtomicBool::new(false)),
        };
        let app = build_router(state);
        let req = |method: Method, body: Option<&str>| {
            Request::builder()
                .method(method)
                .uri("/api/vefa")
                .header("host", "127.0.0.1:8787")
                .header("sec-fetch-site", "same-origin")
                .header("content-type", "application/json")
                .body(
                    body.map(|b| Body::from(b.to_string()))
                        .unwrap_or_else(Body::empty),
                )
                .unwrap()
        };
        let read = |res: axum::response::Response| async move {
            let bytes = axum::body::to_bytes(res.into_body(), 1 << 22)
                .await
                .unwrap();
            serde_json::from_slice::<serde_json::Value>(&bytes).unwrap()
        };

        // Rien d'enregistré : calendrier par défaut (réservation M+1, acte +3, livraison +18), prix de l'enveloppe neuf
        let res = app.clone().oneshot(req(Method::GET, None)).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let v = read(res).await;
        let resa = vefa_month_index(v["settings"]["reservation_month"].as_str().unwrap()).unwrap();
        let acte = vefa_month_index(v["settings"]["acte_month"].as_str().unwrap()).unwrap();
        let livraison =
            vefa_month_index(v["settings"]["delivery_month"].as_str().unwrap()).unwrap();
        assert_eq!((acte - resa, livraison - acte), (3, 18));
        assert_eq!(v["simulation"]["available"], true);
        assert_eq!(v["simulation"]["price"], v["default_price"]);
        assert!(!v["simulation"]["rows"].as_array().unwrap().is_empty());
        assert!(
            storage.get_vefa_settings().unwrap().updated_at.is_none(),
            "rien n'est enregistré sans action"
        );

        // Réglages valides : enregistrés et simulés
        let ok = r#"{"price":"240000","reservation_month":"2027-01","acte_month":"2027-04","delivery_month":"2028-10","deposit_pct":"5","deferral":"total","disbursement_order":"apport_then_aided_loans"}"#;
        let res = app
            .clone()
            .oneshot(req(Method::PUT, Some(ok)))
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let v = read(res).await;
        assert_eq!(v["simulation"]["price"].as_f64(), Some(240000.0));
        assert_eq!(v["simulation"]["total_interest_paid"].as_f64(), Some(0.0));
        assert_eq!(v["simulation"]["delivery_month_effective"], "2028-10");
        let saved = storage.get_vefa_settings().unwrap();
        assert_eq!(saved.deferral, maxence_immo_domain::VefaDeferral::Total);
        assert!(saved.updated_at.is_some());

        // Réglages invalides : refusés, rien n'est écrasé
        for bad in [
            r#"{"reservation_month":"2027-05","acte_month":"2027-04","delivery_month":"2028-10"}"#,
            r#"{"acte_month":"2027-04","delivery_month":"2027-04"}"#,
            r#"{"acte_month":"2027-13"}"#,
            r#"{"deposit_pct":"6"}"#,
            r#"{"price":"5000"}"#,
            r#"{"delay_months":30}"#,
            r#"{"custom_schedule":true,"calls":[]}"#,
            r#"{"acte_month":"2027-04","delivery_month":"2028-10","custom_schedule":true,"calls":[{"label":"A","month":"2027-06","cumulative_pct":"96"},{"label":"L","month":"2028-10","cumulative_pct":"100"}]}"#,
            r#"{"acte_month":"2027-04","delivery_month":"2028-10","custom_schedule":true,"calls":[{"label":"A","month":"2027-06","cumulative_pct":"35"}]}"#,
        ] {
            let res = app
                .clone()
                .oneshot(req(Method::PUT, Some(bad)))
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::BAD_REQUEST, "{}", bad);
        }
        assert_eq!(
            storage.get_vefa_settings().unwrap().price,
            Decimal::from(240_000)
        );
    }

    #[tokio::test]
    async fn bank_comparison_api_prefills_validates_and_compares() {
        use axum::body::Body;
        use tower::ServiceExt;

        let storage = Arc::new(Storage::open_in_memory().unwrap());
        let token = storage.get_local_token().unwrap();
        let (events_tx, _) = broadcast::channel::<String>(8);
        let state = AppState {
            storage: storage.clone(),
            http: build_http_client(),
            events_tx,
            port: 8787,
            data_dir: std::env::temp_dir(),
            local_token: token,
            installed_ext_version: Arc::new(StdRwLock::new("test".to_string())),
            stations_cache: Arc::new(StdRwLock::new(None)),
            bootstrap_cache: Arc::new(StdRwLock::new(None)),
            crawl_jobs: Arc::new(tokio::sync::RwLock::new(HashMap::new())),
            tax_cache: Arc::new(tokio::sync::RwLock::new(HashMap::new())),
            isochrone_sync_running: Arc::new(AtomicBool::new(false)),
            update_in_progress: Arc::new(AtomicBool::new(false)),
        };
        let app = build_router(state);
        let req = |method: Method, body: Option<&str>| {
            Request::builder()
                .method(method)
                .uri("/api/bank-comparison")
                .header("host", "127.0.0.1:8787")
                .header("sec-fetch-site", "same-origin")
                .header("content-type", "application/json")
                .body(
                    body.map(|b| Body::from(b.to_string()))
                        .unwrap_or_else(Body::empty),
                )
                .unwrap()
        };
        let read = |res: axum::response::Response| async move {
            let bytes = axum::body::to_bytes(res.into_body(), 1 << 22)
                .await
                .unwrap();
            serde_json::from_slice::<serde_json::Value>(&bytes).unwrap()
        };

        // Carnet vide : La Banque Postale préremplie depuis le profil, comparaison « à compléter »
        let res = app.clone().oneshot(req(Method::GET, None)).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let v = read(res).await;
        assert_eq!(v["book"]["offers"][0]["bank_name"], "La Banque Postale");
        assert_eq!(v["book"]["offers"][0]["is_reference"], true);
        assert_eq!(v["comparison"]["recommendation"]["decision"], "incomplete");
        assert!(
            storage.get_bank_offers().unwrap().offers.is_empty(),
            "rien n'est enregistré sans action"
        );

        // Deux offres valides : enregistrées et comparées
        let book = r#"{"horizon_years":10,"offers":[
            {"id":"lbp","bank_name":"La Banque Postale","is_reference":true,"nominal_rate_pct":3.6,"duration_years":25,"insurance_rate_pct":0.3,"dossier_fees_eur":1000},
            {"id":"rival","bank_name":"Banque B","nominal_rate_pct":3.1,"duration_years":25,"insurance_rate_pct":0.3,"dossier_fees_eur":1000}]}"#;
        let res = app
            .clone()
            .oneshot(req(Method::PUT, Some(book)))
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let v = read(res).await;
        assert_eq!(v["comparison"]["best_id"], "rival");
        assert_eq!(v["comparison"]["recommendation"]["decision"], "switch");
        assert_eq!(storage.get_bank_offers().unwrap().offers.len(), 2);

        // Entrées invalides : refusées, rien n'est écrasé
        for bad in [
            r#"{"offers":[{"id":"a","bank_name":"A","nominal_rate_pct":25}]}"#,
            r#"{"offers":[{"id":"a","bank_name":"A","domiciliation_years":15}]}"#,
            r#"{"offers":[{"id":"A B","bank_name":"A"}]}"#,
            r#"{"offers":[{"id":"a","bank_name":""}]}"#,
            r#"{"offers":[{"id":"a","bank_name":"A","is_reference":true},{"id":"b","bank_name":"B","is_reference":true}]}"#,
            r#"{"offers":[{"id":"a","bank_name":"A","guarantee_upfront_eur":100,"guarantee_refund_eur":500}]}"#,
            r#"{"offers":[{"id":"a","bank_name":"A","extra_loan_amount_eur":20000,"extra_loan_months":0}]}"#,
            r#"{"horizon_years":0,"offers":[]}"#,
        ] {
            let res = app
                .clone()
                .oneshot(req(Method::PUT, Some(bad)))
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::BAD_REQUEST, "{}", bad);
        }
        assert_eq!(storage.get_bank_offers().unwrap().offers.len(), 2);
    }

    #[test]
    fn roadmap_official_links_are_openable_but_other_sites_are_not() {
        for url in [
            "https://www.service-public.gouv.fr/particuliers/vosdroits/F10871",
            "https://www.anil.org/aj-eco-pret-a-taux-zero/",
            "https://www.actionlogement.fr/le-pret-accession",
            "https://www.georisques.gouv.fr/",
            "https://app.dvf.etalab.gouv.fr/",
            "https://www.labanquepostale.fr/content/dam/lbp/documents/tarifs/2027/tarifs-particuliers-2027.pdf",
            "https://www.caisse-epargne.fr/ile-de-france/aidons-les-jeunes-a-devenir-proprietaire/",
            "https://www.creditlogement.fr/particuliers/restitution/",
            "https://particuliers.sg.fr/static/Particuliers/Medias/Home/Tous-nos-tarifs/evolution-tarifs-particuliers-04-2026.pdf",
        ] {
            assert!(validate_portal_url_with_port(url, 8787).is_ok(), "{}", url);
        }
        // Sosie de domaine et sous-domaine non listé : refusés
        for url in [
            "https://www.credit-logement.fr/",
            "https://labanquepostale.fr.evil.example/",
            "https://evil.labanquepostale.fr/",
        ] {
            assert!(validate_portal_url_with_port(url, 8787).is_err(), "{}", url);
        }
        assert!(validate_portal_url_with_port(
            "https://service-public.gouv.fr.evil.example/",
            8787
        )
        .is_err());
        assert!(validate_portal_url_with_port("http://www.service-public.gouv.fr/", 8787).is_err());
    }

    /// Scénarios de l'audit du 30/11/2026, rejoués à travers le vrai routeur (middleware + CORS).
    #[tokio::test]
    async fn router_blocks_dns_rebinding_foreign_local_apps_and_cross_site_reads() {
        use axum::body::Body;
        use tower::ServiceExt;

        let storage = Arc::new(Storage::open_in_memory().unwrap());
        let token = storage.get_local_token().unwrap();
        let (events_tx, _) = broadcast::channel::<String>(8);
        let state = AppState {
            storage,
            http: build_http_client(),
            events_tx,
            port: 8787,
            data_dir: std::env::temp_dir(),
            local_token: token.clone(),
            installed_ext_version: Arc::new(StdRwLock::new("test".to_string())),
            stations_cache: Arc::new(StdRwLock::new(None)),
            bootstrap_cache: Arc::new(StdRwLock::new(None)),
            crawl_jobs: Arc::new(tokio::sync::RwLock::new(HashMap::new())),
            tax_cache: Arc::new(tokio::sync::RwLock::new(HashMap::new())),
            isochrone_sync_running: Arc::new(AtomicBool::new(false)),
            update_in_progress: Arc::new(AtomicBool::new(false)),
        };
        let app = build_router(state);

        async fn status(app: &Router, uri: &str, headers: &[(&str, &str)]) -> StatusCode {
            let mut builder = Request::builder().method(Method::GET).uri(uri);
            for (k, v) in headers {
                builder = builder.header(*k, *v);
            }
            app.clone()
                .oneshot(builder.body(Body::empty()).unwrap())
                .await
                .unwrap()
                .status()
        }
        const LOCAL: (&str, &str) = ("host", "127.0.0.1:8787");

        // 1. DNS rebinding : nom d'hôte de l'attaquant -> 403, partout (API, santé, UI)
        for uri in ["/api/bootstrap", "/api/baremes", "/api/health", "/"] {
            assert_eq!(
                status(&app, uri, &[("host", "evil.example:8787")]).await,
                StatusCode::FORBIDDEN,
                "{} accessible via un Host étranger",
                uri
            );
        }
        // 2. UI locale (même origine) -> OK
        assert_eq!(
            status(
                &app,
                "/api/baremes",
                &[LOCAL, ("sec-fetch-site", "same-origin")]
            )
            .await,
            StatusCode::OK
        );
        assert_eq!(
            status(&app, "/", &[LOCAL, ("sec-fetch-site", "same-origin")]).await,
            StatusCode::OK
        );
        // 3. Autre appli locale (localhost:3000) -> 403
        assert_eq!(
            status(
                &app,
                "/api/baremes",
                &[
                    LOCAL,
                    ("origin", "http://localhost:3000"),
                    ("sec-fetch-site", "cross-site")
                ]
            )
            .await,
            StatusCode::FORBIDDEN
        );
        // 4. Lecture intersite sans Origin (<img>, <iframe>, fetch no-cors) -> 403
        assert_eq!(
            status(
                &app,
                "/api/bootstrap",
                &[LOCAL, ("sec-fetch-site", "cross-site")]
            )
            .await,
            StatusCode::FORBIDDEN
        );
        // 5. Extension Chrome appairée (jeton) -> OK ; sans jeton -> 401
        assert_eq!(
            status(
                &app,
                "/api/baremes",
                &[
                    LOCAL,
                    ("origin", "chrome-extension://abcdef"),
                    ("sec-fetch-site", "cross-site"),
                    ("x-maxence-client", "chrome-extension"),
                    ("x-local-token", token.as_str())
                ]
            )
            .await,
            StatusCode::OK
        );
        assert_eq!(
            status(
                &app,
                "/api/baremes",
                &[
                    LOCAL,
                    ("origin", "chrome-extension://abcdef"),
                    ("x-maxence-client", "chrome-extension")
                ]
            )
            .await,
            StatusCode::UNAUTHORIZED
        );
        // 6. /api/health reste joignable par l'extension non appairée (Host local exigé)
        assert_eq!(
            status(
                &app,
                "/api/health",
                &[
                    LOCAL,
                    ("origin", "chrome-extension://abcdef"),
                    ("sec-fetch-site", "cross-site")
                ]
            )
            .await,
            StatusCode::OK
        );
        // 7. Navigation directe (barre d'adresse, dossier ouvert dans le navigateur par l'appli) -> OK
        assert_eq!(
            status(
                &app,
                "/api/baremes",
                &[("host", "localhost:8787"), ("sec-fetch-site", "none")]
            )
            .await,
            StatusCode::OK
        );
    }

    #[test]
    fn extracts_construction_year_and_heating_rigorously() {
        assert_eq!(
            extract_construction_year_from_text("Année de construction\n1968\nÉtage : 3"),
            Some(1968)
        );
        assert_eq!(
            extract_construction_year_from_text(
                "Bel immeuble de 1930 bien entretenu, ravalé en 2022."
            ),
            Some(1930)
        );
        // Faux positifs : ne doit PAS capter taxe foncière 2025 ni DPE 2024
        assert_eq!(
            extract_construction_year_from_text("Taxe foncière 2025 : 890 €. DPE réalisé en 2024."),
            None
        );

        assert_eq!(
            extract_heating_from_text(
                "Chauffage\nCollectif gaz\nEau chaude individuelle électrique"
            ),
            Some("Collectif · Gaz".to_string())
        );
        assert_eq!(
            extract_heating_from_text(
                "Appartement équipé de radiateurs électriques individuels à inertie."
            ),
            Some("Individuel · Électricité".to_string())
        );
        assert_eq!(
            extract_heating_from_text("Chauffage collectif urbain (réseau de chaleur CPCU)."),
            Some("Collectif · Chauffage urbain".to_string())
        );
        // Ne doit PAS confondre "volets électriques" ou "plaques électriques" avec un chauffage électrique !
        assert_eq!(
            extract_heating_from_text(
                "Cuisine équipée avec plaques électriques et volets roulants électriques."
            ),
            None
        );
    }

    #[test]
    fn defaults_to_ancien_without_explicit_neuf_and_extracts_brs_fee() {
        use maxence_immo_domain::PropertyType;

        // Sans mention explicite « neuf » / VEFA -> DOIT rester Ancien (même si current=NeufVefa ou année récente ou PTZ)
        let ancien_no_neuf = infer_property_type_from_text(
            PropertyType::NeufVefa,
            "Appartement 3 pièces 52 m² Montreuil",
            "Résidence récente RE 2020, frais de notaire réduits, éligible PTZ, livraison rapide.",
            Some("https://www.leboncoin.fr/ad/ventes_immobilieres/2890001234"),
            "Leboncoin",
            Some(2026),
        );
        assert_eq!(ancien_no_neuf, PropertyType::Ancien);

        // Mention explicite « Type de vente : Neuf » -> NeufVefa
        let explicit_neuf = infer_property_type_from_text(
            PropertyType::Ancien,
            "Appartement T2 40 m²",
            "Type de vente : Neuf. Balcon plein sud.",
            Some("https://www.leboncoin.fr/ad/ventes_immobilieres/2890005678"),
            "Leboncoin",
            None,
        );
        assert_eq!(explicit_neuf, PropertyType::NeufVefa);

        // Redevance BRS mensuelle directe
        assert_eq!(
            extract_monthly_brs_fee_from_text(
                "Bail Réel Solidaire — Redevance foncière mensuelle : 82,50 €/mois.",
                45.0
            ),
            Some(Decimal::new(8250, 2))
        );
        // Redevance BRS au m²/mois (1,90 €/m²/mois × 42 m² = 79,80 €/mois)
        assert_eq!(
            extract_monthly_brs_fee_from_text(
                "Redevance OFS : 1,90 €/m²/mois payable au trimestre.",
                42.0
            ),
            Some(Decimal::new(7980, 2))
        );
        // Redevance BRS annuelle (1 080 €/an = 90 €/mois)
        assert_eq!(
            extract_monthly_brs_fee_from_text("Redevance foncière annuelle : 1 080 € / an.", 50.0),
            Some(Decimal::new(9000, 2))
        );
    }

    #[test]
    fn extracts_property_condition_from_seloger_and_rejects_false_positives() {
        let seloger_perf_block = "Performance énergétique\nDPE\nD\nGES\nC\nAnnée de construction\n1970\nType de chauffage\nChauffage central\nÉtat\nRénovation nécessaire";
        assert_eq!(
            extract_property_condition_from_text(seloger_perf_block),
            Some("Rénovation nécessaire".to_string())
        );

        assert_eq!(
            extract_property_condition_from_text("État général : Travaux à prévoir"),
            Some("Travaux à prévoir".to_string())
        );
        assert_eq!(
            extract_property_condition_from_text("État du bien : À rafraîchir"),
            Some("À rafraîchir".to_string())
        );
        assert_eq!(
            extract_property_condition_from_text("État : Très bon état"),
            Some("Très bon état".to_string())
        );

        // Faux positifs légaux à ignorer impérativement
        assert_eq!(
            extract_property_condition_from_text(
                "État des risques et pollutions disponible sur Géorisques."
            ),
            None
        );
        assert_eq!(
            extract_property_condition_from_text("Vente en État futur d'achèvement (VEFA)."),
            None
        );
        assert_eq!(
            extract_property_condition_from_text(
                "Appartement lumineux sans travaux à prévoir, proche RER A."
            ),
            None
        );
    }

    /// Une vraie sauvegarde dépasse vite la limite par défaut d'axum (2 Mo) : environ 6 à 12 Ko par annonce
    /// capturée, et les isochrones IGN des 63 gares (polygones détaillés). La restauration ne doit pas
    /// échouer sur « length limit exceeded » au moment où l'on en a besoin (nouvel ordinateur, réinstallation).
    #[tokio::test]
    async fn une_sauvegarde_volumineuse_se_restaure() {
        use axum::body::Body;
        use tower::ServiceExt;

        let storage = Arc::new(Storage::open_in_memory().unwrap());
        let token = storage.get_local_token().unwrap();
        let (events_tx, _) = broadcast::channel::<String>(8);
        let state = AppState {
            storage: storage.clone(),
            http: build_http_client(),
            events_tx,
            port: 8787,
            data_dir: std::env::temp_dir(),
            local_token: token,
            installed_ext_version: Arc::new(StdRwLock::new("test".to_string())),
            stations_cache: Arc::new(StdRwLock::new(None)),
            bootstrap_cache: Arc::new(StdRwLock::new(None)),
            crawl_jobs: Arc::new(tokio::sync::RwLock::new(HashMap::new())),
            tax_cache: Arc::new(tokio::sync::RwLock::new(HashMap::new())),
            isochrone_sync_running: Arc::new(AtomicBool::new(false)),
            update_in_progress: Arc::new(AtomicBool::new(false)),
        };
        let app = build_router(state);

        let mut bundle = storage.export_backup().unwrap();
        // 63 isochrones de 2 500 sommets chacune : environ 6 Mo de JSON compact
        let ring: Vec<serde_json::Value> = (0..2_500)
            .map(|i| {
                let a = i as f64 / 2_500.0 * std::f64::consts::TAU;
                serde_json::json!([2.4512345 + 0.01 * a.cos(), 48.7912345 + 0.01 * a.sin()])
            })
            .collect();
        bundle.cached_isochrones = (0..63)
            .map(|i| maxence_immo_domain::CachedStationIsochrone {
                station_id: format!("gare-{i}"),
                isochrone_10m_geojson: serde_json::json!({
                    "type": "Polygon",
                    "coordinates": [ring.clone()]
                }),
                source: "ign_bdtopo".to_string(),
                updated_at: Utc::now(),
            })
            .collect();
        let body = serde_json::to_string(&bundle).unwrap();
        assert!(body.len() > 4 * 1024 * 1024, "{} octets", body.len());

        let res = app
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/backup/import")
                    .header("host", "127.0.0.1:8787")
                    .header("sec-fetch-site", "same-origin")
                    .header("content-type", "application/json")
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap();
        let status = res.status();
        let text = axum::body::to_bytes(res.into_body(), 1 << 22)
            .await
            .map(|b| {
                String::from_utf8_lossy(&b)
                    .chars()
                    .take(200)
                    .collect::<String>()
            })
            .unwrap_or_default();
        assert_eq!(status, StatusCode::OK, "{text}");
        assert_eq!(storage.export_backup().unwrap().cached_isochrones.len(), 63);
    }

    /// Défense en profondeur contre l'injection de code : même si un texte d'annonce piégé échappait un jour
    /// à l'échappement HTML, le navigateur (Chrome ou WebView2) refuse tout script qui n'est pas un fichier
    /// de l'application. Aucune page étrangère ne peut non plus afficher l'interface dans un cadre.
    #[tokio::test]
    async fn l_interface_est_servie_avec_une_politique_de_contenu_stricte() {
        for path in [
            "/",
            "/index.html",
            "/app.js",
            "/styles.css",
            "/onglet-inconnu",
        ] {
            let res = serve_ui_asset(path.parse().unwrap()).await;
            assert_eq!(res.status(), StatusCode::OK, "{path}");
            let csp = res
                .headers()
                .get(header::CONTENT_SECURITY_POLICY)
                .and_then(|v| v.to_str().ok())
                .unwrap_or_default()
                .to_string();
            let directive = |name: &str| {
                csp.split(';')
                    .map(str::trim)
                    .find(|d| d.split_whitespace().next() == Some(name))
                    .unwrap_or_default()
                    .to_string()
            };
            assert_eq!(
                directive("script-src"),
                "script-src 'self'",
                "{path} : {csp}"
            );
            assert_eq!(directive("object-src"), "object-src 'none'", "{path}");
            assert_eq!(directive("base-uri"), "base-uri 'none'", "{path}");
            assert_eq!(
                directive("frame-ancestors"),
                "frame-ancestors 'none'",
                "{path}"
            );
            assert_eq!(
                directive("connect-src").split_whitespace().nth(1),
                Some("'self'"),
                "{path}"
            );
            assert_eq!(
                res.headers()
                    .get(header::X_CONTENT_TYPE_OPTIONS)
                    .and_then(|v| v.to_str().ok()),
                Some("nosniff"),
                "{path}"
            );
        }
    }

    /// Le tiret demi-cadratin « – » occupe 3 octets en UTF-8 : couper la ligne un octet après lui
    /// faisait paniquer l'analyse de la description, donc échouer la capture de l'annonce
    /// (`/api/listings/ingest`) et le reclassement de toutes les annonces.
    #[test]
    fn un_tiret_long_apres_le_libelle_est_lu_sans_planter() {
        assert_eq!(
            extract_delivery_date_from_text("Programme neuf\nLivraison – 4e trimestre 2027"),
            Some("4e trimestre 2027".to_string())
        );
        assert_eq!(
            extract_delivery_date_from_text("Date de livraison – T2 2028"),
            Some("T2 2028".to_string())
        );
        assert_eq!(
            extract_construction_stage_from_text("Avancement – Travaux en cours"),
            Some("Travaux en cours".to_string())
        );
        assert_eq!(
            extract_property_condition_from_text("État – Très bon état"),
            Some("Très bon état".to_string())
        );
        // Le trait d'union simple reste lu comme avant.
        assert_eq!(
            extract_delivery_date_from_text("Livraison - 1er semestre 2028"),
            Some("1er semestre 2028".to_string())
        );
    }

    /// Les descriptions d'annonces et les pages de référence viennent du web : aucune fonction
    /// d'analyse ne doit paniquer, quels que soient les accents, tirets longs, symboles ou coupures.
    /// Textes pseudo-aléatoires reproductibles, assemblés à partir des libellés réellement cherchés.
    #[test]
    fn analyse_de_texte_ne_panique_sur_aucun_assemblage() {
        const MORCEAUX: &[&str] = &[
            "Livraison",
            "Date de livraison",
            "Avancement",
            "État",
            "État du bien",
            "État général",
            "Année de construction",
            "construit en ",
            "Immeuble de ",
            "Taxe foncière",
            "Charges de copropriété",
            "charges mensuelles",
            "quote-part annuelle",
            "Estimation de la facture énergétique",
            "entre ",
            " de ",
            " et ",
            " à ",
            "soit ",
            "Redevance foncière mensuelle",
            "redevance :",
            "loyer foncier",
            "Type de chauffage",
            "chauffage",
            "pompe à chaleur",
            "collectif",
            "Gaz",
            "zone a",
            "zone a bis",
            "taux fixe de",
            "taux d'intérêt nominal annuel",
            "Programme ",
            "Résidence ",
            "T2",
            "PTZ",
            "BRS",
            "VEFA",
            ":",
            " : ",
            "-",
            " - ",
            "–",
            " – ",
            "—",
            "€",
            " €",
            "€/mois",
            "/m²",
            "m²",
            "%",
            " %",
            ".",
            ",",
            ";",
            "\n",
            " ",
            "\u{a0}",
            "\u{202f}",
            "0",
            "1",
            "12",
            "121,50",
            "1 455",
            "1.080",
            "3 000",
            "2027",
            "1968",
            "4,05",
            "é",
            "è",
            "à",
            "ç",
            "É",
            "İ",
            "ß",
            "😀",
            "²",
            "\u{301}",
            "\t",
            "§",
        ];
        let mut graine: u64 = 0x5eed_2026_1207;
        let mut suivant = || {
            graine = graine
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            (graine >> 33) as usize
        };
        for _ in 0..4_000 {
            let n = 1 + suivant() % 14;
            let texte: String = (0..n)
                .map(|_| MORCEAUX[suivant() % MORCEAUX.len()])
                .collect();
            let resultat = std::panic::catch_unwind(|| {
                let t = texte.as_str();
                let _ = extract_energy_bill_from_text(t);
                let _ = extract_monthly_copro_from_text(t);
                let _ = extract_annual_tax_from_text(t);
                let _ = extract_construction_year_from_text(t);
                let _ = extract_heating_from_text(t);
                let _ = extract_property_condition_from_text(t);
                let _ = canonicalize_property_condition(t);
                let _ = extract_monthly_brs_fee_from_text(t, 45.0);
                let _ = extract_delivery_date_from_text(t);
                let _ = extract_construction_stage_from_text(t);
                let _ = extract_eligibility_tags_from_text(t);
                let _ = normalize_eligibility_tag(t);
                let _ = normalize_text_spaces(t);
                let _ = normalize_french_number_token(t);
                let _ = parse_next_euro_amount(t, 40);
                let _ = parse_french_number_prefix(t);
                let _ = extract_percentages_from_slice(t);
                let _ = sanitize_program_name(Some(t));
                let _ = sanitize_commune_and_postal(t, t, Some(t));
                let _ = canonicalize_listing_url(t);
                let _ = extract_postal_from_url(t);
                let _ = infer_property_type_from_text(
                    maxence_immo_domain::PropertyType::Ancien,
                    t,
                    t,
                    Some(t),
                    t,
                    None,
                );
                let _ = parse_version_triplet(t);
                let _ = parse_semver_tuple(t);
                let _ = parse_ed25519_public_key_pem(t);
                let _ = extract_manifest_version(t.as_bytes());
                let _ = extract_bdf_usury_and_avg_rates(t);
                let _ = extract_anil_psla_brs_ceilings(t);
                let _ = extract_action_logement_terms(t);
            });
            assert!(resultat.is_ok(), "panique sur le texte {texte:?}");
        }
    }

    #[test]
    fn extracts_live_anil_action_logement_and_bdf_avg_rates() {
        let sample_bdf = r#"
            <table>
              <tr><td>Prêts à taux fixe d'une durée inférieure à 10 ans</td><td>3,07 %</td><td>4,09 %</td></tr>
              <tr><td>Prêts à taux fixe d'une durée comprise entre 10 ans et moins de 20 ans</td><td>3,51 %</td><td>4,68 %</td></tr>
              <tr><td>Prêts à taux fixe d'une durée de 20 ans et plus</td><td>4,05 %</td><td>5,40 %</td></tr>
            </table>
        "#;
        let (r20, r10, ru10, avg20) =
            extract_bdf_usury_and_avg_rates(sample_bdf).expect("Doit extraire BdF + taux moyen");
        assert_eq!(r20, Decimal::new(540, 2));
        assert_eq!(r10, Decimal::new(468, 2));
        assert_eq!(ru10, Some(Decimal::new(409, 2)));
        assert_eq!(avg20, Decimal::new(405, 2));

        let sample_anil = r#"
            <table>
              <tr><td>Une personne seule</td><td>38.844</td><td>38.844</td><td>33.771</td></tr>
              <tr><td>Deux personnes ne comportant aucune pers. à charge</td><td>58.057</td><td>58.057</td><td>45.100</td></tr>
              <tr><td>Trois personnes ou une pers. seule avec une pers. à charge</td><td>76.105</td><td>69.786</td><td>54.235</td></tr>
              <tr><td>Quatre personnes ou une pers. seule avec deux pers. à charge</td><td>90.863</td><td>83.594</td><td>65.476</td></tr>
              <tr><td>Cinq personnes ou une pers. seule avec trois pers. à charge</td><td>108.107</td><td>98.956</td><td>77.023</td></tr>
              <tr><td>Six personnes ou une pers. seule avec quatre pers. à charge</td><td>121.650</td><td>111.359</td><td>86.805</td></tr>
              <tr><td>Personne supplémentaire</td><td>+13.557</td><td>+12.408</td><td>+9.683</td></tr>
            </table>
            <table>
              <tr><td>A bis</td><td>5.837 €</td></tr>
              <tr><td>Zone A</td><td>4.423 €</td></tr>
            </table>
        "#;
        let anil = extract_anil_psla_brs_ceilings(sample_anil).expect("Doit extraire ANIL 2026");
        assert_eq!(anil.cap_1p, Decimal::from(38844));
        assert_eq!(anil.cap_2p, Decimal::from(58057));
        assert_eq!(anil.cap_3p, Decimal::from(76105));
        assert_eq!(anil.cap_4p, Decimal::from(90863));
        assert_eq!(anil.cap_5p, Decimal::from(108107));
        assert_eq!(anil.cap_6p, Decimal::from(121650));
        assert_eq!(anil.cap_extra, Some(Decimal::from(13557)));
        assert_eq!(anil.price_cap_ht_m2_zone_abis, Some(Decimal::from(5837)));
        assert_eq!(anil.price_cap_ht_m2_zone_a, Some(Decimal::from(4423)));

        let sample_al = r#"
            <p>Montant maximum du prêt : 30 000 €</p>
            <p>Durée du prêt : libre, dans la limite de 25 ans</p>
            <p>Taux d'intérêt nominal annuel : taux fixe de 1 % (hors assurance obligatoire)</p>
        "#;
        let al = extract_action_logement_terms(sample_al).expect("Doit extraire Action Logement");
        assert_eq!(al.max_eur, Decimal::from(30000));
        assert_eq!(al.rate_pct, Decimal::from(1));
        assert_eq!(al.max_months, 300);
    }
}
