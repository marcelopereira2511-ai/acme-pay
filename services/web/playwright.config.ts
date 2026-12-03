import { defineConfig, devices } from "@playwright/test";

// The accessibility pass (the plan's phase 4 leftover): every screen of the preview
// build, in a real browser, checked by axe against WCAG 2.1 AA, light and dark, plus
// the keyboard paths that matter. The preview serves sample data and needs no
// backend or sign-in; it refuses to run in production, so this uses `next dev`.
const PORT = 3100;

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  // In CI `next dev` compiles each route on its first request: one worker, more time,
  // and one retry for a cold start. Locally a failure is a failure.
  workers: process.env.CI ? 1 : undefined,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "light", use: { ...devices["Desktop Chrome"], colorScheme: "light" } },
    { name: "dark", use: { ...devices["Desktop Chrome"], colorScheme: "dark" } },
  ],
  webServer: {
    command: `npx next dev --port ${PORT}`,
    url: `http://localhost:${PORT}/healthz`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    env: {
      WEB_PREVIEW_FIXTURES: "true",
      API_URL: "http://127.0.0.1:8080",
      ALTCHA_HMAC_SECRET: "altcha_hmac_secret_local_only_for_playwright_0123456789",
      NEXT_TELEMETRY_DISABLED: "1",
    },
  },
});
