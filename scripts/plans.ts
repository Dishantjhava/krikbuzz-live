import { testDatabase } from '../tests/db.ts';
import { localConfig } from '../server/database.ts';
import { snapshots, snapshotBatch } from '../server/matches.ts';

const url = new URL(localConfig().url);
if (url.host !== '127.0.0.1:55432' || url.search) throw Error('Local Compose only');
const db = await testDatabase({ applyMigrations: false });
try {
  const { pool } = db;
  await pool.query(`CREATE TABLE matches(id text primary key, snapshot jsonb);
    INSERT INTO matches VALUES ('demo','{"round":1}');
    CREATE TABLE balls(match_id text, seq bigint, event jsonb, PRIMARY KEY(match_id,seq));
    INSERT INTO balls SELECT 'demo', i, jsonb_build_object('seq',i,'round',1,'data',repeat('x',500))
      FROM generate_series(1,20000) i;
    ANALYZE balls;`);
  for (const clause of ['AND seq>9000 AND seq<=9128 ORDER BY seq LIMIT 128','ORDER BY seq DESC LIMIT 48']) {
    const result = await pool.query("EXPLAIN (ANALYZE,BUFFERS) SELECT event FROM balls WHERE match_id='demo' " + clause);
    console.log(result.rows.map(r => r['QUERY PLAN']).join('\n'));
  }
  await snapshots(pool);
  for (const read of [() => snapshots(pool), snapshotBatch(pool)]) {
    const t = performance.now();
    await Promise.all(Array.from({length:100},read));
    console.log('100 snapshot calls ms', performance.now()-t);
  }
} finally {
  await db.close();
}
