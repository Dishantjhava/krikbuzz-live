import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { localConfig } from '../../server/database.ts';
import { createRedisClient } from '../../server/redis.ts';
import { rig, until } from './harness.ts';
import { measure, calibrate, round } from './metrics.ts';
import { assess, type Clock } from './acceptance.ts';
export type Rig = Awaited<ReturnType<typeof rig>>;
type Report = Record<string, unknown>;
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
export function requireCheck(ok: unknown, code: string): asserts ok {
  if (!ok) throw Error('check:' + code);
}
const free = () => Math.floor(os.freemem() / 1024 ** 2);
export async function lab(
  name: string,
  work: (r: Rig, out: Report) => Promise<void>,
  controlled = false,
) {
  const started = new Date().toISOString();
  const hash = createHash('sha256');
  const files = git(
    'ls-files',
    '-co',
    '--exclude-standard',
    'tests/load',
    'server',
    'shared',
  ).split('\n');
  for (const f of files) hash.update(f).update(readFileSync(f));
  const out: Report = {
    name,
    started,
    revision: git('rev-parse', 'HEAD'),
    uncommittedHarness: !!git('status', '--porcelain', 'tests/load'),
    sourceSha256: hash.digest('hex'),
    node: process.version,
    os: os.type() + ' ' + os.release(),
    cpu: os.cpus()[0]?.model,
    ramMiB: Math.floor(os.totalmem() / 1024 ** 2),
    freeBeforeMiB: free(),
  };
  const driver = measure();
  let r: Rig | undefined;
  try {
    requireCheck(free() > 768, 'startup memory reserve');
    r = await rig(controlled ? 'checkpoint' : name === 'ai' ? 'ai' : 'day3');
    out.postgres = (await r.db.pool.query('SHOW server_version')).rows[0].server_version;
    out.redis = (await r.redis.info('server')).match(/redis_version:([\d.]+)/)?.[1];
    await work(r, out);
    for (const server of r.servers) server.child.send('measure');
    await until(() => r!.servers.every((s) => s.state.samples), 'Worker samples unavailable');
    out.workers = r.servers.map(({ state: s }) => ({
      ...s.metrics,
      peakPool: s.connections,
      peakBusy: s.busy,
      ...s.samples,
    }));
    out.driver = driver();
    out.pass = true;
  } catch (e) {
    out.pass = false;
    out.failure =
      e instanceof Error && e.message.startsWith('check:')
        ? e.message
        : e instanceof Error
          ? e.name
          : 'unknown';
  } finally {
    if (r) {
      const pool = new Pool({ connectionString: localConfig().url });
      const redis = createRedisClient(() => {});
      try {
        await r.close();
        await redis.connect();
        const schemaGone = !(
          await pool.query('SELECT 1 FROM pg_namespace WHERE nspname=$1', [r.db.schema])
        ).rowCount;
        const subscribers = (
          (await redis.sendCommand(['PUBSUB', 'NUMSUB', r.channel])) as [string, number]
        )[1];
        const watermark = await redis.exists('krikbuzz:last:' + r.channel);
        out.cleanup = { schemaGone, subscribers, watermark };
        requireCheck(schemaGone && !subscribers && !watermark, 'cleanup');
      } catch {
        out.cleanup = false;
        out.pass = false;
      } finally {
        if (redis.isOpen) redis.destroy();
        await pool.end();
      }
    }
    const directory =
      process.env.KRIKBUZZ_TEST_REPORTS === 'local'
        ? 'test-results/scale/'
        : name.startsWith('ai')
          ? 'benchmarks/ai/'
          : name === 'chat'
            ? 'benchmarks/day4/'
            : 'benchmarks/day3/';
    await mkdir(directory, { recursive: true });
    const file =
      directory + name + '-' + started.replace(/\D/g, '') + (out.pass ? '' : '-failed') + '.json';
    const { format } = await import('prettier');
    const body = await format(JSON.stringify(out), { parser: 'json', printWidth: 100 });
    await writeFile(file, body, { flag: 'wx' });
    console.log(file, out.pass ? 'PASS' : 'FAIL', out.failure ?? '');
    if (!out.pass) process.exitCode = 1;
  }
}

export async function normal(r: Rig, out: Report, onTick?: (seq: number) => void, target = 200) {
  const { pool } = r.db;
  const { fans } = r;
  const connected = fans.filter(
    (f) => f.opened.length === 1 && f.socket?.readyState === 1 && !f.cursor,
  ).length;
  const subscribers = await r.subscriptions();
  Object.assign(out, {
    connected,
    subscribers,
    perGateway: [25, 25],
    protocols: onTick ? [5, 5, 40] : [50, 0, 0],
  });
  requireCheck(connected === 50 && subscribers === 2, 'connection barrier');
  const clocks: Clock[] = [await calibrate(pool)];
  const start = performance.now();
  let head = 0,
    progress = 0,
    low = free(),
    backlog = 0;
  await pool.query('UPDATE matches SET next_due=now()');
  while (head < target) {
    await delay(150);
    const row = (
      await pool.query(
        `SELECT snapshot->>'seq' AS seq,(SELECT count(*) FROM over_settlements WHERE completed_at IS NULL) AS pending FROM matches`,
      )
    ).rows[0];
    head = Number(row.seq);
    backlog = Math.max(backlog, Number(row.pending));
    low = Math.min(low, free());
    onTick?.(head);
    if (low < 256 || performance.now() - start > 720000) break;
    if (head >= progress + 10) {
      progress = head;
      clocks.push(await calibrate(pool));
      console.log(head, 'deliveries', low, 'MiB minimum free');
    }
  }
  await pool.query("UPDATE matches SET next_due='infinity'");
  await delay(4000);
  // The last callback can follow the monitor's observation of the last COMMIT.
  onTick?.(head);
  clocks.push(await calibrate(pool));
  const history = await r.history();
  const cutoffs = (
    await pool.query("SELECT closed_seq::int AS seq FROM prediction_windows WHERE status='locked'")
  ).rows.map((x) => x.seq);
  const ends = (await pool.query('SELECT end_seq::int AS seq FROM over_settlements')).rows.map(
    (x) => x.seq,
  );
  const delivered = assess(fans, history, clocks, cutoffs, ends);
  const acknowledged = (
    await pool.query('SELECT 1 FROM delivery_outbox WHERE published_at IS NOT NULL')
  ).rowCount;
  Object.assign(out, {
    durationSec: round((performance.now() - start) / 1000),
    generated: history.length,
    acknowledged,
    peakPendingSample: backlog,
    lowMiB: low,
    clocks,
    delivered,
  });
  return {
    history,
    clocks,
    valid: history.length === target && acknowledged === target && delivered.pass && low >= 256,
  };
}
