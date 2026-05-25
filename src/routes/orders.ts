import type { FastifyPluginAsync } from 'fastify';
import { pool } from '../db/client';

const paramsSchema = {
  type: 'object',
  required: ['orderId'],
  properties: {
    orderId: { type: 'string', format: 'uuid' }
  }
};

const ordersRoute: FastifyPluginAsync = async (app) => {
  app.get('/orders/:orderId/status', { schema: { params: paramsSchema } }, async (request, reply) => {
    try {
      // Extract orderId from params
      const { orderId } = request.params as { orderId: string };

      // Query order status
      const result = await pool.query(
        'SELECT id, status, created_at, updated_at FROM orders WHERE id = $1',
        [orderId]
      );

      // Check if order exists
      if (result.rows.length === 0) {
        return reply.status(404).send({ error: 'Order not found' });
      }

      // Return order status
      const row = result.rows[0] as {
        id: string;
        status: string;
        created_at: string;
        updated_at: string;
      };

      return reply.status(200).send({
        orderId: row.id,
        status: row.status,
        createdAt: row.created_at,
        updatedAt: row.updated_at
      });
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ error: 'Internal server error' });
    }
  });
};

export default ordersRoute;
