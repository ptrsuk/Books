use std::net::SocketAddr;

use anyhow::Context;
use books_server::{auth, backup, build_app, config::Config, db, scanner, AppState};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    if std::env::args().nth(1).as_deref() == Some("healthcheck") {
        return healthcheck().await;
    }
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_env("LOG_LEVEL")
                .unwrap_or_else(|_| "info,tower_http=warn,sqlx=warn,lofty=error".into()),
        )
        .with_ansi(std::io::IsTerminal::is_terminal(&std::io::stdout()))
        .init();

    let config = Config::from_env()?;
    tracing::info!(
        version = env!("CARGO_PKG_VERSION"),
        library = ?config.library_dirs,
        config_dir = %config.config_dir.display(),
        "starting books-server"
    );
    if let (Some(oidc), Some(public_url)) = (&config.oidc, &config.public_url) {
        tracing::info!(
            issuer = %oidc.issuer,
            redirect_uri = %books_server::oidc::callback_url(public_url),
            "OIDC sign-in is on; register this redirect URI with the provider"
        );
        if !oidc.issuer.to_ascii_lowercase().starts_with("https://") {
            tracing::warn!(
                "OIDC_ISSUER is not https: sign-ins can be read or forged on the network"
            );
        }
    }
    let pool = db::open(&config.db_path()).await?;
    let state = AppState::new(config, pool);
    auth::ensure_env_admin(&state).await?;
    if auth::user_count(&state).await? == 0 {
        tracing::info!("no accounts yet: create the administrator with POST /api/setup");
    }

    tokio::spawn(scanner::background_loop(state.clone()));
    tokio::spawn(backup::background_loop(state.clone()));
    // Kept alive for the life of the process.
    let _watcher = if state.config.watch_library {
        scanner::watch(state.clone())
            .inspect_err(|e| tracing::warn!("file watching is off: {e:#}"))
            .ok()
    } else {
        None
    };

    let addr = SocketAddr::new(state.config.bind, state.config.port);
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .with_context(|| format!("binding {addr}"))?;
    tracing::info!("listening on http://{addr}{}", state.config.base_path);
    axum::serve(
        listener,
        build_app(state).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown_signal())
    .await?;
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = tokio::signal::ctrl_c();
    #[cfg(unix)]
    {
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("installing SIGTERM handler");
        tokio::select! {
            _ = ctrl_c => {}
            _ = term.recv() => {}
        }
    }
    #[cfg(not(unix))]
    let _ = ctrl_c.await;
    tracing::info!("shutting down");
}

/// `books-server healthcheck`: exit 0 if the server on this machine answers.
/// Used by the container health check, so the image needs no HTTP client.
async fn healthcheck() -> anyhow::Result<()> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let config = Config::from_env()?;
    let check = async {
        let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", config.port)).await?;
        let request = format!(
            "GET {}/api/health HTTP/1.0\r\nHost: localhost\r\n\r\n",
            config.base_path
        );
        stream.write_all(request.as_bytes()).await?;
        let mut reply = String::new();
        stream.read_to_string(&mut reply).await?;
        anyhow::ensure!(
            reply.starts_with("HTTP/1.0 200") || reply.starts_with("HTTP/1.1 200"),
            "unexpected reply: {}",
            reply.lines().next().unwrap_or("")
        );
        Ok(())
    };
    tokio::time::timeout(std::time::Duration::from_secs(5), check)
        .await
        .context("health check timed out")?
}
