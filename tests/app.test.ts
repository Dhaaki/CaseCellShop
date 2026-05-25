import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app';

describe('App', () => {
  it('builds and returns a Fastify instance', async () => {
    const app = await buildApp({ logger: false });
    expect(app).toBeDefined();
    await app.close();
  });

  it('GET /health returns 200 with ok status', async () => {
    const app = await buildApp({ logger: false });
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    const body = response.json<{ status: string }>();
    expect(body.status).toBe('ok');
    await app.close();
  });
});
