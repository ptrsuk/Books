//! Runtime configuration, read from environment variables.

use std::{env, net::IpAddr, path::PathBuf};

use anyhow::{bail, Context};
use ipnet::IpNet;

#[derive(Debug, Clone)]
pub struct Config {
    /// TCP port for plain HTTP. `PORT`, default 8080.
    pub port: u16,
    /// Address to bind. `BIND_ADDRESS`, default `0.0.0.0`.
    pub bind: IpAddr,
    /// `BASE_URL` when it is a whole URL (`https://books.example.org`),
    /// without a trailing slash. Needed for OIDC sign-in.
    pub public_url: Option<String>,
    /// Sign-in through an OpenID Connect provider. On when `OIDC_ISSUER` is set.
    pub oidc: Option<OidcConfig>,
    /// Path prefix taken from `BASE_URL` (for example `/books`), or empty.
    pub base_path: String,
    /// Library folders. `LIBRARY_DIRS`, comma separated, default `/library`.
    pub library_dirs: Vec<PathBuf>,
    /// Database, covers and backups. `CONFIG_DIR`, default `/config`.
    pub config_dir: PathBuf,
    /// Optional first-run admin. `ADMIN_USER` and `ADMIN_PASSWORD`.
    pub admin_user: Option<String>,
    pub admin_password: Option<String>,
    /// Header carrying a user name set by a proxy. `TRUSTED_PROXY_HEADER`.
    pub trusted_proxy_header: Option<String>,
    /// Addresses allowed to set that header. `TRUSTED_PROXIES`, comma
    /// separated IPs or CIDR ranges.
    pub trusted_proxies: Vec<IpNet>,
    /// Create unknown users named by the trusted header.
    /// `TRUSTED_PROXY_AUTO_CREATE`, default false.
    pub trusted_proxy_auto_create: bool,
    /// Hours between full scans. `SCAN_INTERVAL_HOURS`, default 24, 0 = off.
    pub scan_interval_hours: u64,
    /// Watch the library folders for changes. `WATCH_LIBRARY`, default true.
    pub watch_library: bool,
    /// Nightly database snapshots to keep. `BACKUP_KEEP`, default 7, 0 = off.
    pub backup_keep: usize,
    /// Accept uploads into the first library folder. `UPLOADS_ENABLED`,
    /// default false; the folder must be writable.
    pub uploads_enabled: bool,
    /// Largest file an upload may be, in bytes. `UPLOAD_MAX_MB`, default
    /// 8192 (8 GB); 0 means no limit.
    pub upload_max_bytes: Option<u64>,
    /// Serve the Audiobookshelf-compatible progress API under `/abs`.
    /// `ABS_COMPAT`, off by default.
    pub abs_compat: bool,
    /// Serve an OPDS catalogue under `/opds`, for e-readers and reading apps
    /// that browse and download that way. `OPDS_ENABLED`, off by default.
    pub opds_enabled: bool,
    /// After each scan, join an ebook and its audiobook that sit in
    /// different folders under slightly different titles into one title.
    /// `PAIR_FORMATS`, on by default.
    pub pair_formats: bool,
    /// Look up missing descriptions and covers at Open Library.
    /// `METADATA_LOOKUP=openlibrary`, off by default.
    pub metadata_lookup: bool,
    /// Where Open Library's catalogue and covers are. `OPENLIBRARY_URL` and
    /// `OPENLIBRARY_COVERS_URL`, for a mirror or for tests.
    pub openlibrary_url: String,
    pub openlibrary_covers_url: String,
    /// Pause between lookups, to be a polite guest.
    pub lookup_delay: std::time::Duration,
    /// Serve KOReader's progress sync protocol under `/kosync`.
    /// `KOSYNC_ENABLED`, off by default.
    pub kosync_enabled: bool,
    /// The aligner built into the server; `None` when it is off.
    pub aligner: Option<AlignerConfig>,
    /// Path of the PDFium shared library. `PDFIUM_LIB_PATH`, optional.
    pub pdfium_lib_path: Option<PathBuf>,
    /// Folder holding the built web reader, served at the root. `WEB_DIR`,
    /// optional; without it the server is API only.
    pub web_dir: Option<PathBuf>,
    /// Other origins whose pages may call the API, for a web reader hosted
    /// somewhere else. `CORS_ORIGINS`, comma separated, or `*` for any.
    pub cors_origins: Vec<String>,
}

