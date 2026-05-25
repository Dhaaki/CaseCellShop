import { buildApp } from './app';

// Placeholder: migrations will be wired up in the db task
async function runMigrations(): Promise<void> {
  // TODO: import and run migrations once src/db/migrate.ts is created
}

async function start(): Promise<void> {
  const port = parseInt(process.env.PORT ?? '3000', 10);
  const host = process.env.HOST ?? '0.0.0.0';

  const app = await buildApp();

  try {
    await runMigrations();
    await app.listen({ port, host });
    app.log.info(`Server listening on ${host}:${port}`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

// Graceful shutdown
process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));

start();
