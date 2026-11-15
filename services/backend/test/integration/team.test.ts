import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  createTestEnvironment,
  STEP_UP_MAX_AGE_SECONDS,
  type TestEnvironment,
  type TestMerchant,
  type TestUser,
} from "./fixtures.ts";

const NOW = new Date();
const SECOND_MS = 1000;

function secondsAgo(seconds: number): Date {
  return new Date(NOW.getTime() - seconds * SECOND_MS);
}

let env: TestEnvironment;
let merchant: TestMerchant;
let owner: TestUser;
let admin: TestUser;
let developer: TestUser;
let analyst: TestUser;

/** Headers of a session whose second factor was verified a minute ago. */
function steppedUp(user: TestUser): Promise<{ authorization: string }> {
  return user.headers({ aal: "aal2", totpAt: secondsAgo(60) });
}

async function roleOf(user: TestUser): Promise<string> {
  const result = await env.admin.query(
    "SELECT role FROM memberships WHERE merchant_id = $1 AND user_id = $2",
    [merchant.id, user.id],
  );
  return result.rows[0].role;
}

beforeAll(async () => {
  env = await createTestEnvironment({ now: () => NOW });
  merchant = await env.createMerchant();
  owner = await env.createUser();
  admin = await env.createUser();
  developer = await env.createUser();
  analyst = await env.createUser();
  await env.addMember(merchant, owner, "owner");
  await env.addMember(merchant, admin, "admin");
  await env.addMember(merchant, developer, "developer");
  await env.addMember(merchant, analyst, "analyst");
});

afterAll(async () => {
  await env.close();
});

