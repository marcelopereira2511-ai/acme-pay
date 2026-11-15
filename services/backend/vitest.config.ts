import { defineConfig } from "vitest/config";

// Unit tests: no database, no network. `npm test`.
export default defineConfig({
  test: {
    include: ["test/*.test.ts"],
  },
});
