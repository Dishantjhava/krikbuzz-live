import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: 'tests',
  testMatch: '**/*.e2e.ts',
  use: { launchOptions: { executablePath: process.env.CHROMIUM_PATH } },
});
