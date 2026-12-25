import { once } from 'node:events';
import { createConnection, createServer, type Socket } from 'node:net';
import { localConfig } from '../../server/database.ts';

// Interrupt only connections created by these test processes.
export async function redisProxy() {
  localConfig();
  const endpoint = new URL(process.env.REDIS_URL || 'redis://127.0.0.1:56379');
  if (endpoint.protocol !== 'redis:' || !['localhost', '127.0.0.1'].includes(endpoint.hostname)) {
    throw Error('Fault simulation requires local Redis');
  }
  const targetPort = Number(endpoint.port || 6379);
  const targetHost = endpoint.hostname;
  const sockets = new Set<Socket>();
  let online = true;
  const server = createServer((socket) => {
    if (!online) return socket.destroy();
    const upstream = createConnection(targetPort, targetHost);
    sockets.add(socket);
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.once('close', () => {
      sockets.delete(socket);
      upstream.destroy();
    });
    upstream.once('close', () => socket.destroy());
    socket.pipe(upstream).pipe(socket);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Missing local port');
  endpoint.hostname = '127.0.0.1';
  endpoint.port = String(address.port);
  function cut() {
    online = false;
    for (const socket of sockets) socket.destroy();
  }
  return {
    url: endpoint.href,
    cut,
    restore: () => {
      online = true;
    },
    close: async () => {
      cut();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
