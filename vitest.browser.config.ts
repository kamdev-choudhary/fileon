import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';

// Locally, Chromium runs as the installed Google Chrome; CI installs Playwright's Chromium.
const channel = process.env.CI ? undefined : (process.env.FP_BROWSER_CHANNEL ?? 'chrome');

// FP_BROWSERS=firefox (or a comma list) picks engines. CI runs all three; locally Firefox is
// opt-in because Playwright's Firefox build fails to start on some macOS versions.
const wanted = (
  process.env.FP_BROWSERS ?? (process.env.CI ? 'chromium,firefox,webkit' : 'chromium,webkit')
).split(',');

const instances = [
  {
    browser: 'chromium' as const,
    provider: playwright({ launchOptions: channel ? { channel } : {} }),
  },
  { browser: 'firefox' as const, provider: playwright() },
  { browser: 'webkit' as const, provider: playwright() },
].filter((i) => wanted.includes(i.browser));

export default defineConfig({
  test: {
    include: ['test/browser/**/*.browser.test.ts'],
    testTimeout: 30_000,
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      viewport: { width: 1280, height: 800 },
      screenshotFailures: false,
      instances,
    },
  },
});
