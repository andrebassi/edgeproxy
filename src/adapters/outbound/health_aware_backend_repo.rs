//! Repositório de backends ciente da saúde medida.
//!
//! Decora outro `BackendRepository` e combina duas fontes: o `healthy` do banco (decisão do operador, serve para
//! drenar um nó) e o resultado da sonda ativa. O backend só recebe tráfego quando as duas concordam. Como o filtro
//! fica no repositório, balanceador, afinidade e DNS herdam o failover sem conhecer o health checker.

use crate::domain::entities::Backend;
use crate::domain::ports::BackendRepository;
use crate::infrastructure::HealthChecker;
use async_trait::async_trait;
use std::sync::Arc;

/// Decorador que aplica o resultado da sonda sobre os backends do repositório interno.
pub struct HealthAwareBackendRepository {
    inner: Arc<dyn BackendRepository>,
    checker: Arc<HealthChecker>,
}

impl HealthAwareBackendRepository {
    /// Cria o decorador. A sonda deve ler do repositório interno, nunca deste.
    pub fn new(inner: Arc<dyn BackendRepository>, checker: Arc<HealthChecker>) -> Self {
        Self { inner, checker }
    }

    /// Rebaixa o backend quando a sonda o reprova; nunca promove um que o operador desligou.
    async fn apply_probe(&self, mut backend: Backend) -> Backend {
        backend.healthy = backend.healthy && self.checker.is_healthy(&backend.id).await;
        backend
    }
}

#[async_trait]
impl BackendRepository for HealthAwareBackendRepository {
    async fn get_all(&self) -> Vec<Backend> {
        let mut backends = Vec::new();
        for backend in self.inner.get_all().await {
            backends.push(self.apply_probe(backend).await);
        }
        backends
    }

    async fn get_by_id(&self, id: &str) -> Option<Backend> {
        let backend = self.inner.get_by_id(id).await?;
        Some(self.apply_probe(backend).await)
    }

    async fn get_healthy(&self) -> Vec<Backend> {
        let mut backends = self.get_all().await;
        backends.retain(|backend| backend.healthy);
        backends
    }

    async fn get_version(&self) -> u64 {
        self.inner.get_version().await
    }
}

#[cfg(test)]
#[cfg_attr(coverage_nightly, coverage(off))]
mod tests {
    use super::*;
    use crate::adapters::outbound::SqliteBackendRepository;
    use crate::domain::value_objects::RegionCode;
    use crate::infrastructure::HealthCheckConfig;
    use std::time::Duration;
    use tokio::net::TcpListener;

    /// Backend local mínimo, com o `healthy` do banco escolhido pelo teste.
    fn create_backend(id: &str, port: u16, healthy: bool) -> Backend {
        Backend {
            id: id.to_string(),
            app: "web".to_string(),
            region: RegionCode::SouthAmerica,
            country: "BR".to_string(),
            wg_ip: "127.0.0.1".to_string(),
            port,
            healthy,
            weight: 1,
            soft_limit: 100,
            hard_limit: 200,
        }
    }

    /// Porta que ninguém escuta: reserva uma e solta em seguida.
    async fn closed_port() -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        listener.local_addr().unwrap().port()
    }

    /// Reduz a lista aos ids, que é o que os testes comparam.
    fn ids(backends: Vec<Backend>) -> Vec<String> {
        backends.into_iter().map(|backend| backend.id).collect()
    }

    /// A sonda rebaixa quem caiu, mas não religa quem o operador drenou.
    #[tokio::test]
    async fn test_probe_result_overrides_database_only_downwards() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let open_port = listener.local_addr().unwrap().port();
        let backends = vec![
            create_backend("up", open_port, true),
            create_backend("down", closed_port().await, true),
            create_backend("drained", open_port, false),
        ];
        let inner: Arc<dyn BackendRepository> =
            Arc::new(SqliteBackendRepository::with_backends(backends.clone()));
        let checker = Arc::new(HealthChecker::new(HealthCheckConfig {
            timeout: Duration::from_secs(1),
            unhealthy_threshold: 1,
            ..HealthCheckConfig::default()
        }));
        let repo = HealthAwareBackendRepository::new(inner, checker.clone());

        // Antes da primeira sonda vale só o banco.
        assert_eq!(ids(repo.get_healthy().await), vec!["up", "down"]);

        checker.check_round(backends).await;

        assert_eq!(ids(repo.get_healthy().await), vec!["up"]);
        assert_eq!(repo.get_all().await.len(), 3);
        assert!(repo.get_by_id("up").await.unwrap().healthy);
        assert!(!repo.get_by_id("down").await.unwrap().healthy);
        assert!(!repo.get_by_id("drained").await.unwrap().healthy);
        assert!(repo.get_by_id("missing").await.is_none());
        assert_eq!(repo.get_version().await, 1);
    }
}
