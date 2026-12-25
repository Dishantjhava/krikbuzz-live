import { createServer } from 'node:net';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import serveStatic from '@fastify/static';
import { createApi } from '../server/api.ts';
import { newMatch, deliver } from '../server/engine.ts';
import { testDatabase } from './db.ts';
import type { Ball, Outcome } from '../shared/cricket.ts';

import { installGateway } from '../server/gateway.ts';
import { createRedisClient } from '../server/redis.ts';
import { transaction } from '../server/database.ts';

type Demo = {
  url: string;
  play: (...outcomes: Outcome[]) => Promise<void>;
  backfill: (count: number) => Promise<string>;
  restart: () => Promise<void>;
  subscriptions: () => Promise<number>;
};
const withMatch = test.extend<{ demo: Demo; url: string }>({
  url: async ({ demo }, use) => use(demo.url),
  demo: async ({}, use) => {
    const db = await testDatabase();
    const prefix = 'browser:' + db.schema;
    const secret = randomBytes(48).toString('hex');
    const redis = createRedisClient(() => {});
    let app = await createApi(db.pool, secret);
    const temp = createServer();
    temp.listen(0, '127.0.0.1');
    await once(temp, 'listening');
    const address = temp.address();
    if (!address || typeof address === 'string') throw Error('Missing test port');
    const port = address.port;
    await new Promise<void>((resolve) => temp.close(() => resolve()));
    async function start() {
      installGateway(app, db.pool, { prefix, origins: 'http://127.0.0.1:' + port });
      await app.register(serveStatic, {
        root: fileURLToPath(new URL('../dist/', import.meta.url)),
      });
      const url = await app.listen({ host: '127.0.0.1', port });

      return url;
    }
    try {
      await redis.connect();
      // Start over ten with a wide. There should be 55 deliveries, but only 54 legal balls.
      let m = newMatch();
      for (const outcome of [4, 'W', ...Array<1>(52).fill(1), 'Wd'] as Outcome[]) {
        const { match, ball } = deliver(m, outcome, new Date().toISOString());
        await db.pool.query("INSERT INTO balls(match_id,seq,event) VALUES ('demo',$1,$2)", [
          ball.seq,
          ball,
        ]);
        m = match;
      }
      await db.pool.query('UPDATE matches SET snapshot=$1', [m]);
      const url = await start();
      const subscriptions = async () =>
        ((await redis.sendCommand(['PUBSUB', 'NUMSUB', prefix + ':demo'])) as [string, number])[1];
      const play = async (...outcomes: Outcome[]) => {
        for (const outcome of outcomes) {
          const { match, ball } = deliver(m, outcome, new Date().toISOString());
          await transaction(db.pool, async (db) => {
            await db.query("INSERT INTO balls VALUES ('demo',$1,$2)", [ball.seq, ball]);
            await db.query('UPDATE matches SET snapshot=$1', [match]);
          });
          m = match;
          await redis.publish(prefix + ':demo', JSON.stringify({ ...ball, matchId: 'demo' }));
        }
      };
      async function restart() {
        await app.close();
        app = await createApi(db.pool, secret);
        await start();
      }
      async function backfill(count: number) {
        const events: Ball[] = [];
        for (let n = 0; n < count; n++) {
          const { match, ball } = deliver(m, 1, new Date().toISOString());
          events.push(ball);
          m = match;
        }
        await transaction(db.pool, async (db) => {
          await db.query(
            `INSERT INTO balls(match_id,seq,event)
            SELECT 'demo',(event->>'seq')::bigint,event FROM jsonb_array_elements($1::jsonb) AS event`,
            [JSON.stringify(events)],
          );
          await db.query('UPDATE matches SET snapshot=$1', [m]);
        });
        const last = events.at(-1)!;
        return last.score + '/' + last.wickets;
      }
      await use({ url, play, restart, subscriptions, backfill });
    } finally {
      await app.close();
      redis.destroy();
      await db.close();
    }
  },
});

