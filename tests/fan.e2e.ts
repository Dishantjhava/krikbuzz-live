import { createServer } from 'node:net';
import { execFileSync, fork, type ChildProcess } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { test, expect, type Page, type Route } from '@playwright/test';
import { settleNext } from '../server/settlement.ts';
import { picks } from './overs.ts';
import serveStatic from '@fastify/static';
import { createApi } from '../server/api.ts';
import { newMatch, deliver } from '../server/engine.ts';
import { testDatabase } from './db.ts';
import type { Ball, Outcome } from '../shared/cricket.ts';

import { installGateway } from '../server/gateway.ts';
import { createRedisClient } from '../server/redis.ts';
import { transaction } from '../server/database.ts';
import { testModerate } from './chat-fixture.ts';
import { Generation } from '../server/generation.ts';
import { processOne } from '../server/commentary.ts';
import { fixture } from './load/ai.ts';

type Demo = {
  recap: (state: 'pending' | 'complete') => Promise<void>;
  completeLines: () => Promise<void>;
  seedChat: () => Promise<void>;
  secondGateway: () => Promise<string>;
  seedPicks: (count: number) => Promise<void>;
  settle: () => Promise<void>;
  url: string;
  play: (...outcomes: Outcome[]) => Promise<void>;
  backfill: (count: number) => Promise<string>;
  restart: () => Promise<void>;
  subscriptions: () => Promise<number>;
};
const withMatch = test.extend<{ demo: Demo; url: string; assistant: boolean }>({
  assistant: [false, { option: true }],
  url: async ({ demo }, use) => use(demo.url),
  demo: async ({ assistant }, use) => {
    const db = await testDatabase();
    const prefix = 'browser:' + db.schema;
    const secret = randomBytes(48).toString('hex');
    const redis = createRedisClient(() => {});
    const ai = assistant
      ? new Generation(
          db.pool,
          {
            source: 'Fixture',
            run: async () => ({
              status: 200,
              text: JSON.stringify({ tool: 'leader', innings: 1 }),
            }),
          },
          { ask: 1, summary: 0, commentary: 0 },
        )
      : undefined;
    let app = await createApi(db.pool, secret, { moderate: testModerate }, ai);
    let second: ChildProcess | undefined;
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
        app = await createApi(db.pool, secret, { moderate: testModerate }, ai);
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
      async function settle() {
        while (await settleNext(db.pool)) {}
      }
      await use({
        async seedChat() {
          await db.pool
            .query(`INSERT INTO users(email,name,password_hash) VALUES ('history@example.test','History','disabled');
          INSERT INTO chat_heads VALUES ('demo',140);
          INSERT INTO chat_messages(match_id,seq,user_id,sender,text)
          SELECT 'demo',i,id,'Fan 0123abcd','Match update '||i FROM users CROSS JOIN generate_series(1,140) i WHERE email='history@example.test'`);
        },
        async secondGateway() {
          second = fork(new URL('./load/worker.ts', import.meta.url), [], {
            execArgv: ['--import', 'tsx'],
            env: {
              ...process.env,
              LOAD_MODE: 'browser',
              LOAD_SCHEMA: db.schema,
              WS_ALLOWED_ORIGINS: url,
              JWT_SECRET: secret,
            },
          });
          const [{ address }] = await Promise.race([
            once(second, 'message'),
            once(second, 'exit').then(() => {
              throw Error('Second gateway stopped before startup');
            }),
          ]);
          return address.replace('http:', 'ws:');
        },
        url,
        play,
        recap: async (state) => {
          if (state === 'pending')
            await db.pool.query(
              "UPDATE ai_work SET state='pending' WHERE task='summary' AND seq=64",
            );
          else expect(await processOne(new Generation(db.pool, fixture))).toBe(true);
        },
        completeLines: async () => {
          // The delayed fixture upgrades rows above a fan reading earlier deliveries.
          await db.pool.query(`UPDATE ai_work w SET source='Fixture',state='ready',
            result=to_jsonb((b.event->>'bowler') || ' to ' || (b.event->>'batter') || ' — A single!')
            FROM balls b WHERE b.match_id=w.match_id AND b.seq=w.seq AND w.task='commentary'
            AND w.seq BETWEEN 39 AND 54`);
        },
        restart,
        subscriptions,
        backfill,
        settle,
        seedPicks: async (count) => {
          await picks(db.pool, count);
          await db.pool.query("UPDATE users SET name=repeat('L',64) WHERE name='Fan 1'");
        },
      });
    } finally {
      if (second && second.exitCode === null && second.signalCode === null) {
        const closed = once(second, 'exit');
        if (second.connected) second.send('stop');
        const timer = setTimeout(() => second?.kill(), 6000);
        await closed;
        clearTimeout(timer);
      }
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
    await expect(page.locator('.feed li')).toContainText('OUT! Wicket');
    await expect(page.locator('.feed li')).toContainText(/km\/h · (Bowled|Caught|LBW|Stumped)/);
    await context.setOffline(true);
    await expect(page.locator('.badge')).toHaveText('Offline');
    await expect(page.locator('.total')).toContainText('57/1');
    await context.setOffline(false);
    await expect(page.locator('.badge')).toHaveText('Live');
  },
);

withMatch(
  'separates recovered runs across innings and rounds without inferring a partial range',
  async ({ page, demo, context }) => {
    await page.goto(demo.url);
    await expect(page.locator('.badge')).toHaveText('Live');
    await context.setOffline(true);
    await expect(page.locator('.badge')).toHaveText('Offline');
    await demo.play(...Array<'W'>(9).fill('W'), 'Wd', ...Array<'W'>(10).fill('W'), 4);
    await context.setOffline(false);
    await expect(page.locator('.away summary')).toHaveCount(3);
    await expect(page.locator('.away summary').nth(1)).toContainText(
      'Innings 2 · 1 run · 10 wickets',
    );
    await page.locator('.away summary').nth(1).click();
    await expect(page.locator('.away details[open] p')).toHaveCount(11);
    await expect(page.locator('.away details[open] p').first()).toContainText('Wide');
    await expect(page.locator('.away summary').last()).toContainText(
      'Round 2 · Innings 1 · 4 runs',
    );
  },
);
withMatch(
  'recap numerals and long questions reflow without hidden digits',
  async ({ demo, page }) => {
    await page.setViewportSize({ width: 768, height: 960 });
    await demo.play(...Array<'W'>(9).fill('W'));
    await page.goto(demo.url);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const values = page.locator('.highlight-row b');
    await expect(values.first()).toHaveText('26');
    const field = page.getByLabel('Match question');
    const question =
      'How many runs did Suryakumar Yadav score in the first innings, and how many legal deliveries did he face for India before the innings ended?';
    await field.fill(question);
    await page.evaluate(() => document.fonts.ready);
    for (const width of [768, 320, 375, 390, 1024, 1440]) {
      await page.setViewportSize({ width, height: 950 });
      await page
        .locator('.story')
        .screenshot({ path: 'playwright-report/day4-fixes/after-' + width + '.png' });
      await readableCards(page);
      await expect(field).toHaveValue(question);
      if (width <= 390) expect((await field.boundingBox())!.height).toBeGreaterThan(65);
    }
    await field.fill('How many wickets did Australia take?');
    await field.press('Enter');
    await expect(page.locator('.ask-card')).toContainText('Australia took 10 wickets.');
    await page.getByRole('button', { name: 'Show the balls' }).click();
    const links = page.locator('[aria-label="Dismissals"] button');
    await expect(links).toHaveCount(10);
    await links.last().click();
    await expect(page.locator('.ball-note')).toContainText('Delivery #64');
    await page.getByRole('button', { name: 'Back to live' }).click();
    await expect(page.locator('.hero')).toBeFocused();
  },
);
async function readableCards(page: Page) {
  const ok = await page.locator('.highlight-row b').evaluateAll((nodes) =>
    nodes.map((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const card = node.closest('button')!;
      return (
        range.getClientRects().length === 1 &&
        node.scrollWidth <= node.clientWidth &&
        card.scrollWidth <= card.clientWidth &&
        card.scrollHeight <= card.clientHeight
      );
    }),
  );
  expect(ok).toEqual([true, true, true]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}
withMatch(
  'three-digit highlights, keyboard reflow and Hindi composition stay usable',
  async ({ demo, page }) => {
    await demo.play(...Array<6>(36).fill(6), ...Array<'W'>(9).fill('W'));
    await page.goto(demo.url);
    await expect(page.locator('.highlight-row b').first()).toHaveText(/^\d{3}$/);
    await expect(page.locator('.highlight-row')).toContainText('Suryakumar Yadav');
    await page.evaluate(() => document.fonts.ready);
    for (const width of [1440, 1024, 768, 390, 375, 320]) {
      await page.setViewportSize({ width, height: 850 });
      await readableCards(page);
    }
    // 320 CSS px gives the same layout width as a 640px canvas at 200% zoom.
    const field = page.getByRole('textbox', { name: 'Match question' });
    const send = page.getByRole('button', { name: 'Ask', exact: true });
    await field.fill('x'.repeat(185));
    await expect(field).toHaveValue('x'.repeat(180));
    await field.press('Control+Home');
    await field.press('Delete');
    await field.press('a');
    await expect(field).toHaveValue('a' + 'x'.repeat(179));
    await page.setViewportSize({ width: 320, height: 320 });
    await field.scrollIntoViewIfNeeded();
    await expect(field).toBeFocused();
    await field.press('Tab');
    await expect(send).toBeFocused();
    await expect(send).toBeInViewport({ ratio: 1 });
    expect(await send.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('solid');
    await send.press('Shift+Tab');
    await expect(field).toBeFocused();
    expect(await field.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('solid');
    await page
      .locator('.story')
      .screenshot({ path: 'playwright-report/day4-fixes/three-digit-320.png' });
    let calls = 0;
    page.on('request', (req) => {
      if (req.url().includes('/ask?')) calls++;
    });
    const hindi = 'सबसे ज्यादा रन किसने बनाए?';
    await field.fill(hindi);
    await field.dispatchEvent('compositionstart');
    await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
    await field.dispatchEvent('compositionend');
    await demo.play(0);
    await expect(field).toHaveValue(hindi);
    await expect(field).toBeFocused();
    expect(calls).toBe(0);
    await field.press('Enter');
    await expect(page.locator('.ask-card')).toContainText('legal balls');
    expect(calls).toBe(1);
  },
);

withMatch(
  'three innings highlights survive refresh, chase and round reset',
  async ({ demo, page }) => {
    await page.goto(demo.url);
    const field = page.getByLabel('Match question');
    await field.fill('Still typing');
    await demo.play(...Array<'W'>(9).fill('W'));
    const cards = page.locator('.highlight-row button');
    await expect(cards).toHaveCount(3);
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('Still typing');
    await demo.play(...Array<'W'>(10).fill('W'), 0);
    await page.reload();
    await page.getByLabel('Replay innings').selectOption({ label: 'Round 1 · Innings 1' });
    for (let i = 0; i < 3; i++) {
      await cards.nth(i).click();
      await expect(page.locator('.proof')).toContainText('As of #64');
      if (i === 1)
        for (const width of [320, 390, 768, 1440]) {
          await page.setViewportSize({ width, height: 950 });
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          ).toBe(true);
          await page
            .locator('.story')
            .screenshot({ path: 'playwright-report/ai/recap-' + width + '.png' });
        }
      await page.getByRole('button', { name: 'Back to live' }).click();
    }
  },
);

withMatch(
  'retains the selected recap after eviction and opens all three frozen highlights',
  async ({ demo, page }) => {
    withMatch.setTimeout(60000);
    const out = Array<'W'>(10).fill('W');
    await demo.play(...out.slice(1));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(demo.url);
    const cards = page.locator('.moments');
    for (const label of [
      'Scorebook · As of #64',
      'Scorebook · AI pending',
      'Fixture · As of #64',
    ]) {
      if (label.includes('pending')) await demo.recap('pending');
      if (label.startsWith('Fixture')) await demo.recap('complete');
      await expect(cards).toContainText(label);
      for (const width of [320, 390, 768, 1440]) {
        await page.setViewportSize({ width, height: 920 });
        await readableCards(page);
      }
    }
    await demo.play(...out);
    const select = page.getByLabel('Replay innings');
    await expect(select).toHaveValue('74');
    await select.selectOption('64');
    await demo.play(...out, ...out, ...out, 1, 1);
    await expect(select.locator('option').first()).toHaveAttribute('value', '105');
    await expect(select).toHaveValue('64');
    const buttons = cards.locator('.highlight-row button');
    for (let i = 0; i < 3; i++) {
      const button = buttons.nth(i);
      await button.press('Enter');
      const proof = page.locator('.proof');
      await expect(proof).toBeFocused();
      await expect(proof).toContainText('Round 1 · Innings 1 · As of #64');
      if (i === 0)
        await expect(proof).toContainText(
          (await button.locator('strong').innerText()) + ' · 26 runs',
        );
      if (i === 1) await expect(proof.locator('h2')).toContainText('Over 1 · 8 runs');
      if (i === 2) await expect(proof.locator('h2')).toContainText('Over 8 ·');
      await page.getByRole('button', { name: 'Back to live' }).press('Enter');
      await expect(page.locator('.hero')).toBeFocused();
      await expect(page.locator('.total')).toContainText('1/0');
    }
  },
);

withMatch(
  'scorebook evidence stays pinned with extras and keyboard navigation',
  async ({ page, demo }) => {
    await demo.play(6, 6, 6, 0, 0, 0);
    await page.goto(demo.url);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const field = page.getByRole('textbox', { name: 'Match question' });
    await field.fill('Which over cost Australia the most?');
    await field.press('Enter');
    await expect(page.locator('.ask-card')).toContainText('Over 10 · 19 runs');
    await page.getByRole('button', { name: 'Show the balls' }).click();
    await expect(page.locator('.ball-picks button')).toHaveCount(7);
    await expect(page.locator('.proof')).toBeFocused();
    await page.getByRole('button', { name: 'Delivery 55 · Wide' }).click();
    await expect(page.locator('.ball-note')).toContainText('Wide');
    await demo.play(4);
    await expect(page.locator('.total')).toContainText('79/1');
    await expect(page.locator('.proof')).toContainText('As of #61');
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 960 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      expect((await field.boundingBox())!.width).toBeGreaterThan(170);
      await page
        .locator('.story')
        .screenshot({ path: 'playwright-report/ai/ask-' + width + '.png' });
    }
    await page.getByRole('button', { name: 'Previous over' }).click();
    await expect(page.locator('.over-card h2')).toContainText('Over 9');
    await page.getByRole('button', { name: 'Next over' }).click();
    await page.getByRole('button', { name: 'Back to live' }).click();
    await expect(page.locator('.hero')).toBeFocused();
    await page.getByRole('button', { name: 'Fastest ball?' }).click();
    await expect(page.locator('.ask-card')).toContainText('does not measure');
    await field.fill('सबसे ज्यादा रन किसने बनाए?');
    await field.press('Enter');
    await expect(page.locator('.ask-card')).toContainText('legal balls');
    await page.getByRole('button', { name: 'Show the balls' }).click();
    await expect(page.locator('.proof')).toContainText('legal balls');
  },
);

withMatch.describe('Optional interpretation', () => {
  withMatch.use({ assistant: true });
  withMatch(
    'distinguishes a fixture interpretation from a new Scorebook answer after exhaustion',
    async ({ page, demo }) => {
      await page.goto(demo.url);
      const ask = page.getByRole('button', { name: 'Top scorer?' });
      const result = page.locator('.ask-card [role=status]');
      await ask.click();
      await expect(result).toContainText('Fixture interpretation · Scorebook statistics');
      await expect(result).toContainText('As of #55');
      await demo.play(4);
      await expect(page.locator('.total')).toContainText('61/1');
      await ask.click();
      await expect(result).toContainText('As of #56');
      await expect(result).not.toContainText('Fixture');
      await expect(result).toContainText('Scorebook');
      await page.getByRole('button', { name: 'Show the balls' }).press('Enter');
      await expect(page.locator('.proof')).toContainText('As of #56');
    },
  );
});

withMatch(
  'question retry stays keyboard accessible and does not replace live scoring',
  async ({ page, demo }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.route(
      '**/ask?evidence=1',
      (route) => route.fulfill({ status: 503, json: { error: 'Assistant unavailable.' } }),
      { times: 1 },
    );
    await page.goto(demo.url);
    const field = page.getByLabel('Match question');
    await field.focus();
    await expect(page.getByRole('button', { name: 'Ask', exact: true })).toBeDisabled();
    await field.fill('Suryakumar Yadav runs');
    await field.press('Enter');
    await expect(page.locator('.ask-card')).toContainText('Assistant unavailable');
    await demo.play(4);
    await expect(page.locator('.total')).toContainText('61/1');
    const retry = page.getByRole('button', { name: 'Retry', exact: true });
    await retry.focus();
    await retry.press('Enter');
    const link = page.getByRole('button', { name: 'Show the balls' });
    await expect(link).toBeVisible();
    await link.press('Enter');
    await expect(page.locator('.proof')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Back to live' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('.hero')).toBeFocused();
  },
);

withMatch(
  'late commentary preserves focus and the reading anchor and returns after reload',
  async ({ page, demo }) => {
    await page.setViewportSize({ width: 320, height: 680 });
    await page.goto(demo.url + '#deliveries');
    await expect(page.locator('.feed li')).toHaveCount(55);
    const row = page.locator('.feed [data-seq="18"]');
    const filter = page.getByLabel('Filter deliveries');
    await filter.focus();
    await row.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const top = (await row.boundingBox())!.y;
    const line = page.locator('.feed [data-seq="54"]');
    await expect(line).toContainText('Scorebook');
    await demo.completeLines();
    await expect(line).toContainText('Fixture');
    await expect(page.locator('.feed [data-seq="55"]')).toContainText('Scorebook');
    await expect(filter).toBeFocused();
    expect(Math.abs((await row.boundingBox())!.y - top)).toBeLessThan(2);
    await page.reload();
    await expect(line).toContainText('A single!');
    await expect(line).toHaveCount(1);
    await page.setViewportSize({ width: 1440, height: 900 });
    await demo.play(4);
    await expect(page.locator('.feed [data-seq="56"]')).toContainText('FOUR!');
    await expect(line).toContainText('Fixture');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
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

async function chatTab(page: Page) {
  await page.getByRole('link', { name: 'Chat', exact: true }).click();
  await expect(page.locator('.chat-state')).toHaveText('Live');
}
async function say(page: Page, text: string) {
  await page.getByLabel('Chat message', { exact: true }).fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}
withMatch(
  'chat reaches a second gateway, survives refresh and offline periods, keeps the score live on denial',
  async ({ page, browser, demo }) => {
    const second = await demo.secondGateway();
    const b = await browser.newPage();
    try {
      const sockets: string[] = [];
      b.on('websocket', (ws) => sockets.push(ws.url()));
      await b.addInitScript((host) => {
        const Native = window.WebSocket;
        window.WebSocket = class extends Native {
          constructor(url: string | URL, protocols?: string | string[]) {
            const dest = new URL(url);
            dest.host = new URL(host).host;
            super(dest, protocols);
          }
        };
      }, second);
      await b.route('**/api/matches/demo/chat*', async (route) => {
        const dest = new URL(route.request().url());
        dest.host = new URL(second).host;
        await route.fulfill({ response: await route.fetch({ url: dest.href }) });
      });
      await page.goto(demo.url);
      await chatTab(page);
      await expect(page.locator('.chat-empty')).toBeVisible();
      await page.getByRole('button', { name: 'Sign in to chat' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await loginFan(page, demo, 'Anika');
      await loginFan(b, demo, 'Vikram');
      await Promise.all([chatTab(b), chatTab(page)]);
      expect(sockets.some((url) => url.startsWith(second + '/ws/chat?'))).toBe(true);
      const input = page.getByLabel('Chat message', { exact: true });
      await input.focus();
      await input.fill('क्या छक्का है! 🏏');
      await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
      await expect(input).toBeFocused();
      await input.press('Enter');
      for (const viewer of [page, b])
        await expect(viewer.locator('.chat li p')).toHaveText(['क्या छक्का है! 🏏']);
      await page.reload();
      await expect(page.locator('.chat li p')).toHaveCount(1);
      await b.context().setOffline(true);
      await expect(b.locator('.chat-state')).toHaveText('Offline');
      await say(page, 'Great fielding at the boundary.');
      await expect(page.locator('.chat li p')).toHaveCount(2);
      await b.context().setOffline(false);
      await expect(b.locator('.chat li p')).toHaveCount(2);
      await say(b, 'What a finish!');
      await expect(page.locator('.chat li p')).toHaveCount(3);
      await say(page, 'Fixture deny');
      await expect(page.locator('.chat form')).toContainText('Message blocked');
      await say(page, 'Fixture outage');
      await expect(page.locator('.chat form')).toContainText('Moderation unavailable');
      await demo.play(4);
      await expect(page.locator('.total')).toContainText('61/1');
      for (const viewer of [page, b]) await expect(viewer.locator('.chat li p')).toHaveCount(3);
      await input.fill('');
      for (const width of [320, 375, 390, 768, 1024, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        expect((await page.locator('.chat .primary').boundingBox())!.height).toBeGreaterThanOrEqual(
          44,
        );
        if ((width === 390 || width === 1440) && process.env.CAPTURE_CHAT === '1') {
          await page.evaluate(() => {
            (document.activeElement as HTMLElement)?.blur();
            return document.fonts.ready;
          });
          await page.screenshot({
            path: 'playwright-report/day4/chat-' + width + '.png',
            fullPage: true,
            animations: 'disabled',
          });
        }
      }
      await page.locator('button.account').click();
      await page.getByRole('button', { name: 'Sign out' }).click();
      await expect(page.locator('.chat li p')).toHaveCount(3);
      await expect(page.locator('.chat textarea')).toHaveCount(0);
    } finally {
      await b.close();
    }
  },
);
withMatch(
  'chat limits a sixth attempt, supports long safe text and preserves reading position',
  async ({ page, demo }) => {
    await demo.seedChat();
    await page.setViewportSize({ width: 320, height: 800 });
    await loginFan(page, demo, 'LongName'.repeat(8));
    await chatTab(page);
    const list = page.locator('.chat ol');
    await expect(list.locator('[data-seq]')).toHaveCount(30);
    await list.evaluate((el) => {
      el.scrollTop = 0;
    });
    await page.getByText('Older messages').click();
    await expect(list.locator('[data-seq]')).toHaveCount(60);
    const position = await list.evaluate((el) => el.scrollTop);
    expect(position).toBeGreaterThan(0);
    const input = page.locator('.chat textarea');
    await input.fill('🏏'.repeat(281));
    await expect(page.locator('.chat .primary')).toBeDisabled();
    await say(page, '<b>Four</b>' + 'x'.repeat(269));
    await expect(page.locator('.chat-jump')).toBeVisible();
    expect(await list.evaluate((el) => el.scrollTop)).toBe(position);
    await page.locator('.chat-jump').click();
    await expect(list.locator('li p').last()).toContainText('<b>Four</b>');
    await expect(list.locator('li p b')).toHaveCount(0);
    expect(await list.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(page.locator('.chat-state')).toHaveText('Live');
    for (let i = 2; i <= 5; i++) {
      await say(page, 'Cheer ' + i);
      await expect(input).toHaveValue('');
    }
    await say(page, 'Sixth');
    await expect(page.locator('.chat form')).toContainText('Rate limit');
    await expect(page.locator('.chat .primary')).toBeDisabled();
    await expect(page.locator('.chat .primary')).toBeEnabled({ timeout: 12000 });
    await input.focus();
    await input.press('Tab');
    await expect(page.locator('.chat .primary')).toBeFocused();
  },
);
withMatch(
  'chat retries an uncertain post only on request and clears private state on logout',
  async ({ page, demo }) => {
    await loginFan(page, demo, 'First account');
    await chatTab(page);
    const keys: string[] = [];
    await page.route('**/api/matches/demo/chat', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      keys.push(route.request().headers()['idempotency-key']!);
      if (keys.length !== 1) return route.continue();
      await route.fetch();
      await route.abort();
    });
    await say(page, 'Great catch!');
    await expect(page.locator('.chat form')).toContainText('Delivery uncertain');
    await expect(page.locator('.chat li p')).toHaveCount(1);
    expect(keys.length).toBe(1);
    await page.getByRole('button', { name: 'Retry send' }).click();
    await expect(page.locator('.chat form')).toContainText('Message sent');
    expect(keys.length === 2 && !!keys[0] && keys[0] === keys[1]).toBe(true);
    await expect(page.locator('.chat li p')).toHaveCount(1);
    await page.evaluate(() => {
      const original = window.fetch;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      Object.assign(window, { release });
      window.fetch = async (input, init) => {
        const res = await original(input, init);
        if (String(input).endsWith('/chat') && init?.method === 'POST') {
          Object.assign(window, { held: true });
          await gate;
        }
        return res;
      };
    });
    await say(page, 'Fixture deny');
    await page.waitForFunction(() => (window as any).held);
    await page.locator('button.account').click();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.getByRole('button', { name: 'Sign in to chat' }).click();
    await page.getByText('New here? Create account').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Name').fill('Second account');
    await dialog.getByLabel('Email').fill('second@example.test');
    await dialog.getByLabel('Password').fill(randomBytes(20).toString('hex'));
    await dialog.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(dialog).toBeHidden();
    await page.evaluate(() => (window as any).release());
    await expect(page.locator('.chat textarea')).toHaveValue('');
    await expect(page.locator('.chat form')).not.toContainText('Message blocked');
    await expect(page.locator('.chat li p')).toHaveCount(1);
  },
);

async function loginFan(page: Page, demo: Demo, name: string) {
  const password = randomBytes(20).toString('hex');
  const email = randomBytes(6).toString('hex') + '@example.test';
  const account = await page.request.post(demo.url + '/api/auth/signup', {
    data: { name, email, password },
  });
  expect(account.status()).toBe(201);
  await page.goto(demo.url + '/#predict');
  await page.getByRole('button', { name: 'Join to predict' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Email').fill(email);
  await dialog.getByLabel('Password').fill(password);
  await dialog.getByRole('button', { name: 'Sign in' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('India · Over 11', { exact: true })).toBeVisible();
}

async function pick(page: Page, index: number) {
  await page.locator('.choices button').nth(index).click();
  await page.getByRole('button', { name: 'Submit prediction' }).click();
  await expect(page.locator('.pick-confirm')).toBeVisible();
}
async function capture(page: Page, name: string) {
  const capture = process.env.CAPTURE_PREDICTIONS;
  if (capture === '1' || capture === 'review') {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: 'playwright-report/day3/' + (capture === 'review' ? 'review-' : '') + name + '.png',
      fullPage: true,
      animations: 'disabled',
    });
  }
}

withMatch(
  'prediction options, keyboard, responsive layout and recovery of an accepted pick',
  async ({ page, demo }) => {
    let posts = 0,
      snapshots = 0;
    page.on('request', (r) => {
      if (r.url().endsWith('/api/matches')) snapshots++;
      if (r.url().endsWith('/predictions') && r.method() === 'POST') {
        posts++;
        expect(r.headers()['x-prediction-round']).toBe('1');
      }
    });
    await page.goto(demo.url);
    await page.getByRole('link', { name: 'Predict', exact: true }).click();
    await expect(page.locator('.choices button')).toHaveCount(3);
    await expect(page.locator('.rankings')).toContainText('first settled picks');
    await expect(page.getByText('Join to predict')).toBeVisible();
    expect(snapshots).toBe(1);
    await loginFan(page, demo, 'LongName'.repeat(8));
    await expect(page.locator('.total')).toHaveText('57/1(9.0 ov)');
    await expect(page.locator('.over')).toContainText('This over');
    await expect(page.locator('.over')).toContainText('1 run');
    await expect(page.locator('.pick-target')).toContainText('Over 11');
    const submit = page.getByRole('button', { name: 'Submit prediction' });
    await expect(submit).toBeDisabled();
    for (const width of [320, 375, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 840 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      expect(
        (await page.locator('.choices button').first().boundingBox())!.height,
      ).toBeGreaterThanOrEqual(44);
      expect((await submit.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      if (width === 390) await capture(page, 'mobile-offer');
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const button = page.locator('.choices button').nth(1);
    await button.focus();
    await page.keyboard.press('Space');
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await expect(button).toBeFocused();
    await expect(submit).toBeEnabled();
    await page.getByText('Submit prediction').dblclick();
    await expect(page.getByRole('status').filter({ hasText: 'Prediction accepted' })).toBeVisible();
    await expect(page.locator('.pick-confirm')).toContainText('6–10');
    await page.reload();
    await expect(page.locator('.pick-confirm')).toContainText('6–10');
    await expect(page.locator('.choices button').first()).toBeDisabled();
    const reads = snapshots;
    await demo.play(0, 0, 0, 0, 0, 0);
    await expect(page.locator('.pick-confirm')).toBeVisible();
    await demo.play('Nb');
    await expect(page.locator('.picks-history')).toContainText('Locked');
    await expect(page.locator('.pick-target')).toContainText('Over 12');
    expect(snapshots).toBe(reads);
    expect(posts).toBe(1);
  },
);

withMatch(
  'prediction awards and live boards agree after offline settlement',
  async ({ page, context, browser, demo }) => {
    const b = await browser.newPage(),
      c = await browser.newPage();
    try {
      await loginFan(page, demo, 'Anika Rao');
      await loginFan(b, demo, 'Vikram Singh');
      await loginFan(c, demo, 'Meera Patel');
      await Promise.all([pick(page, 0), pick(b, 1), pick(c, 2)]);
      await demo.play(0, 0, 0, 0, 0, 0, 'Wd');
      await expect(page.locator('.picks-history')).toContainText('Locked');
      await context.setOffline(true);
      await expect(page.locator('.pick-status')).toContainText('Offline');
      await expect(page.locator('.choices button').first()).toBeDisabled();
      await demo.play(0, 0, 0, 0, 0, 0);
      await demo.settle();
      await expect(b.locator('.picks-history')).toContainText('Adjacent +3');
      await expect(c.locator('.picks-history')).toContainText('Miss · 0 pts');
      await context.setOffline(false);
      await expect(page.locator('.picks-history')).toContainText('Correct +10');
      await expect(page.locator('.my-rank')).toContainText('#1 · 10 pts');
      await expect(b.locator('.my-rank')).toContainText('#2 · 3 pts');
      for (const viewer of [page, b, c]) {
        await expect(viewer.locator('.rankings ol b')).toHaveText([
          'Anika Rao',
          'Vikram Singh',
          'Meera Patel',
        ]);
      }
      await page.setViewportSize({ width: 1440, height: 960 });
      await capture(page, 'desktop-standings');
      await page.setViewportSize({ width: 390, height: 844 });
      await capture(page, 'mobile-standings');
    } finally {
      await b.close();
      await c.close();
    }
  },
);

withMatch(
  'prediction voids, stale selections and lost response use reads instead of resubmission',
  async ({ page, demo }) => {
    let posts = 0;
    await loginFan(page, demo, 'Shreya');
    await page.route('**/api/matches/demo/predictions', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      posts++;
      await route.fetch();
      await route.abort();
    });
    await pick(page, 0);
    await demo.play(...Array<'W'>(6).fill('W'), 'W');
    await expect(page.locator('.pick-target')).toContainText('Over 12');
    await pick(page, 2);
    await demo.play('W', 'W');
    await expect(page.locator('.picks-history')).toContainText('Void');
    await expect(page.locator('.pick-target')).toContainText('Australia · Over 1');
    await page.locator('.choices button').first().click();
    await demo.play(...Array<'W'>(10).fill('W'), 0);
    await expect(page.locator('.pick-target')).toContainText('Round 2');
    await expect(page.getByText('Submit prediction')).toBeDisabled();
    await expect(page.locator('.rankings')).toContainText('Round 2');
    expect(posts).toBe(2);
  },
);

withMatch(
  'prediction read errors, public privacy, ties and progressive standings at 320px',
  async ({ page, demo }) => {
    await demo.seedPicks(12);
    await demo.play(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    await demo.settle();
    await page.setViewportSize({ width: 320, height: 800 });
    await page.route('**/api/matches/demo/predictions', (route) => route.fulfill({ status: 503 }), {
      times: 1,
    });
    await page.goto(demo.url + '/#predict');
    await page.locator('.retry-pick').click();
    await expect(page.getByText('Join to predict')).toBeVisible();
    await expect(page.locator('.picks-history')).toHaveCount(0);
    await page.getByText('Ranks ↓').click();
    await expect(page.locator('#standings')).toBeFocused();
    await expect(page.locator('.place')).toHaveCount(10);
    await page.getByText('Show more').click();
    await expect(page.locator('.place')).toHaveText([
      '1',
      '1',
      '1',
      '1',
      '5',
      '5',
      '5',
      '5',
      '9',
      '9',
      '9',
      '9',
    ]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    expect(
      await page.evaluate(
        () =>
          document.querySelector('.rankings li div')!.scrollWidth <=
          document.querySelector('.rankings li div')!.clientWidth,
      ),
    ).toBe(true);
  },
);

withMatch(
  'two tied fans converge via a different gateway after a no-ball cutoff and offline settlement',
  async ({ page, context, browser, demo }) => {
    const gateway = await demo.secondGateway();
    // Route the next real socket like a load balancer, preserving the URL path and protocols.
    await page.addInitScript((destination) => {
      const Native = window.WebSocket;
      window.WebSocket = class extends Native {
        constructor(url: string | URL, protocols?: string | string[]) {
          const target = new URL(url);
          if (sessionStorage.getItem('switchGateway')) target.host = new URL(destination).host;
          super(target, protocols);
          Object.assign(window, { activeSocket: this });
        }
      };
    }, gateway);
    const sockets: string[] = [];
    page.on('websocket', (socket) => sockets.push(socket.url()));
    const other = await browser.newPage();
    try {
      await loginFan(page, demo, 'Fan A');
      await loginFan(other, demo, 'Fan B');
      await Promise.all([pick(page, 0), pick(other, 0)]);
      await page.reload();
      await expect(page.locator('.pick-confirm')).toContainText('Saved');
      await demo.play(0, 0, 0, 0, 0, 0, 'Nb');
      await expect(page.locator('.picks-history')).toContainText('Locked');
      await expect(page.locator('.pick-target')).toContainText('Over 12');
      const signup = await page.request.post(demo.url + '/api/auth/signup', {
        data: {
          name: 'Late fan',
          email: 'late@example.test',
          password: randomBytes(18).toString('hex'),
        },
      });
      expect(signup.status()).toBe(201);
      const late = await page.request.post(demo.url + '/api/matches/demo/predictions', {
        data: { innings: 1, over: 11, bucket: '0-5' },
        headers: {
          Authorization: 'Bearer ' + (await signup.json()).token,
          'X-Prediction-Round': '1',
        },
      });
      expect(late.status()).toBe(409);
      expect((await late.json()).code).toBe('WINDOW_CLOSED');
      await page.evaluate(() => sessionStorage.setItem('switchGateway', '1'));
      await context.setOffline(true);
      await expect(page.locator('.pick-status')).toContainText('Offline');
      await demo.play(0, 0, 0, 0, 0, 0);
      await demo.settle();
      await expect(other.locator('.my-rank')).toContainText('#1 · 10 pts');
      await context.setOffline(false);
      await expect(page.locator('.badge')).toHaveText('Live');
      expect(sockets.at(-1)).toBe(gateway + '/ws?matchId=demo&since=62');
      await expect.poll(demo.subscriptions).toBe(2);
      for (const viewer of [page, other]) {
        await expect(viewer.locator('.total')).toHaveText('58/1(11.0 ov)');
        await expect(viewer.locator('.picks-history')).toContainText('Correct +10');
        await expect(viewer.locator('.my-rank')).toContainText('#1 · 10 pts');
        await expect(viewer.locator('.place')).toHaveText(['1', '1']);
        await expect(viewer.locator('.pick-target')).toContainText('Over 12');
      }
      expect(await page.locator('.rankings ol').innerText()).toBe(
        await other.locator('.rankings ol').innerText(),
      );
      await page.setViewportSize({ width: 390, height: 844 });
      await capture(page, 'mobile-over12');
      await pick(page, 1);
      await demo.play('Nb');
      await expect(page.locator('.picks-history')).toContainText('Locked');
      await expect(page.locator('.pick-target')).toContainText('Over 13');
      // A legal dot consumes the free hit before the remaining wickets.
      await demo.play(0, ...Array<'W'>(19).fill('W'), 0);
      await expect(page.locator('.rankings')).toContainText('Round 2');
      await expect(page.locator('.rankings')).toContainText('first settled picks');
      await page.evaluate(async () => {
        const data = JSON.stringify({
          type: 'leaderboard',
          matchId: 'demo',
          round: 1,
          version: 40,
          entries: [{ name: 'Stale fan', rank: 1, points: 10, predictions: 1, correct: 1 }],
          more: false,
          me: null,
        });
        (window as any).activeSocket.dispatchEvent(new MessageEvent('message', { data }));
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      await expect(page.locator('.rankings')).toContainText('first settled picks');
      await expect(page.locator('.rankings')).not.toContainText('Stale fan');
      await expect(page.locator('.badge')).toHaveText('Live');
    } finally {
      await other.close();
    }
  },
);

withMatch(
  'measures visible settlement and isolates delayed personal responses across accounts',
  async ({ page, demo }) => {
    const started = new Date().toISOString();
    await loginFan(page, demo, 'First fan');
    await pick(page, 0);
    await demo.play(0, 0, 0, 0, 0, 0, 'Wd', 0, 0, 0, 0, 0, 0);
    await expect(page.locator('.picks-history')).toContainText('Locked');
    await page.evaluate(() => {
      const timing: Record<string, number> = {};
      Object.assign(window, { timing });
      const observer = new MutationObserver(() => {
        for (const [key, selector, needle] of [
          ['board', '.rankings ol', 'First fan'],
          ['mine', '.my-rank', '#1'],
          ['award', '.picks-history', 'Correct +10'],
        ] as const) {
          if (
            timing[key] === undefined &&
            document.querySelector(selector)?.textContent?.includes(needle)
          ) {
            timing[key] = 0;
            requestAnimationFrame(() => {
              timing[key] = Date.now();
            });
          }
        }
      });
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    const began = Date.now();
    await demo.settle();
    const returned = Date.now();
    await page.waitForFunction(() =>
      ['board', 'mine', 'award'].every((k) => (window as any).timing[k] > 0),
    );
    const timing = await page.evaluate(() => (window as any).timing as Record<string, number>);
    const sample = {
      drainMs: returned - began,
      boardMs: timing.board! - returned,
      ownMs: timing.mine! - returned,
      receiptMs: timing.award! - returned,
    };
    console.log(
      'First animation frame after DOM update relative to settlement drain return',
      sample,
    );
    await expect(page.locator('.my-rank')).toContainText('#1 · 10 pts');
    // Hold actual response bodies after they arrive, through logout and a different login.
    await page.evaluate(() => {
      const original = window.fetch;
      const held: string[] = [];
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      Object.assign(window, { held, release });
      const old = sessionStorage.getItem('token');
      window.fetch = async (input, init) => {
        const res = await original(input, init);
        if (
          new Headers(init?.headers).get('authorization') === 'Bearer ' + old &&
          String(input).includes('/api/matches/')
        ) {
          const copy = new Response(await res.text(), { status: res.status });
          held.push(String(input));
          await gate;
          return copy;
        }
        return res;
      };
    });
    await page.getByRole('link', { name: 'Scorecard', exact: true }).click();
    await page.getByRole('link', { name: 'Predict', exact: true }).click();
    await page.waitForFunction(() =>
      ['predictions', 'leaderboard'].every((path) =>
        (window as any).held.some((url: string) => url.includes(path)),
      ),
    );
    await page.locator('button.account').click();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.locator('button.account').click();
    await page.getByText('New here? Create account').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Name').fill('Second fan');
    await dialog.getByLabel('Email').fill('second@example.test');
    await dialog.getByLabel('Password').fill(randomBytes(18).toString('hex'));
    await dialog.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page.locator('.my-rank')).toContainText('Unranked');
    await page.evaluate(async () => {
      (window as any).release();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await expect(page.locator('.picks-history')).toHaveCount(0);
    await expect(page.locator('.my-rank')).toContainText('Unranked');
    await expect(page.locator('.rankings ol')).toContainText('First fan');
    if (process.env.DAY3_BROWSER_REPORT === '1') {
      const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
      const report = {
        started,
        revision: git('rev-parse', 'HEAD'),
        uncommittedFixture: !!git('status', '--porcelain', 'tests/fan.e2e.ts'),
        browser: page.context().browser()?.version(),
        samples: 1,
        boundary:
          'Local Date.now from settlement drain return to first animation frame following DOM change. Excludes paint and public network.',
        ...sample,
        delayedAccountIsolation: true,
      };
      await mkdir('benchmarks/day3', { recursive: true });
      await writeFile(
        'benchmarks/day3/browser-' + started.replace(/\D/g, '') + '.json',
        JSON.stringify(report, null, 2) + '\n',
        { flag: 'wx' },
      );
    }
  },
);

withMatch(
  'Ask waits for a delayed Scorebook answer and cancels a stalled request without retry',
  async ({ page, demo }) => {
    await page.goto(demo.url);
    const field = page.getByLabel('Match question');
    await expect(field).toBeVisible();
    await page.clock.install();
    const held: Route[] = [];
    await page.route('**/ask?evidence=1', (route) => {
      held.push(route);
    });
    await field.fill('Who has the most runs?');
    await field.press('Enter');
    await expect.poll(() => held.length).toBe(1);
    await page.clock.fastForward(9500);
    const card = page.locator('.ask-card');
    await expect(card).toContainText('Checking');
    await demo.play(4);
    await expect(page.locator('.total')).toContainText('61/1');
    await held[0]!.continue();
    await expect(card).toContainText('Scorebook');
    await field.press('Enter');
    await expect.poll(() => held.length).toBe(2);
    await page.clock.fastForward(12001);
    await expect(card.getByRole('button', { name: 'Retry', exact: true })).toBeEnabled();
    await expect(field).toHaveValue('Who has the most runs?');
    await held[1]!.abort();
    await page.clock.fastForward(3000);
    expect(held).toHaveLength(2);
  },
);

withMatch(
  'Ask honours Retry-After without pausing the score or sending automatic retries',
  async ({ page, demo }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    let calls = 0;
    await page.route('**/ask?evidence=1', (route) => {
      calls++;
      if (calls === 1)
        return route.fulfill({
          status: 429,
          headers: { 'Retry-After': '2' },
          json: { error: 'Too many requests.' },
        });
      return route.continue();
    });
    await page.goto(demo.url);
    const field = page.getByLabel('Match question');
    await field.fill('Who has the most runs?');
    await field.press('Enter');
    const card = page.locator('.ask-card');
    await expect(card).toContainText(/Retry in [12]s/);
    await expect(card.getByRole('button', { name: 'Top scorer?' })).toBeDisabled();
    await field.press('Enter');
    await demo.play(4);
    await expect(page.locator('.total')).toContainText('61/1');
    await expect(field).toHaveValue('Who has the most runs?');
    const again = card.getByRole('button', { name: 'Retry', exact: true });
    await expect(again).toBeEnabled();
    expect(calls).toBe(1);
    await again.click();
    await expect(card).toContainText('legal balls');
    await expect(card).toContainText('Scorebook');
    expect(calls).toBe(2);
  },
);

withMatch('replaying a backfilled ball keeps the scoreboard live', async ({ page, url, demo }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(url);
  const arena = page.locator('.viewer');
  const chart = page.getByRole('region', { name: 'Over analysis' });
  await expect(chart.locator('.histogram button')).toHaveCount(10);
  await chart.getByRole('button', { name: /Over 1, 8 runs, 1 wicket/ }).click();
  await chart.getByRole('button', { name: 'Replay delivery 1 · Four' }).click();
  await expect(arena).toContainText('Four');
  await expect(page.locator('.hero .viewer')).toHaveCount(0);
  const analysis = page.getByRole('region', { name: 'Delivery analysis' });
  await expect(analysis).toContainText('km/h');
  await analysis.getByRole('button', { name: 'Pitch' }).click();
  await expect(analysis.locator('svg[aria-label^="Pitch map"]')).toBeVisible();
  await analysis.getByRole('button', { name: 'Shot' }).click();
  const details = await analysis.innerText();
  await demo.play(6);
  await expect(page.locator('.total')).toContainText('63/1');
  await expect(arena).toContainText('Four');
  expect(await analysis.innerText()).toBe(details);
  await arena.getByRole('button', { name: 'Go live' }).click();
  await expect(arena).toContainText('Six');
  await expect(page.locator('.ring strong')).toHaveText('63');
  await page.getByRole('button', { name: /Fours.*4.*6%/ }).focus();
  await expect(page.locator('.ring strong')).toHaveText('6%');
});

withMatch(
  'samples local stadium render intervals independently of socket load',
  async ({ page, demo }) => {
    await page.goto(demo.url);
    const viewer = page.locator('.viewer');
    await expect(
      viewer.locator('canvas:visible').or(viewer.getByText(/3D unavailable/)),
    ).toBeVisible();
    if ((await viewer.innerText()).includes('3D unavailable')) {
      console.log('Rendering measurement unavailable: WebGL fallback');
      return;
    }
    console.log('Initial viewer ms', Math.round(await page.evaluate(() => performance.now())));
    const quality = viewer.getByLabel('Render quality');
    await expect(quality).toHaveValue('Auto');
    await viewer.scrollIntoViewIfNeeded();
    for (const mode of ['Auto', 'Low']) {
      await quality.selectOption(mode);
      await demo.play(1);
      const frames = await viewer.evaluate(async (panel) => {
        const times: number[] = [];
        const observer = new MutationObserver(() => times.push(Number(panel.dataset.frameMs)));
        observer.observe(panel, { attributeFilter: ['data-frame-ms'] });
        await new Promise((resolve) => setTimeout(resolve, 3200));
        observer.disconnect();
        return times;
      });
      console.log(
        'Rendered intervals',
        mode,
        frames.length,
        'mean fps',
        frames.length
          ? Math.round((1000 * frames.length) / frames.reduce((a, b) => a + b))
          : 'unavailable',
      );
      await expect(quality).toHaveValue(mode);
    }
  },
);

withMatch('Phase 3 linked replay, responsive views and lazy loading', async ({ page, demo }) => {
  const errors: string[] = [];
  let chunks = 0,
    reads = 0;
  page.on('pageerror', (e) => errors.push(e.name));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 60));
  });
  page.on('requestfailed', (r) => {
    if (r.failure()?.errorText !== 'net::ERR_ABORTED') errors.push(new URL(r.url()).pathname);
  });
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push(r.status() + ' ' + new URL(r.url()).pathname);
  });
  page.on('request', (r) => {
    if (r.url().includes('/MatchLab-')) chunks++;
    if (r.url().includes('/balls?since=')) reads++;
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(demo.url);
  await expect(page.locator('.badge')).toHaveText('Live');
  const viewer = page.locator('.viewer');
  await expect(viewer.getByLabel('Camera angle')).toBeVisible();
  await viewer.getByLabel('Camera angle').selectOption('Director');
  await expect(viewer.getByRole('button', { name: 'Play animation' })).toBeVisible();
  expect(chunks).toBe(0);
  const lab = page.locator('.lab'),
    toggle = lab.locator('.lab-title');
  await toggle.focus();
  await page.keyboard.press('Enter');
  const tab = (name: string) => lab.getByRole('button', { name, exact: true });
  await expect(lab.locator('.events button').first()).toBeVisible();
  await expect(viewer.locator('canvas')).toBeVisible();
  await expect(viewer.getByLabel('Camera angle')).toHaveValue('Director');
  const initial = reads;
  await tab('Momentum').click();
  await lab.locator('.events button').first().click();
  for (const name of ['Pitch map', 'Shot wheel']) {
    await tab(name).click();
    await expect(tab('Replay #1')).toBeVisible();
  }
  await tab('Replay #1').click();
  await expect(viewer).toHaveAttribute('data-seq', '1');
  await demo.play('Wd', 'Nb', 'Nb', 4);
  await expect(page.locator('.total')).toContainText('64/1');
  await expect(viewer).toHaveAttribute('data-seq', '1');
  await viewer.getByText('Go live').click();
  await expect(viewer).toHaveAttribute('data-seq', '59');
  await tab('Pitch map').click();
  await tab('Density').click();
  for (const n of [55, 56, 57, 58]) {
    const row = lab.locator('.events button').filter({ hasText: '#' + n + ' ·' });
    await row.focus();
    await tab('Replay #' + n).click();
    await expect(viewer).toHaveAttribute('data-seq', String(n));
    await viewer.getByText('Go live').click();
  }
  await tab('Players').click();
  await lab.locator('.roster button').first().click();
  await expect(lab.getByLabel('Batter')).not.toHaveValue('');
  await toggle.click();
  await toggle.click();
  await tab('Tilt field').click();
  await tab('Top-down view').click();
  expect(reads).toBe(initial);
  const folder = 'playwright-report/phase3/';
  await mkdir(folder, { recursive: true });
  const fits = async () =>
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  for (const width of [360, 390, 768, 1366, 1440, 844]) {
    await page.setViewportSize({ width, height: width === 844 ? 390 : 940 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await fits();
    await page.screenshot({ path: folder + 'match-' + width + '.png' });
    await lab.screenshot({ path: folder + 'wheel-' + width + '.png' });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await tab('Pitch map').click();
  await tab('Density').click();
  await lab.screenshot({ path: folder + 'density-390.png' });
  await tab('Momentum').click();
  await lab.screenshot({ path: folder + 'momentum-390.png' });
  await tab('Players').click();
  await fits();
  for (const route of ['scorecard', 'deliveries', 'predict', 'chat', 'live']) {
    await page.locator('nav a[href="#' + route + '"]').click();
    await expect(page.locator('nav a[aria-current]')).toHaveAttribute('href', '#' + route);
    await expect(
      page
        .locator(
          (
            {
              scorecard: '.full',
              deliveries: '.feed',
              predict: '.pick-panel',
              chat: '.chat',
              live: '.viewer',
            } as Record<string, string>
          )[route]!,
        )
        .first(),
    ).toBeVisible();
    await fits();
  }
  expect(errors).toEqual([]);
});

withMatch('Phase 3 chase worker and hidden-tab recovery', async ({ page, demo }) => {
  await page.goto(demo.url);
  await expect(page.locator('.badge')).toHaveText('Live');
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await demo.play(...Array<6>(10).fill(6), ...Array<'W'>(9).fill('W'), 'Wd');
  await expect(page.locator('.total').last()).toContainText('1/0');
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.locator('.viewer')).toHaveAttribute('data-seq', '75');
  await page.locator('.lab-title').click();
  await page.locator('.lab').getByText('Momentum', { exact: true }).click();
  await expect(page.locator('.lab')).toContainText(/Win \d+% · Tie \d+% · Loss \d+%/);
  await expect(page.locator('.lab')).toContainText('117 needed');
});

withMatch('Phase 3 narrow screen, long names, many extras and no WebGL', async ({ page, demo }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = new Proxy(original, {
      apply(target, canvas, args) {
        return String(args[0]).startsWith('webgl') ? null : Reflect.apply(target, canvas, args);
      },
    });
  });
  await demo.play(...Array<6>(12).fill(6), ...Array<'Wd'>(18).fill('Wd'));
  await page.route('**/api/matches', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.matches[0].innings[0].batting[0].name = 'VeryLongUnbrokenPlayerName'.repeat(3);
    await route.fulfill({ response, json });
  });
  await page.goto(demo.url);
  await expect(page.locator('.viewer')).toContainText('3D unavailable');
  await expect(page.locator('.total')).toContainText('147/1');
  await page.locator('.lab-title').click();
  await page.locator('.lab').getByText('Players', { exact: true }).click();
  const name = page.locator('.roster button').first();
  await expect(name).toContainText('VeryLongUnbrokenPlayerName');
  expect(await name.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await demo.play(1);
  await expect(page.locator('.total')).toContainText('148/1');
});

withMatch('match centre still updates if the stadium cannot load', async ({ page, demo }) => {
  await page.route(/\/assets\/scene-[^/]+\.js$/, (route) => route.abort());
  await page.goto(demo.url);
  await expect(page.locator('.viewer')).toContainText('3D unavailable');
  await demo.play(4);
  await expect(page.locator('.total')).toContainText('61/1');
  await expect(page.locator('.ring strong')).toHaveText('61');
  await expect(page.locator('.viewer')).toContainText('Four');
  await page.getByRole('link', { name: 'Scorecard', exact: true }).click();
  await expect(page.locator('.full .stats table').first().locator('tbody tr')).toHaveCount(11);
});

withMatch(
  'broadcast clock aligns a delayed mobile viewer with desktop and keeps replay private',
  async ({ page, browser, demo }) => {
    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
      // Record inputs to the renderer, independent of GPU speed on the test runner.
      for (const device of [page, mobile]) {
        await device.route(/\/assets\/scene-[^/]+\.js$/, (route) =>
          route.fulfill({
            contentType: 'text/javascript',
            body: `export function createScene(canvas){
          return {dispose(){},draw(ball,time){
            if(time>0 && time<2.42 && canvas.dataset.seq!==String(ball.seq)){
              canvas.dataset.seq=String(ball.seq);
              canvas.dataset.start=String(performance.timeOrigin+performance.now()-time*1000);
              canvas.dataset.first=String(time);
            }
          }}
        }`,
          }),
        );
      }
      await mobile.addInitScript(() => {
        const now = Date.now;
        Date.now = () => now() + 3_600_000;
        const message = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'onmessage')!;
        Object.defineProperty(WebSocket.prototype, 'onmessage', {
          ...message,
          set(fn) {
            message.set!.call(
              this,
              fn &&
                ((event: MessageEvent) => {
                  // Preserve WebSocket ordering through replay and its synced marker.
                  setTimeout(() => fn.call(this, event), 950);
                }),
            );
          },
        });
      });
      await Promise.all([page.goto(demo.url), mobile.goto(demo.url)]);
      for (const device of [page, mobile]) {
        await expect(device.locator('.viewer')).toHaveAttribute('data-clock', 'synced');
        await expect(device.locator('.badge')).toContainText(/live/i);
        await expect(device.locator('.viewer input')).toBeVisible();
      }
      await demo.play(6);
      const [a, b] = await Promise.all(
        [page, mobile].map(async (device) => {
          const canvas = device.locator('.viewer canvas');
          await expect(canvas).toHaveAttribute('data-seq', '56');
          return Number(await canvas.getAttribute('data-start'));
        }),
      );
      const delta = Math.abs(a! - b!);
      const readings = await Promise.all(
        [page, mobile].map((device) =>
          device.locator('.viewer').evaluate((el) => ({
            seq: Number(el.getAttribute('data-seq')),
            ms: el.querySelector('input')!.valueAsNumber * 1000,
          })),
        ),
      );
      console.log(
        'Sequence difference',
        Math.abs(readings[0]!.seq - readings[1]!.seq),
        'sampled playhead difference ms',
        Math.abs(readings[0]!.ms - readings[1]!.ms),
      );
      expect(readings[0]!.seq).toEqual(readings[1]!.seq);
      console.log('Estimated playback start difference (ms)', Math.round(delta));
      expect(delta).toBeLessThan(200);
      expect(
        Number(await mobile.locator('.viewer canvas').getAttribute('data-first')),
      ).toBeGreaterThan(0.25);
      await mobile.locator('.viewer input').fill('0.31');
      await expect(mobile.locator('.viewer')).toHaveAttribute('data-clock', 'replay');
      await demo.play(1);
      await expect(page.locator('.viewer')).toHaveAttribute('data-seq', '57');
      await expect(mobile.locator('.total')).toContainText('64/1');
      await expect(mobile.locator('.viewer')).toHaveAttribute('data-seq', '56');
      await mobile.getByRole('button', { name: 'Go live', exact: true }).click();
      await expect(mobile.locator('.viewer')).toHaveAttribute('data-clock', 'synced');
      await expect(mobile.locator('.viewer')).toHaveAttribute('data-seq', '57');
      await mobile.context().setOffline(true);
      await mobile.evaluate(() => window.dispatchEvent(new Event('offline')));
      await demo.play('Wd', 'Nb', 2);
      await expect(page.locator('.viewer')).toHaveAttribute('data-seq', '60');
      await mobile.context().setOffline(false);
      await expect(mobile.locator('.viewer')).toHaveAttribute('data-seq', '60');
      await expect(mobile.locator('.viewer')).toHaveAttribute('data-clock', 'synced');
    } finally {
      await mobile.close();
    }
  },
);
