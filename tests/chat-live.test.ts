import { it, expect, vi } from 'vitest';
import { once } from 'node:events';
import { rig, until } from './load/harness.ts';
import { Traffic } from './load/traffic.ts';
import { watchChat, sendChat } from './load/chat.ts';
import { redisProxy } from './load/proxy.ts';
import { ChatHub } from '../server/chat-live.ts';
import { listen, db, cleanup } from './gateway-fixture.ts';

it('orders committed messages across independent gateways, replay, missed hints and Redis recovery', async () => {
  const proxy = await redisProxy();
  try {
    const r = await rig('checkpoint', { subscriber: proxy.url, publisher: proxy.url });
    try {
      const t = new Traffic(r);
      await t.signup(2);
      const { pool } = r.db;
      await pool.query(
        "INSERT INTO matches(id,snapshot) SELECT 'other',snapshot FROM matches WHERE id='demo'",
      );
      const channel = 'load:' + r.db.schema + ':chat:demo';
      const count = async () =>
        ((await r.redis.sendCommand(['PUBSUB', 'NUMSUB', channel])) as [string, number])[1];
      const a = await watchChat(r.address(0)),
        b = await watchChat(r.address(1)),
        extra = await watchChat(r.address(1)),
        other = await watchChat(r.address(0), 0, 'other');
      await until(async () => (await count()) === 2, 'Two shared subscriptions');
      expect((await sendChat(t, 0, 0, 'Fixture deny')).status).toBe(422);
      expect((await sendChat(t, 1, 1, 'Fixture outage')).status).toBe(503);
      expect((await sendChat(t, 0, 0, 'One', 'a')).status).toBe(201);
      expect((await sendChat(t, 1, 0, 'One', 'a')).status).toBe(200);
      await until(() => [a, b, extra].every((x) => x.received.length === 1), 'Missing first chat');
      await r.redis.publish(channel, '1');
      await r.redis.publish(channel, '1');
      const gate = await pool.connect();
      try {
        await gate.query('BEGIN');
        const pid = (
          await gate.query(
            "UPDATE chat_heads SET seq=seq+1 WHERE match_id='demo' RETURNING pg_backend_pid() AS pid",
          )
        ).rows[0].pid;
        await gate.query(
          `INSERT INTO chat_messages(match_id,seq,user_id,sender,text)
   VALUES ('demo',2,$1,'Fan','Fixture withheld')`,
          [t.accounts[0]!.id],
        );
        const waiting = sendChat(t, 1, 1, 'Two');
        await until(
          async () =>
            !!(
              await pool.query(
                'SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))',
                [pid],
              )
            ).rowCount,
          'Expected serialization',
        );
        await r.redis.publish(channel, '2');
        expect((await (await fetch(t.base(1) + 'matches/demo/chat')).json()).messages.length).toBe(
          1,
        );
        await gate.query('ROLLBACK');
        expect((await waiting).seq).toBe(2);
      } finally {
        await gate.query('ROLLBACK');
        gate.release();
      }
      await until(() => a.received.length === 2 && b.received.length === 2, 'Missing second chat');
      proxy.cut();
      await until(async () => (await count()) === 1, 'Redis interruption');
      expect((await sendChat(t, 1, 1, 'Three')).status).toBe(201);
      await until(() => a.received.length === 3, 'No successor after disconnect');
      proxy.restore();
      await until(async () => (await count()) === 2, 'Subscription did not recover', 15000);
      await r.servers[0]!.stop();
      await r.start(0);
      await sendChat(t, 1, 1, 'Four');
      const replay = await watchChat(r.address(1), 3);
      const restart = await watchChat(r.address(0), 2);
      // A committed write with no publication models a crash after commit.
      await pool.query(
        `WITH head AS (UPDATE chat_heads SET seq=seq+1 WHERE match_id='demo' RETURNING seq)
 INSERT INTO chat_messages(match_id,seq,user_id,sender,text) SELECT 'demo',seq,$1,'Fan','Five' FROM head`,
        [t.accounts[0]!.id],
      );
      await until(
        () =>
          restart.received.length === 3 && replay.received.length === 2 && b.received.length === 5,
        'Lost final hint',
      );
      expect(b.received.map((x) => x.message.text).join(' ') === 'One Two Three Four Five').toBe(
        true,
      );
      expect(other.received.length).toBe(0);
      expect([restart, b, replay, extra].every((f) => f.ok())).toBe(true);
      expect((await pool.query('SELECT * FROM chat_messages')).rowCount).toBe(5);
      for (const f of [restart, b, replay, extra]) f.socket.close();
      await until(async () => (await count()) === 0, 'Unused subscription');
    } finally {
      await r.close();
    }
  } finally {
    await proxy.close();
  }
}, 35000);

it('fills the boundary race, rejects future cursors and removes a slow socket only', async () => {
  const spy = vi.spyOn(ChatHub.prototype, 'join');
  const { url } = await listen();
  await expect(watchChat(url, 1)).rejects.toThrow('409');
  await expect(watchChat(url, 0, 'missing')).rejects.toThrow('404');
  const slow = await watchChat(url);
  const good = await watchChat(url);
  cleanup.push(async () => {
    good.socket.terminate();
    slow.socket.terminate();
  });
  const slowSocket = spy.mock.calls[0]![1];
  vi.spyOn(slowSocket, 'bufferedAmount', 'get').mockReturnValue(65536);
  const closed = once(slow.socket, 'close');
  const original = ChatHub.prototype.boundary;
  let release!: () => void, ready!: () => void;
  const held = new Promise<void>((r) => {
    release = r;
  });
  const reached = new Promise<void>((r) => {
    ready = r;
  });
  vi.spyOn(ChatHub.prototype, 'boundary').mockImplementationOnce(async function (
    this: ChatHub,
    id,
  ) {
    const seq = await original.call(this, id);
    ready();
    await held;
    return seq;
  });
  const late = watchChat(url);
  await reached;
  try {
    await db.pool
      .query(`INSERT INTO users(name,email,password_hash) VALUES('Demo','demo@example.test','disabled');
 INSERT INTO chat_heads VALUES('demo',1);
 INSERT INTO chat_messages(match_id,seq,user_id,sender,text) SELECT 'demo',1,id,'Fan','One' FROM users`);
  } finally {
    release();
  }
  const joining = await late;
  cleanup.push(async () => joining.socket.terminate());
  expect((await closed)[0]).toBe(1006);
  await until(() => good.received.length === 1 && joining.received.length === 1, 'Concurrent join');
  expect(joining.ok() && good.ok()).toBe(true);
}, 15000);
