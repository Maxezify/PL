use std::path::PathBuf;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info".into()),
        )
        .try_init();

    tauri::Builder::default()
        .setup(|app| {
            let data_dir: PathBuf = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| PathBuf::from("."));
            let _ = std::fs::create_dir_all(&data_dir);
            let db_path = data_dir.join("maxence_immo.db");

            let port: u16 = std::env::var("MAXENCE_IMMO_PORT")
                .ok()
                .and_then(|s| s.parse().ok())
                .unwrap_or(8787);

            // Démarre le moteur Rust + serveur local 127.0.0.1:8787 avant d'ouvrir la fenêtre WebView2
            let bound_addr = tauri::async_runtime::block_on(async move {
                let (addr, _handle) = maxence_immo_server::start_server(db_path, port)
                    .await
                    .expect("Impossible de démarrer le moteur local Maxence-Immo sur 127.0.0.1");
                addr
            });

            let url: tauri::Url = format!("http://{}", bound_addr)
                .parse()
                .expect("URL locale invalide");

            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("Maxence-Immo — Est Parisien & La Banque Postale")
                .inner_size(1420.0, 900.0)
                .min_inner_size(1080.0, 700.0)
                .center()
                .build()?;

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Erreur lors de l'exécution de Maxence-Immo");
}
