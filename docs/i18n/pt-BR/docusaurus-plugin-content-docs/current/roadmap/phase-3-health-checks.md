---
sidebar_position: 3
---

# Fase 3: Health Checks Ativos

**Objetivo**: Monitoramento proativo de saúde ao invés de detecção reativa de falhas.

:::tip Status: entregue em parte
Sondas TCP e HTTP, retirada e retorno automáticos de backends e retry de conexão estão disponíveis e habilitados por padrão. Veja [Failover](../internals/failover).
:::

## O que Mudou

| Situação | Antes | Agora |
|----------|-------|-------|
| O backend cai | Continuava recebendo tráfego até alguém definir `healthy=0` | Sai da rota após 3 sondas com falha |
| O cliente conecta antes da detecção | Conexão encerrada | O próximo backend é tentado |
| O backend se recupera | Manual | Volta após 2 sondas com sucesso |

## Tipos de Health Check

| Tipo | Protocolo | Verificação | Status |
|------|-----------|-------------|--------|
| **TCP** | L4 | Porta aberta | Disponível |
| **HTTP** | L7 | GET retorna 2xx | Disponível |
| **gRPC** | L7 | grpc.health.v1.Health | Planejado |
| **Custom** | Qualquer | Script definido pelo usuário | Planejado |

## O que Falta

- **Roteamento baseado em RTT**: Rotear para o backend mais rápido, usando a latência que as sondas já medem
- **Configuração por backend**: Hoje o tipo de sonda, o path e os intervalos valem para todos os backends
- **Integração com alertas**: Notificar mudanças de saúde; hoje elas só vão para o log

## Relacionado

- [Failover](../internals/failover)
- [Visão Geral do Roadmap](../roadmap/)
- [Fase 2: Anycast BGP](./phase-2-anycast-bgp)
