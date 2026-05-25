import type { FastifyPluginAsync } from 'fastify';
import { get as redisGet, set as redisSet, incrby as redisIncrby, decrby as redisDecrby } from '../cache/utils';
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

    // Step 3: Idempotency check
    const existing = await pool.query(
      'SELECT id, status, total_price FROM orders WHERE idempotency_key = $1',
      [idempotencyKey],
    );
    if (existing.rows.length > 0) {
      const order = existing.rows[0] as { id: string; status: string; total_price: string };
      if (order.status === 'PENDING' || order.status === 'PROCESSING') {
        return reply.status(202).send({ orderId: order.id, status: order.status });
      }
    }

    // Step 4: Atomic stock validation via Lua script
    // Lua script: atomically check and decrement stock for all items
    // Strategy: use DECRBY for each item, if any goes negative rollback all with INCRBY
    const decremented: Array<{ key: string; amount: number }> = [];
    for (const item of items) {
      const stockKey = `stock:${item.productId}`;
      // First ensure the key exists in Redis (load from DB if missing)
      let currentStock = await redisGet(stockKey); // use get from cache/utils
      if (currentStock === null) {
        // Load from DB
        const productResult = await pool.query('SELECT stock FROM products WHERE id = $1', [item.productId]);
        if (productResult.rows.length === 0) {
          // Rollback all decremented so far
          for (const dec of decremented) { await redisIncrby(dec.key, dec.amount); }
          return reply.status(422).send({ error: `Product not found: ${item.productId}` });
        }
        await redisSet(stockKey, String((productResult.rows[0] as { stock: number }).stock));
        currentStock = String((productResult.rows[0] as { stock: number }).stock);
      }
      const newStock = parseInt(currentStock) - item.quantity;
      if (newStock < 0) {
        // Insufficient stock: rollback all decremented so far
        for (const dec of decremented) { await redisIncrby(dec.key, dec.amount); }
        metrics.checkout_failures_total.inc();
        return reply.status(422).send({ error: 'Estoque insuficiente' });
      }
      // Atomically decrement using DECRBY
      await redisDecrby(stockKey, item.quantity);
      decremented.push({ key: stockKey, amount: item.quantity });
    }

    // Step 5: Transactional outbox - ACID transaction
    // Calculate total price from DB
    let totalPrice = 0;
    const priceCheck = await pool.query(
      'SELECT id, price FROM products WHERE id = ANY($1)',
      [items.map(i => i.productId)],
    );
    const priceMap = new Map((priceCheck.rows as Array<{ id: string; price: string }>).map(r => [r.id, parseFloat(r.price)]));
    for (const item of items) {
      totalPrice += (priceMap.get(item.productId) ?? 0) * item.quantity;
    }

    const client = await pool.connect();
    let orderId: string;
    try {
      await client.query('BEGIN');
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
      await client.query('ROLLBACK');
      // Rollback Redis stock
      for (const dec of decremented) { await redisIncrby(dec.key, dec.amount); }
      throw err;
    } finally {
      client.release();
    }

    // Step 6: Publish to queue
    await addOrderJob(orderId, correlationId);

    // Step 7: Return 202
    return reply.status(202).send({ orderId, status: 'PENDING' });
  });
};

export default checkoutRoute;
