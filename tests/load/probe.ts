import type { Pool, PoolClient } from 'pg';
import { distribution } from './metrics.ts';

// Test worker only. Include connection creation in checkout and pool time in query time.
export function probe(pool: Pool) {
  const scoreReads = { periodic: 0, otherHead: 0, singleBall: 0, replayPages: 0 };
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
    const sql = args[0]?.text ?? '';
    if (sql.includes('/* reconcile */')) {
      scoreReads.periodic++;
      if (process.env.LOAD_MODE === 'checkpoint')
        return result.then((value: unknown) => {
          process.send?.({ headCheck: performance.timeOrigin + performance.now() });
          return value;
        });
    } else if (sql.includes("snapshot->>'seq' AS seq")) scoreReads.otherHead++;
    else if (sql.includes('SELECT event FROM balls WHERE match_id=$1 AND seq=$2'))
      scoreReads.singleBall++;
    else if (sql.includes('SELECT event FROM balls WHERE match_id=$1 AND seq>$2'))
      scoreReads.replayPages++;
    if (typeof args[0] === 'string' && args[0].includes('rank() OVER')) {
      const list = args[1]?.[3] ? privateReads : publicReads;
      return result.finally(() => list.push(performance.now() - t));
    }
    return result;
  }) as Pool['query'];
  return function summary() {
    return {
      checkoutMs: distribution(waits),
      scoreReads,
      publicRankMs: distribution(publicReads),
      personalRankMs: distribution(privateReads),
    };
  };
}
