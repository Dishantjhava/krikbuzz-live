import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import serveStatic from '@fastify/static';
import { createApi } from '../server/api.ts';
import { newMatch, deliver } from '../server/engine.ts';
import { testDatabase } from './db.ts';
import type { Outcome } from '../shared/cricket.ts';

const withMatch = test.extend<{ url: string }>({
  url: async ({}, use) => {
    const db = await testDatabase();
    const app = await createApi(db.pool, randomBytes(48).toString('hex'));
    try {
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
      await app.register(serveStatic, {
        root: fileURLToPath(new URL('../dist/', import.meta.url)),
      });
      const url = await app.listen({ host: '127.0.0.1', port: 0 });
      await use(url);
    } finally {
      await app.close();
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
