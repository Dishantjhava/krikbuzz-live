import { fileURLToPath } from 'node:url';
import serveStatic from '@fastify/static';
import { Pool } from 'pg';
import { capacity } from './capacity.ts';
import { createApi } from './api.ts';
import { installGateway } from './gateway.ts';
import { localConfig, migrate } from './database.ts';
import { startSimulator } from './matches.ts';
import { startOutbox } from './outbox.ts';
import { redisPublisher } from './publication.ts';
import { startSettlement } from './settlement.ts';
import { moderationSettings } from './moderation.ts';
import { Generation, workersAI, generationLimits } from './generation.ts';
import { startWriter } from './commentary.ts';

const { url, secret } = localConfig();
const limits = capacity(process.env);
const enabled = process.env.AI_GENERATION_ENABLED === 'true';
const pool = new Pool({
  connectionString: url,
  max: limits.connections,
  connectionTimeoutMillis: 5000,
  statement_timeout: 30000,
  options: enabled ? '-c krikbuzz.generate=on' : undefined,
});
const ai = enabled
  ? new Generation(pool, workersAI(process.env), generationLimits(process.env))
  : undefined;
pool.on('error', (error) => console.error('Idle database connection closed', error.message));
await migrate(pool);
const app = await createApi(pool, secret, moderationSettings(process.env), ai, limits);
installGateway(app, pool);
const serve = process.argv.includes('--serve');
if (serve) {
  await app.register(serveStatic, { root: fileURLToPath(new URL('../dist/', import.meta.url)) });
}
const address = await app.listen({
  host: process.env.HOST ?? '127.0.0.1',
  port: Number(process.env.PORT ?? (serve ? 3000 : 3100)),
});
console.log('Krikbuzz Live listening on ' + address);
const publisher = redisPublisher((error) => {
  app.log.warn({ reason: error.name }, 'Redis connection error');
}, process.env.REDIS_CHANNEL_PREFIX);
const stopOutbox = startOutbox(pool, publisher.publish, app.log);
const stopSettlement = startSettlement(pool, (message) => app.log.warn(message));
const stopWriter = ai
  ? startWriter(ai, process.env.AI_COMMENTARY_MODE === 'highlights' ? 'highlights' : 'every')
  : async () => {};
// Cumulative per-process totals, with no request, prompt or user identifiers.
let lastReport = JSON.stringify(ai?.metrics);
function reportGeneration() {
  if (!ai) return;
  const current = JSON.stringify(ai.metrics);
  if (current !== lastReport) console.log('Generation totals', current);
  lastReport = current;
}
const reporting = ai ? setInterval(reportGeneration, 60000).unref() : undefined;
const stopSimulator = startSimulator(pool, (error) => app.log.error(error));
let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  try {
    await Promise.all([stopSimulator(), stopOutbox(), stopSettlement(), stopWriter(), app.close()]);
  } finally {
    clearInterval(reporting);
    reportGeneration();
    publisher.close();
    await pool.end();
  }
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
