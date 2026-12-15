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
    /// Path of the PDFium shared library. `PDFIUM_LIB_PATH`, optional.
    pub pdfium_lib_path: Option<PathBuf>,
    /// Folder holding the built web reader, served at the root. `WEB_DIR`,
    /// optional; without it the server is API only.
    pub web_dir: Option<PathBuf>,
    /// Other origins whose pages may call the API, for a web reader hosted
    /// somewhere else. `CORS_ORIGINS`, comma separated, or `*` for any.
    pub cors_origins: Vec<String>,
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
        Ok(Self {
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
            uploads_enabled: bool_var("UPLOADS_ENABLED", false)?,
            upload_max_bytes: match var("UPLOAD_MAX_MB") {
                Some(v) => {
                    let mb: u64 = v.parse().context("UPLOAD_MAX_MB must be a number")?;
                    (mb > 0).then(|| mb.saturating_mul(1_048_576))
                }
                None => Some(8192 * 1_048_576),
            },
            abs_compat: bool_var("ABS_COMPAT", false)?,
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
    fn proxies() {
        let nets = parse_proxies("127.0.0.1, 10.0.0.0/8,::1").unwrap();
        assert_eq!(nets.len(), 3);
        assert!(parse_proxies("nonsense").is_err());
    }
}
