---
sidebar_position: 3
---

# Phase 3: Active Health Checks

**Goal**: Proactive health monitoring instead of reactive failure detection.

:::tip Status: partially delivered
TCP and HTTP probes, automatic removal and return of backends, and connect retry are available and enabled by default. See [Failover](../internals/failover).
:::

## What Changed

| Situation | Before | Now |
|-----------|--------|-----|
| Backend dies | Kept receiving traffic until someone set `healthy=0` | Removed after 3 failed probes |
| Client connects before detection | Connection closed | Next backend is tried |
| Backend recovers | Manual | Returns after 2 successful probes |

## Health Check Types

| Type | Protocol | Check | Status |
|------|----------|-------|--------|
| **TCP** | L4 | Port open | Available |
| **HTTP** | L7 | GET returns 2xx | Available |
| **gRPC** | L7 | grpc.health.v1.Health | Planned |
| **Custom** | Any | User-defined script | Planned |

## Remaining Work

- **RTT-based routing**: Route to the fastest backend, using the latency already measured by the probes
- **Per-backend settings**: Today the probe type, path and intervals apply to all backends
- **Alerting integration**: Notify on health changes; today they are only logged

## Related

- [Failover](../internals/failover)
- [Roadmap Overview](../roadmap/)
- [Phase 2: Anycast BGP](./phase-2-anycast-bgp)
