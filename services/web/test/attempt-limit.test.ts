import { describe, expect, it } from "vitest";
import { createAttemptLimiter } from "../lib/attempt-limit";

const MINUTE = 60_000;

function limiter(options: { max?: number; windowMs?: number; maxKeys?: number } = {}) {
  let clock = 1_000_000;
  const instance = createAttemptLimiter({
    max: options.max ?? 3,
    windowMs: options.windowMs ?? 5 * MINUTE,
    ...(options.maxKeys === undefined ? {} : { maxKeys: options.maxKeys }),
    now: () => clock,
  });
  return {
    ...instance,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("createAttemptLimiter", () => {
  it("allows attempts up to the limit and then asks the person to wait", () => {
    const attempts = limiter({ max: 3 });

    for (let i = 0; i < 3; i++) {
      expect(attempts.waitSeconds("user-1")).toBe(0);
      attempts.record("user-1");
    }

    expect(attempts.waitSeconds("user-1")).toBeGreaterThan(0);
  });

  it("says how long, counted from the oldest attempt in the window", () => {
    const attempts = limiter({ max: 2, windowMs: 5 * MINUTE });
    attempts.record("user-1");
    attempts.advance(MINUTE);
    attempts.record("user-1");

    expect(attempts.waitSeconds("user-1")).toBe(4 * 60);
  });

  it("lets attempts through again once the window has passed", () => {
    const attempts = limiter({ max: 2, windowMs: 5 * MINUTE });
    attempts.record("user-1");
    attempts.record("user-1");

    attempts.advance(5 * MINUTE + 1);

    expect(attempts.waitSeconds("user-1")).toBe(0);
  });

  it("counts each key on its own, so one person cannot lock out another", () => {
    const attempts = limiter({ max: 1 });
    attempts.record("user-1");

    expect(attempts.waitSeconds("user-1")).toBeGreaterThan(0);
    expect(attempts.waitSeconds("user-2")).toBe(0);
  });

  it("forgets a key on reset, after a success", () => {
    const attempts = limiter({ max: 1 });
    attempts.record("user-1");

    attempts.reset("user-1");

    expect(attempts.waitSeconds("user-1")).toBe(0);
  });

  it("never remembers more keys than it was given room for", () => {
    const attempts = limiter({ max: 1, maxKeys: 2 });
    attempts.record("first");
    attempts.record("second");
    attempts.record("third");

    expect(attempts.waitSeconds("first")).toBe(0);
    expect(attempts.waitSeconds("second")).toBeGreaterThan(0);
    expect(attempts.waitSeconds("third")).toBeGreaterThan(0);
  });
});
