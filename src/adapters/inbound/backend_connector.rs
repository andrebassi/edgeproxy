//! Conexão ao backend com failover, comum aos servidores TCP e TLS.
//!
//! A sonda ativa leva alguns segundos para reprovar um backend. Nesse intervalo, quem cobre o cliente é este módulo:
//! se a conexão falha, tenta o próximo melhor backend antes de desistir. Só cobre a abertura da conexão; depois que
//! os bytes começam a passar, um proxy L4 não tem como repetir o pedido.

use crate::application::ProxyService;
use crate::domain::entities::{Backend, GeoInfo};
use std::net::IpAddr;
use std::time::{Duration, Instant};
use tokio::net::TcpStream;

/// Tempo máximo por tentativa. VPS desligada não responde nem recusa: sem este teto o cliente esperaria o timeout do
/// sistema operacional, que passa de um minuto.
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);

/// Quantos backends tentar por cliente. Limita a espera quando a região inteira caiu.
pub const MAX_CONNECT_ATTEMPTS: usize = 3;

/// Conexão aberta com o backend escolhido.
pub struct BackendConnection {
    pub backend: Backend,
    pub stream: TcpStream,
    pub rtt_ms: u64,
}

/// Desliga o algoritmo de Nagle, para o sistema não segurar pacotes pequenos à espera do ACK anterior.
///
/// Sem isto, uma resposta repassada em dois pedaços pequenos espera cerca de 40 ms, o ACK atrasado do outro lado.
/// Vale para as duas pontas: o proxy só repassa bytes e não tem o que ganhar juntando pacotes.
pub fn disable_nagle(stream: &TcpStream) {
    // Falha aqui só custa latência; não justifica derrubar a conexão.
    if let Err(e) = stream.set_nodelay(true) {
        tracing::debug!("failed to set TCP_NODELAY: {}", e);
    }
}

/// Abre conexão com o melhor backend, passando ao próximo quando a tentativa falha.
///
/// Devolve `None` quando não há backend disponível ou quando todas as tentativas falharam.
pub async fn connect_with_failover(
    service: &ProxyService,
    client_ip: IpAddr,
    client_geo: Option<GeoInfo>,
    connect_timeout: Duration,
) -> Option<BackendConnection> {
    let mut failed_ids: Vec<String> = Vec::new();

    while failed_ids.len() < MAX_CONNECT_ATTEMPTS {
        let Some(backend) = service
            .resolve_backend_excluding(client_ip, client_geo.clone(), &failed_ids)
            .await
        else {
            break;
        };
        let backend_addr = backend.socket_addr();
        tracing::debug!("proxying {} -> {} ({})", client_ip, backend.id, backend_addr);

        let started_at = Instant::now();
        let error = match tokio::time::timeout(connect_timeout, TcpStream::connect(&backend_addr)).await {
            Ok(Ok(stream)) => {
                let rtt_ms = started_at.elapsed().as_millis() as u64;
                disable_nagle(&stream);
                return Some(BackendConnection { backend, stream, rtt_ms });
            }
            Ok(Err(e)) => e.to_string(),
            Err(_) => "connect timeout".to_string(),
        };

        tracing::warn!("failed to connect to backend {} at {}: {}", backend.id, backend_addr, error);
        // Sem isto, a próxima conexão do cliente voltaria ao backend que acabou de falhar.
        service.clear_binding(client_ip).await;
        failed_ids.push(backend.id);
    }

    tracing::error!("no backend available for {} (failed: {:?})", client_ip, failed_ids);
    None
}

#[cfg(test)]
#[cfg_attr(coverage_nightly, coverage(off))]
mod tests {
    use super::*;
    use crate::adapters::outbound::{
        DashMapBindingRepository, DashMapMetricsStore, SqliteBackendRepository,
    };
    use crate::domain::value_objects::RegionCode;
    use std::sync::Arc;
    use tokio::net::TcpListener;

