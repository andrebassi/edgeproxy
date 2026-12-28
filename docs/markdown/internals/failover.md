---
sidebar_position: 3
---

# Failover

This document explains how edgeProxy detects a failed backend, keeps clients connected while detection is still in progress, and brings the backend back once it recovers.

## Overview

Failover is built from two mechanisms that cover each other's blind spot:

| Mechanism | When it acts | What it solves |
|-----------|--------------|----------------|
| **Connect retry** | On every new connection | The backend just died and nobody has noticed yet |
| **Active health check** | Every few seconds, in the background | Stops sending clients to a backend that is known to be down |

Either one alone is not enough. With only the health check, every client that arrives before the probe notices the failure gets an error. With only the retry, every new client pays for a failed attempt for as long as the backend stays down.

Both are **enabled by default** and need no configuration.

![Failover Flow](/img/failover-flow.svg)

## Why a Dead Backend Attracts Traffic

It helps to understand the problem before the solution. The load balancer picks the **lowest** score:

```
score = geo_score * 100 + (load_factor / weight)
load_factor = current_connections / soft_limit
```

A backend that just crashed has zero connections, so its `load_factor` is 0: the best possible score in its geo tier. Without failover, the balancer would keep choosing the dead backend **because** it is dead. That is why the failed backend has to be explicitly excluded from the next choice.

## Connect Retry

Implemented in `adapters/inbound/backend_connector.rs` and shared by the TCP and TLS servers:

```rust
while failed_ids.len() < MAX_CONNECT_ATTEMPTS {
    // Best backend, ignoring those that already failed for this client
    let backend = service
        .resolve_backend_excluding(client_ip, client_geo.clone(), &failed_ids)
        .await?;

    match timeout(CONNECT_TIMEOUT, TcpStream::connect(backend.socket_addr())).await {
        Ok(Ok(stream)) => return Some(/* connection */),
        _ => {
            service.clear_binding(client_ip).await; // affinity must not send the client back
            failed_ids.push(backend.id);
        }
    }
}
```

| Limit | Value | Reason |
|-------|-------|--------|
| `CONNECT_TIMEOUT` | 3 seconds | A powered-off server neither answers nor refuses. Without a cap, the client would wait for the OS timeout, which exceeds a minute |
| `MAX_CONNECT_ATTEMPTS` | 3 backends | Bounds the total wait to 9 seconds when a whole region is down |

### Two Kinds of Failure

| Failure | What the proxy sees | Extra latency for the client |
|---------|---------------------|------------------------------|
| Process died, server is up | Connection refused | Practically none |
| Server off, network cut, firewall drop | Silence | Up to 3 seconds per attempt |

## Active Health Check

Implemented in `infrastructure/health_checker.rs`. On every round, all backends are probed **in parallel**, so one silent backend does not delay the detection of the others.

### State Transitions

```
              3 consecutive failures
  Healthy ─────────────────────────────► Unhealthy
     ▲                                       │
     └───────────────────────────────────────┘
              2 consecutive successes
```

The thresholds prevent *flapping*: a single lost packet does not take a backend out, and a single lucky answer does not bring it back.

### Detection Time

```
detection ≈ interval × unhealthy_threshold = 5s × 3 = 15s
recovery  ≈ interval × healthy_threshold   = 5s × 2 = 10s
```

During those 15 seconds the connect retry protects the clients.

### Probe Types

| Type | Healthy when | Use when |
|------|--------------|----------|
| `tcp` (default) | The port accepts a connection | Any TCP service |
| `http` | `GET` on the path returns 2xx | The process can be up but unable to serve, e.g. it lost its database |

:::note
The HTTP probe speaks plain HTTP to the backend's own port. For backends that expect TLS on that port, use `tcp`.
:::

## Two Sources of Truth

A backend receives traffic only when **both** sources agree:

| `healthy` in `routing.db` | Probe result | Receives traffic? |
|---------------------------|--------------|-------------------|
| `1` | Passing | Yes |
| `1` | Failing | No, returns automatically |
| `0` | Passing | No, it was drained by the operator |
| `0` | Failing | No |

The probe **never writes** to `routing.db`. The `healthy` column belongs to the operator and works as a manual switch: use it to drain a backend before maintenance, without the health check putting it back.

### Where the Two Meet

`HealthAwareBackendRepository` is a decorator over `BackendRepository`:

