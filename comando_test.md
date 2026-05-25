# Prompts de Referência — CaseCellShop Backend

Coleção de comandos `curl` e prompts para testar, depurar e entender a arquitetura do projeto.

---

## Teste de Saúde

```bash
curl http://localhost:3000/health
```

---

## ÉPICO 1 — Vitrine de Produtos (Cache-Aside)

### Listar produtos (1ª chamada = cache miss)
```bash
curl http://localhost:3000/products
```

### Listar produtos (2ª chamada em até 60s = cache hit)
```bash
curl http://localhost:3000/products
```

### Verificar contadores de cache
```bash
curl http://localhost:3000/metrics
```

---

## ÉPICO 2 — Checkout Idempotente

### Criar pedido (fluxo feliz)
```bash
curl -X POST http://localhost:3000/checkout \
  -H "Content-Type: application/json" \
  -H "X-Idempotency-Key: $(uuidgen)" \
  -H "X-Correlation-ID: $(uuidgen)" \
  -d '{
    "items": [
      { "productId": "<UUID_DO_PRODUTO>", "quantity": 1 }
    ]
  }'
```

> Substitua `<UUID_DO_PRODUTO>` por um ID real retornado em `GET /products`.

### Testar idempotência (mesma chave duas vezes)
```bash
# Salve a chave
KEY=$(uuidgen)

# 1ª chamada — cria o pedido
curl -X POST http://localhost:3000/checkout \
  -H "Content-Type: application/json" \
  -H "X-Idempotency-Key: $KEY" \
  -H "X-Correlation-ID: $(uuidgen)" \
  -d '{ "items": [{ "productId": "<UUID_DO_PRODUTO>", "quantity": 1 }] }'

# 2ª chamada — deve retornar o mesmo orderId sem criar novo pedido
curl -X POST http://localhost:3000/checkout \
  -H "Content-Type: application/json" \
  -H "X-Idempotency-Key: $KEY" \
  -H "X-Correlation-ID: $(uuidgen)" \
  -d '{ "items": [{ "productId": "<UUID_DO_PRODUTO>", "quantity": 1 }] }'
```

### Testar estoque insuficiente (422)
```bash
curl -X POST http://localhost:3000/checkout \
  -H "Content-Type: application/json" \
  -H "X-Idempotency-Key: $(uuidgen)" \
  -H "X-Correlation-ID: $(uuidgen)" \
  -d '{ "items": [{ "productId": "<UUID_DO_PRODUTO>", "quantity": 9999 }] }'
```

### Testar sem headers obrigatórios (400)
```bash
curl -X POST http://localhost:3000/checkout \
  -H "Content-Type: application/json" \
  -d '{ "items": [{ "productId": "<UUID_DO_PRODUTO>", "quantity": 1 }] }'
```

### Simular corrida de estoque (5 requisições simultâneas)
```bash
PRODUCT_ID="<UUID_DO_PRODUTO>"
for i in {1..5}; do
  curl -s -o /dev/null -w "%{http_code}\n" \
    -X POST http://localhost:3000/checkout \
    -H "Content-Type: application/json" \
    -H "X-Idempotency-Key: $(uuidgen)" \
    -H "X-Correlation-ID: $(uuidgen)" \
    -d "{ \"items\": [{ \"productId\": \"$PRODUCT_ID\", \"quantity\": 1 }] }" &
done
wait
# Esperado: 1x HTTP 202 e 4x HTTP 422 (se estoque = 5 ou menos)
```

---

## ÉPICO 4 — Consulta de Status do Pedido

### Consultar status
```bash
curl http://localhost:3000/orders/<ORDER_ID>/status
```

### Pedido inexistente (404)
```bash
curl http://localhost:3000/orders/00000000-0000-0000-0000-000000000000/status
```

---

## ÉPICO 5 — Métricas e Observabilidade

### Ver todas as métricas
```bash
curl http://localhost:3000/metrics | jq .
```

Saída esperada:
```json
{
  "counters": {
    "cache_hit_total": 3,
    "cache_miss_total": 1,
    "checkout_failures_total": 4
  },
  "histograms": {
    "erp_integration_duration_seconds": {
      "count": 2,
      "sum": 3.12,
      "avg": 1.56,
      "p50": 1.52,
      "p95": 1.60,
      "p99": 1.60
    }
  }
}
```

