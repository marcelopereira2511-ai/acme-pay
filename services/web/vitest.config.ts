import { defineConfig } from "vitest/config";

// Unit tests for pure logic (formatting, status tones). No DOM, no network.
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
  },
});
