import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from "vitest";
import {
  AgentsFailedError,
  AgentsUnavailableError,
  type SupportAgent,
  type SupportQuestion,
} from "../../src/api/agents-client.ts";
import { memoryAiBudget, unavailableAiBudget } from "../../src/api/ai-budget.ts";
import {
  createTestEnvironment,
  type TestEnvironment,
  type TestMerchant,
  type TestUser,
} from "./fixtures.ts";

// Phase 8 (ADR 0024): the support assistant reads as the person asking, and the
// agents' evaluation runs, which only the evals' own role may add.

const asked: SupportQuestion[] = [];
let next: () => Promise<Awaited<ReturnType<SupportAgent["ask"]>>> = async () => ({
  answer: "Payment p1 is paid.",
  handed_off: false,
  handoff_reason: null,
  model: "gemini-test",
  prompt_version: "support-2026-12-03",
});
const agent: SupportAgent = {
  ask: async (question) => {
    asked.push(question);
    return next();
  },
  proposeSql: async () => {
    throw new Error("not used here");
  },
};

let env: TestEnvironment;
let withoutAgent: TestEnvironment;
let merchant: TestMerchant;
let analyst: TestUser;
let evals: pg.Pool;

beforeAll(async () => {
  env = await createTestEnvironment({ supportAgent: agent });
  withoutAgent = await createTestEnvironment();
  merchant = await env.createMerchant();
  analyst = await env.createUser();
  await env.addMember(merchant, analyst, "analyst");
  evals = new pg.Pool({ connectionString: inject("evalsDatabaseUrl"), max: 1 });
});

afterAll(async () => {
  await evals.end();
  await withoutAgent.close();
  await env.close();
});

async function ask(target: TestEnvironment, question: unknown) {
  return target.app.inject({
    method: "POST",
    url: "/v1/support/questions",
    headers: { ...(await analyst.headers()), "x-merchant-id": merchant.id },
    payload: { question },
  });
}

describe("asking the support assistant", () => {
  test("any member who may read payments may ask, and the agent gets their own token", async () => {
    const response = await ask(env, "  What is the status of p1?  ");

    expect(response.statusCode).toBe(200);
    expect(response.json().data).toEqual({
      answer: "Payment p1 is paid.",
      handed_off: false,
      model: "gemini-test",
      prompt_version: "support-2026-12-03",
    });
    const sent = asked.at(-1);
    expect(sent?.question).toBe("What is the status of p1?");
    expect(sent?.merchantId).toBe(merchant.id);
    // The person's own signed token, not one of the API's.
    const [, payload] = (sent?.userToken ?? "").split(".");
    expect(JSON.parse(Buffer.from(payload ?? "", "base64url").toString("utf8")).sub).toBe(
      analyst.id,
    );
  });

  test("a question must be 1 to 500 characters, and nothing else may come with it", async () => {
    expect((await ask(env, "")).statusCode).toBe(400);
    expect((await ask(env, "x".repeat(501))).statusCode).toBe(400);
    const extra = await env.app.inject({
      method: "POST",
      url: "/v1/support/questions",
      headers: { ...(await analyst.headers()), "x-merchant-id": merchant.id },
      payload: { question: "hi", merchant_id: "someone-else" },
    });
    expect(extra.statusCode).toBe(400);
  });

  test("someone who is not a member of the merchant is not heard", async () => {
    const stranger = await env.createUser();
    const response = await env.app.inject({
      method: "POST",
      url: "/v1/support/questions",
      headers: { ...(await stranger.headers()), "x-merchant-id": merchant.id },
      payload: { question: "status?" },
    });

    expect(response.statusCode).toBe(404);
    expect(asked.every((q) => q.question !== "status?")).toBe(true);
  });

  test("one question at a time each: a second waits for the first", async () => {
    let release: () => void = () => {};
    next = () =>
      new Promise((resolve) => {
        release = () =>
          resolve({
            answer: "Paid.",
            handed_off: false,
            handoff_reason: null,
            model: "gemini-test",
            prompt_version: "support-2026-12-03.2",
          });
      });

    const before = asked.length;
    const first = ask(env, "first?");
    // Until the first has reached the agent and is being answered.
    while (asked.length === before) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const second = await ask(env, "second?");
    release();
    next = async () => ({
      answer: "Paid.",
      handed_off: false,
      handoff_reason: null,
      model: "gemini-test",
      prompt_version: "support-2026-12-03.2",
    });

    expect(second.statusCode).toBe(429);
    expect(second.json().error.code).toBe("question_in_progress");
    expect((await first).statusCode).toBe(200);
    expect((await ask(env, "third?")).statusCode).toBe(200);
  });

  test("without an agents service, or when it is down, the answer says so", async () => {
    expect((await ask(withoutAgent, "status?")).json().error.code).toBe("support_unavailable");

    next = async () => {
      throw new AgentsUnavailableError("down");
    };
    const down = await ask(env, "status?");
    expect(down.statusCode).toBe(503);

    next = async () => {
      throw new AgentsFailedError("the agents service answered 500");
    };
    const failed = await ask(env, "status?");
    expect(failed.statusCode).toBe(502);
    expect(failed.json().error.code).toBe("support_failed");
    expect(failed.body).not.toContain("answered 500");
  });
});

