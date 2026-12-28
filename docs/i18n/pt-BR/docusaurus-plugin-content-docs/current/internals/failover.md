---
sidebar_position: 3
---

# Failover

Este documento explica como o edgeProxy detecta um backend que caiu, mantém os clientes atendidos enquanto a detecção ainda não terminou e devolve o backend à rota quando ele se recupera.

## Visão Geral

O failover é feito de dois mecanismos, e cada um cobre o ponto cego do outro:

| Mecanismo | Quando age | O que resolve |
|-----------|------------|---------------|
| **Retry de conexão** | Em toda conexão nova | O backend acabou de cair e ninguém percebeu ainda |
| **Health check ativo** | A cada poucos segundos, em background | Para de mandar clientes a um backend que já se sabe fora do ar |

Um só não basta. Apenas com o health check, todo cliente que chega antes de a sonda notar a queda recebe erro. Apenas com o retry, todo cliente novo paga por uma tentativa perdida enquanto o backend estiver fora.

Os dois vêm **habilitados por padrão** e não exigem configuração.

![Fluxo de Failover](/img/failover-flow.svg)

## Por que um Backend Morto Atrai Tráfego

Vale entender o problema antes da solução. O load balancer escolhe a **menor** pontuação:

```
score = geo_score * 100 + (load_factor / weight)
load_factor = conexões_atuais / soft_limit
```

Um backend que acabou de cair tem zero conexões, logo seu `load_factor` é 0: a melhor pontuação possível na sua faixa geográfica. Sem failover, o balanceador continuaria escolhendo o backend morto **porque** ele está morto. É por isso que quem falhou precisa ser excluído explicitamente da próxima escolha.

## Retry de Conexão

Implementado em `adapters/inbound/backend_connector.rs` e compartilhado pelos servidores TCP e TLS:

```rust
while failed_ids.len() < MAX_CONNECT_ATTEMPTS {
    // Melhor backend, ignorando os que já falharam para este cliente
    let backend = service
        .resolve_backend_excluding(client_ip, client_geo.clone(), &failed_ids)
        .await?;

    match timeout(CONNECT_TIMEOUT, TcpStream::connect(backend.socket_addr())).await {
        Ok(Ok(stream)) => return Some(/* conexão */),
        _ => {
            service.clear_binding(client_ip).await; // a afinidade não pode devolver o cliente
            failed_ids.push(backend.id);
        }
    }
}
```

| Limite | Valor | Motivo |
|--------|-------|--------|
| `CONNECT_TIMEOUT` | 3 segundos | Um servidor desligado não responde nem recusa. Sem esse teto, o cliente esperaria o timeout do sistema operacional, que passa de um minuto |
| `MAX_CONNECT_ATTEMPTS` | 3 backends | Limita a espera total a 9 segundos quando uma região inteira caiu |

### Dois Tipos de Falha

| Falha | O que o proxy vê | Latência extra para o cliente |
|-------|------------------|-------------------------------|
| O processo morreu, o servidor está de pé | Conexão recusada | Praticamente nenhuma |
| Servidor desligado, rede cortada, firewall descartando | Silêncio | Até 3 segundos por tentativa |

## Health Check Ativo

Implementado em `infrastructure/health_checker.rs`. A cada rodada, todos os backends são sondados **em paralelo**, para que um backend mudo não atrase a detecção dos demais.

### Transições de Estado

```
              3 falhas consecutivas
  Saudável ────────────────────────────► Não saudável
     ▲                                       │
     └───────────────────────────────────────┘
              2 sucessos consecutivos
```

Os limiares evitam *flapping*: um único pacote perdido não tira o backend da rota, e uma única resposta de sorte não o traz de volta.

### Tempo de Detecção

```
detecção    ≈ intervalo × unhealthy_threshold = 5s × 3 = 15s
recuperação ≈ intervalo × healthy_threshold   = 5s × 2 = 10s
```

Durante esses 15 segundos, quem protege os clientes é o retry de conexão.

### Tipos de Sonda

| Tipo | Saudável quando | Use quando |
|------|-----------------|------------|
| `tcp` (padrão) | A porta aceita conexão | Qualquer serviço TCP |
| `http` | O `GET` no path retorna 2xx | O processo pode estar de pé sem conseguir atender, por exemplo sem o banco |

:::note
A sonda HTTP fala HTTP puro com a própria porta do backend. Para backends que esperam TLS nessa porta, use `tcp`.
:::

## Duas Fontes de Verdade

Um backend só recebe tráfego quando **as duas** fontes concordam:

| `healthy` no `routing.db` | Resultado da sonda | Recebe tráfego? |
|---------------------------|--------------------|-----------------|
| `1` | Passando | Sim |
| `1` | Falhando | Não, volta sozinho |
| `0` | Passando | Não, foi drenado pelo operador |
| `0` | Falhando | Não |

A sonda **nunca escreve** no `routing.db`. A coluna `healthy` pertence ao operador e funciona como chave manual: use-a para drenar um backend antes de uma manutenção, sem que o health check o recoloque na rota.

### Onde as Duas se Encontram

O `HealthAwareBackendRepository` é um decorator sobre o `BackendRepository`:

```rust
// adapters/outbound/health_aware_backend_repo.rs
async fn apply_probe(&self, mut backend: Backend) -> Backend {
    backend.healthy = backend.healthy && self.checker.is_healthy(&backend.id).await;
    backend
}
```

Como o filtro mora no repositório, o load balancer, a afinidade de cliente e o servidor DNS herdam o failover sem saber que existe um health checker. Já a sonda lê o repositório **sem** o decorator; se lesse o filtrado, um backend reprovado nunca mais seria sondado e não teria como voltar.

## Configuração

