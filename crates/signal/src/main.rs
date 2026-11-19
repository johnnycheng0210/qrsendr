use std::time::Duration;

use pcdrop_signal::{router, spawn_sweeper, AppState, Config};
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        // The classic Windows console shows escape codes literally.
        .with_ansi(cfg!(not(windows)))
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")))
        .init();

    let mut config = match Config::from_env() {
        Ok(config) => config,
        Err(err) => {
            eprintln!("configuration error: {err}");
            std::process::exit(2);
        }
    };
    // Convenience for a packaged build: serve ./web next to the executable by default.
    if config.static_dir.is_none() {
        if let Some(dir) = std::env::current_exe()
            .ok()
            .and_then(|exe| Some(exe.parent()?.join("web")))
        {
            if dir.join("index.html").is_file() {
                config.static_dir = Some(dir);
            }
        }
    }
    let addr = config.addr;
    if let Some(dir) = &config.static_dir {
        if !dir.join("index.html").is_file() {
            eprintln!(
                "PCDROP_STATIC_DIR={} has no index.html (build the web app first)",
                dir.display()
            );
            std::process::exit(2);
        }
    }

    let state_has_site = config.static_dir.is_some();
    let state = AppState::new(config);
    // Sweep often enough that expiry is noticed promptly even with short TTLs.
    let sweep_every = state
        .config
        .room_ttl
        .min(Duration::from_secs(15))
        .max(Duration::from_millis(250))
        / 2;
    spawn_sweeper(state.clone(), sweep_every);

    let listener = match tokio::net::TcpListener::bind(addr).await {
        Ok(listener) => listener,
        Err(err) => {
            eprintln!("cannot listen on {addr}: {err}");
            std::process::exit(1);
        }
    };
    tracing::info!("PC Drop signaling server listening on http://{addr}");
    if state_has_site {
        let port = addr.port();
        println!("\n  PC Drop is running.\n  On this PC, open:  http://localhost:{port}");
        if let Some(ip) = pcdrop_signal::lan_ipv4() {
            println!("  Your phone will use: http://{ip}:{port}  (same Wi-Fi)");
        }
        println!("  Press Ctrl+C to stop.\n");
        if std::env::var_os("PCDROP_NO_BROWSER").is_none() {
            open_browser(&format!("http://localhost:{port}"));
        }
    }
    axum::serve(
        listener,
        router(state).into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown_signal())
    .await
    .expect("server error");
}

/// On Windows, a double-clicked pcdrop.exe opens the page in the default browser.
#[cfg(windows)]
fn open_browser(url: &str) {
    let _ = std::process::Command::new("cmd").args(["/C", "start", "", url]).spawn();
}

#[cfg(not(windows))]
fn open_browser(_url: &str) {}

/// Ctrl+C, or SIGTERM from a container runtime / process manager.
async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let term = async {
        if let Ok(mut s) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            s.recv().await;
        }
    };
    #[cfg(not(unix))]
    let term = std::future::pending::<()>();
    tokio::select! {
        _ = ctrl_c => {},
        _ = term => {},
    }
    tracing::info!("shutting down");
}
