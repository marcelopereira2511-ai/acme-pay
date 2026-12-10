import { describe, expect, test } from "vitest";
import {
  type AiLimits,
  memoryAiBudget,
  type Reservation,
  secondsUntilNextUtcDay,
  unavailableAiBudget,
} from "../src/api/ai-budget.ts";

// R1 of the final audit (ADR 0046): what a question to a model may cost is capped per person and
// per merchant per day, and one question at a time per person. This is the in-memory budget the
// tests of the routes use; test/integration/ai-budget-redis.test.ts runs the same rules on Redis.

const LIMITS: AiLimits = { perUserPerDay: 3, perMerchantPerDay: 5, inFlightSeconds: 60 };
const MERCHANT = "00000000-0000-4000-8000-0000000000aa";
const ALICE = { userId: "00000000-0000-4000-8000-0000000000a1", merchantId: MERCHANT };
const BOB = { userId: "00000000-0000-4000-8000-0000000000b2", merchantId: MERCHANT };

function budgetAt(start: string) {
  const clock = { now: new Date(start) };
  return { budget: memoryAiBudget(LIMITS, () => clock.now), clock };
}

async function granted(reservation: Promise<Reservation>) {
  const result = await reservation;
  if (!result.ok) {
    throw new Error(`refused: ${result.reason}`);
  }
  return result;
}

async function asked(budget: ReturnType<typeof memoryAiBudget>, who = ALICE) {
  const reservation = await granted(budget.reserve(who));
  await reservation.release();
}

describe("the daily limit of one person", () => {
  test("lets a person ask up to the limit and then refuses until the next UTC day", async () => {
    const { budget } = budgetAt("2026-12-10T22:00:00Z");
    await asked(budget);
    await asked(budget);
    await asked(budget);

    const refused = await budget.reserve(ALICE);

    expect(refused).toEqual({ ok: false, reason: "user_daily", retryAfterSeconds: 2 * 3600 });
  });

  test("starts again on the next UTC day", async () => {
    const { budget, clock } = budgetAt("2026-12-10T23:59:00Z");
    await asked(budget);
    await asked(budget);
    await asked(budget);
    expect((await budget.reserve(ALICE)).ok).toBe(false);

    clock.now = new Date("2026-12-11T00:00:01Z");

    expect((await budget.reserve(ALICE)).ok).toBe(true);
  });

  test("does not give a question back when it is released: a failed call was still paid for", async () => {
    const { budget } = budgetAt("2026-12-10T10:00:00Z");
    await asked(budget);
    await asked(budget);
    await asked(budget);

    expect((await budget.reserve(ALICE)).ok).toBe(false);
  });

  test("counts each person on their own", async () => {
    const { budget } = budgetAt("2026-12-10T10:00:00Z");
    await asked(budget);
    await asked(budget);
    await asked(budget);

    expect((await budget.reserve(BOB)).ok).toBe(true);
  });
});

describe("the daily limit of a merchant", () => {
  test("is shared by everyone in it, even people under their own limit", async () => {
    const { budget } = budgetAt("2026-12-10T10:00:00Z");
    await asked(budget, ALICE);
    await asked(budget, ALICE);
    await asked(budget, ALICE);
    await asked(budget, BOB);
    await asked(budget, BOB);

    const refused = await budget.reserve(BOB);

    expect(refused).toMatchObject({ ok: false, reason: "merchant_daily" });
  });

  test("is not shared with another merchant", async () => {
    const { budget } = budgetAt("2026-12-10T10:00:00Z");
    for (const _ of [1, 2, 3]) {
      await asked(budget, ALICE);
    }
    for (const _ of [1, 2]) {
      await asked(budget, BOB);
    }

    const elsewhere = { userId: BOB.userId, merchantId: "00000000-0000-4000-8000-0000000000bb" };

    expect((await budget.reserve(elsewhere)).ok).toBe(true);
  });

  test("a refusal counts nothing: a person over their own limit does not use up the merchant's", async () => {
    const { budget } = budgetAt("2026-12-10T10:00:00Z");
    await asked(budget, ALICE);
    await asked(budget, ALICE);
    await asked(budget, ALICE);
    for (const _ of [1, 2, 3, 4]) {
      expect((await budget.reserve(ALICE)).ok).toBe(false);
    }

    // Two of the merchant's five are left, and a refused question took none.
    await asked(budget, BOB);
    await asked(budget, BOB);
    expect((await budget.reserve(BOB)).ok).toBe(false);
  });
});

describe("one question at a time", () => {
  test("refuses a second question while the first has not been released, and counts nothing for it", async () => {
    const { budget } = budgetAt("2026-12-10T10:00:00Z");
    const first = await granted(budget.reserve(ALICE));

    const second = await budget.reserve(ALICE);

    expect(second).toMatchObject({ ok: false, reason: "in_progress" });
    await first.release();
    // Alice has used one of three; the refusal above took none.
    await asked(budget);
    await asked(budget);
    expect((await budget.reserve(ALICE)).ok).toBe(false);
  });

  test("lets someone else ask meanwhile", async () => {
    const { budget } = budgetAt("2026-12-10T10:00:00Z");
    await granted(budget.reserve(ALICE));

    expect((await budget.reserve(BOB)).ok).toBe(true);
  });

  test("a release is harmless the second time", async () => {
    const { budget } = budgetAt("2026-12-10T10:00:00Z");
    const first = await granted(budget.reserve(ALICE));
    await first.release();
    const second = await granted(budget.reserve(ALICE));

    await first.release();

    expect((await budget.reserve(ALICE)).ok).toBe(false);
    await second.release();
  });
});

describe("secondsUntilNextUtcDay", () => {
  test("counts to the next UTC midnight", () => {
    expect(secondsUntilNextUtcDay(new Date("2026-12-10T23:59:59Z"))).toBe(1);
    expect(secondsUntilNextUtcDay(new Date("2026-12-11T00:00:00Z"))).toBe(86_400);
    expect(secondsUntilNextUtcDay(new Date("2026-12-10T12:00:00Z"))).toBe(43_200);
  });

  test("crosses the end of a year and a leap day", () => {
    expect(secondsUntilNextUtcDay(new Date("2026-12-31T23:59:59Z"))).toBe(1);
    expect(secondsUntilNextUtcDay(new Date("2028-02-28T12:00:00Z"))).toBe(43_200);
    expect(secondsUntilNextUtcDay(new Date("2028-02-29T12:00:00Z"))).toBe(43_200);
  });

  test("rounds a part of a second up, so a retry is never early", () => {
    expect(secondsUntilNextUtcDay(new Date("2026-12-10T23:59:59.500Z"))).toBe(1);
  });
});

describe("a budget that cannot be reached", () => {
  test("refuses every question: no counter, no model call", async () => {
    const refused = await unavailableAiBudget().reserve(ALICE);

    expect(refused).toMatchObject({ ok: false, reason: "unavailable" });
  });
});
