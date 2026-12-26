import { lab, normal, requireCheck } from './day3.ts';
await lab('plain', async (r, out) => {
  await r.add(50);
  const { valid } = await normal(r, out);
  Object.assign(out, { syncFrames: 0, boardFrames: 0 });
  requireCheck(valid, 'plain live acceptance');
});
