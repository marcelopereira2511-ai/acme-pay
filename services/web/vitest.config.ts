import { defineConfig } from "vitest/config";

// Unit tests for logic (formatting, parsing, server actions) run in plain Node.
// A component test (.test.tsx) opts in to a DOM with a `@vitest-environment
// happy-dom` comment on its first line, so the rest stay fast and DOM-free.
export default defineConfig({
  test: {
    include: ["test/**/*.test.{ts,tsx}"],
  },
});
