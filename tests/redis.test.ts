import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { expect, it, vi } from 'vitest';
import { createRedisClient } from '../server/redis.ts';

it('reaches Redis and delivers a probe between independent connections', async () => {
  const onError = vi.fn();
  const publisher = createRedisClient(onError);
  const subscriber = createRedisClient(onError);
  const channel = 'krikbuzz:test:' + randomUUID();
  const received = vi.fn();
  try {
    await publisher.connect();
    expect(await publisher.ping()).toBe('PONG');
    await subscriber.connect();
    // Wait for the subscription acknowledgement before sending anything.
    await subscriber.subscribe(channel, received);
    expect(await publisher.publish(channel, 'probe')).toBe(1);
    await vi.waitFor(() => expect(received).toHaveBeenCalledWith('probe', channel));
    expect(onError).not.toHaveBeenCalled();
  } finally {
    if (subscriber.isOpen) subscriber.destroy();
    if (publisher.isOpen) publisher.destroy();
  }
});

it('reports a failed connection without retrying or stopping the real Redis service', async () => {
  const endpoint = createServer((socket) => socket.destroy());
  endpoint.listen(0, '127.0.0.1');
  await once(endpoint, 'listening');
  const address = endpoint.address();
  if (!address || typeof address === 'string') throw Error('Expected a TCP port');
  const onError = vi.fn();
  const client = createRedisClient(onError, 'redis://127.0.0.1:' + address.port);
  try {
    await expect(client.connect()).rejects.toThrow();
    expect(onError).toHaveBeenCalled();
    expect(client.isOpen).toBe(false);
  } finally {
    if (client.isOpen) client.destroy();
    endpoint.close();
  }
});
