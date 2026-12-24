import { Pool } from 'pg';
import { localConfig } from './database.ts';
const email = process.argv[2]?.trim().toLowerCase();
if (!email) throw Error('Provide the email of a local account you control.');
const pool = new Pool({ connectionString: localConfig().url });
try {
  const result = await pool.query("UPDATE users SET role='admin' WHERE email=$1", [email]);
  if (!result.rowCount) throw Error('Sign up first.');
  console.log('Admin access granted. Sign in again to refresh the display.');
} finally {
  await pool.end();
}