withMatch(
  'scorecard, over-opening wide, complete history, filtering and connection recovery',
  async ({ page, url, context }) => {
    await page.goto(url);
    await expect(page.locator('.total')).toHaveText('57/1(9.0 ov)');
    await expect(page.getByRole('table', { name: 'India innings bowling' })).toContainText(
      'Matthew Short',
    );
    for (const width of [320, 390, 560, 768, 1024, 1360]) {
      await page.setViewportSize({ width, height: 860 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    }
    await page.getByRole('button', { name: 'Full scorecard' }).click();
    await expect(page.locator('.full .stats table').first().locator('tbody tr')).toHaveCount(11);
    await page.getByRole('link', { name: 'Ball by ball' }).click();
    await expect(page.locator('.feed li')).toHaveCount(55);
    await page.getByLabel('Filter deliveries').selectOption('Wickets');
    await expect(page.locator('.feed li')).toHaveCount(1);
    await expect(page.locator('.feed li')).toContainText('OUT! Bowled');
    await context.setOffline(true);
    await expect(page.locator('.badge')).toHaveText('Offline');
    await expect(page.locator('.total')).toContainText('57/1');
    await context.setOffline(false);
    await expect(page.locator('.badge')).toHaveText('Live');
  },
);

withMatch('mobile signup, reload, logout and login', async ({ page, url }) => {
  await page.setViewportSize({ width: 375, height: 810 });
  const password = randomBytes(16).toString('hex');
  await page.goto(url);
  const dialog = page.getByRole('dialog');
  for (const signup of [true, false]) {
    await page.getByRole('button', { name: 'Sign in' }).click();
    if (signup) {
      await dialog.getByText('New here? Create account').click();
      await dialog.getByLabel('Name').fill('Test fan');
    }
    await dialog.getByLabel('Email').fill('fan@example.test');
    await dialog.getByLabel('Password').fill(password);
    await dialog
      .getByRole('button', { name: signup ? 'Create account' : 'Sign in', exact: true })
      .click();
    await expect(dialog).toBeHidden();
    await page.reload();
    await page.getByRole('button', { name: 'Test fan' }).click();
    await dialog.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  }
});

withMatch(
  'opens at the snapshot sequence, fills the handshake gap, preserves reading position and never polls',
  async ({ page, demo }) => {
    const sockets: string[] = [];
    let snapshots = 0;
    page.on('websocket', (ws) => sockets.push(ws.url()));
    await page.route('**/api/matches', async (route) => {
      snapshots++;
      const response = await route.fetch();
      if (snapshots === 1) await demo.play(4, 2);
      await route.fulfill({ response });
    });
    await page.goto(demo.url);
    await expect(page.locator('.badge')).toHaveText('Live');
    await expect(page.locator('.total')).toContainText('63/1');
    await expect(page.getByText('Recovered 2 deliveries')).toBeVisible();
    expect(sockets).toEqual([demo.url.replace('http:', 'ws:') + '/ws?matchId=demo&since=55']);
    await page.getByRole('link', { name: 'Ball by ball' }).click();
    await expect(page.locator('.feed li')).toHaveCount(57);
    const row = page.locator('[data-seq="25"]');
    await row.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const before = (await row.boundingBox())!.y;
    await demo.play(6);
    await expect(page.locator('.total')).toContainText('69/1');
    await expect(page.locator('.feed li')).toHaveCount(58);
    expect(Math.abs((await row.boundingBox())!.y - before)).toBeLessThan(2);
    await page.getByRole('link', { name: 'Scorecard', exact: true }).click();
    // Advance the browser clock beyond many former poll intervals.
    await page.clock.install();
    await page.clock.fastForward(15000);
    await demo.play(1);
    await expect(page.locator('.total')).toContainText('70/1');
    expect(snapshots).toBe(1);
    expect(sockets).toHaveLength(1);
    await page.reload();
    await expect(page.locator('.badge')).toHaveText('Live');
    expect(sockets.at(-1)).toContain('since=59');
    expect(snapshots).toBe(2);
    await page.goto('about:blank');
    await expect.poll(demo.subscriptions).toBe(0);
  },
);

withMatch(
  'reconnects after offline cycles, an independent gateway lifecycle and tab restoration',
  async ({ page, context, demo }) => {
    const sockets: string[] = [];
    page.on('websocket', (ws) => sockets.push(ws.url()));
    await page.goto(demo.url);
    await expect(page.locator('.badge')).toHaveText('Live');
    for (let i = 0; i < 3; i++) {
      await context.setOffline(true);
      await expect(page.locator('.badge')).toHaveText('Offline');
      await demo.play(1, 2, 4);
      await expect(page.locator('.total')).toContainText(57 + 7 * i + '/1');
      await context.setOffline(false);
      await expect(page.locator('.badge')).toHaveText('Live');
      await expect(page.getByText('Recovered 3 deliveries')).toBeVisible();
      await expect(page.locator('.total')).toContainText(64 + 7 * i + '/1');
      expect(sockets.at(-1)).toContain('since=' + (55 + i * 3));
    }
    await demo.restart();
    await demo.play(6);
    await expect(page.locator('.total')).toContainText('84/1', { timeout: 10000 });
    await expect(page.locator('.badge')).toHaveText('Live');
    await page.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })),
    );
    await expect.poll(demo.subscriptions).toBe(0);
    await demo.play(1);
    await page.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })),
    );
    await expect(page.locator('.total')).toContainText('85/1');
    await expect.poll(demo.subscriptions).toBe(1);
  },
);

