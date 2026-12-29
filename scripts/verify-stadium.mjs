// Run sequentially so one local load generator cannot distort another's latency.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

if (!process.env.npm_execpath || !existsSync('.env'))
  throw Error('Run npm run setup, then npm run verify:stadium.');
process.loadEnvFile('.env');
for (const key of ['DATABASE_URL', 'REDIS_URL']) {
  const url = process.env[key];
  if (!url || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname))
    throw Error(key + ' must point to a local test service.');
}
const env = {
  ...process.env,
  AI_GENERATION_ENABLED: 'false',
  KRIKBUZZ_TEST_REPORTS: 'local',
  DAY3_BROWSER_REPORT: '0',
  CLOUDFLARE_API_TOKEN: '',
  CLOUDFLARE_ACCOUNT_ID: '',
};

const tests = [
  ['test', '--', '--maxWorkers=1'],
  ['run', 'test:browser', '--', '--workers=1', '--timeout=90000'],
  ['run', 'test:burst'],
  ['run', 'test:recovery'],
  ['run', 'test:load', '--', '100'],
  ['run', 'test:capacity'],
];
if (process.argv.includes('--extended')) {
  for (const name of ['day3:plain', 'day3:mixed', 'day3:faults', 'day4', 'ai', 'ai:faults'])
    tests.push(['run', 'test:' + name]);
}
for (const args of tests) {
  console.log('\nRunning npm ' + args.join(' '));
  const run = spawnSync(process.execPath, [process.env.npm_execpath, ...args], {
    stdio: 'inherit',
    env,
  });
  if (run.error) throw run.error;
  if (run.status !== 0) {
    console.error('Stopped at npm ' + args.join(' ') + '. Resolve the failure before merging.');
    process.exit(run.status ?? 1);
  }
}
console.log('Stadium checks passed. Local scale reports are in test-results/scale/.');
