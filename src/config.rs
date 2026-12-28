use crate::infrastructure::{HealthCheckConfig, HealthCheckType};
use serde::Deserialize;
use std::time::Duration;

#[derive(Debug, Deserialize, Clone)]
pub struct Config {
    // Core proxy settings
    pub listen_addr: String,
    pub db_path: String,
    pub region: String,
    pub db_reload_secs: u64,
    pub geoip_path: Option<String>,
    pub binding_ttl_secs: u64,
    pub binding_gc_interval_secs: u64,
    pub debug: bool,

    // Sonda ativa dos backends (failover)
    pub health_check_enabled: bool,
    pub health_check_interval_secs: u64,
    pub health_check_timeout_secs: u64,
    /// `None` sonda por TCP; `Some(caminho)` faz GET HTTP e exige 2xx.
    pub health_check_http_path: Option<String>,
    pub health_healthy_threshold: u32,
    pub health_unhealthy_threshold: u32,

    // TLS settings
    pub tls_enabled: bool,
    pub tls_cert_path: Option<String>,
    pub tls_key_path: Option<String>,
    pub tls_listen_addr: Option<String>,

    // Auto-Discovery API settings
    pub api_enabled: bool,
    pub api_listen_addr: String,
    pub heartbeat_ttl_secs: u64,

    // DNS server settings
    pub dns_enabled: bool,
    pub dns_listen_addr: String,
    pub dns_domain: String,

    // Built-in replication settings
    pub replication_enabled: bool,
    pub replication_node_id: Option<String>,
    pub replication_gossip_addr: String,
    pub replication_transport_addr: String,
    pub replication_bootstrap_peers: Vec<String>,
    pub replication_db_path: String,
    pub replication_cluster_name: String,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            listen_addr: "0.0.0.0:8080".to_string(),
            db_path: "routing.db".to_string(),
            region: "sa".to_string(),
            db_reload_secs: 5,
            geoip_path: None,
            binding_ttl_secs: 600,
            binding_gc_interval_secs: 60,
            debug: false,
            health_check_enabled: true,
            health_check_interval_secs: 5,
            health_check_timeout_secs: 2,
            health_check_http_path: None,
            health_healthy_threshold: 2,
            health_unhealthy_threshold: 3,
            tls_enabled: false,
            tls_cert_path: None,
            tls_key_path: None,
            tls_listen_addr: None,
            api_enabled: false,
            api_listen_addr: "0.0.0.0:8081".to_string(),
            heartbeat_ttl_secs: 60,
            dns_enabled: false,
            dns_listen_addr: "0.0.0.0:5353".to_string(),
            dns_domain: "internal".to_string(),
            replication_enabled: false,
            replication_node_id: None,
            replication_gossip_addr: "0.0.0.0:4001".to_string(),
            replication_transport_addr: "0.0.0.0:4002".to_string(),
            replication_bootstrap_peers: Vec::new(),
            replication_db_path: "state.db".to_string(),
            replication_cluster_name: "edgeproxy".to_string(),
        }
    }
}

impl Config {
    /// Traduz as variáveis `EDGEPROXY_HEALTH_*` para a configuração da sonda.
    pub fn health_check_config(&self) -> HealthCheckConfig {
        HealthCheckConfig {
            // Intervalo zero faz o `tokio::time::interval` entrar em pânico.
            interval: Duration::from_secs(self.health_check_interval_secs.max(1)),
            timeout: Duration::from_secs(self.health_check_timeout_secs.max(1)),
            healthy_threshold: self.health_healthy_threshold,
            unhealthy_threshold: self.health_unhealthy_threshold,
            check_type: match &self.health_check_http_path {
                Some(path) => HealthCheckType::Http { path: path.clone() },
                None => HealthCheckType::Tcp,
            },
        }
    }
}

/// Lê uma variável numérica; ausente ou inválida, usa o padrão.
fn env_number<T: std::str::FromStr>(name: &str, default: T) -> T {
    std::env::var(name)
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(default)
}

