import { existsSync } from 'node:fs';
import { createClient } from '@redis/client';

function redisUrl() {
  if (existsSync('.env')) process.loadEnvFile('.env');
  // Day 1 checkouts already have a private .env without REDIS_URL.
  return process.env.REDIS_URL || 'redis://127.0.0.1:56379';
}

// Short-lived infrastructure checks should fail promptly if Redis is unavailable.
export function createRedisClient(onError: (error: Error) => void, url = redisUrl()) {
  const client = createClient({
    url,
    socket: { connectTimeout: 2000, reconnectStrategy: false },
    disableOfflineQueue: true,
  });
  client.on('error', onError);
  return client;
}
