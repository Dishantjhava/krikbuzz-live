import { Pool } from 'pg';
import { createApi } from './api.ts';
import { localConfig, migrate } from './database.ts';
import { startSimulator } from './matches.ts';

const { url, secret } = localConfig();
const pool = new Pool({ connectionString: url, connectionTimeoutMillis: 5000 });
pool.on('error', (error) => console.error('Idle database connection closed', error.message));
await migrate(pool);
const app = await createApi(pool, secret);
const address = await app.listen({
  host: process.env.HOST ?? '127.0.0.1',
  port: Number(process.env.PORT ?? 3100),
});
console.log('Krikbuzz Live listening on ' + address);
const stop = startSimulator(pool, (error) => app.log.error(error));
async function shutdown() {
  stop();
  await app.close();
  await pool.end();
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