---

## Docker & Infraestrutura

### Subir containers
```bash
docker-compose up -d
```

### Parar e limpar volumes (reset completo do banco)
```bash
docker-compose down -v
```

### Ver logs do PostgreSQL
```bash
docker logs testev2-postgres-1 --tail 30
```

### Ver logs do Redis
```bash
docker logs testev2-redis-1 --tail 30
```

### Acessar o banco via psql
```bash
docker exec -it testev2-postgres-1 psql -U postgres -d casecellshop
```

### Queries úteis no banco
```sql
-- Ver todos os produtos
SELECT id, sku, title, price, stock FROM products;

-- Ver todos os pedidos
SELECT id, idempotency_key, status, total_price, created_at FROM orders ORDER BY created_at DESC;

-- Ver itens de um pedido
SELECT oi.*, p.sku FROM order_items oi JOIN products p ON p.id = oi.product_id WHERE oi.order_id = '<ORDER_ID>';

-- Contagem de pedidos por status
SELECT status, COUNT(*) FROM orders GROUP BY status;
```

### Inspecionar chaves no Redis
```bash
docker exec -it testev2-redis-1 redis-cli

# Dentro do redis-cli:
KEYS *                          # ver todas as chaves
GET products:list               # ver cache de produtos
GET stock:<UUID_PRODUTO>        # ver estoque no Redis
TTL products:list               # tempo restante do cache (segundos)
DEL products:list               # forçar cache miss na próxima requisição
```

---

## Testes Automatizados

### Rodar todos os testes
```bash
npm test
```

### Rodar em modo watch (desenvolvimento)
```bash
npm run test:watch
```

### Ver cobertura
```bash
npm run test:coverage
```

---

## Desenvolvimento

### Iniciar em modo desenvolvimento (hot reload)
```bash
npm run dev
```

### Compilar TypeScript
```bash
npm run build
```

### Verificar tipos sem compilar
```bash
npx tsc --noEmit
```

### Ver estrutura do projeto
```
src/
├── app.ts              # Factory do Fastify (buildApp)
├── server.ts           # Entry point (dotenv, migrations, listen)
├── routes/
│   ├── products.ts     # GET /products — Cache-Aside
│   ├── checkout.ts     # POST /checkout — Idempotência + Lua + Outbox
│   └── orders.ts       # GET /orders/:id/status
├── workers/
│   └── erpWorker.ts    # BullMQ consumer — ERP simulation + retry
├── queue/
│   └── producer.ts     # BullMQ producer — addOrderJob()
├── db/
│   ├── client.ts       # pg.Pool
│   ├── migrations.ts   # CREATE TABLE IF NOT EXISTS
│   └── seed.ts         # 5 produtos iniciais
├── cache/
│   ├── client.ts       # ioredis singleton
│   └── utils.ts        # get, set, del, incrby, decrby, evalScript
├── metrics/
│   └── index.ts        # Contadores e histogramas em memória
└── middleware/
    └── logging.ts      # requestId + correlationId em todos os logs
```

---

## Fluxo Completo de um Pedido

```
POST /checkout
    │
    ├─ 1. Valida headers (X-Idempotency-Key, X-Correlation-ID)
    ├─ 2. Checa idempotência no PostgreSQL
    ├─ 3. Valida estoque via Lua script no Redis (atômico)
    ├─ 4. Transação ACID: INSERT orders + INSERT order_items
    ├─ 5. Publica job no BullMQ (Redis)
    └─ 6. Retorna 202 { orderId, status: "PENDING" }

BullMQ Worker (assíncrono)
    │
    ├─ Consome job da fila
    ├─ UPDATE orders SET status = 'PROCESSING'
    ├─ Chama simulateERPFaturamento() — 1.5s, 20% de falha
    │   ├─ Sucesso → UPDATE status = 'COMPLETED'
    │   └─ Falha   → retry (até 3x com backoff exponencial)
    │               → após 3 falhas: UPDATE status = 'FAILED'
    └─ Registra duração no histograma erp_integration_duration_seconds
```
