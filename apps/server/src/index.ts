import { createServer } from './api.js';
import { join } from 'node:path';
import { dataDir } from './db/store.js';
import { applyStagedRestore } from './jobs/backup.js';

const port = Number(process.env.AI_ARENA_PORT ?? 4173);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Некорректный AI_ARENA_PORT');
await applyStagedRestore(join(dataDir(), 'arena.sqlite'));
const { app, autoplay } = createServer({ logging: true });
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => { void app.close(); });
await app.listen({ host: '127.0.0.1', port });
if (autoplay.desktopEnabled) void autoplay.sync().then(result => app.log.info(result.total, 'Arena Desktop models imported'))
  .catch(() => app.log.info('Arena Desktop catalogue pending. Use the catalogue sync button after signing in.'));