/// Decide o caminho HTTP da sonda a partir de `EDGEPROXY_HEALTH_CHECK_TYPE` e `_PATH`.
///
/// Tipo desconhecido é erro de arranque: cair calado no TCP esconderia que a checagem pedida não está valendo.
fn load_health_check_http_path() -> anyhow::Result<Option<String>> {
    let check_type = std::env::var("EDGEPROXY_HEALTH_CHECK_TYPE").unwrap_or_else(|_| "tcp".to_string());
    match check_type.to_lowercase().as_str() {
        "tcp" => Ok(None),
        "http" => {
            let path = std::env::var("EDGEPROXY_HEALTH_CHECK_PATH").unwrap_or_else(|_| "/health".to_string());
            Ok(Some(format!("/{}", path.trim_start_matches('/'))))
        }
        other => anyhow::bail!("EDGEPROXY_HEALTH_CHECK_TYPE inválido: {other} (use tcp ou http)"),
    }
}

/// Monta a configuração a partir do ambiente; só falha quando um valor inválido mudaria o comportamento calado.
pub fn load_config() -> anyhow::Result<Config> {
    let listen_addr = std::env::var("EDGEPROXY_LISTEN_ADDR")
        .unwrap_or_else(|_| "0.0.0.0:8080".to_string());

    let db_path = std::env::var("EDGEPROXY_DB_PATH")
        .unwrap_or_else(|_| "routing.db".to_string());

    let region = std::env::var("EDGEPROXY_REGION")
        .unwrap_or_else(|_| "sa".to_string());

    let db_reload_secs = std::env::var("EDGEPROXY_DB_RELOAD_SECS")
        .unwrap_or_else(|_| "5".to_string())
        .parse()
        .unwrap_or(5);

    let geoip_path = std::env::var("EDGEPROXY_GEOIP_PATH").ok();

    let binding_ttl_secs = std::env::var("EDGEPROXY_BINDING_TTL_SECS")
        .unwrap_or_else(|_| "600".to_string())
        .parse()
        .unwrap_or(600);

    let binding_gc_interval_secs = std::env::var("EDGEPROXY_BINDING_GC_INTERVAL_SECS")
        .unwrap_or_else(|_| "60".to_string())
        .parse()
        .unwrap_or(60);

    let debug = std::env::var("DEBUG").is_ok();

    // Ligada por padrão: sem ela, backend caído só sai da rota quando alguém grava healthy=0 no banco
    let health_check_enabled = std::env::var("EDGEPROXY_HEALTH_CHECK_ENABLED")
        .map(|v| v == "1" || v.to_lowercase() == "true")
        .unwrap_or(true);
    let health_check_http_path = load_health_check_http_path()?;

    // TLS settings
    let tls_enabled = std::env::var("EDGEPROXY_TLS_ENABLED")
        .map(|v| v == "1" || v.to_lowercase() == "true")
        .unwrap_or(false);

    let tls_cert_path = std::env::var("EDGEPROXY_TLS_CERT").ok();
    let tls_key_path = std::env::var("EDGEPROXY_TLS_KEY").ok();
    let tls_listen_addr = std::env::var("EDGEPROXY_TLS_LISTEN_ADDR").ok();

    // Auto-Discovery API settings
    let api_enabled = std::env::var("EDGEPROXY_API_ENABLED")
        .map(|v| v == "1" || v.to_lowercase() == "true")
        .unwrap_or(false);

    let api_listen_addr = std::env::var("EDGEPROXY_API_LISTEN_ADDR")
        .unwrap_or_else(|_| "0.0.0.0:8081".to_string());

    let heartbeat_ttl_secs = std::env::var("EDGEPROXY_HEARTBEAT_TTL_SECS")
        .unwrap_or_else(|_| "60".to_string())
        .parse()
        .unwrap_or(60);

    // DNS server settings
    let dns_enabled = std::env::var("EDGEPROXY_DNS_ENABLED")
        .map(|v| v == "1" || v.to_lowercase() == "true")
        .unwrap_or(false);

    let dns_listen_addr = std::env::var("EDGEPROXY_DNS_LISTEN_ADDR")
        .unwrap_or_else(|_| "0.0.0.0:5353".to_string());

    let dns_domain = std::env::var("EDGEPROXY_DNS_DOMAIN")
        .unwrap_or_else(|_| "internal".to_string());

    // Built-in replication settings
    let replication_enabled = std::env::var("EDGEPROXY_REPLICATION_ENABLED")
        .map(|v| v == "1" || v.to_lowercase() == "true")
        .unwrap_or(false);

    let replication_node_id = std::env::var("EDGEPROXY_REPLICATION_NODE_ID").ok();

    let replication_gossip_addr = std::env::var("EDGEPROXY_REPLICATION_GOSSIP_ADDR")
        .unwrap_or_else(|_| "0.0.0.0:4001".to_string());

    let replication_transport_addr = std::env::var("EDGEPROXY_REPLICATION_TRANSPORT_ADDR")
        .unwrap_or_else(|_| "0.0.0.0:4002".to_string());

    let replication_bootstrap_peers = std::env::var("EDGEPROXY_REPLICATION_BOOTSTRAP_PEERS")
        .map(|v| v.split(',').map(|s| s.trim().to_string()).collect())
        .unwrap_or_default();

    let replication_db_path = std::env::var("EDGEPROXY_REPLICATION_DB_PATH")
        .unwrap_or_else(|_| "state.db".to_string());

    let replication_cluster_name = std::env::var("EDGEPROXY_REPLICATION_CLUSTER_NAME")
        .unwrap_or_else(|_| "edgeproxy".to_string());

    Ok(Config {
        listen_addr,
        db_path,
        region,
        db_reload_secs,
        geoip_path,
        binding_ttl_secs,
        binding_gc_interval_secs,
        debug,
        health_check_enabled,
        health_check_interval_secs: env_number("EDGEPROXY_HEALTH_CHECK_INTERVAL_SECS", 5),
        health_check_timeout_secs: env_number("EDGEPROXY_HEALTH_CHECK_TIMEOUT_SECS", 2),
        health_check_http_path,
        health_healthy_threshold: env_number("EDGEPROXY_HEALTH_HEALTHY_THRESHOLD", 2),
        health_unhealthy_threshold: env_number("EDGEPROXY_HEALTH_UNHEALTHY_THRESHOLD", 3),
        tls_enabled,
        tls_cert_path,
        tls_key_path,
        tls_listen_addr,
        api_enabled,
        api_listen_addr,
        heartbeat_ttl_secs,
        dns_enabled,
        dns_listen_addr,
        dns_domain,
        replication_enabled,
        replication_node_id,
        replication_gossip_addr,
        replication_transport_addr,
        replication_bootstrap_peers,
        replication_db_path,
        replication_cluster_name,
    })
}

