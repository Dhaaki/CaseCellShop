import type { FastifyPluginAsync } from 'fastify';
import { get as redisGet, incrby as redisIncrby, evalScript } from '../cache/utils';
import redis from '../cache/client';
import { pool } from '../db/client';
import { metrics } from '../metrics/index';
import { addOrderJob } from '../queue/producer';

const checkoutBodySchema = {
  type: 'object',
  required: ['items'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        required: ['productId', 'quantity'],
        properties: {
          productId: { type: 'string', format: 'uuid' },
          quantity: { type: 'integer', minimum: 1 },
        },
      },
    },
  },
};

// Lua script: atomically checks stock and decrements if sufficient.
// Returns -999 if the key does not exist (vanished between SET NX and EVAL).
// Returns -1 if stock < required.
// Returns new stock value on success.
const LUA_CHECK_AND_DECRBY = `
local stock = redis.call('GET', KEYS[1])
if stock == false then return -999 end
local currentStock = tonumber(stock)
local required = tonumber(ARGV[1])
if currentStock < required then return -1 end
return redis.call('DECRBY', KEYS[1], required)
`;

const checkoutRoute: FastifyPluginAsync = async (app) => {
  app.post('/checkout', { schema: { body: checkoutBodySchema } }, async (request, reply) => {
    // Step 1: Extract and validate headers
    const idempotencyKey = request.headers['x-idempotency-key'] as string;
    const correlationId = request.headers['x-correlation-id'] as string;

    if (!idempotencyKey || !correlationId) {
      return reply.status(400).send({ error: 'Missing required headers: X-Idempotency-Key, X-Correlation-ID' });
    }

    // Step 2: Validate body
    const { items } = request.body as { items: Array<{ productId: string; quantity: number }> };
    if (!items || !Array.isArray(items) || items.length === 0) {
      return reply.status(400).send({ error: 'items array is required' });
    }

    // Step 3: Idempotency check — handle all terminal and in-progress statuses
    const existing = await pool.query(
      'SELECT id, status, total_price FROM orders WHERE idempotency_key = $1',
      [idempotencyKey],
    );
    if (existing.rows.length > 0) {
      const order = existing.rows[0] as { id: string; status: string; total_price: string };
      request.log.info({ orderId: order.id }, 'Duplicate request detected via idempotency key')
      if (order.status === 'PENDING' || order.status === 'PROCESSING') {
        return reply.status(202).send({ orderId: order.id, status: order.status });
      }
      if (order.status === 'COMPLETED') {
        return reply.status(200).send({ orderId: order.id, status: order.status, message: 'Order already completed' });
      }
      if (order.status === 'FAILED') {
        return reply.status(409).send({ error: 'Previous order with this idempotency key failed. Use a new key to retry.' });
      }
    }

    // Step 4: Atomic stock validation via Lua script
    const decremented: Array<{ key: string; amount: number }> = [];
    for (const item of items) {
      const stockKey = `stock:${item.productId}`;

      // Ensure key exists in Redis (lazy load from DB if missing)
      const existingStock = await redisGet(stockKey);
      if (existingStock === null) {
        const productResult = await pool.query('SELECT stock FROM products WHERE id = $1', [item.productId]);
        if (productResult.rows.length === 0) {
          for (const dec of decremented) { await redisIncrby(dec.key, dec.amount); }
          return reply.status(422).send({ error: `Product not found: ${item.productId}` });
        }
        // SET NX to avoid thundering herd — only set if not already set
        await redis.set(stockKey, String((productResult.rows[0] as { stock: number }).stock), 'NX');
      }

      // Atomic Lua check-and-decrement
      const result = await evalScript(
        LUA_CHECK_AND_DECRBY,
        [stockKey],
        [String(item.quantity)],
      ) as number;

      if (result === -999) {
        // Key vanished between SET NX and EVAL — treat as product not found
        for (const dec of decremented) { await redisIncrby(dec.key, dec.amount); }
        return reply.status(422).send({ error: `Product not found: ${item.productId}` });
      }

      if (result < 0) {
        // Insufficient stock — rollback all previously decremented items
        for (const dec of decremented) { await redisIncrby(dec.key, dec.amount); }
        metrics.checkout_failures_total.inc();
        request.log.warn({ productId: item.productId }, 'Insufficient stock')
        return reply.status(422).send({ error: 'Estoque insuficiente' });
      }

      decremented.push({ key: stockKey, amount: item.quantity });
    }

    // Step 5: Transactional outbox — ACID transaction
    // Price fetch runs INSIDE the transaction (uses client, not pool) so it
    // participates in the same snapshot and avoids a phantom-read window.
    const client = await pool.connect();
    let orderId: string;
    try {
      await client.query('BEGIN');

      // Fetch prices inside the transaction
      const priceCheck = await client.query(
        'SELECT id, price FROM products WHERE id = ANY($1)',
        [items.map(i => i.productId)],
      );
      const priceMap = new Map(
        (priceCheck.rows as Array<{ id: string; price: string }>).map(r => [r.id, parseFloat(r.price)]),
      );
      let totalPrice = 0;
      for (const item of items) {
        totalPrice += (priceMap.get(item.productId) ?? 0) * item.quantity;
      }

      const orderResult = await client.query(
        'INSERT INTO orders (idempotency_key, status, total_price) VALUES ($1, $2, $3) RETURNING id',
        [idempotencyKey, 'PENDING', totalPrice.toFixed(2)],
      );
      orderId = (orderResult.rows[0] as { id: string }).id;
      for (const item of items) {
        await client.query(
          'INSERT INTO order_items (order_id, product_id, quantity, price) VALUES ($1, $2, $3, $4)',
          [orderId, item.productId, item.quantity, priceMap.get(item.productId) ?? 0],
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      // ROLLBACK in its own try/catch so a dead connection cannot suppress the
      // Redis stock restoration that must always run.
      try { await client.query('ROLLBACK'); } catch { /* ignore ROLLBACK errors */ }
      // Always restore Redis stock regardless of ROLLBACK outcome
      for (const dec of decremented) {
        try { await redisIncrby(dec.key, dec.amount); } catch { /* ignore */ }
      }
      throw err;
    } finally {
      client.release();
    }

    request.log.info({ orderId }, 'Order created and queued')

    // Step 6: Publish to queue (with recovery on failure)
    try {
      await addOrderJob(orderId, correlationId);
    } catch (jobErr) {
      request.log.error(
        { err: jobErr, orderId, correlationId },
        'Failed to enqueue order job — marking order as FAILED',
      );
      await pool.query(
        "UPDATE orders SET status = 'FAILED', updated_at = now() WHERE id = $1",
        [orderId],
      );
      // Restore Redis stock since the order cannot be processed
      for (const dec of decremented) { await redisIncrby(dec.key, dec.amount); }
      return reply.status(500).send({
        error: 'Failed to queue order for processing. Please try again with a new idempotency key.',
      });
    }

    // Step 7: Return 202
    return reply.status(202).send({ orderId, status: 'PENDING' });
  });
};

export default checkoutRoute;
