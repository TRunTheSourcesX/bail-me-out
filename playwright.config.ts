import { defineConfig, devices } from '@playwright/test';

const E2E_PORT = 3101;
const isR2Only = process.argv.some(
  (arg, i) =>
    arg === '--project=r2' ||
    (arg === '--project' && process.argv[i + 1] === 'r2') ||
    arg.includes('r2-video')
);
const baseURL = process.env.E2E_BASE_URL || `http://127.0.0.1:${E2E_PORT}`;

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: {
    timeout: 25_000,
  },
  reporter: [['list'], ['html', { open: 'never' }]],
  globalSetup: isR2Only ? undefined : './tests/e2e/helpers/global-setup.ts',
  globalTeardown: isR2Only ? undefined : './tests/e2e/helpers/global-teardown.ts',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  projects: [
    {
      name: 'r1',
      testIgnore: /r2-video\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        channel: process.env.PW_CHANNEL || 'chrome',
        permissions: ['microphone'],
      },
    },
    {
      name: 'r2',
      testMatch: /r2-video\.spec\.ts/,
    },
  ],
  webServer:
    isR2Only || process.env.E2E_BASE_URL
      ? undefined
      : {
          command: 'npm run build && node dist/index.js',
          url: `http://127.0.0.1:${E2E_PORT}/api/health`,
          reuseExistingServer: false,
          timeout: 120_000,
          env: {
            ...process.env,
            PORT: String(E2E_PORT),
          },
        },
});
