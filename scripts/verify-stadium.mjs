// Run sequentially so one local load generator cannot distort another's latency.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { Client } from 'pg';
import { createClient } from '@redis/client';

if (!process.env.npm_execpath || !existsSync('.env'))
  throw Error('Run npm run setup, then npm run verify:stadium.');
process.loadEnvFile('.env');
process.env.REDIS_URL ||= 'redis://127.0.0.1:56379';
for (const key of ['DATABASE_URL', 'REDIS_URL']) {
  const url = URL.parse(process.env[key] || '');
  const pg = key === 'DATABASE_URL';
  if (
    !url ||
    url.search ||
    url.hash ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    !(pg ? ['postgres:', 'postgresql:'] : ['redis:']).includes(url.protocol)
  )
    throw Error(key + ' must point to a local test service.');
}
const scale = process.argv.includes('--scale');
const extended = process.argv.includes('--extended');
const env = {
  ...process.env,
  AI_GENERATION_ENABLED: 'false',
  KRIKBUZZ_TEST_REPORTS: 'local',
  DAY3_BROWSER_REPORT: '0',
  CLOUDFLARE_API_TOKEN: '',
  CLOUDFLARE_ACCOUNT_ID: '',
  SCALE_EXTENDED: scale && extended ? '1' : '0',
};

async function schemas() {
  const db = new Client({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 3000 });
  const redis = createClient({
    url: env.REDIS_URL,
    socket: { reconnectStrategy: false, connectTimeout: 3000 },
  });
  redis.on('error', () => {});
  try {
    await db.connect();
    await redis.connect();
    await redis.ping();
    const { rows } = await db.query(
      "SELECT nspname FROM pg_namespace WHERE nspname ~ '^test_[a-f0-9]{32}$'",
    );
    return new Set(rows.map((row) => row.nspname));
  } catch {
    throw Error('Local PostgreSQL or Redis dependency check failed');
  } finally {
    if (redis.isOpen) redis.destroy();
    await db.end();
  }
}
console.log('Checking local PostgreSQL and Redis');
const baseline = await schemas();

const tests = [
  ['run', 'build'],
  ['test', '--', '--maxWorkers=1'],
  ['exec', '--offline', '--', 'playwright', 'test', '--workers=1', '--timeout=90000'],
  ['run', 'test:burst'],
  ['run', 'test:recovery'],
  ['run', 'test:load', '--', '100'],
];
if (process.argv.includes('--extended')) {
  for (const name of ['day3:plain', 'day3:mixed', 'day3:faults', 'day4', 'ai', 'ai:faults'])
    tests.push(['run', 'test:' + name]);
}
tests.push(['run', 'test:capacity']);
for (const args of tests) {
  console.log('\nRunning npm ' + args.join(' '));
  const run = spawnSync(process.execPath, [process.env.npm_execpath, ...args], {
    stdio: 'inherit',
    env,
  });
  if (run.error) throw run.error;
  if (run.status !== 0) {
    console.error('Stopped at npm ' + args.join(' ') + '. Resolve the failure before merging.');
    process.exitCode = run.status ?? 1;
    break;
  }
}
if ([...(await schemas())].some((name) => !baseline.has(name)))
  throw Error('Test schema cleanup incomplete');
console.log('Schema cleanup verified. Local reports are in test-results/scale/.');
