# Introducao
Bem vindo ao projeto CaseCellShop!

Aqui consta as instrucoes para instalacao e execucao do programa, para a construcao do projeto teve a utlizacao de IA, os prompts utilizados estao no arquivo PROMPTS.md

Tambem tem alguns comandas de execucao e de testes no arquivo comando_test.md com funcionalidades para verificar saude, latencia, observabilidade.

--- 


# CaseCellShop Backend API

Microserviço backend de alta performance para a CaseCellShop com cache Redis, controle atômico de estoque e processamento assíncrono de pedidos.

---

## Pré-requisitos

- Docker & Docker Compose
- Node.js 18+
- npm 9+

---

## Como Rodar

```bash
cp .env.example .env
docker-compose up -d
npm install
npm run dev
```

---

## Executando os Testes

```bash
npm test
```

---

## Variáveis de Ambiente

| Variável | Descrição | Padrão |
|---|---|---|
| `DATABASE_URL` | String de conexão com o PostgreSQL | `postgresql://postgres:postgres@localhost:5433/casecellshop` |
| `REDIS_URL` | String de conexão com o Redis | `redis://localhost:6379` |
| `PORT` | Porta do servidor HTTP | `3000` |
| `LOG_LEVEL` | Nível de log do Pino | `info` |
| `LOG_PRETTY` | Ativar log formatado (legível) | `false` |
| `HOST` | Endereço de bind do servidor | `0.0.0.0` |
| `CORS_ORIGIN` | Origem permitida pelo CORS | `*` |

---

## Endpoints da API

| Método | Caminho | Descrição |
|---|---|---|
| `GET` | `/health` | Verificação de saúde |
| `GET` | `/products` | Lista todos os produtos (cache de 60s) |
| `POST` | `/checkout` | Cria um pedido (idempotente) |
| `GET` | `/orders/{orderId}/status` | Consulta o status de um pedido |
| `GET` | `/metrics` | Métricas em memória |

Especificação completa OpenAPI 3.0.3: [`docs/openapi.yaml`](docs/openapi.yaml)

---

## Arquitetura

### Cache-Aside (GET /products)

Os produtos são armazenados em cache no Redis por 60 segundos. Em caso de cache miss, os dados são buscados no PostgreSQL e salvos no cache. As métricas rastreiam a proporção de hits e misses.

### Idempotência (POST /checkout)

Cada requisição exige um header `X-Idempotency-Key`. Chaves duplicadas com status PENDING ou PROCESSING retornam o pedido existente imediatamente, evitando cobranças duplicadas.

### Controle Atômico de Estoque

A validação de estoque usa um script Lua no Redis que verifica e decrementa o inventário em uma única operação atômica, prevenindo condições de corrida e o problema de overselling sob carga concorrente.

### Transactional Outbox

A criação do pedido usa uma transação ACID no PostgreSQL (INSERT na tabela orders + INSERT em order_items). O job BullMQ só é enfileirado após o commit da transação, garantindo consistência.

### Worker ERP (BullMQ)

Um worker assíncrono consome os jobs de pedido e chama o sistema ERP. Em caso de falha, realiza até 3 tentativas com backoff exponencial antes de marcar o pedido como FAILED.

---

## Monitoramento com Datadog

As 4 métricas expostas em `GET /metrics` mapeiam diretamente para monitores no Datadog:

### 1. Eficiência do Cache — `cache_hit_total` / `cache_miss_total`

No Datadog, crie uma métrica `casecellshop.cache.hit_rate` = `cache_hit_total / (cache_hit_total + cache_miss_total)`. Alerte se a taxa de hits cair abaixo de 80% em uma janela de 5 minutos — isso indica que o Redis está expirando chaves de forma agressiva (TTL muito baixo ou pouca RAM) ou que o catálogo de produtos foi alterado sem invalidar o cache. Detectar isso antes do usuário perceber evita a sobrecarga no banco de dados.

### 2. Contenda de Estoque — `checkout_failures_total`

Crie um monitor de detecção de anomalia no Datadog sobre `casecellshop.checkout.failures_total`. Um pico repentino de respostas 422 indica que um produto viralizou ou que um bot está atacando o mesmo SKU. Alerte se as falhas ultrapassarem 50/min — o time de operações pode revisar o inventário e atualizar a chave de estoque no Redis manualmente, sem precisar de deploy.

### 3. SLO de Latência do ERP — `erp_integration_duration_seconds`

O histograma permite rastrear p50/p95/p99. No Datadog, crie uma métrica do tipo Distribution e alerte se o p95 ultrapassar 3 segundos. Como a simulação do ERP leva 1,5s mais o overhead de processamento, p95 > 3s sinaliza fila represada ou degradação do ERP — o alerta dispara antes de os clientes reclamarem do "pedido travado em processamento".

### 4. Alerta Composto

Combine as três métricas em um Dashboard no Datadog:

- **Superior esquerdo:** Gauge de taxa de cache hit (verde > 90%, amarelo > 75%, vermelho < 75%)
- **Superior direito:** Taxa de falhas no checkout (gráfico de linha com banda de anomalia)
- **Inferior esquerdo:** Heatmap de duração do ERP (linhas de percentil p50/p95/p99)
- **Inferior direito:** Jobs BullMQ ativos (contagem de pedidos com status PENDING + PROCESSING)

Configure um alerta composto: `(cache_hit_rate < 0.75) AND (erp_p95 > 3.0)` dispara um page no PagerDuty — essa combinação significa que tanto o cache quanto o processamento estão degradados simultaneamente, caracterizando um incidente completo.
