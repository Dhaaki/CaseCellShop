import type { FastifyPluginAsync } from 'fastify';
import { pool } from '../db/client';
import { get, set } from '../cache/utils';
import { metrics } from '../metrics/index';

const CACHE_KEY = 'products:list';

const productsRoute: FastifyPluginAsync = async (app) => {
  app.get('/products', async (request, reply) => {
    try {
      const cached = await get(CACHE_KEY);

      if (cached !== null) {
        metrics.cache_hit_total.inc();
        request.log.info('products cache hit')
        const parsedProducts = JSON.parse(cached) as unknown[];
        return { data: parsedProducts };
      }

      metrics.cache_miss_total.inc();
      request.log.info('products cache miss, fetching from database')
      const result = await pool.query<{
        id: number;
        sku: string;
        title: string;
        price: number;
        stock: number;
      }>('SELECT id, sku, title, price, stock FROM products ORDER BY title');
      const { rows } = result;

      await set(CACHE_KEY, JSON.stringify(rows), 60);

      return { data: rows };
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ error: 'Internal server error' });
    }
  });
};

export default productsRoute;
