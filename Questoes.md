
# QUESTOES

# Problema 1 — Performance da vitrine
O problema acontece por conta de uma construcao sincrona entre Loja e ERP, que acaba sobrecarregando o banco de dados. Possivel solucao, seria a utilizacao de Redis, a cada consulta o resultado ficaria salvo no Redis, e seria de facil retorno para uma proxima consulta. Diagrama abaixo:
[ Vitrine ] ──► (1. GET /products) ──► [ Loja Virtual ]
                                             │
                       ┌─────────────────────┴─────────────────────┐
                       ▼ (2. Cache Hit)                            ▼ (3. Cache Miss)
               [ Redis Cache ]                             [ API do ERP ]
           (Retorna dados em < 2ms)                     (Consulta MySQL do ERP)
                                                                   │
                                                                   ▼
                                                       [ Salva no Redis c/ TTL ]


 # Pergunta 2 — Cache, Invalidação e Performance da Vitrine
CND/Edge para catalogo e imagens para reduzir latencia global, reduzindo consumo de servidores.
Redis para  produtos, preco e estoque, com objetivo de diminuir as chamadas do ERP.

Cache-aside,quando a aplicacao tenta ler o Redis e nao encontra(miss), ele busca do ERP, e alimenta o Redis para proxima consulta.

TTL, time to live, e o tempo que a informacao fica armazenada no cache, depois desse tempo ela e apagada e precisa ser realimentada, o tempo varia de acordo com a data armazenada, exemplos preco 30~60s, estoque 5~10s.

Invalidacao, iremos utilizar o event-driven, se o worker identificar que teve uma alteracao critica de estoque, ou zerou o estoque, ele envia o comanda DEL <produto:id> para o Redis, forcando a proxima consulta e verificar o banco de dados.

Fallback, se o Redis cair  ou der timeout deve ser identificado atravez de um try/catch  e redirecionar direto para o banco de dados.

Cache stampede, utilizamos Lock distribuidos, onde apenas a primeira requisicao que ganhou o miss, tem o direito de computar e atualizar o banco, as demais requests paralelos aguardam mais alguns segundos.

---
# METRICAS
---

cache.hit.ratio =  Requisicoes resolvidas pelo Redis

Latencia antes e depois do Redis

Contador de cenarios Criticos, por exemplo: Falta de estoque por nao atualizacao do Redis, divergencia de precos, tempo medio de atualizacao.

# Pergunta 3 — Observabilidade, Datadog ou equivalente

Logs Estruturados Obrigatorios (Formato JSON), muito importante para indexados no Datadog
{
  "timestamp": "2026-05-25T19:45:00.000Z",
  "level": "INFO",
  "message": "Assumed checkout transaction successfully completed",
  "context": {
    "requestId": "req-bf4e-48c2-a421",       // Identificador único do ciclo HTTP
    "correlationId": "corr-817a-2931bc11",   // Trafega entre as bordas da API e os Workers da fila 
    "orderId": "ord-77123-2026",             // ID do pedido de checkout gerado 
    "userId": "usr-102931"
  },
  "http": {
    "method": "POST",
    "url": "/checkout"
  },
  "performance": {
    "elapsedMs": 24
  }
}

requestId: Identifica unicamente uma unica requisição HTTP que entrou na API. Se o cliente der um GET /products, todas as linhas de log geradas por aquela chamada herdam o mesmo requestId.

correlationId: É a chave mestra. Ele nasce na borda da API e viaja junto com a mensagem para dentro da fila (BullMQ/RabbitMQ). Quando o Worker assíncrono consome o job em background, ele desempacota o correlationId e o imprime em seus logs. Isso permite que você pesquise por um único ID no Datadog e veja o caminho exato do pedido atravessando diferentes processos. 

orderId: Atribuido assim que o pedido é persistido na base de dados, vinculando o comportamento tecnico ao contexto de negocio. 

Métricas Chave: Counters : cache_hit_total e cache_miss_total para avaliar a eficiência da vitrine, e integration_erp_errors para medir falhas no monolito. 