/// Settings for sign-in through an OpenID Connect provider.
#[derive(Debug, Clone)]
pub struct OidcConfig {
    /// The provider's issuer URL. `OIDC_ISSUER`.
    pub issuer: String,
    /// `OIDC_CLIENT_ID`.
    pub client_id: String,
    /// `OIDC_CLIENT_SECRET`; leave unset for a public client (PKCE only).
    pub client_secret: Option<String>,
    /// `OIDC_SCOPES`, default `openid profile email`.
    pub scopes: String,
    /// What the sign-in button says. `OIDC_NAME`, default `Single sign-on`.
    pub name: String,
    /// The claim holding the Earmark user name. `OIDC_USERNAME_CLAIM`,
    /// default `preferred_username`.
    pub username_claim: String,
    /// Create accounts for people the provider lets in. `OIDC_AUTO_CREATE`,
    /// default false.
    pub auto_create: bool,
    /// On someone's first OIDC sign-in, use the existing account with the
    /// same user name. `OIDC_LINK_BY_USERNAME`, default true.
    pub link_by_username: bool,
    /// Members of this group are administrators and nobody else is.
    /// `OIDC_ADMIN_GROUP`, optional.
    pub admin_group: Option<String>,
    /// The claim listing groups. `OIDC_GROUPS_CLAIM`, default `groups`.
    pub groups_claim: String,
    /// Extra addresses a finished sign-in may be handed to, as prefixes.
    /// `OIDC_REDIRECTS`, comma separated.
    pub redirects: Vec<String>,
}

/// The aligner this server runs itself, see `aligner`.
#[derive(Debug, Clone)]
pub struct AlignerConfig {
    /// The worker's script. `ALIGN_WORKER`, set in the Docker image.
    pub worker: PathBuf,
    /// The Python to run it with. `ALIGN_PYTHON`, default `python3`.
    pub python: String,
    /// The speech model. `ALIGN_MODEL`, default `base.en`.
    pub model: String,
    /// CPU threads. `ALIGN_THREADS`, default half of what there is,
    /// at most 4: Whisper measured no faster with more.
    pub threads: usize,
    /// Take up every book with an audiobook unasked. `ALIGN_AUTO`, default true.
    pub auto: bool,
}

/// `None` when turned off (`ALIGN=false`), or when the worker is not part of
/// this installation.
fn aligner_from_env() -> anyhow::Result<Option<AlignerConfig>> {
    let worker = match var("ALIGN_WORKER") {
        Some(worker) if bool_var("ALIGN", true)? => PathBuf::from(worker),
        _ => return Ok(None),
    };
    let threads = match var("ALIGN_THREADS") {
        Some(v) => v.parse().context("ALIGN_THREADS must be a number")?,
        None => 0,
    };
    let some = || std::thread::available_parallelism().map_or(1, |n| n.get().div_ceil(2).min(4));
    Ok(Some(AlignerConfig {
        worker,
        python: var("ALIGN_PYTHON").unwrap_or_else(|| "python3".into()),
        model: var("ALIGN_MODEL").unwrap_or_else(|| "base.en".into()),
        threads: if threads == 0 { some() } else { threads },
        auto: bool_var("ALIGN_AUTO", true)?,
    }))
}

/// `BASE_URL` as a whole URL, if it is one.
pub fn public_url_of(base_url: &str) -> Option<String> {
    let lower = base_url.to_ascii_lowercase();
    (lower.starts_with("http://") || lower.starts_with("https://"))
        .then(|| base_url.trim_end_matches('/').to_string())
}

fn oidc_from_env(public_url: Option<&str>) -> anyhow::Result<Option<OidcConfig>> {
    let Some(issuer) = var("OIDC_ISSUER") else {
        return Ok(None);
    };
    let lower = issuer.to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://")) {
        bail!("OIDC_ISSUER must be a URL, got {issuer:?}");
    }
    let Some(client_id) = var("OIDC_CLIENT_ID") else {
        bail!("OIDC_ISSUER is set but OIDC_CLIENT_ID is not");
    };
    if public_url.is_none() {
        bail!(
            "OIDC sign-in needs BASE_URL set to the full address people use, \
             for example https://books.example.org"
        );
    }
    Ok(Some(OidcConfig {
        issuer,
        client_id,
        client_secret: var("OIDC_CLIENT_SECRET"),
        scopes: var("OIDC_SCOPES").unwrap_or_else(|| "openid profile email".into()),
        name: var("OIDC_NAME").unwrap_or_else(|| "Single sign-on".into()),
        username_claim: var("OIDC_USERNAME_CLAIM").unwrap_or_else(|| "preferred_username".into()),
        auto_create: bool_var("OIDC_AUTO_CREATE", false)?,
        link_by_username: bool_var("OIDC_LINK_BY_USERNAME", true)?,
        admin_group: var("OIDC_ADMIN_GROUP"),
        groups_claim: var("OIDC_GROUPS_CLAIM").unwrap_or_else(|| "groups".into()),
        redirects: var("OIDC_REDIRECTS")
            .unwrap_or_default()
            .split(',')
            .map(|r| r.trim().to_string())
            .filter(|r| !r.is_empty())
            .collect(),
    }))
}

