import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  workers: 3,
  forbidOnly: !!process.env.CI,
  reporter: 'list',
  use: {
    channel: process.env.PW_CHANNEL || undefined,
    locale: 'pt-BR',
    viewport: { width: 1280, height: 800 },
    trace: 'retain-on-failure',
  },
});