Gauges : queue_jobs_lag para monitorar o represamento de pedidos na fila.  Histograms (Distribuidores): http_server_duration_seconds e worker_processing_duration para analisar os percentis de latência ($p50, p95, p99$). 

Distributed Tracing : Divisão dos fluxos em Spans lógicos. No GET /products, mede o tempo do Redis e o fallback no banco. No POST /checkout, monitora o tempo de publicação na fila e o tempo de resposta do worker na integração com o ERP. 

Alerta Operacional e SLO: Configuração de alerta crítico no Datadog baseado no SLI de taxa de sucesso do worker assíncrono, disparando notificações caso a integração com o ERP falhe acima do limite tolerável de 1% em uma janela de 5 minutos.  

# Pergunta 4 — Concorrência, estoque e idempotência

Uma checagem simples de estoque é insuficiente porque duas requisicoes podem consultar o mesmo estoque ao mesmo tempo, causando race condition e overselling.
Exemplo:
estoque = 1
dois clientes fazem checkout simultaneamente
ambos conseguem comprar o mesmo item
---
Compare atomic update condicional:

atomic update condicional, ele decrementa o estoque em uma atualizacao unica exemplo:

UPDATE products
SET stock = stock - 1
WHERE id = 1
AND stock >= 1

Simples e facil de implementar, escala bem porem nao garante reserva de estoque
---
lock pessimista:
Ja o Lock, ele bloqueia o item durante a compra FOR UPDATE 
---
reserva de estoque:
Agora o mais recomendaria  para o projeto porem e o mais implementar  o sistema de reserva
Cliente
   ↓
Reserva estoque
   ↓
Pedido PENDING
   ↓
Worker processa ERP
   ↓
CONFIRMADO ou CANCELADO
---
distributed lock:
Agora se fosse um sistema distribuido pensaria em usar o Distributed Lock, usando o Redis para dar lock entre as multiplas intancias.
---
idempotência :
Usario o Idempotency-Key como chave no checkout, assim garantindo que a mesma order nao seja processado duas vezes
Idempotency-Key: abc-123
Request
   ↓
Idempotency-Key já existe?
   ├── Sim → retorna pedido existente
   └── Não → cria pedido
---
Idempotência no Worker
Como filas trabalham com “at least once delivery”, a mesma mensagem pode ser reenviada.
Por isso, o worker deve verificar se o evento já foi processado antes de executar novamente.
Como testaria overselling
Criaria um teste concorrente com:
estoque = 1
10 requisições simultâneas

Resultado esperado:
apenas 1 pedido aprovado
9 rejeitados
estoque final = 0

# Pergunta 5 — Mensageria, resiliência, contrato e IA
A mensagem deve ser publicada na fila obrigatoriamente DEPOIS de gravar o pedido no banco de dados local da Loja Virtual.  Se publicarmos antes, corremos o risco de a mensagem ser enviada com sucesso, mas o banco de dados da loja sofrer uma falha (como timeout, queda de conexao ou violacao de constraint) no momento de persistir o pedido. Isso faria o Worker processar um ID de pedido que nao existe na base de dados da loja, gerando inconsistencia grave.

Mensagem Fantasma
É evitada publicando a mensagem na fila apenas após o commit bem-sucedido do banco, seguindo uma abordagem simplificada de Transactional Outbox. Assim, se a transação falhar, a mensagem não é enviada.

Pedido Fantasma
Pode acontecer quando o pedido é salvo no banco, mas a publicação na fila falha. Para evitar perda da venda, o pedido fica com status PENDING e um job de reconciliação reenfileira pedidos presos após alguns minutos, garantindo reprocessamento e entrega da mensagem.

┌───────────┐       (Commit DB)       ┌──────────────┐       (Timeout/Erro)       ┌───────────┐
│  PENDING  │ ──────────────────────► │  PROCESSING  │ ─────────────────────────► │  FAILED   │
└───────────┘                         └──────────────┘                            └───────────┘
                                              │                                         ▲
                                              │ (Sucesso ERP)                           │ (Excedeu Retries)
                                              ▼                                         │
                                      ┌──────────────┐                                  │
                                      │  COMPLETED   │ ─────────────────────────────────┘
                                      └──────────────┘