#[cfg(test)]
#[cfg_attr(coverage_nightly, coverage(off))]
mod tests {
    use super::*;

    /// Serializa os testes deste módulo: variável de ambiente é do processo inteiro, e o cargo roda em paralelo.
    fn lock_env() -> std::sync::MutexGuard<'static, ()> {
        static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        // Um teste que falhou envenena o mutex; os demais não devem cair junto.
        ENV_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Sonda ligada sem configurar nada, e desligável.
    #[test]
    fn test_health_check_enabled_by_default() {
        let _env = lock_env();
        let cfg = load_config().unwrap();
        assert!(cfg.health_check_enabled);
        assert!(matches!(cfg.health_check_config().check_type, HealthCheckType::Tcp));

        std::env::set_var("EDGEPROXY_HEALTH_CHECK_ENABLED", "false");
        let cfg = load_config().unwrap();
        std::env::remove_var("EDGEPROXY_HEALTH_CHECK_ENABLED");
        assert!(!cfg.health_check_enabled);
    }

    /// Modo HTTP: caminho sem barra é corrigido, limiares são lidos e intervalo zero não derruba o proxy.
    #[test]
    fn test_health_check_http_settings() {
        let _env = lock_env();
        let vars = [
            ("EDGEPROXY_HEALTH_CHECK_TYPE", "HTTP"),
            ("EDGEPROXY_HEALTH_CHECK_PATH", "ready"),
            ("EDGEPROXY_HEALTH_CHECK_INTERVAL_SECS", "0"),
            ("EDGEPROXY_HEALTH_CHECK_TIMEOUT_SECS", "7"),
            ("EDGEPROXY_HEALTH_HEALTHY_THRESHOLD", "4"),
            ("EDGEPROXY_HEALTH_UNHEALTHY_THRESHOLD", "abc"),
        ];
        vars.iter().for_each(|(name, value)| std::env::set_var(name, value));
        let probe = load_config().map(|cfg| cfg.health_check_config());
        vars.iter().for_each(|(name, _)| std::env::remove_var(name));

        let probe = probe.unwrap();
        assert!(matches!(probe.check_type, HealthCheckType::Http { path } if path == "/ready"));
        assert_eq!(probe.interval, Duration::from_secs(1));
        assert_eq!(probe.timeout, Duration::from_secs(7));
        assert_eq!(probe.healthy_threshold, 4);
        assert_eq!(probe.unhealthy_threshold, 3); // valor inválido volta ao padrão
    }

