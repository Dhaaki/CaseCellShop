import Fastify, { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';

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

  // TODO: Register feature routes (added in later tasks)

  return app;
}
