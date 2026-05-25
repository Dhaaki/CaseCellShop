# CaseCellShop Backend API

High-performance microservice backend for CaseCellShop with Redis caching, atomic stock control, and async order processing.

---

## Prerequisites

- Docker & Docker Compose
- Node.js 18+
- npm 9+

---

## Quick Start

```bash
cp .env.example .env
docker-compose up -d
npm install
npm run dev
```

---

## Running Tests

```bash
npm test
```

---

## Environment Variables

| Variable | Description | Default |
|---|---|---|
| `DATABASE_URL` | PostgreSQL connection string | `postgresql://postgres:postgres@localhost:5432/casecellshop` |
| `REDIS_URL` | Redis connection string | `redis://localhost:6379` |
| `PORT` | HTTP server port | `3000` |
| `LOG_LEVEL` | Pino log level | `info` |
| `LOG_PRETTY` | Enable pretty-print logging | `false` |
| `HOST` | Server bind address | `0.0.0.0` |
| `CORS_ORIGIN` | Allowed CORS origin | `*` |

---

## API Endpoints

| Method | Path | Description |
|---|---|---|
| `GET` | `/health` | Health check |
| `GET` | `/products` | List all products (cached 60s) |
| `POST` | `/checkout` | Create order (idempotent) |
| `GET` | `/orders/{orderId}/status` | Get order status |
| `GET` | `/metrics` | In-memory metrics |

Full OpenAPI 3.0.3 specification: [`docs/openapi.yaml`](docs/openapi.yaml)

---

## Architecture

### Cache-Aside (GET /products)

Products are cached in Redis for 60 seconds. On cache miss, data is fetched from PostgreSQL and stored. Metrics track hit/miss ratios.

### Idempotency (POST /checkout)

Each request requires an `X-Idempotency-Key`. Duplicate keys with PENDING/PROCESSING status return the existing order immediately, preventing double charges.

### Atomic Stock Control

Stock validation uses a Redis Lua script that atomically checks and decrements inventory in a single operation, preventing race conditions and overselling under concurrent load.

### Transactional Outbox

Order creation uses a PostgreSQL ACID transaction (INSERT order + INSERT order_items). The BullMQ job is enqueued only after the transaction commits, ensuring consistency.

### ERP Worker (BullMQ)

An async worker consumes order jobs and calls the ERP system. On failure, it retries up to 3 times with exponential backoff before marking the order as FAILED.

---

## Monitoring with Datadog

The 4 metrics exposed at `GET /metrics` map directly to Datadog monitors:

### 1. Cache Efficiency — `cache_hit_total` / `cache_miss_total`

In Datadog, create a metric `casecellshop.cache.hit_rate` = `cache_hit_total / (cache_hit_total + cache_miss_total)`. Alert if hit rate drops below 80% over a 5-minute window — this indicates Redis is evicting keys too aggressively (lower TTL needed or more RAM) or the product catalog changed without cache invalidation. Detecting this before users notice prevents the DB from being overwhelmed.

### 2. Stock Contention — `checkout_failures_total`

Create a Datadog anomaly detection monitor on `casecellshop.checkout.failures_total`. A sudden spike in 422 responses indicates a product went viral or a bot is hammering the same SKU. Alert if failures exceed 50/min — ops team can review inventory and refresh the Redis stock key manually without a deployment.

### 3. ERP Latency SLO — `erp_integration_duration_seconds`

The histogram enables p50/p95/p99 tracking. In Datadog, create a Distribution metric and alert if p95 exceeds 3 seconds. Since the ERP simulation is 1.5s + processing overhead, p95 > 3s signals queue backup or ERP degradation. This fires before customers start complaining about "order stuck in processing."

### 4. Composite Alerting

Combine all three into a Datadog Dashboard:

- **Top-left:** Cache hit rate gauge (green > 90%, yellow > 75%, red < 75%)
- **Top-right:** Checkout failures rate (line chart with anomaly band)
- **Bottom-left:** ERP duration heatmap (p50/p95/p99 percentile lines)
- **Bottom-right:** Active BullMQ jobs (PENDING + PROCESSING count from orders table)

Set a composite alert: `(cache_hit_rate < 0.75) AND (erp_p95 > 3.0)` triggers a PagerDuty page — this combination means both caching and processing are degraded simultaneously, which is a full incident.
