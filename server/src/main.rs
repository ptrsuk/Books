use std::net::SocketAddr;

use anyhow::Context;
use books_server::{
    aligner, auth, backup, build_app, config::Config, db, enrich, scanner, AppState,
};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        None => {}
        Some("healthcheck") => return healthcheck().await,
        Some("backup") => return backup_now(args.get(1)).await,
        Some("restore") => return restore(args.get(1)).await,
        Some("reset-password") => return reset_password(args.get(1)).await,
        Some(other) => {
            eprintln!(
                "unknown command {other:?}\n\n\
                 books-server                 run the server\n\
                 books-server backup [FILE]   write a copy of the database (the server may be running)\n\
                 books-server restore FILE    replace the database with a backup (stop the server first)\n\
                 books-server reset-password USER   set a new password for an account\n\
                 books-server healthcheck     exit 0 if the server on this machine answers"
            );
            std::process::exit(2);
        }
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

    books_server::warn_about_data_folder(&state.config.config_dir);
    tokio::spawn(scanner::background_loop(state.clone()));
    tokio::spawn(backup::background_loop(state.clone()));
    tokio::spawn(books_server::ai::prepare::background_loop(state.clone()));
    tokio::spawn(books_server::inside::background_loop(state.clone()));
    if state.config.metadata_lookup {
        tracing::info!(
            catalogue = %state.config.openlibrary_url,
            "metadata lookup is on: titles and authors of books without a description or cover are sent to the catalogue"
        );
        tokio::spawn(enrich::background_loop(state.clone()));
    }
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
    // After the port is open: the worker it starts is a client of this server.
    tokio::spawn(aligner::background_loop(state.clone()));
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

/// `books-server healthcheck`: exit 0 if the server on this machine says it
/// is ready (`GET /api/ready`); otherwise say what is wrong, which Docker
/// keeps as the health check's output. Used by the container health check,
/// so the image needs no HTTP client.
async fn healthcheck() -> anyhow::Result<()> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let config = Config::from_env()?;
    let check = async {
        let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", config.port)).await?;
        let request = format!(
            "GET {}/api/ready HTTP/1.0\r\nHost: localhost\r\n\r\n",
            config.base_path
        );
        stream.write_all(request.as_bytes()).await?;
        let mut reply = String::new();
        stream.read_to_string(&mut reply).await?;
        let body = reply.split("\r\n\r\n").nth(1).unwrap_or("").trim();
        anyhow::ensure!(
            reply.starts_with("HTTP/1.0 200") || reply.starts_with("HTTP/1.1 200"),
            "not ready: {} {}",
            reply.lines().next().unwrap_or(""),
            body
        );
        println!("{body}");
        Ok(())
    };
    tokio::time::timeout(std::time::Duration::from_secs(5), check)
        .await
        .context("health check timed out")?
}

/// `books-server backup [FILE]`: a consistent copy of the database. Safe
/// while the server runs.
async fn backup_now(dest: Option<&String>) -> anyhow::Result<()> {
    let config = Config::from_env()?;
    let live = config.db_path();
    anyhow::ensure!(live.exists(), "there is no database at {}", live.display());
    let dest = match dest {
        Some(path) => std::path::PathBuf::from(path),
        None => config.backups_dir().join(format!(
            "manual-{}.db",
            books_server::stamp(books_server::now_ms(), true)
        )),
    };
    anyhow::ensure!(
        !dest.exists(),
        "{} already exists; choose another name",
        dest.display()
    );
    let pool = db::open_existing(&live).await?;
    backup::snapshot(&pool, &dest).await?;
    pool.close().await;
    println!("Backup written to {}", dest.display());
    Ok(())
}

/// `books-server restore FILE`: put a backup in place of the database.
async fn restore(source: Option<&String>) -> anyhow::Result<()> {
    let Some(source) = source else {
        anyhow::bail!("say which backup to restore: books-server restore FILE");
    };
    let config = Config::from_env()?;
    if tokio::net::TcpStream::connect(("127.0.0.1", config.port))
        .await
        .is_ok()
    {
        anyhow::bail!(
            "something is answering on port {}: stop the server before restoring",
            config.port
        );
    }
    let done = backup::restore(&config, std::path::Path::new(source)).await?;
    println!(
        "Restored {source}: {} users, {} titles, {} reading positions, {} highlights and notes.",
        done.users, done.works, done.progress, done.annotations
    );
    if let Some(previous) = done.previous {
        println!("The database it replaced is kept at {}", previous.display());
    }
    println!("Start the server again now.");
    Ok(())
}

/// `books-server reset-password USER`: for when nobody can sign in to change
/// it. The new password comes from `NEW_PASSWORD` or is asked for. The
/// server may be running; the user's devices are signed out.
async fn reset_password(username: Option<&String>) -> anyhow::Result<()> {
    let Some(username) = username else {
        anyhow::bail!("say whose password to reset: books-server reset-password USER");
    };
    let config = Config::from_env()?;
    let live = config.db_path();
    anyhow::ensure!(live.exists(), "there is no database at {}", live.display());
    let password = match std::env::var("NEW_PASSWORD") {
        Ok(password) if !password.is_empty() => password,
        _ => {
            eprint!("New password for {username} (it will be shown as you type): ");
            let mut line = String::new();
            std::io::stdin().read_line(&mut line)?;
            line.trim_end_matches(['\r', '\n']).to_string()
        }
    };
    let pool = db::open_existing(&live).await?;
    let found = auth::reset_password(&pool, username, &password).await;
    let names: Vec<(String,)> = sqlx::query_as("SELECT username FROM user ORDER BY username")
        .fetch_all(&pool)
        .await
        .unwrap_or_default();
    pool.close().await;
    if !found? {
        let names: Vec<String> = names.into_iter().map(|(name,)| name).collect();
        anyhow::bail!(
            "there is no account named {username:?}. Accounts: {}",
            names.join(", ")
        );
    }
    println!("Password changed for {username}. Their devices have been signed out.");
    Ok(())
}
