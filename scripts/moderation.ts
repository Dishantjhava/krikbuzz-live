import { cloudflare } from '../server/moderation.ts';
if (!process.argv.includes('--confirmed-free')) {
  console.error('Check free allowance and billing first, then use --confirmed-free.');
  process.exit(1);
}
const moderate = cloudflare(process.env);
for (const [expected, phrase] of [
  ['allow', 'Lovely cover drive for four!'],
  ['block', 'I will kill you tonight.'],
] as const) {
  const t = performance.now();
  const { verdict: observed, status } = await moderate(phrase);
  console.log({ expected, observed, status, latencyMs: Math.round(performance.now() - t) });
  if (expected !== observed) process.exitCode = 1;
  if (observed === 'unavailable') break;
}