    /// Tipo desconhecido impede o arranque.
    #[test]
    fn test_health_check_rejects_unknown_type() {
        let _env = lock_env();
        std::env::set_var("EDGEPROXY_HEALTH_CHECK_TYPE", "icmp");
        let result = load_config();
        std::env::remove_var("EDGEPROXY_HEALTH_CHECK_TYPE");
        assert!(result.unwrap_err().to_string().contains("icmp"));
    }

    #[test]
    fn test_default_config() {
        let cfg = Config::default();
        assert_eq!(cfg.listen_addr, "0.0.0.0:8080");
        assert_eq!(cfg.region, "sa");
        assert!(!cfg.tls_enabled);
        assert!(!cfg.api_enabled);
        assert!(!cfg.dns_enabled);
        assert!(!cfg.replication_enabled);
    }

    #[test]
    fn test_load_config_defaults() {
        let _env = lock_env();
        std::env::remove_var("EDGEPROXY_LISTEN_ADDR");
        std::env::remove_var("EDGEPROXY_REGION");

        let cfg = load_config().unwrap();
        assert_eq!(cfg.listen_addr, "0.0.0.0:8080");
        assert_eq!(cfg.region, "sa");
        assert_eq!(cfg.binding_ttl_secs, 600);
    }

    #[test]
    fn test_tls_config_disabled_by_default() {
        let _env = lock_env();
        std::env::remove_var("EDGEPROXY_TLS_ENABLED");
        let cfg = load_config().unwrap();
        assert!(!cfg.tls_enabled);
    }

    #[test]
    fn test_api_config_disabled_by_default() {
        let _env = lock_env();
        std::env::remove_var("EDGEPROXY_API_ENABLED");
        let cfg = load_config().unwrap();
        assert!(!cfg.api_enabled);
    }

    #[test]
    fn test_dns_config_disabled_by_default() {
        let _env = lock_env();
        std::env::remove_var("EDGEPROXY_DNS_ENABLED");
        let cfg = load_config().unwrap();
        assert!(!cfg.dns_enabled);
    }

    #[test]
    fn test_replication_config_disabled_by_default() {
        let _env = lock_env();
        std::env::remove_var("EDGEPROXY_REPLICATION_ENABLED");
        let cfg = load_config().unwrap();
        assert!(!cfg.replication_enabled);
    }

    #[test]
    fn test_config_clone() {
        let cfg = Config::default();
        let cloned = cfg.clone();
        assert_eq!(cfg.listen_addr, cloned.listen_addr);
        assert_eq!(cfg.region, cloned.region);
    }

