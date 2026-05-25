import Fastify, { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import { metrics } from './metrics';
import { loggingMiddleware } from './middleware/logging';
import productsRoute from './routes/products';
import checkoutRoute from './routes/checkout';
import ordersRoute from './routes/orders';

export interface AppOptions {
  logger?: boolean | object;
}

export async function buildApp(opts: AppOptions = {}): Promise<FastifyInstance> {
  const isPretty = process.env.LOG_PRETTY === 'true';

  const app = Fastify({
    logger: opts.logger !== undefined
      ? opts.logger
      : {
          level: process.env.LOG_LEVEL ?? 'info',
          ...(isPretty
            ? {
                transport: {
                  target: 'pino-pretty',
                  options: { colorize: true, translateTime: 'HH:MM:ss Z' },
                },
              }
            : {}),
        },
  });

  // Register logging middleware (adds requestId/correlationId to every request)
  app.register(loggingMiddleware)

  // Register security plugin
  await app.register(helmet, {
    contentSecurityPolicy: false, // CSP disabled — pure REST API, no HTML served
  });

  // Register CORS plugin
  await app.register(cors, {
    origin: process.env.CORS_ORIGIN ?? '*',
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });

  // Health check route
  app.get('/health', async (_request, _reply) => {
    return { status: 'ok', timestamp: new Date().toISOString() };
  });

  // Metrics endpoint
  app.get('/metrics', async () => {
    return {
      counters: {
        cache_hit_total: metrics.cache_hit_total.value(),
        cache_miss_total: metrics.cache_miss_total.value(),
        checkout_failures_total: metrics.checkout_failures_total.value(),
      },
      histograms: {
        erp_integration_duration_seconds: metrics.erp_integration_duration_seconds.getStats(),
      },
    };
  });

  // Register feature routes
  app.register(productsRoute);
  app.register(checkoutRoute);
  app.register(ordersRoute);

  return app;
}
