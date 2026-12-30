import { defineConfig, devices } from '@playwright/test';

// Set PW_CHROMIUM_PATH to use a preinstalled Chromium. E2E_ALL=1 adds Firefox and WebKit (CI).
const executablePath = process.env.PW_CHROMIUM_PATH;

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  reporter: 'list',
  use: { baseURL: 'http://localhost:4173', viewport: { width: 1280, height: 720 } },
  webServer: {
    command: 'npm run build:offline && npm run preview -- --port 4173 --strictPort',
    url: 'http://localhost:4173',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], launchOptions: { executablePath, args: ['--no-sandbox'] } },
    },
    ...(process.env.E2E_ALL
      ? [
          { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
          // WebKit on the CI runner renders in software and runs the same steps about three times slower than
          // Chromium, so its tests get more time; the steps and the checks stay the same. It also fails a different
          // handful of tests on every run, some by crashing, so it runs one worker at a time and retries a failed test
          // up to twice (owner, 2026-12-30). A test that needs a retry is reported as flaky.
          { name: 'webkit', use: { ...devices['Desktop Safari'] }, timeout: 90_000, expect: { timeout: 15_000 }, workers: 1, retries: 2 },
        ]
      : []),
  ],
});
