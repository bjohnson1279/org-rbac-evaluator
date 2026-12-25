import { buildApp } from './api/app.js';

const host = process.env.HOST ?? '0.0.0.0';
const port = Number(process.env.PORT ?? 3000);

const app = buildApp({
  logger: true,
  enableDocs: process.env.ENABLE_DOCS !== 'false'
});

const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
  app.log.info({ signal }, 'Received shutdown signal, closing server...');
  try {
    await app.close();
    process.exit(0);
  } catch (err) {
    app.log.error(err, 'Error during graceful shutdown');
    process.exit(1);
  }
};

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});

try {
  await app.listen({ host, port });
} catch (err) {
  app.log.error(err, 'Failed to start server');
  process.exit(1);
}