    #[test]
    fn test_config_debug() {
        let cfg = Config::default();
        let debug_str = format!("{:?}", cfg);
        assert!(debug_str.contains("listen_addr"));
        assert!(debug_str.contains("0.0.0.0:8080"));
    }

    #[test]
    fn test_load_config_with_tls_enabled_true() {
        let _env = lock_env();
        std::env::set_var("EDGEPROXY_TLS_ENABLED", "true");
        let cfg = load_config().unwrap();
        assert!(cfg.tls_enabled);
        std::env::remove_var("EDGEPROXY_TLS_ENABLED");
    }

    #[test]
    fn test_load_config_with_tls_enabled_1() {
        let _env = lock_env();
        std::env::set_var("EDGEPROXY_TLS_ENABLED", "1");
        let cfg = load_config().unwrap();
        assert!(cfg.tls_enabled);
        std::env::remove_var("EDGEPROXY_TLS_ENABLED");
    }

    #[test]
    fn test_load_config_with_api_enabled_true() {
        let _env = lock_env();
        std::env::set_var("EDGEPROXY_API_ENABLED", "TRUE");
        let cfg = load_config().unwrap();
        assert!(cfg.api_enabled);
        std::env::remove_var("EDGEPROXY_API_ENABLED");
    }

    #[test]
    fn test_load_config_with_dns_enabled_true() {
        let _env = lock_env();
        std::env::set_var("EDGEPROXY_DNS_ENABLED", "1");
        let cfg = load_config().unwrap();
        assert!(cfg.dns_enabled);
        std::env::remove_var("EDGEPROXY_DNS_ENABLED");
    }

    #[test]
    fn test_load_config_with_replication_enabled() {
        let _env = lock_env();
        std::env::set_var("EDGEPROXY_REPLICATION_ENABLED", "true");
        std::env::set_var("EDGEPROXY_REPLICATION_NODE_ID", "pop-sa-1");
        std::env::set_var("EDGEPROXY_REPLICATION_BOOTSTRAP_PEERS", "peer1:4001,peer2:4001");
        let cfg = load_config().unwrap();
        assert!(cfg.replication_enabled);
        assert_eq!(cfg.replication_node_id, Some("pop-sa-1".to_string()));
        assert_eq!(cfg.replication_bootstrap_peers.len(), 2);
        std::env::remove_var("EDGEPROXY_REPLICATION_ENABLED");
        std::env::remove_var("EDGEPROXY_REPLICATION_NODE_ID");
        std::env::remove_var("EDGEPROXY_REPLICATION_BOOTSTRAP_PEERS");
    }

    #[test]
    fn test_load_config_with_custom_listen_addr() {
        let _env = lock_env();
        std::env::set_var("EDGEPROXY_LISTEN_ADDR", "127.0.0.1:9000");
        let cfg = load_config().unwrap();
        assert_eq!(cfg.listen_addr, "127.0.0.1:9000");
        std::env::remove_var("EDGEPROXY_LISTEN_ADDR");
    }

    #[test]
    fn test_load_config_with_custom_db_path() {
        let _env = lock_env();
        std::env::set_var("EDGEPROXY_DB_PATH", "/tmp/test.db");
        let cfg = load_config().unwrap();
        assert_eq!(cfg.db_path, "/tmp/test.db");
        std::env::remove_var("EDGEPROXY_DB_PATH");
    }

    #[test]
    fn test_load_config_with_custom_region() {
        let _env = lock_env();
        std::env::set_var("EDGEPROXY_REGION", "eu");
        let cfg = load_config().unwrap();
        assert_eq!(cfg.region, "eu");
        std::env::remove_var("EDGEPROXY_REGION");
    }

    #[test]
    fn test_load_config_with_geoip_path() {
        let _env = lock_env();
        std::env::set_var("EDGEPROXY_GEOIP_PATH", "/path/to/GeoLite2.mmdb");
        let cfg = load_config().unwrap();
        assert_eq!(cfg.geoip_path, Some("/path/to/GeoLite2.mmdb".to_string()));
        std::env::remove_var("EDGEPROXY_GEOIP_PATH");
    }

