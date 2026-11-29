use std::path::PathBuf;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

fn is_existing_maxence_immo_server(addr: std::net::SocketAddr) -> bool {
    use std::io::{Read, Write};
    let Ok(mut stream) =
        std::net::TcpStream::connect_timeout(&addr, std::time::Duration::from_millis(300))
    else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(std::time::Duration::from_millis(350)));
    let _ = stream.set_write_timeout(Some(std::time::Duration::from_millis(300)));
    let req = format!(
        "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
        addr.port()
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut buf = [0u8; 1024];
    let n = stream.read(&mut buf).unwrap_or(0);
    if n == 0 {
        return false;
    }
    let resp = String::from_utf8_lossy(&buf[..n]);
    resp.contains("200 OK") && resp.contains("Maxence-Immo")
}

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
            let bound_addr: std::net::SocketAddr = tauri::async_runtime::block_on(async move {
                match maxence_immo_server::start_server(db_path.clone(), port).await {
                    Ok((addr, _handle)) => Ok::<_, Box<dyn std::error::Error + Send + Sync>>(addr),
                    Err(first_err) => {
                        tracing::warn!(
                            "Port {} indisponible ({}), vérification d'une instance Maxence-Immo existante…",
                            port,
                            first_err
                        );
                        let existing = std::net::SocketAddr::from(([127, 0, 0, 1], port));
                        if is_existing_maxence_immo_server(existing) {
                            Ok(existing)
                        } else {
                            let (addr, _handle) =
                                maxence_immo_server::start_server(db_path, 0)
                                    .await
                                    .map_err(|e| format!("Impossible de démarrer le moteur local Maxence-Immo : {}", e))?;
                            Ok(addr)
                        }
                    }
                }
            })?;

            let url: tauri::Url = format!("http://{}", bound_addr).parse()?;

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
