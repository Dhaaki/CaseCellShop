import 'dotenv/config';
import { buildApp } from './app';
import { runMigrations } from './db/migrations';
import { seedDatabase } from './db/seed';
import { pool } from './db/client';
import { startWorker } from './workers/erpWorker';

async function start(): Promise<void> {
  const port = parseInt(process.env.PORT ?? '3000', 10);
  const host = process.env.HOST ?? '0.0.0.0';

  const app = await buildApp();

  let worker: ReturnType<typeof startWorker> | undefined;

  try {
    await runMigrations();
    await seedDatabase();
    await app.listen({ port, host });
    app.log.info(`Server listening on ${host}:${port}`);
    worker = startWorker();
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }

  // Graceful shutdown
  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'Shutdown signal received');
    await app.close();
    if (worker) {
      await worker.close();
    }
    await pool.end();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

start();