    /// Backends iguais em tudo, menos id e endereço: o balanceador empata e segue a ordem da lista.
    fn create_backend(id: &str, ip: &str, port: u16) -> Backend {
        Backend {
            id: id.to_string(),
            app: "web".to_string(),
            region: RegionCode::SouthAmerica,
            country: "BR".to_string(),
            wg_ip: ip.to_string(),
            port,
            healthy: true,
            weight: 1,
            soft_limit: 100,
            hard_limit: 200,
        }
    }

    /// Serviço com os adapters reais em memória, sem GeoIP.
    fn create_service(backends: Vec<Backend>) -> ProxyService {
        ProxyService::new(
            Arc::new(SqliteBackendRepository::with_backends(backends)),
            Arc::new(DashMapBindingRepository::new()),
            None,
            Arc::new(DashMapMetricsStore::new()),
            RegionCode::SouthAmerica,
        )
    }

    /// Porta que ninguém escuta: reserva uma e solta em seguida.
    async fn closed_port() -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        listener.local_addr().unwrap().port()
    }

    /// Cliente fora do loopback.
    fn client_ip() -> IpAddr {
        "192.168.1.1".parse().unwrap()
    }

    /// Conexão recusada: atende pelo próximo e o cliente não volta ao morto na conexão seguinte.
    #[tokio::test]
    async fn test_refused_backend_fails_over_and_rebinds_client() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let open_port = listener.local_addr().unwrap().port();
        let service = create_service(vec![
            create_backend("dead", "127.0.0.1", closed_port().await),
            create_backend("alive", "127.0.0.1", open_port),
        ]);

        let connection = connect_with_failover(&service, client_ip(), None, CONNECT_TIMEOUT)
            .await
            .unwrap();

        assert_eq!(connection.backend.id, "alive");
        // O cliente fica preso ao backend que atendeu, não volta ao morto.
        let bound = service.resolve_backend_with_geo(client_ip(), None).await.unwrap();
        assert_eq!(bound.id, "alive");
    }

    /// Conexão com o backend sai sem Nagle; o padrão do sistema é com, por isso a conferência do controle.
    #[tokio::test]
    async fn test_backend_stream_has_nodelay() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let service = create_service(vec![create_backend("alive", "127.0.0.1", addr.port())]);

        let untouched = TcpStream::connect(addr).await.unwrap();
        assert!(!untouched.nodelay().unwrap());

        let connection = connect_with_failover(&service, client_ip(), None, CONNECT_TIMEOUT)
            .await
            .unwrap();
        assert!(connection.stream.nodelay().unwrap());
    }

    /// VPS desligada não recusa, só silencia: o teto por tentativa é o que destrava o cliente.
    #[tokio::test]
    async fn test_silent_backend_times_out_and_fails_over() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let open_port = listener.local_addr().unwrap().port();
        // Endereço não roteável: a conexão fica sem resposta, como numa VPS desligada.
        let service = create_service(vec![
            create_backend("silent", "10.255.255.1", 80),
            create_backend("alive", "127.0.0.1", open_port),
        ]);

        let connection =
            connect_with_failover(&service, client_ip(), None, Duration::from_millis(200))
                .await
                .unwrap();

        assert_eq!(connection.backend.id, "alive");
    }

    /// O limite de tentativas vale mesmo havendo um backend bom depois dele.
    #[tokio::test]
    async fn test_gives_up_after_max_attempts() {
        let port = closed_port().await;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let open_port = listener.local_addr().unwrap().port();
        let mut backends: Vec<Backend> = (0..MAX_CONNECT_ATTEMPTS)
            .map(|index| create_backend(&format!("dead-{index}"), "127.0.0.1", port))
            .collect();
        backends.push(create_backend("beyond-limit", "127.0.0.1", open_port));
        let service = create_service(backends);

        let connection = connect_with_failover(&service, client_ip(), None, CONNECT_TIMEOUT).await;

        assert!(connection.is_none());
    }

    /// Sem ninguém vivo, desiste em vez de repetir o mesmo backend.
    #[tokio::test]
    async fn test_returns_none_when_all_backends_fail() {
        let service = create_service(vec![create_backend("dead", "127.0.0.1", closed_port().await)]);

        let connection = connect_with_failover(&service, client_ip(), None, CONNECT_TIMEOUT).await;

        assert!(connection.is_none());
    }
}