withMatch(
  'ignores duplicates and refreshes the authoritative snapshot on a corrupted score',
  async ({ page, demo }) => {
    let snapshots = 0;
    page.on('request', (r) => {
      if (r.url().endsWith('/api/matches')) snapshots++;
    });
    await page.addInitScript(() => {
      const Native = window.WebSocket;
      window.WebSocket = class extends Native {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols);
          this.addEventListener('message', (event) => {
            if (!event.isTrusted) return;
            const ball = JSON.parse(event.data);
            if (ball.type !== 'ball') return;
            if (ball.seq === 56)
              this.dispatchEvent(new MessageEvent('message', { data: event.data }));
            if (ball.seq === 57) {
              event.stopImmediatePropagation();
              this.dispatchEvent(
                new MessageEvent('message', { data: JSON.stringify({ ...ball, score: 999 }) }),
              );
            }
          });
        }
      };
    });
    await page.goto(demo.url);
    await expect(page.locator('.badge')).toHaveText('Live');
    await demo.play(4);
    await expect(page.locator('.total')).toContainText('61/1');
    expect(snapshots).toBe(1);
    await demo.play(2);
    await expect(page.locator('.total')).toContainText('63/1');
    await expect(page.locator('.badge')).toHaveText('Live');
    expect(snapshots).toBe(2);
  },
);

withMatch(
  'applies innings and round changes after retryable close 1013 on a mobile viewport',
  async ({ page, demo }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    await page.addInitScript(() => {
      const Native = window.WebSocket;
      window.WebSocket = class extends Native {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols);
          window.addEventListener(
            'test-retry',
            () => this.dispatchEvent(new CloseEvent('close', { code: 1013 })),
            { once: true },
          );
        }
      };
    });
    await page.goto(demo.url);
    await expect(page.locator('.badge')).toHaveText('Live');
    await page.evaluate(() => window.dispatchEvent(new Event('test-retry')));
    await expect(page.locator('.badge')).toHaveText('Reconnecting');
    await demo.play(...Array<'W'>(9).fill('W'), 1);
    await expect(page.locator('.badge')).toHaveText('Live');
    await expect(page.locator('.total').last()).toContainText('1/0');
    await expect(page.locator('.rates')).toContainText('Target 58');
    await expect(page.locator('.rates')).toContainText('RRR 2.87');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await demo.play(...Array<'W'>(10).fill('W'), 4);
    await expect(page.locator('.total')).toHaveCount(1);
    await expect(page.locator('.total')).toHaveText('4/0(0.1 ov)');
    await expect(page.locator('.feed li')).toHaveCount(1);
  },
);

withMatch(
  'renders a thousand missed deliveries once after the synchronization marker',
  async ({ page, demo }) => {
    let expected = '';
    await page.addInitScript(() => {
      const scores = new Set<string>();
      Object.assign(window, { scores });
      new MutationObserver(() => {
        const score = document.querySelector('.total strong')?.textContent;
        if (score) scores.add(score);
      }).observe(document, { childList: true, subtree: true, characterData: true });
    });
    await page.route(
      '**/api/matches',
      async (route) => {
        const response = await route.fetch();
        expected = await demo.backfill(1000);
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await page.goto(demo.url);
    await expect(page.getByText('Recovered 1000 deliveries')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('.badge')).toHaveText('Live');
    await expect(page.locator('.total strong').last()).toHaveText(expected);
    const rendered = await page.evaluate(
      () => (window as Window & { scores?: Set<string> }).scores?.size,
    );
    expect(rendered).toBeLessThanOrEqual(2);
  },
);