| Variável | Padrão | Descrição |
|----------|--------|-----------|
| `EDGEPROXY_HEALTH_CHECK_ENABLED` | `true` | Habilitar health checks ativos |
| `EDGEPROXY_HEALTH_CHECK_INTERVAL_SECS` | `5` | Intervalo entre rodadas (mínimo 1) |
| `EDGEPROXY_HEALTH_CHECK_TIMEOUT_SECS` | `2` | Timeout por sonda (mínimo 1) |
| `EDGEPROXY_HEALTH_CHECK_TYPE` | `tcp` | Tipo de sonda: `tcp` ou `http`. Outro valor impede o startup |
| `EDGEPROXY_HEALTH_CHECK_PATH` | `/health` | Path da sonda HTTP |
| `EDGEPROXY_HEALTH_HEALTHY_THRESHOLD` | `2` | Sucessos consecutivos para voltar |
| `EDGEPROXY_HEALTH_UNHEALTHY_THRESHOLD` | `3` | Falhas consecutivas para sair |

O retry de conexão está sempre ligado e não tem variáveis.

## Exemplo: Dois Servidores {#example-two-servers}

O menor arranjo útil, um proxy na frente de dois servidores no mesmo país:

```bash
task db:init
sqlite3 routing.db "DELETE FROM backends;
INSERT INTO backends (id, app, region, country, wg_ip, port, healthy, weight, soft_limit, hard_limit) VALUES
  ('vps-a', 'web', 'sa', 'BR', '10.50.1.1', 8080, 1, 1, 100, 200),
  ('vps-b', 'web', 'sa', 'BR', '10.50.1.2', 8080, 1, 1, 100, 200);"

EDGEPROXY_REGION=sa \
EDGEPROXY_HEALTH_CHECK_TYPE=http \
EDGEPROXY_HEALTH_CHECK_PATH=/health \
./target/release/edge-proxy
```

O que acontece quando o `vps-a` cai e depois volta:

| Momento | `vps-a` | Clientes novos | Clientes vinculados ao `vps-a` |
|---------|---------|----------------|--------------------------------|
| Normal | Saudável | Menor pontuação | `vps-a` |
| Primeiros segundos | Fora, ainda não detectado | O retry leva ao `vps-b` | O retry leva ao `vps-b` e o binding muda |
| Após ~15s | Não saudável | Direto ao `vps-b` | Direto ao `vps-b` |
| Recuperado, após ~10s | Saudável | Menor pontuação de novo | Continuam no `vps-b` |

A última célula é intencional: a [afinidade de cliente](./client-affinity) mantém o cliente onde está a sessão dele. Ele só muda quando o binding expira ou quando o `vps-b` falha.

:::info Como a carga se distribui
O balanceador compara conexões **simultâneas**. Com os dois servidores ociosos, a pontuação empata e vence o primeiro da lista. Por isso, com conexões curtas e esparsas, a maior parte do tráfego vai para o primeiro servidor; a distribuição se equilibra conforme a concorrência cresce.
:::

## Limites {#limits}

- **Conexões já estabelecidas não migram.** Se o backend cai no meio de uma transferência, aquela conexão se perde. Um proxy L4 não sabe o que já foi processado e não pode repetir com segurança; o cliente reconecta e cai num backend saudável.
- **O próprio proxy é um ponto único de falha.** O failover protege os backends. Para proteger o proxy, rode ao menos duas instâncias atrás de um IP flutuante, de DNS com health check ou de [Anycast](../roadmap/phase-2-anycast-bgp).
- **Cada proxy sonda por conta própria.** O estado de saúde não é compartilhado entre POPs, e isso é desejável: um backend pode ser alcançável de um POP e não de outro.
- **O estado de saúde vive em memória.** Após um restart, todo backend começa saudável até ser sondado; o retry de conexão cobre essa janela.

## Verificando

O teste ponta a ponta derruba e religa backends com o proxy no ar, por TCP e TLS, com um backend IPv4 e outro IPv6. Ele não toca no seu `routing.db`:

```bash
task local:failover
```

```
OK    as duas de pé: 5/5 em vps-a
OK    vps-a caiu, sonda ainda não viu (TCP): 10/10 em vps-b
OK    vps-a caiu (TLS): 5/5 em vps-b
OK    vps-a voltou, afinidade mantém o cliente: 5/5 em vps-b
OK    vps-b caiu, vps-a assume: 10/10 em vps-a
OK    as duas fora: 2/2 em none
Failover aprovado.
```

## Troubleshooting

Mudanças de estado e tentativas perdidas são registradas no nível de log padrão:

```
WARN  backend vps-a is now unhealthy: connection failed: Connection refused
INFO  backend vps-a is now healthy
WARN  failed to connect to backend vps-a at 10.50.1.1:8080: connect timeout
ERROR no backend available for 203.0.113.7 (failed: ["vps-a", "vps-b"])
```

| Sintoma | Causa provável |
|---------|----------------|
| Todos os backends ficam não saudáveis no modo `http` | O path não retorna 2xx, ou a porta espera TLS |
| O backend está de pé mas nunca recebe tráfego | `healthy = 0` ou `deleted = 1` no `routing.db` |
| O backend alterna entre saudável e não saudável | Timeout da sonda curto demais para a latência da rede |
| `no such column: country` | Banco criado por um schema antigo, veja [Schema do Banco de Dados](../configuration/database-schema#atualizando-um-banco-existente) |

## Próximos Passos

- [Load Balancer](./load-balancer) - Como o melhor backend é escolhido
- [Afinidade de Cliente](./client-affinity) - Por que o cliente permanece no mesmo backend
- [Variáveis de Ambiente](../configuration/environment-variables) - Todas as opções