describe("evaluation runs", () => {
  async function addRun(model: string, categories: unknown, ranAt = new Date()): Promise<void> {
    await evals.query(
      `INSERT INTO agent_eval_runs (agent, model, prompt_version, test_set_version, ran_at, categories)
       VALUES ('support', $1, 'support-2026-12-03', 'support-cases-2026-12-03', $2, $3)`,
      [model, ranAt, JSON.stringify(categories)],
    );
  }

  test("a run the evals role adds is shown to any member, newest first", async () => {
    await addRun("gemini-older", [{ name: "Refunds", n: 4, passed: 3 }], new Date("2026-12-01"));
    await addRun("gemini-newer", [{ name: "Refunds", n: 4, passed: 4 }], new Date("2026-12-02"));

    const response = await env.app.inject({
      method: "GET",
      url: "/v1/agents/evals",
      headers: { ...(await analyst.headers()), "x-merchant-id": merchant.id },
    });

    expect(response.statusCode).toBe(200);
    const models = response.json().data.map((run: { model: string }) => run.model);
    expect(models.indexOf("gemini-newer")).toBeLessThan(models.indexOf("gemini-older"));
    expect(response.json().data[0]).toMatchObject({
      agent: "support",
      prompt_version: "support-2026-12-03",
      test_set_version: "support-cases-2026-12-03",
    });
  });

  test("a run of the scripted model, which is not a model, cannot be stored, however spelt", async () => {
    for (const model of ["scripted", "Scripted", "my-scripted-model"]) {
      await expect(addRun(model, [{ name: "x", n: 1, passed: 1 }])).rejects.toMatchObject({
        code: "23514",
      });
    }
  });

  test("the database refuses numbers that do not add up", async () => {
    for (const categories of [
      [{ name: "x", n: 2, passed: 5 }],
      [{ name: "x", n: 0, passed: 0 }],
      [{ name: "x", n: 2 }],
      [{ name: "x", n: 2, passed: -1 }],
      [],
    ]) {
      await expect(addRun("gemini-broken", categories)).rejects.toMatchObject({ code: "23514" });
    }
  });

  test("the screen's order is when a run was recorded, which its writer cannot choose", async () => {
    await addRun(
      "gemini-from-the-future",
      [{ name: "x", n: 1, passed: 1 }],
      new Date("2099-01-01"),
    );
    await addRun("gemini-latest", [{ name: "x", n: 1, passed: 1 }], new Date("2026-01-01"));
    await expect(
      evals.query(
        `INSERT INTO agent_eval_runs (agent, model, prompt_version, test_set_version, ran_at,
                                      categories, recorded_at)
         VALUES ('support', 'm', 'p', 't', now(), '[{"name":"x","n":1,"passed":1}]', '2099-01-01')`,
      ),
    ).rejects.toMatchObject({ code: "42501" });

    const response = await env.app.inject({
      method: "GET",
      url: "/v1/agents/evals",
      headers: { ...(await analyst.headers()), "x-merchant-id": merchant.id },
    });

    expect(response.json().data[0].model).toBe("gemini-latest");
  });

  test("the evals role may only add; the API's role may only read", async () => {
    await expect(evals.query("SELECT * FROM agent_eval_runs")).rejects.toMatchObject({
      code: "42501",
    });
    await expect(evals.query("DELETE FROM agent_eval_runs")).rejects.toMatchObject({
      code: "42501",
    });
    await expect(
      env.appPool.query(
        `INSERT INTO agent_eval_runs (agent, model, prompt_version, test_set_version, ran_at, categories)
         VALUES ('support', 'm', 'p', 't', now(), '[{"name":"x","n":1,"passed":1}]')`,
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(env.appPool.query("UPDATE agent_eval_runs SET model = 'm'")).rejects.toMatchObject(
      { code: "42501" },
    );
  });
});

// R1 of the final audit (ADR 0046): a question costs money, so a person and a merchant have a daily
// allowance, one question runs at a time, and if the counters cannot be reached nothing is asked.
// Every test makes its own merchant and people, so each can run alone and in any order.
describe("the daily allowance of questions", () => {
  const limits = { perUserPerDay: 2, perMerchantPerDay: 3, inFlightSeconds: 60 };
  const budgetClock = { now: new Date("2026-12-10T22:00:00Z") };
  let limited: TestEnvironment;
  let paused: TestEnvironment;
  let calls = 0;
  let behaviour: () => Promise<Awaited<ReturnType<SupportAgent["ask"]>>>;
  const answer = async () => ({
    answer: "Paid.",
    handed_off: false,
    handoff_reason: null,
    model: "gemini-test",
    prompt_version: "support-2026-12-03.2",
  });
  const counted: SupportAgent = {
    ask: async () => {
      calls += 1;
      return behaviour();
    },
    proposeSql: async () => {
      throw new Error("not used here");
    },
  };

  beforeAll(async () => {
    limited = await createTestEnvironment({
      supportAgent: counted,
      aiBudget: memoryAiBudget(limits, () => budgetClock.now),
    });
    paused = await createTestEnvironment({
      supportAgent: counted,
      aiBudget: unavailableAiBudget(),
    });
  });

  afterAll(async () => {
    await paused.close();
    await limited.close();
  });

  beforeEach(() => {
    behaviour = answer;
    calls = 0;
  });

  /** A merchant of its own and two analysts in it. */
  async function team(target: TestEnvironment) {
    const firm = await target.createMerchant();
    const first = await target.createUser();
    const second = await target.createUser();
    await target.addMember(firm, first, "analyst");
    await target.addMember(firm, second, "analyst");
    return { firm, first, second };
  }

  async function askAs(target: TestEnvironment, firm: TestMerchant, user: TestUser) {
    return target.app.inject({
      method: "POST",
      url: "/v1/support/questions",
      headers: { ...(await user.headers()), "x-merchant-id": firm.id },
      payload: { question: "status?" },
    });
  }

  test("refuses a question over the person's day with 429, when to retry, and no call to the model", async () => {
    const { firm, first } = await team(limited);
    expect((await askAs(limited, firm, first)).statusCode).toBe(200);
    expect((await askAs(limited, firm, first)).statusCode).toBe(200);

    const refused = await askAs(limited, firm, first);

    expect(refused.statusCode).toBe(429);
    expect(refused.json().error.code).toBe("ai_daily_limit");
    expect(refused.headers["retry-after"]).toBe(String(2 * 3600));
    expect(calls).toBe(2);
  });

  test("stops a second person when the merchant's day is used up, though they are under their own", async () => {
    const { firm, first, second } = await team(limited);
    // The first person uses two of the merchant's three, so one is left for the second.
    await askAs(limited, firm, first);
    await askAs(limited, firm, first);
    expect((await askAs(limited, firm, second)).statusCode).toBe(200);

    const refused = await askAs(limited, firm, second);

    expect(refused.statusCode).toBe(429);
    expect(refused.json().error.code).toBe("ai_daily_limit");
    expect(calls).toBe(3);
  });

  test("does not give a question back when the model fails, and frees the person to ask again", async () => {
    const { firm, first } = await team(limited);
    behaviour = async () => {
      throw new AgentsFailedError("the agents service answered 500");
    };
    const failed = await askAs(limited, firm, first);
    expect(failed.statusCode).toBe(502);

    // The failure freed the lock, so this one is let through; the one after is refused for the day
    // (two allowed: the failed call counted as the first), and not for being in progress.
    behaviour = answer;
    expect((await askAs(limited, firm, first)).statusCode).toBe(200);
    const refused = await askAs(limited, firm, first);

    expect(refused.json().error.code).toBe("ai_daily_limit");
    expect(calls).toBe(2);
  });

  test("answers 503 and never calls the model when the counters cannot be reached", async () => {
    const { firm, first } = await team(paused);

    const refused = await askAs(paused, firm, first);

    expect(refused.statusCode).toBe(503);
    expect(refused.json().error.code).toBe("ai_budget_unavailable");
    expect(calls).toBe(0);
  });
});
