import { readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { Pool, type PoolClient } from 'pg';
import { newMatch } from './engine.ts';

export function localConfig() {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const { DATABASE_URL, JWT_SECRET } = process.env;
  if (!DATABASE_URL || !JWT_SECRET || JWT_SECRET.length < 32)
    throw Error(
      'Please run npm run setup or configure DATABASE_URL and JWT_SECRET (32+ characters).',
    );
  return { url: DATABASE_URL, secret: JWT_SECRET };
}

export async function transaction<T>(pool: Pool, work: (db: PoolClient) => Promise<T>) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const result = await work(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}

export async function migrate(pool: Pool) {
  const dir = new URL('./migrations/', import.meta.url);
  await transaction(pool, async (db) => {
    // Only one instance may apply migrations at startup.
    await db.query("SELECT pg_advisory_xact_lock(hashtext('krikbuzz:migrations'))");
    await db.query('CREATE TABLE IF NOT EXISTS migrations (name text PRIMARY KEY)');
    for (const name of (await readdir(dir)).filter((n) => n.endsWith('.sql')).sort()) {
      if ((await db.query('SELECT 1 FROM migrations WHERE name=$1', [name])).rowCount) continue;
      await db.query(await readFile(new URL(name, dir), 'utf8'));
      await db.query('INSERT INTO migrations(name) VALUES ($1)', [name]);
    }
    await db.query("INSERT INTO matches(id,snapshot) VALUES ('demo',$1) ON CONFLICT DO NOTHING", [
      newMatch(),
    ]);
  });
}
