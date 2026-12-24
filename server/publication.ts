import type { Delivery } from './outbox.ts';
import { createRedisClient } from './redis.ts';

// Accept a normal successor or an uncertain retry in one round trip. Otherwise
// return the observed value for PostgreSQL verification. Include the claim UUID
// so a later write of the same sequence cannot fool the compare-and-set.
const publishOrdered = `
  local observed = redis.call('GET', KEYS[1]) or ''
  local last = string.match(observed, '^(%d+)')
  if ARGV[6] then
    if observed ~= ARGV[6] then return -1 end
  elseif last ~= ARGV[1] and last ~= ARGV[2] then
    return observed
  end
  redis.call('SET', KEYS[1], ARGV[1] .. ':' .. ARGV[3])
  return redis.call('PUBLISH', ARGV[4], ARGV[5])
`;

// One serial outbox loop owns this connection. Reuse it until it fails, then
// reconnect on the next scheduled attempt instead of running a second retry loop.
export function redisPublisher(onError: (error: Error) => void, prefix = 'match', url?: string) {
  let client: ReturnType<typeof createRedisClient> | undefined;
  function close() {
    client?.destroy();
    client = undefined;
  }
  async function publish({ matchId, ball, claimId, verifyHead }: Delivery) {
    const channel = prefix + ':' + matchId;
    if (!client?.isReady) {
      close();
      client = createRedisClient(onError, url);
    }
    const connection = client;
    async function send() {
      if (!connection.isReady) await connection.connect();
      const keys = ['krikbuzz:last:' + channel];
      const args = [
        String(ball.seq),
        String(ball.seq - 1),
        claimId,
        channel,
        JSON.stringify({ ...ball, matchId }),
      ];
      let count = await connection.eval(publishOrdered, { keys, arguments: args });
      if (typeof count === 'string') {
        if (!(await verifyHead(count === ''))) {
          throw new DOMException('Outbox claim superseded', 'StaleSequence');
        }
        count = await connection.eval(publishOrdered, { keys, arguments: [...args, count] });
      }
      // Zero subscribers is a successful PUBLISH. Offline fans need replay.
      if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
        throw new DOMException('Redis watermark changed during verification', 'StaleSequence');
      }
      return count;
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        send(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new DOMException('Redis deadline', 'TimeoutError')),
            2000,
          );
        }),
      ]);
    } catch (error) {
      close();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  return { publish, close };
}