describe("step-up on role changes", () => {
  test("a single-factor session is refused", async () => {
    const response = await env.app.inject({
      method: "PATCH",
      url: `/v1/team/${developer.id}`,
      headers: await owner.headers({ aal: "aal1" }),
      payload: { role: "analyst" },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe("step_up_required");
    expect(await roleOf(developer)).toBe("developer");
  });

  test("a two-factor session verified too long ago is refused", async () => {
    const response = await env.app.inject({
      method: "PATCH",
      url: `/v1/team/${developer.id}`,
      headers: await owner.headers({
        aal: "aal2",
        totpAt: secondsAgo(STEP_UP_MAX_AGE_SECONDS + 60),
      }),
      payload: { role: "analyst" },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe("step_up_required");
  });

  test("a recently verified two-factor session changes the role and writes the audit log", async () => {
    const response = await env.app.inject({
      method: "PATCH",
      url: `/v1/team/${developer.id}`,
      headers: await steppedUp(owner),
      payload: { role: "support" },
    });

    const audit = await env.admin.query(
      "SELECT actor_user_id, action, detail, trace_id FROM audit_log WHERE merchant_id = $1 AND target = $2",
      [merchant.id, developer.id],
    );
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({ user_id: developer.id, role: "support" });
    expect(await roleOf(developer)).toBe("support");
    expect(audit.rows).toEqual([
      {
        actor_user_id: owner.id,
        action: "team.role_changed",
        detail: { from: "developer", to: "support" },
        trace_id: expect.stringMatching(/^req_/),
      },
    ]);
  });
});

describe("strict request bodies", () => {
  test.each([
    ["merchant_id", { role: "analyst", merchant_id: "6f9619ff-8b86-4011-b42d-00c04fc964ff" }],
    ["user_id", { role: "analyst", user_id: "6f9619ff-8b86-4011-b42d-00c04fc964ff" }],
    ["an unknown role", { role: "superuser" }],
  ])("a body carrying %s is rejected by the schema", async (_field, payload) => {
    const response = await env.app.inject({
      method: "PATCH",
      url: `/v1/team/${analyst.id}`,
      headers: await steppedUp(owner),
      payload,
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("validation_error");
    expect(await roleOf(analyst)).toBe("analyst");
  });
});

describe("role-based access", () => {
  test("an analyst cannot list the team", async () => {
    const response = await env.app.inject({
      method: "GET",
      url: "/v1/team",
      headers: await analyst.headers(),
    });

    expect(response.statusCode).toBe(403);
  });

  test("an analyst cannot change roles even with a fresh second factor", async () => {
    const response = await env.app.inject({
      method: "PATCH",
      url: `/v1/team/${admin.id}`,
      headers: await steppedUp(analyst),
      payload: { role: "support" },
    });

    expect(response.statusCode).toBe(403);
    expect(await roleOf(admin)).toBe("admin");
  });

  test("an admin cannot promote anyone to owner", async () => {
    const response = await env.app.inject({
      method: "PATCH",
      url: `/v1/team/${analyst.id}`,
      headers: await steppedUp(admin),
      payload: { role: "owner" },
    });

    expect(response.statusCode).toBe(403);
    expect(await roleOf(analyst)).toBe("analyst");
  });

  test("an owner cannot demote themselves", async () => {
    const response = await env.app.inject({
      method: "PATCH",
      url: `/v1/team/${owner.id}`,
      headers: await steppedUp(owner),
      payload: { role: "admin" },
    });

    expect(response.statusCode).toBe(403);
    expect(await roleOf(owner)).toBe("owner");
  });

  test("a role claimed inside the token is ignored", async () => {
    const response = await env.app.inject({
      method: "GET",
      url: "/v1/team",
      headers: await analyst.headers({
        claims: { app_metadata: { role: "owner" }, user_role: "owner" },
      }),
    });

    expect(response.statusCode).toBe(403);
  });

  test("changing a member of another merchant answers not found", async () => {
    const otherMerchant = await env.createMerchant();
    const outsider = await env.createUser();
    await env.addMember(otherMerchant, outsider, "developer");

    const response = await env.app.inject({
      method: "PATCH",
      url: `/v1/team/${outsider.id}`,
      headers: await steppedUp(owner),
      payload: { role: "support" },
    });

    expect(response.statusCode).toBe(404);
  });
});

describe("team list pagination", () => {
  test("walks every member exactly once using the cursor", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;

    do {
      const url: string =
        cursor === null ? "/v1/team?limit=3" : `/v1/team?limit=3&cursor=${cursor}`;
      const response = await env.app.inject({ method: "GET", url, headers: await owner.headers() });
      const body = response.json();
      seen.push(...body.data.map((member: { user_id: string }) => member.user_id));
      cursor = body.next_cursor;
    } while (cursor !== null);

    expect(seen.toSorted()).toEqual([owner.id, admin.id, developer.id, analyst.id].toSorted());
  });

  test("refuses a page size above the limit", async () => {
    const response = await env.app.inject({
      method: "GET",
      url: "/v1/team?limit=1000",
      headers: await owner.headers(),
    });

    expect(response.statusCode).toBe(400);
  });
});

describe("terms of service gate", () => {
  test("a user who has not accepted the current terms is refused, then let in after accepting", async () => {
    const newcomer = await env.createUser({ acceptedTerms: false });
    await env.addMember(merchant, newcomer, "support");
    const headers = await newcomer.headers();

    const before = await env.app.inject({ method: "GET", url: "/v1/merchant", headers });
    const me = await env.app.inject({ method: "GET", url: "/v1/me", headers });
    const accept = await env.app.inject({
      method: "POST",
      url: "/v1/terms/accept",
      headers,
      payload: { version: me.json().data.terms.current_version },
    });
    const after = await env.app.inject({ method: "GET", url: "/v1/merchant", headers });

    expect(before.statusCode).toBe(403);
    expect(before.json().error.code).toBe("terms_not_accepted");
    expect(me.json().data.terms.accepted).toBe(false);
    expect(accept.statusCode).toBe(204);
    expect(after.statusCode).toBe(200);
  });

  test("accepting an outdated version is rejected", async () => {
    const response = await env.app.inject({
      method: "POST",
      url: "/v1/terms/accept",
      headers: await owner.headers(),
      payload: { version: "2020-01-01" },
    });

    expect(response.statusCode).toBe(400);
  });
});

describe("merchant selection", () => {
  test("a user in two merchants must say which one", async () => {
    const second = await env.createMerchant();
    const consultant = await env.createUser();
    await env.addMember(merchant, consultant, "analyst");
    await env.addMember(second, consultant, "developer");
    const headers = await consultant.headers();

    const ambiguous = await env.app.inject({ method: "GET", url: "/v1/merchant", headers });
    const chosen = await env.app.inject({
      method: "GET",
      url: "/v1/merchant",
      headers: { ...headers, "x-merchant-id": second.id },
    });

    expect(ambiguous.statusCode).toBe(400);
    expect(ambiguous.json().error.code).toBe("merchant_required");
    expect(chosen.json().data).toMatchObject({ id: second.id, role: "developer" });
  });

  test("a user with no merchant is refused", async () => {
    const stranger = await env.createUser();

    const response = await env.app.inject({
      method: "GET",
      url: "/v1/merchant",
      headers: await stranger.headers(),
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe("no_membership");
  });
});

describe("demo merchant", () => {
  test("role changes are refused even for its owner with a fresh second factor", async () => {
    const demo = await env.createMerchant({ isDemo: true });
    const demoOwner = await env.createUser();
    const demoMember = await env.createUser();
    await env.addMember(demo, demoOwner, "owner");
    await env.addMember(demo, demoMember, "developer");

    const response = await env.app.inject({
      method: "PATCH",
      url: `/v1/team/${demoMember.id}`,
      headers: await steppedUp(demoOwner),
      payload: { role: "admin" },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe("demo_read_only");
  });
});

describe("concurrent role changes", () => {
  const ROUNDS = 8;

  test("two owners demoting each other at the same time never leave the merchant without an owner", async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const contested = await env.createMerchant();
      const first = await env.createUser();
      const second = await env.createUser();
      await env.addMember(contested, first, "owner");
      await env.addMember(contested, second, "owner");

      const responses = await Promise.all([
        env.app.inject({
          method: "PATCH",
          url: `/v1/team/${second.id}`,
          headers: await steppedUp(first),
          payload: { role: "admin" },
        }),
        env.app.inject({
          method: "PATCH",
          url: `/v1/team/${first.id}`,
          headers: await steppedUp(second),
          payload: { role: "admin" },
        }),
      ]);

      const owners = await env.admin.query(
        "SELECT count(*)::int AS count FROM memberships WHERE merchant_id = $1 AND role = 'owner'",
        [contested.id],
      );
      expect(responses.map((response) => response.statusCode).toSorted()).toEqual([200, 403]);
      expect(owners.rows[0].count).toBe(1);
    }
  });
});
