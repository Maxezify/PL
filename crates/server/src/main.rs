use anyhow::Result;
use maxence_immo_server::start_server;
use std::path::PathBuf;

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,maxence_immo_server=debug".into()),
        )
        .init();

    let port: u16 = std::env::var("MAXENCE_IMMO_PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(8787);

    let db_path = std::env::var("MAXENCE_IMMO_DB")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("maxence_immo.db"));

    let (addr, handle) = start_server(db_path, port).await?;
    println!("Maxence-Immo démarré sur http://{}", addr);
    handle.await?;
    Ok(())
}