```rust
// adapters/outbound/health_aware_backend_repo.rs
async fn apply_probe(&self, mut backend: Backend) -> Backend {
    backend.healthy = backend.healthy && self.checker.is_healthy(&backend.id).await;
    backend
}
```

Since the filter lives in the repository, the load balancer, client affinity and the DNS server all inherit failover without knowing that a health checker exists. The probe itself reads the **undecorated** repository; if it read the filtered one, a backend that failed would never be probed again and could never return.

## Configuration

| Variable | Default | Description |
|----------|---------|-------------|
| `EDGEPROXY_HEALTH_CHECK_ENABLED` | `true` | Enable active health checks |
| `EDGEPROXY_HEALTH_CHECK_INTERVAL_SECS` | `5` | Interval between rounds (minimum 1) |
| `EDGEPROXY_HEALTH_CHECK_TIMEOUT_SECS` | `2` | Timeout per probe (minimum 1) |
| `EDGEPROXY_HEALTH_CHECK_TYPE` | `tcp` | Probe type: `tcp` or `http`. Any other value stops startup |
| `EDGEPROXY_HEALTH_CHECK_PATH` | `/health` | Path for the HTTP probe |
| `EDGEPROXY_HEALTH_HEALTHY_THRESHOLD` | `2` | Consecutive successes to return |
| `EDGEPROXY_HEALTH_UNHEALTHY_THRESHOLD` | `3` | Consecutive failures to leave |

The connect retry is always on and has no variables.

## Example: Two Servers

The smallest useful setup, one proxy in front of two servers in the same country:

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

What happens when `vps-a` goes down and comes back:

| Moment | `vps-a` | New clients | Clients bound to `vps-a` |
|--------|---------|-------------|--------------------------|
| Normal | Healthy | Lowest score | `vps-a` |
| First seconds | Down, not yet detected | Retry lands on `vps-b` | Retry lands on `vps-b`, binding moves |
| After ~15s | Unhealthy | Straight to `vps-b` | Straight to `vps-b` |
| Recovered, after ~10s | Healthy | Lowest score again | Stay on `vps-b` |

The last cell is intentional: [client affinity](./client-affinity) keeps a client where its session is. The client only moves when the binding expires or `vps-b` fails.

:::info How load is distributed
The balancer compares **simultaneous** connections. When both servers are idle the scores tie and the first one in the list wins. With short-lived, sparse connections most traffic therefore goes to the first server; distribution evens out as concurrency grows.
:::

## Limits

- **Established connections are not migrated.** If a backend dies mid-transfer, that connection drops. An L4 proxy does not know what was already processed and cannot safely replay it; the client reconnects and lands on a healthy backend.
- **The proxy itself is a single point of failure.** Failover protects the backends. To protect the proxy, run at least two instances behind a floating IP, DNS with health checks, or [Anycast](../roadmap/phase-2-anycast-bgp).
- **Each proxy probes on its own.** Health state is not shared between POPs, which is desirable: a backend may be reachable from one POP and not from another.
- **Health state lives in memory.** After a restart every backend starts as healthy until probed; the connect retry covers that window.

## Verifying

The end-to-end test kills and restarts backends with the proxy running, over TCP and TLS, with one IPv4 and one IPv6 backend. It does not touch your `routing.db`:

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

State changes and failed attempts are logged at the default level:

```
WARN  backend vps-a is now unhealthy: connection failed: Connection refused
INFO  backend vps-a is now healthy
WARN  failed to connect to backend vps-a at 10.50.1.1:8080: connect timeout
ERROR no backend available for 203.0.113.7 (failed: ["vps-a", "vps-b"])
```

| Symptom | Likely cause |
|---------|--------------|
| Every backend becomes unhealthy in `http` mode | The path does not return 2xx, or the port expects TLS |
| Backend is up but never receives traffic | `healthy = 0` or `deleted = 1` in `routing.db` |
| Backend alternates between healthy and unhealthy | Probe timeout too short for the network latency |
| `no such column: country` | Database created by an old schema, see [Database Schema](../configuration/database-schema#upgrading-an-existing-database) |

## Next Steps

- [Load Balancer](./load-balancer) - How the best backend is chosen
- [Client Affinity](./client-affinity) - Why clients stay on the same backend
- [Environment Variables](../configuration/environment-variables) - All options
