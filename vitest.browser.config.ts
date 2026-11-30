import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';

// Locally, drive the installed Google Chrome; CI installs Playwright's Chromium.
const channel = process.env.CI ? undefined : (process.env.FP_BROWSER_CHANNEL ?? 'chrome');

export default defineConfig({
  test: {
    include: ['test/browser/**/*.browser.test.ts'],
    testTimeout: 30_000,
    browser: {
      enabled: true,
      headless: true,
      provider: playwright({ launchOptions: channel ? { channel } : {} }),
      viewport: { width: 1280, height: 800 },
      screenshotFailures: false,
      instances: [{ browser: 'chromium' }],
    },
  },
});