    #[test]
    fn test_load_config_with_debug() {
        let _env = lock_env();
        std::env::set_var("DEBUG", "1");
        let cfg = load_config().unwrap();
        assert!(cfg.debug);
        std::env::remove_var("DEBUG");
    }

    #[test]
    fn test_load_config_with_tls_paths() {
        let _env = lock_env();
        std::env::set_var("EDGEPROXY_TLS_CERT", "/path/to/cert.pem");
        std::env::set_var("EDGEPROXY_TLS_KEY", "/path/to/key.pem");
        std::env::set_var("EDGEPROXY_TLS_LISTEN_ADDR", "0.0.0.0:8443");
        let cfg = load_config().unwrap();
        assert_eq!(cfg.tls_cert_path, Some("/path/to/cert.pem".to_string()));
        assert_eq!(cfg.tls_key_path, Some("/path/to/key.pem".to_string()));
        assert_eq!(cfg.tls_listen_addr, Some("0.0.0.0:8443".to_string()));
        std::env::remove_var("EDGEPROXY_TLS_CERT");
        std::env::remove_var("EDGEPROXY_TLS_KEY");
        std::env::remove_var("EDGEPROXY_TLS_LISTEN_ADDR");
    }

    #[test]
    fn test_load_config_with_api_settings() {
        let _env = lock_env();
        std::env::set_var("EDGEPROXY_API_LISTEN_ADDR", "0.0.0.0:9081");
        std::env::set_var("EDGEPROXY_HEARTBEAT_TTL_SECS", "120");
        let cfg = load_config().unwrap();
        assert_eq!(cfg.api_listen_addr, "0.0.0.0:9081");
        assert_eq!(cfg.heartbeat_ttl_secs, 120);
        std::env::remove_var("EDGEPROXY_API_LISTEN_ADDR");
        std::env::remove_var("EDGEPROXY_HEARTBEAT_TTL_SECS");
    }

    #[test]
    fn test_load_config_with_dns_settings() {
        let _env = lock_env();
        std::env::set_var("EDGEPROXY_DNS_LISTEN_ADDR", "0.0.0.0:5354");
        std::env::set_var("EDGEPROXY_DNS_DOMAIN", "edge.local");
        let cfg = load_config().unwrap();
        assert_eq!(cfg.dns_listen_addr, "0.0.0.0:5354");
        assert_eq!(cfg.dns_domain, "edge.local");
        std::env::remove_var("EDGEPROXY_DNS_LISTEN_ADDR");
        std::env::remove_var("EDGEPROXY_DNS_DOMAIN");
    }

    #[test]
    fn test_load_config_with_binding_settings() {
        let _env = lock_env();
        std::env::set_var("EDGEPROXY_BINDING_TTL_SECS", "1200");
        std::env::set_var("EDGEPROXY_BINDING_GC_INTERVAL_SECS", "120");
        let cfg = load_config().unwrap();
        assert_eq!(cfg.binding_ttl_secs, 1200);
        assert_eq!(cfg.binding_gc_interval_secs, 120);
        std::env::remove_var("EDGEPROXY_BINDING_TTL_SECS");
        std::env::remove_var("EDGEPROXY_BINDING_GC_INTERVAL_SECS");
    }

    #[test]
    fn test_load_config_with_db_reload() {
        let _env = lock_env();
        std::env::set_var("EDGEPROXY_DB_RELOAD_SECS", "30");
        let cfg = load_config().unwrap();
        assert_eq!(cfg.db_reload_secs, 30);
        std::env::remove_var("EDGEPROXY_DB_RELOAD_SECS");
    }

    #[test]
    fn test_load_config_parse_error_uses_default() {
        let _env = lock_env();
        std::env::set_var("EDGEPROXY_DB_RELOAD_SECS", "not_a_number");
        let cfg = load_config().unwrap();
        assert_eq!(cfg.db_reload_secs, 5); // default
        std::env::remove_var("EDGEPROXY_DB_RELOAD_SECS");
    }
}
