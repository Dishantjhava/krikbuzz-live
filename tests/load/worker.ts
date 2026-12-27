import { Pool } from 'pg';
import { createApi } from '../../server/api.ts';
import { installGateway } from '../../server/gateway.ts';
import { startSimulator } from '../../server/matches.ts';
import { startOutbox } from '../../server/outbox.ts';
import { redisPublisher } from '../../server/publication.ts';
import { measure } from './metrics.ts';
import { Fan } from '../../server/replay.ts';
import { settleNext, startSettlement } from '../../server/settlement.ts';
import { probe } from './probe.ts';
import { testModerate } from '../chat-fixture.ts';
import { ChatHub } from '../../server/chat-live.ts';
import { Generation } from '../../server/generation.ts';
import { startWriter } from '../../server/commentary.ts';
import { fixture } from './ai.ts';

const schema = process.env.LOAD_SCHEMA ?? '';
if (!process.send || !/^test_[a-f0-9]{32}$/.test(schema)) throw Error('Missing isolated schema');
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  options:
    '-c search_path=' + schema + (process.env.LOAD_MODE === 'ai' ? ' -c krikbuzz.generate=on' : ''),
  connectionTimeoutMillis: 5000,
});
const mode = process.env.LOAD_MODE;
const samples = mode === 'day3' || mode === 'ai' || mode === 'checkpoint' ? probe(pool) : undefined;
const ai = mode === 'ai' ? new Generation(pool, fixture, 100) : undefined;
const app = await createApi(
  pool,
  process.env.JWT_SECRET!,
  { moderate: testModerate, daily: 1000 },
  ai,
);
const stopWriter = ai ? startWriter(ai) : async () => {};
const prefix = (mode === 'browser' ? 'browser:' : 'load:') + schema;
installGateway(app, pool, { prefix });
const address = await app.listen({ host: '127.0.0.1', port: 0 });
const publisher = redisPublisher(() => {}, prefix, process.env.LOAD_PUBLISH_URL);
// The Playwright fixture drives its own deliveries, publication and settlement.
const stopOutbox =
  mode === 'browser' ? async () => {} : startOutbox(pool, publisher.publish, app.log);
const stopSettlement =
  mode === 'checkpoint' || mode === 'browser'
    ? async () => {}
    : startSettlement(pool, (message) => app.log.warn(message));
if (mode === 'checkpoint')
  process.on('message', async (msg) => {
    if (msg === 'slowScore') {
      const original = Fan.prototype.offer;
      Fan.prototype.offer = function (seq, frame) {
        Fan.prototype.offer = original;
        Object.defineProperty(this.socket, 'bufferedAmount', { value: 65536, configurable: true });
        original.call(this, seq, frame);
      };
      process.send?.({ signal: 'slowScoreReady' });
    }
    if (msg === 'page') process.send?.({ signal: String(await settleNext(pool)) });
  });
const stopSimulator =
  mode === 'live' || mode === 'day3' || mode === 'ai'
    ? startSimulator(pool, () => {
        process.exitCode = 1;
      })
    : async () => {};
const metrics = measure();
if (mode === 'day3' || mode === 'ai')
  process.on('message', (message) => {
    if (message !== 'slowChat') return;
    const join = ChatHub.prototype.join;
    ChatHub.prototype.join = function (id, socket, seq) {
      ChatHub.prototype.join = join;
      // The next client has a full outgoing queue after its sync marker.
      const original = socket.send.bind(socket);
      socket.send = ((...args: Parameters<typeof original>) => {
        original(...args);
        Object.defineProperty(socket, 'bufferedAmount', { value: 65536, configurable: true });
      }) as typeof socket.send;
      join.call(this, id, socket, seq);
    };
    process.send?.({ signal: 'slowReady' });
  });
// In the failure suite only, pause one real replay before the first write.
// The parent releases it after the next verified live broadcast has arrived.
if (process.env.LOAD_MODE === 'faults') {
  const write = Fan.prototype.writeReplay;
  let release: (() => void) | undefined;
  process.on('message', (msg) => {
    if (msg === 'arm') {
      Fan.prototype.writeReplay = async function (frame) {
        Fan.prototype.writeReplay = write;
        await new Promise<void>((resolve) => {
          release = resolve;
          process.send?.({ signal: 'held' });
        });
        return write.call(this, frame);
      };
      process.send?.({ signal: 'armed' });
    }
    if (msg === 'release' || msg === 'stop') release?.();
  });
}
function sample() {
  process.send?.({
    address,
    metrics: metrics(),
    connections: pool.totalCount,
    busy: pool.totalCount - pool.idleCount,
  });
}
const timer = setInterval(sample, 500);
sample();
if (samples)
  process.on('message', (msg) => {
    if (msg === 'measure') process.send?.({ samples: samples() });
  });
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  clearInterval(timer);
  await Promise.all([stopWriter(), stopOutbox(), stopSettlement(), stopSimulator(), app.close()]);
  publisher.close();
  await pool.end();
  if (process.connected) process.disconnect();
}
process.on('message', (msg) => {
  if (msg === 'stop') void stop();
});
process.on('disconnect', () => void stop());
