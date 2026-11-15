import { defineConfig } from "vitest/config";

const TWO_MINUTES_MS = 120_000;

// Integration tests: a real Postgres in a container. `npm run test:integration`.
export default defineConfig({
  test: {
    include: ["test/integration/*.test.ts"],
    globalSetup: ["test/integration/global-setup.ts"],
    hookTimeout: TWO_MINUTES_MS,
  },
});