fn var(name: &str) -> Option<String> {
    env::var(name)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn bool_var(name: &str, default: bool) -> anyhow::Result<bool> {
    match var(name).map(|v| v.to_ascii_lowercase()) {
        None => Ok(default),
        Some(v) if ["1", "true", "yes", "on"].contains(&v.as_str()) => Ok(true),
        Some(v) if ["0", "false", "no", "off"].contains(&v.as_str()) => Ok(false),
        Some(v) => bail!("{name} must be true or false, got {v:?}"),
    }
}

pub fn parse_proxies(s: &str) -> anyhow::Result<Vec<IpNet>> {
    s.split(',')
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(|p| {
            p.parse::<IpNet>()
                .or_else(|_| p.parse::<IpAddr>().map(IpNet::from))
                .with_context(|| {
                    format!("TRUSTED_PROXIES: {p:?} is not an IP address or CIDR range")
                })
        })
        .collect()
}

/// Reduce a `BASE_URL` such as `https://example.org/books/` to `/books`.
pub fn base_path_of(base_url: &str) -> String {
    let rest = match base_url.find("://") {
        Some(i) => {
            let after = &base_url[i + 3..];
            after.find('/').map(|j| &after[j..]).unwrap_or("")
        }
        None => base_url,
    };
    let trimmed = rest.trim_end_matches('/');
    if trimmed.is_empty() {
        String::new()
    } else if trimmed.starts_with('/') {
        trimmed.to_string()
    } else {
        format!("/{trimmed}")
    }
}

impl Config {
    pub fn from_env() -> anyhow::Result<Self> {
        let trusted_proxy_header = var("TRUSTED_PROXY_HEADER").map(|h| h.to_ascii_lowercase());
        let trusted_proxies = parse_proxies(&var("TRUSTED_PROXIES").unwrap_or_default())?;
        if trusted_proxy_header.is_some() && trusted_proxies.is_empty() {
            bail!(
                "TRUSTED_PROXY_HEADER is set but TRUSTED_PROXIES is empty. \
                 Name the proxy addresses allowed to set the header, otherwise anyone could fake it."
            );
        }
        let public_url = public_url_of(&var("BASE_URL").unwrap_or_default());
        let oidc = oidc_from_env(public_url.as_deref())?;
        Ok(Self {
            public_url,
            oidc,
            port: match var("PORT") {
                Some(p) => p.parse().context("PORT must be a number")?,
                None => 8080,
            },
            bind: match var("BIND_ADDRESS") {
                Some(b) => b.parse().context("BIND_ADDRESS must be an IP address")?,
                None => "0.0.0.0".parse().unwrap(),
            },
            base_path: base_path_of(&var("BASE_URL").unwrap_or_default()),
            library_dirs: var("LIBRARY_DIRS")
                .unwrap_or_else(|| "/library".into())
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(PathBuf::from)
                .collect(),
            config_dir: var("CONFIG_DIR").unwrap_or_else(|| "/config".into()).into(),
            admin_user: var("ADMIN_USER"),
            admin_password: var("ADMIN_PASSWORD"),
            trusted_proxy_header,
            trusted_proxies,
            trusted_proxy_auto_create: bool_var("TRUSTED_PROXY_AUTO_CREATE", false)?,
            scan_interval_hours: match var("SCAN_INTERVAL_HOURS") {
                Some(v) => v.parse().context("SCAN_INTERVAL_HOURS must be a number")?,
                None => 24,
            },
            watch_library: bool_var("WATCH_LIBRARY", true)?,
            backup_keep: match var("BACKUP_KEEP") {
                Some(v) => v.parse().context("BACKUP_KEEP must be a number")?,
                None => 7,
            },
            uploads_enabled: bool_var("UPLOADS_ENABLED", true)?,
            upload_max_bytes: match var("UPLOAD_MAX_MB") {
                Some(v) => {
                    let mb: u64 = v.parse().context("UPLOAD_MAX_MB must be a number")?;
                    (mb > 0).then(|| mb.saturating_mul(1_048_576))
                }
                None => Some(8192 * 1_048_576),
            },
            abs_compat: bool_var("ABS_COMPAT", false)?,
            opds_enabled: bool_var("OPDS_ENABLED", false)?,
            kosync_enabled: bool_var("KOSYNC_ENABLED", false)?,
            pair_formats: bool_var("PAIR_FORMATS", true)?,
            metadata_lookup: match var("METADATA_LOOKUP").map(|v| v.to_ascii_lowercase()) {
                None => false,
                Some(v) if ["", "off", "false", "none", "0"].contains(&v.as_str()) => false,
                Some(v) if v == "openlibrary" => true,
                Some(v) => {
                    anyhow::bail!("METADATA_LOOKUP must be \"openlibrary\" or \"off\", not {v:?}")
                }
            },
            openlibrary_url: var("OPENLIBRARY_URL")
                .unwrap_or_else(|| "https://openlibrary.org".into())
                .trim_end_matches('/')
                .to_string(),
            openlibrary_covers_url: var("OPENLIBRARY_COVERS_URL")
                .unwrap_or_else(|| "https://covers.openlibrary.org".into())
                .trim_end_matches('/')
                .to_string(),
            lookup_delay: std::time::Duration::from_millis(1000),
            aligner: aligner_from_env()?,
            pdfium_lib_path: var("PDFIUM_LIB_PATH").map(PathBuf::from),
            web_dir: var("WEB_DIR").map(PathBuf::from),
            cors_origins: var("CORS_ORIGINS")
                .unwrap_or_default()
                .split(',')
                .map(|o| o.trim().trim_end_matches('/').to_string())
                .filter(|o| !o.is_empty())
                .collect(),
        })
    }

    /// A configuration for tests: everything under one temporary folder.
    pub fn for_test(library: PathBuf, config_dir: PathBuf) -> Self {
        Self {
            port: 0,
            bind: "127.0.0.1".parse().unwrap(),
            base_path: String::new(),
            library_dirs: vec![library],
            config_dir,
            public_url: None,
            oidc: None,
            admin_user: None,
            admin_password: None,
            trusted_proxy_header: None,
            trusted_proxies: vec![],
            trusted_proxy_auto_create: false,
            scan_interval_hours: 0,
            watch_library: false,
            backup_keep: 0,
            uploads_enabled: false,
            upload_max_bytes: Some(8192 * 1_048_576),
            abs_compat: false,
            opds_enabled: false,
            kosync_enabled: false,
            pair_formats: true,
            metadata_lookup: false,
            openlibrary_url: "https://openlibrary.org".into(),
            openlibrary_covers_url: "https://covers.openlibrary.org".into(),
            lookup_delay: std::time::Duration::ZERO,
            aligner: None,
            // PDFium is bound once per process, by whichever scan runs first,
            // so every test server must agree on where it is.
            pdfium_lib_path: var("PDFIUM_LIB_PATH").map(PathBuf::from),
            web_dir: None,
            cors_origins: vec![],
        }
    }

    pub fn db_path(&self) -> PathBuf {
        self.config_dir.join("books.db")
    }

    pub fn covers_dir(&self) -> PathBuf {
        self.config_dir.join("covers")
    }

    /// Where the PDFs made from comics are kept for a while.
    pub fn comics_dir(&self) -> PathBuf {
        self.config_dir.join("comics")
    }

    /// Where the EPUBs made from books in other formats are kept for a while.
    pub fn converted_dir(&self) -> PathBuf {
        self.config_dir.join("converted")
    }

    pub fn backups_dir(&self) -> PathBuf {
        self.config_dir.join("backups")
    }

    pub fn is_trusted_proxy(&self, ip: IpAddr) -> bool {
        // Compare IPv4-mapped IPv6 peers (::ffff:10.0.0.1) as IPv4.
        let ip = match ip {
            IpAddr::V6(v6) => v6.to_ipv4_mapped().map(IpAddr::V4).unwrap_or(ip),
            v4 => v4,
        };
        self.trusted_proxies.iter().any(|net| net.contains(&ip))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base_path() {
        assert_eq!(base_path_of(""), "");
        assert_eq!(base_path_of("https://books.example.org"), "");
        assert_eq!(base_path_of("https://books.example.org/"), "");
        assert_eq!(base_path_of("https://example.org/books/"), "/books");
        assert_eq!(base_path_of("/books"), "/books");
        assert_eq!(base_path_of("books"), "/books");
    }

    #[test]
    fn public_url() {
        assert_eq!(public_url_of(""), None);
        assert_eq!(public_url_of("/books"), None);
        assert_eq!(
            public_url_of("https://example.org/books/").as_deref(),
            Some("https://example.org/books")
        );
    }

    #[test]
    fn proxies() {
        let nets = parse_proxies("127.0.0.1, 10.0.0.0/8,::1").unwrap();
        assert_eq!(nets.len(), 3);
        assert!(parse_proxies("nonsense").is_err());
    }
}
