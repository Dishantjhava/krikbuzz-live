import type { Pool } from 'pg';

// Use the same clock as matches.advance(), including when gateways have different host clocks.
// One shared sample per active process, no timers or dedicated connections.
export function matchClock(pool: Pool, now = () => performance.now()) {
  let anchor: number | undefined,
    refreshAt = -Infinity;
  let pending: Promise<void> | undefined;
  async function calibrate() {
    const start = now();
    const { rows } = await pool.query<{ at: Date }>('SELECT clock_timestamp() AS at');
    const end = now();
    const db = rows[0]?.at.getTime();
    if (db === undefined || !Number.isFinite(db) || end - start > 500) return;
    anchor = db - (start + end) / 2;
    refreshAt = end + 30_000;
  }
  return async () => {
    if (!pending && now() >= refreshAt) {
      refreshAt = now() + 5_000;
      pending = calibrate()
        .catch(() => {})
        .finally(() => {
          pending = undefined;
        });
    }
    if (pending) await pending;
    return anchor === undefined ? undefined : Math.round(anchor + now());
  };
}
