// Negative control. Its process MUST fail and its evidence must show full cleanup.
import { lab, requireCheck } from './day3.ts';
import { Traffic } from './traffic.ts';
await lab(
  'injected-failure',
  async (r) => {
    const t = new Traffic(r);
    await t.signup(2);
    await r.add(2);
    await t.burst(2, { round: 1, innings: 1, over: 1 });
    await r.tick();
    await r.caughtUp(1);
    requireCheck(false, 'intentional cleanup probe after a committed delivery');
  },
  true,
);
