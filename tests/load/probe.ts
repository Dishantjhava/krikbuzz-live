import type { Pool, PoolClient } from 'pg';
import { distribution } from './metrics.ts';

// Test worker only. Include connection creation in checkout and pool time in query time.
export function probe(pool: Pool) {
  const waits: number[] = [],
    publicReads: number[] = [],
    privateReads: number[] = [];
  const connect = pool.connect.bind(pool);
  type Callback = (
    error: Error | undefined,
    client: PoolClient | undefined,
    release: PoolClient['release'],
  ) => void;
  pool.connect = ((callback?: Callback) => {
    const t = performance.now();
    const record = () => waits.push(performance.now() - t);
    if (callback)
      return connect((err, client, release) => {
        record();
        callback(err, client, release);
      });
    return connect().finally(record);
  }) as Pool['connect'];
  const query = pool.query.bind(pool);
  pool.query = ((...args: any[]) => {
    const t = performance.now();
    const result: any = Reflect.apply(query, pool, args);
    if (typeof args[0] === 'string' && args[0].includes('rank() OVER')) {
      const list = args[1]?.[3] ? privateReads : publicReads;
      return result.finally(() => list.push(performance.now() - t));
    }
    return result;
  }) as Pool['query'];
  return function summary() {
    return {
      checkoutMs: distribution(waits),
      publicRankMs: distribution(publicReads),
      personalRankMs: distribution(privateReads),
    };
  };
}
