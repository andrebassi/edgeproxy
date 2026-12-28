---
sidebar_position: 3
---

# Schema do Banco de Dados

O banco SQLite `routing.db` contém a configuração dos backends.

## Estrutura da Tabela

```sql
CREATE TABLE backends (
    id TEXT PRIMARY KEY,      -- Identificador único (ex: "sa-node-1")
    app TEXT,                 -- Nome da aplicação (ex: "myapp")
    region TEXT,              -- Código da região: "sa", "us", "eu"
    country TEXT,             -- "BR", "US", "DE"
    wg_ip TEXT,               -- Endereço IP do backend
    port INTEGER,             -- Porta do backend
    healthy INTEGER,          -- 1 = pode receber tráfego, 0 = drenado
    weight INTEGER,           -- Peso no load balancing (maior = mais tráfego)
    soft_limit INTEGER,       -- Limite preferido de conexões
    hard_limit INTEGER,       -- Limite máximo absoluto de conexões
    deleted INTEGER DEFAULT 0 -- Flag de soft delete
);
```

## Dados de Exemplo

```sql
INSERT INTO backends VALUES
    ('sa-node-1', 'myapp', 'sa', 'BR', '10.50.1.1', 8080, 1, 2, 50, 100, 0),
    ('sa-node-2', 'myapp', 'sa', 'BR', '10.50.1.2', 8080, 1, 1, 50, 100, 0),
    ('us-node-1', 'myapp', 'us', 'US', '10.50.2.1', 8080, 1, 2, 50, 100, 0),
    ('eu-node-1', 'myapp', 'eu', 'DE', '10.50.3.1', 8080, 1, 2, 50, 100, 0);
```

## Descrição dos Campos

### `region`

Identificador da região geográfica. Valores padrão:

| Código | Descrição |
|--------|-----------|
| `sa` | América do Sul (Brasil, Argentina, Chile, etc.) |
| `us` | América do Norte (EUA, Canadá, México) |
| `eu` | Europa (Alemanha, França, Reino Unido, etc.) |
| `ap` | Ásia-Pacífico (Japão, Singapura, Austrália) |

### `country`

Código ISO 3166-1 alpha-2 (`BR`, `US`, `DE`). Um backend no próprio país do cliente ganha de qualquer outro da mesma região. Quando vazio, vale o padrão da região: `sa` → `BR`, `us` → `US`, `eu` → `DE`, `ap` → `JP`.

### `healthy`

Chave manual, que pertence ao operador:

- `healthy=1`: Pode receber tráfego, desde que o [health check](../internals/failover) também aprove
- `healthy=0`: Drenado. O health check nunca o religa

### `weight`

Peso relativo para load balancing. Valores maiores recebem mais tráfego:

- `weight=2`: Recebe 2x mais tráfego que weight=1
- `weight=1`: Participação padrão de tráfego
- `weight=0`: Tratado como 1. Para interromper o tráfego, use `healthy=0`

### `soft_limit` vs `hard_limit`

- **soft_limit**: Contagem alvo de conexões. Acima disso, o backend é considerado "carregado" e recebe uma pontuação maior.
- **hard_limit**: Máximo absoluto. Conexões são recusadas acima deste limite.

```
connections < soft_limit  → Pontuação baixa (preferido)
soft_limit ≤ connections < hard_limit → Pontuação alta (menos preferido)
connections ≥ hard_limit → Backend excluído
```

## Gerenciamento do Banco

### Visualizar Todos os Backends

```bash
sqlite3 routing.db "SELECT * FROM backends WHERE deleted=0"
```

### Adicionar um Backend

```bash
sqlite3 routing.db "INSERT INTO backends VALUES ('eu-node-2', 'myapp', 'eu', 'DE', '10.50.3.2', 8080, 1, 2, 50, 100, 0)"
```

### Drenar um Backend

```bash
sqlite3 routing.db "UPDATE backends SET healthy=0 WHERE id='sa-node-1'"
```

### Soft Delete de Backend

```bash
sqlite3 routing.db "UPDATE backends SET deleted=1 WHERE id='sa-node-1'"
```

### Ajustar Peso

```bash
sqlite3 routing.db "UPDATE backends SET weight=3 WHERE id='us-node-1'"
```

## Atualizando um Banco Existente

Bancos criados antes de existir a coluna `country` fazem o proxy registrar `no such column: country` e subir sem backends. Adicione a coluna no próprio banco:

```bash
sqlite3 routing.db "ALTER TABLE backends ADD COLUMN country TEXT"
```

O proxy em execução a reconhece no próximo reload. Linhas sem valor usam o país padrão da região.

## Reload Automático

As mudanças são automaticamente detectadas baseado em `EDGEPROXY_DB_RELOAD_SECS` (padrão: 5 segundos). Não é necessário reiniciar.
