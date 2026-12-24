import { existsSync } from 'node:fs';
import { createClient } from '@redis/client';

// A subscriber must restore its own channel after transport loss. Keep the
// outbox's separate fail-fast publication policy unchanged.
export function createSubscriber() {
  let connected = false;
  const client = createClient({
    url: redisUrl(),
    disableOfflineQueue: true,
    pingInterval: 10_000,
    socket: {
      connectTimeout: 2000,
      socketTimeout: 30_000,
      // A new handshake can return 503. Established spectators keep their sockets.
      reconnectStrategy: (retries) =>
        connected
          ? Math.min(5000, 150 * 2 ** Math.min(retries, 6)) + Math.floor(Math.random() * 150)
          : false,
    },
  });
  client.once('ready', () => {
    connected = true;
  });
  return client;
}

function redisUrl() {
  if (existsSync('.env')) process.loadEnvFile('.env');
  // Day 1 checkouts already have a private .env without REDIS_URL.
  return process.env.REDIS_URL || 'redis://127.0.0.1:56379';
}

// The outbox owns the retry schedule. Never replay offline commands behind its back.
export function createRedisClient(onError: (error: Error) => void, url = redisUrl()) {
  const client = createClient({
    url,
    socket: { connectTimeout: 2000, reconnectStrategy: false },
    disableOfflineQueue: true,
  });
  client.on('error', onError);
  return client;
}
