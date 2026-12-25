import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { localConfig, migrate } from '../server/database.ts';

// Each suite uses an isolated schema. Never truncate the live demo or user table.
export async function testDatabase({ applyMigrations = true } = {}) {
  const { url } = localConfig();
  const schema = 'test_' + randomUUID().replaceAll('-', '');
  const pool = new Pool({ connectionString: url, options: '-c search_path=' + schema });
  await pool.query('CREATE SCHEMA ' + schema);
  if (applyMigrations) await migrate(pool);
  return {
    schema,
    pool,
    async close() {
      await pool.query('DROP SCHEMA ' + schema + ' CASCADE');
      await pool.end();
    },
  };
}
