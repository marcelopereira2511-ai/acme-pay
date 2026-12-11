import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  createTestEnvironment,
  type TestEnvironment,
  type TestMerchant,
  type TestUser,
} from "./fixtures.ts";

const SECOND_MS = 1000;
const DAY_MS = 86_400_000;
const INSUFFICIENT_PRIVILEGE = "42501";
const WITH_CHECK_VIOLATION = "42501";
const INVITATIONS_PER_DAY = 20;

let env: TestEnvironment;
let bare: TestEnvironment;

beforeAll(async () => {
  env = await createTestEnvironment();
  bare = await createTestEnvironment({ withoutIdentityAdmin: true });
});

afterAll(async () => {
  await env.close();
  await bare.close();
});

interface Shop {
  readonly merchant: TestMerchant;
  readonly owner: TestUser;
  readonly admin: TestUser;
  readonly developer: TestUser;
}

/** A merchant of its own for each test, so none depends on what another did. */
async function createShop(
  target: TestEnvironment = env,
  options: { isDemo?: boolean } = {},
): Promise<Shop> {
  const merchant = await target.createMerchant(options);
  const [owner, admin, developer] = [
    await target.createUser(),
    await target.createUser(),
    await target.createUser(),
  ];
  await target.addMember(merchant, owner, "owner");
  await target.addMember(merchant, admin, "admin");
  await target.addMember(merchant, developer, "developer");
  return { merchant, owner, admin, developer };
}

function steppedUp(user: TestUser): Promise<{ authorization: string }> {
  return user.headers({ aal: "aal2", totpAt: new Date(Date.now() - 60 * SECOND_MS) });
}

let addressCounter = 0;
function freshAddress(): string {
  addressCounter += 1;
  return `Person${addressCounter}.${randomUUID().slice(0, 6)}@Example.test`;
}

async function invite(
  who: TestUser,
  payload: unknown,
  options: { target?: TestEnvironment; headers?: { authorization: string } } = {},
) {
  const target = options.target ?? env;
  const response = await target.app.inject({
    method: "POST",
    url: "/v1/invitations",
    headers: options.headers ?? (await steppedUp(who)),
    payload: payload as Record<string, unknown>,
  });
  return { status: response.statusCode, body: response.json() };
}

async function listFor(who: TestUser) {
  const response = await env.app.inject({
    method: "GET",
    url: "/v1/invitations",
    headers: await who.headers(),
  });
  return { status: response.statusCode, body: response.json() };
}

async function revoke(who: TestUser, id: string, headers?: { authorization: string }) {
  const response = await env.app.inject({
    method: "DELETE",
    url: `/v1/invitations/${id}`,
    headers: headers ?? (await steppedUp(who)),
  });
  return response.statusCode;
}

async function mine(who: TestUser) {
  const response = await env.app.inject({
    method: "GET",
    url: "/v1/me/invitations",
    headers: await who.headers(),
  });
  return { status: response.statusCode, body: response.json() };
}

async function answer(who: TestUser, id: string, verb: "accept" | "decline") {
  const response = await env.app.inject({
    method: "POST",
    url: `/v1/me/invitations/${id}/${verb}`,
    headers: await who.headers(),
  });
  return {
    status: response.statusCode,
    body: response.statusCode === 204 ? undefined : response.json(),
  };
}

/** Invites a person who already has an account (so the fake provider gives that id back). */
async function inviteAccount(
  shop: Shop,
  person: TestUser,
  role = "analyst",
  by: TestUser = shop.owner,
): Promise<string> {
  const email = freshAddress();
  env.identityAdmin.assignUser(email.toLowerCase(), person.id);
  const result = await invite(by, { email, role });
  expect(result.status).toBe(201);
  return result.body.data.id;
}

async function rowOf(id: string) {
  const result = await env.admin.query("SELECT * FROM invitations WHERE id = $1", [id]);
  return result.rows[0];
}

async function auditOf(merchantId: string, action: string) {
  const result = await env.admin.query(
    "SELECT actor_user_id, target, detail FROM audit_log WHERE merchant_id = $1 AND action = $2 ORDER BY id",
    [merchantId, action],
  );
  return result.rows;
}

describe("inviting a person", () => {
  test("an owner invites an address, and the provider is asked to send the invitation", async () => {
    const shop = await createShop();
    const address = freshAddress();

    const result = await invite(shop.owner, { email: ` ${address} `, role: "analyst" });

    expect(result.status).toBe(201);
    expect(result.body.data).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      role: "analyst",
      created_at: expect.any(String),
      expires_at: expect.any(String),
    });
    const sent = env.identityAdmin.invited.find((entry) => entry.email === address.toLowerCase());
    expect(sent?.redirectTo).toBe("https://dashboard.example.com/auth/callback");
    const row = await rowOf(result.body.data.id);
    expect(row).toMatchObject({
      merchant_id: shop.merchant.id,
      invited_user_id: sent?.userId,
      role: "analyst",
      invited_by: shop.owner.id,
      accepted_at: null,
      declined_at: null,
      revoked_at: null,
    });
    expect(new Date(row.expires_at).getTime() - new Date(row.created_at).getTime()).toBe(
      7 * DAY_MS,
    );
  });

  test("never stores or answers with the address or the invited person's id", async () => {
    const shop = await createShop();
    const address = freshAddress();

    const result = await invite(shop.owner, { email: address, role: "support" });

    const text = JSON.stringify(result.body);
    expect(text).not.toContain(address.toLowerCase());
    const row = await rowOf(result.body.data.id);
    expect(JSON.stringify(row).toLowerCase()).not.toContain(address.toLowerCase());
    expect(text).not.toContain(row.invited_user_id);
  });

  test("writes an audit entry naming who invited whom, in the same transaction", async () => {
    const shop = await createShop();
    const result = await invite(shop.owner, { email: freshAddress(), role: "developer" });

    const row = await rowOf(result.body.data.id);
    expect(await auditOf(shop.merchant.id, "team.invitation_created")).toEqual([
      { actor_user_id: shop.owner.id, target: row.invited_user_id, detail: { role: "developer" } },
    ]);
  });

  test("an admin invites, but only an owner makes an owner", async () => {
    const shop = await createShop();

    expect((await invite(shop.admin, { email: freshAddress(), role: "support" })).status).toBe(201);
    expect((await invite(shop.admin, { email: freshAddress(), role: "owner" })).status).toBe(403);
    expect((await invite(shop.owner, { email: freshAddress(), role: "owner" })).status).toBe(201);
  });

  test("a developer may not invite", async () => {
    const shop = await createShop();
    const before = env.identityAdmin.invited.length;

    const result = await invite(shop.developer, { email: freshAddress(), role: "support" });

    expect(result.status).toBe(403);
    expect(env.identityAdmin.invited.length).toBe(before);
  });

  test("needs a recent second factor, and asks the provider nothing without one", async () => {
    const shop = await createShop();
    const before = env.identityAdmin.invited.length;

    const single = await invite(
      shop.owner,
      { email: freshAddress(), role: "analyst" },
      { headers: await shop.owner.headers() },
    );
    const stale = await invite(
      shop.owner,
      { email: freshAddress(), role: "analyst" },
      {
        headers: await shop.owner.headers({
          aal: "aal2",
          totpAt: new Date(Date.now() - 3600 * SECOND_MS),
        }),
      },
    );

    expect(single.status).toBe(403);
    expect(single.body.error.code).toBe("step_up_required");
    expect(stale.status).toBe(403);
    expect(env.identityAdmin.invited.length).toBe(before);
  });

  test("the demo merchant's team cannot be invited to", async () => {
    const shop = await createShop(env, { isDemo: true });

    const result = await invite(shop.owner, { email: freshAddress(), role: "analyst" });

    expect(result.status).toBe(403);
    expect(result.body.error.code).toBe("demo_read_only");
  });

  test("is off when no identity provider key is set", async () => {
    const shop = await createShop(bare);

    const result = await invite(
      shop.owner,
      { email: freshAddress(), role: "analyst" },
      { target: bare },
    );

    expect(result.status).toBe(503);
    expect(result.body.error.code).toBe("invitations_unavailable");
  });

  test("/v1/me tells the dashboard whether invitations are on", async () => {
    const shop = await createShop();
    const bareShop = await createShop(bare);

    const withKey = await env.app.inject({
      method: "GET",
      url: "/v1/me",
      headers: await shop.owner.headers(),
    });
    const withoutKey = await bare.app.inject({
      method: "GET",
      url: "/v1/me",
      headers: await bareShop.owner.headers(),
    });

    expect(withKey.json().data.invitations_enabled).toBe(true);
    expect(withoutKey.json().data.invitations_enabled).toBe(false);
  });

  test("an address that already has an account is refused, and nothing is written", async () => {
    const shop = await createShop();
    const address = freshAddress();
    env.identityAdmin.markRegistered(address.toLowerCase());

    const result = await invite(shop.owner, { email: address, role: "analyst" });

    expect(result.status).toBe(409);
    expect(result.body.error.code).toBe("already_registered");
    expect(await listFor(shop.owner).then((list) => list.body.data)).toEqual([]);
  });

  test("an identity provider that is down is a 502, and nothing is written", async () => {
    const shop = await createShop();
    env.identityAdmin.failNextInvite(1);

    const result = await invite(shop.owner, { email: freshAddress(), role: "analyst" });

    expect(result.status).toBe(502);
    expect(result.body.error.code).toBe("identity_provider_unavailable");
    expect(await listFor(shop.owner).then((list) => list.body.data)).toEqual([]);
  });

  test("a person who is a member already is refused", async () => {
    const shop = await createShop();
    const email = freshAddress();
    env.identityAdmin.assignUser(email.toLowerCase(), shop.developer.id);

    const result = await invite(shop.owner, { email, role: "analyst" });

    expect(result.status).toBe(409);
    expect(result.body.error.code).toBe("already_a_member");
  });

  test("a person already invited is refused until the invitation is revoked or has expired", async () => {
    const shop = await createShop();
    const person = await env.createUser();
    const first = await inviteAccount(shop, person);

    const email = freshAddress();
    env.identityAdmin.assignUser(email.toLowerCase(), person.id);
    const again = await invite(shop.owner, { email, role: "support" });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("already_invited");

    expect(await revoke(shop.owner, first)).toBe(204);
    expect((await invite(shop.owner, { email, role: "support" })).status).toBe(201);

    // An invitation that ran out does not hold the place either.
    const second = (await listFor(shop.owner)).body.data[0].id;
    await env.admin.query(
      "UPDATE invitations SET expires_at = now() - interval '1 day' WHERE id = $1",
      [second],
    );
    expect((await invite(shop.owner, { email, role: "analyst" })).status).toBe(201);
  });

  test.each([
    ["no address", { role: "analyst" }],
    ["an address that is not one", { email: "not-an-address", role: "analyst" }],
    ["an address of 255 characters", { email: `${"a".repeat(245)}@example.test`, role: "analyst" }],
    ["no role", { email: "someone@example.test" }],
    ["a role that does not exist", { email: "someone@example.test", role: "superuser" }],
    [
      "a field that is not one",
      { email: "someone@example.test", role: "analyst", merchant_id: randomUUID() },
    ],
    [
      "an invited user id",
      { email: "someone@example.test", role: "analyst", user_id: randomUUID() },
    ],
    ["no body", undefined],
  ])("refuses %s, and asks the provider nothing", async (_label, payload) => {
    const shop = await createShop();
    const before = env.identityAdmin.invited.length;

    const result = await invite(shop.owner, payload);

    expect(result.status).toBe(400);
    expect(env.identityAdmin.invited.length).toBe(before);
  });
});

describe("listing and revoking", () => {
  test("an owner and an admin see the pending invitations of their merchant, newest first", async () => {
    const shop = await createShop();
    const other = await createShop();
    const first = await inviteAccount(shop, await env.createUser(), "support");
    const second = await inviteAccount(shop, await env.createUser(), "analyst", shop.admin);
    await inviteAccount(other, await env.createUser());

    for (const viewer of [shop.owner, shop.admin]) {
      const listed = await listFor(viewer);
      expect(listed.status).toBe(200);
      expect(listed.body.data.map((entry: { id: string }) => entry.id)).toEqual([second, first]);
      expect(listed.body.data[0]).toEqual({
        id: second,
        role: "analyst",
        invited_by: shop.admin.id,
        created_at: expect.any(String),
        expires_at: expect.any(String),
      });
    }
  });

  test("a revoked, accepted, declined or expired invitation is not pending", async () => {
    const shop = await createShop();
    const [revoked, accepted, declined, expired] = [
      await env.createUser(),
      await env.createUser(),
      await env.createUser(),
      await env.createUser(),
    ];
    const revokedId = await inviteAccount(shop, revoked);
    const acceptedId = await inviteAccount(shop, accepted);
    const declinedId = await inviteAccount(shop, declined);
    const expiredId = await inviteAccount(shop, expired);
    await revoke(shop.owner, revokedId);
    await answer(accepted, acceptedId, "accept");
    await answer(declined, declinedId, "decline");
    await env.admin.query(
      "UPDATE invitations SET expires_at = now() - interval '1 second' WHERE id = $1",
      [expiredId],
    );

    expect((await listFor(shop.owner)).body.data).toEqual([]);
  });

  test("a developer may not list them", async () => {
    const shop = await createShop();

    expect((await listFor(shop.developer)).status).toBe(403);
  });

  test("an owner revokes one, with an audit entry, and only once", async () => {
    const shop = await createShop();
    const id = await inviteAccount(shop, await env.createUser());

    expect(await revoke(shop.owner, id)).toBe(204);

    expect((await rowOf(id)).revoked_at).not.toBeNull();
    expect(await auditOf(shop.merchant.id, "team.invitation_revoked")).toHaveLength(1);
    expect(await revoke(shop.owner, id)).toBe(404);
  });

  test("a revocation needs a recent second factor, and a role that may", async () => {
    const shop = await createShop();
    const id = await inviteAccount(shop, await env.createUser());

    expect(await revoke(shop.owner, id, await shop.owner.headers())).toBe(403);
    expect(await revoke(shop.developer, id, await steppedUp(shop.developer))).toBe(403);
    expect((await rowOf(id)).revoked_at).toBeNull();
  });

  test("another merchant's invitation is not found, even by an owner", async () => {
    const shop = await createShop();
    const other = await createShop();
    const id = await inviteAccount(other, await env.createUser());

    expect(await revoke(shop.owner, id)).toBe(404);
    expect((await rowOf(id)).revoked_at).toBeNull();
  });

  test("a person already revoked cannot accept", async () => {
    const shop = await createShop();
    const person = await env.createUser();
    const id = await inviteAccount(shop, person);
    await revoke(shop.owner, id);

    const result = await answer(person, id, "accept");

    expect(result.status).toBe(410);
    expect(result.body.error.code).toBe("invitation_closed");
  });
});

describe("the person invited", () => {
  test("sees their pending invitations, with the merchant's name and the role, and nobody else's", async () => {
    const shop = await createShop();
    const person = await env.createUser();
    const stranger = await env.createUser();
    const id = await inviteAccount(shop, person, "support");
    await inviteAccount(await createShop(), stranger);

    const seen = await mine(person);

    expect(seen.status).toBe(200);
    expect(seen.body.data).toEqual([
      {
        id,
        merchant_name: shop.merchant.name,
        role: "support",
        created_at: expect.any(String),
        expires_at: expect.any(String),
      },
    ]);
  });

  test("an expired invitation is not shown", async () => {
    const shop = await createShop();
    const person = await env.createUser();
    const id = await inviteAccount(shop, person);
    await env.admin.query(
      "UPDATE invitations SET expires_at = now() - interval '1 second' WHERE id = $1",
      [id],
    );

    expect((await mine(person)).body.data).toEqual([]);
  });

  test("accepting makes them a member in the invited role, with an audit entry", async () => {
    const shop = await createShop();
    const person = await env.createUser();
    const id = await inviteAccount(shop, person, "developer");

    const result = await answer(person, id, "accept");

    expect(result.status).toBe(200);
    expect(result.body.data).toEqual({ merchant_id: shop.merchant.id, role: "developer" });
    const membership = await env.admin.query(
      "SELECT role FROM memberships WHERE merchant_id = $1 AND user_id = $2",
      [shop.merchant.id, person.id],
    );
    expect(membership.rows).toEqual([{ role: "developer" }]);
    expect((await rowOf(id)).accepted_at).not.toBeNull();
    expect(await auditOf(shop.merchant.id, "team.member_added")).toEqual([
      {
        actor_user_id: person.id,
        target: person.id,
        detail: { role: "developer", invited_by: shop.owner.id },
      },
    ]);
    const seen = await env.app.inject({
      method: "GET",
      url: "/v1/merchant",
      headers: await person.headers(),
    });
    expect(seen.json().data).toMatchObject({ id: shop.merchant.id, role: "developer" });
  });

  test("a person who belongs to a merchant already can accept another's invitation", async () => {
    const shop = await createShop();
    const person = await env.createUser();
    await env.addMember(await env.createMerchant(), person, "analyst");
    const id = await inviteAccount(shop, person, "support");

    expect((await answer(person, id, "accept")).status).toBe(200);
  });

  test("accepting someone else's invitation is not found, and changes nothing", async () => {
    const shop = await createShop();
    const person = await env.createUser();
    const thief = await env.createUser();
    const id = await inviteAccount(shop, person);

    const result = await answer(thief, id, "accept");

    expect(result.status).toBe(404);
    expect((await rowOf(id)).accepted_at).toBeNull();
    const memberships = await env.admin.query("SELECT 1 FROM memberships WHERE user_id = $1", [
      thief.id,
    ]);
    expect(memberships.rowCount).toBe(0);
  });

  test("a person who has not accepted the terms cannot accept", async () => {
    const shop = await createShop();
    const person = await env.createUser({ acceptedTerms: false });
    const id = await inviteAccount(shop, person);

    const result = await answer(person, id, "accept");

    expect(result.status).toBe(403);
    expect(result.body.error.code).toBe("terms_not_accepted");
  });

  test("an invitation that ran out cannot be accepted", async () => {
    const shop = await createShop();
    const person = await env.createUser();
    const id = await inviteAccount(shop, person);
    await env.admin.query(
      "UPDATE invitations SET expires_at = now() - interval '1 second' WHERE id = $1",
      [id],
    );

    const result = await answer(person, id, "accept");

    expect(result.status).toBe(410);
    expect(result.body.error.code).toBe("invitation_closed");
  });

  test("an invitation that ran out cannot be declined either", async () => {
    const shop = await createShop();
    const person = await env.createUser();
    const id = await inviteAccount(shop, person);
    await env.admin.query(
      "UPDATE invitations SET expires_at = now() - interval '1 second' WHERE id = $1",
      [id],
    );

    const result = await answer(person, id, "decline");

    expect(result.status).toBe(410);
    expect((await rowOf(id)).declined_at).toBeNull();
  });

  test("an invitation is answered once", async () => {
    const shop = await createShop();
    const person = await env.createUser();
    const id = await inviteAccount(shop, person);

    expect((await answer(person, id, "accept")).status).toBe(200);
    expect((await answer(person, id, "accept")).status).toBe(410);
    expect((await answer(person, id, "decline")).status).toBe(410);
  });

  test("declining closes it, and it cannot be accepted afterwards", async () => {
    const shop = await createShop();
    const person = await env.createUser();
    const id = await inviteAccount(shop, person);

    expect((await answer(person, id, "decline")).status).toBe(204);

    expect((await rowOf(id)).declined_at).not.toBeNull();
    expect((await answer(person, id, "accept")).status).toBe(410);
    expect((await mine(person)).body.data).toEqual([]);
  });

  test("someone else's invitation cannot be declined either", async () => {
    const shop = await createShop();
    const person = await env.createUser();
    const stranger = await env.createUser();
    const id = await inviteAccount(shop, person);

    expect((await answer(stranger, id, "decline")).status).toBe(404);
    expect((await rowOf(id)).declined_at).toBeNull();
  });

  test("a person who became a member another way is told so, and the invitation stays", async () => {
    const shop = await createShop();
    const person = await env.createUser();
    const id = await inviteAccount(shop, person, "support");
    await env.addMember(shop.merchant, person, "analyst");

    const result = await answer(person, id, "accept");

    expect(result.status).toBe(409);
    expect(result.body.error.code).toBe("already_a_member");
    expect((await rowOf(id)).accepted_at).toBeNull();
  });

  test("two answers at the same moment make one membership", async () => {
    const shop = await createShop();
    const person = await env.createUser();
    const id = await inviteAccount(shop, person);

    const results = await Promise.all([answer(person, id, "accept"), answer(person, id, "accept")]);

    expect(results.map((result) => result.status).sort()).toEqual([200, 410]);
    const memberships = await env.admin.query(
      "SELECT 1 FROM memberships WHERE merchant_id = $1 AND user_id = $2",
      [shop.merchant.id, person.id],
    );
    expect(memberships.rowCount).toBe(1);
  });
});

describe("an invitation outlives neither its inviter's right nor its merchant's standing", () => {
  test("is refused once the person who invited has been removed", async () => {
    const shop = await createShop();
    const person = await env.createUser();
    const id = await inviteAccount(shop, person, "admin", shop.admin);
    await env.admin.query("DELETE FROM memberships WHERE merchant_id = $1 AND user_id = $2", [
      shop.merchant.id,
      shop.admin.id,
    ]);

    const result = await answer(person, id, "accept");

    expect(result.status).toBe(410);
    expect(result.body.error.code).toBe("invitation_closed");
    const memberships = await env.admin.query("SELECT 1 FROM memberships WHERE user_id = $1", [
      person.id,
    ]);
    expect(memberships.rowCount).toBe(0);
  });

  test("is refused once an admin who invited an owner is no longer enough", async () => {
    const shop = await createShop();
    const person = await env.createUser();
    // Written as an admin could never write it: an owner invited, then demoted, is the case.
    const id = await inviteAccount(shop, person, "owner", shop.owner);
    await env.admin.query(
      "UPDATE memberships SET role = 'developer' WHERE merchant_id = $1 AND user_id = $2",
      [shop.merchant.id, shop.owner.id],
    );

    expect((await answer(person, id, "accept")).status).toBe(410);
  });

  test("an admin who is still an admin may have an invitation for a lesser role accepted", async () => {
    const shop = await createShop();
    const person = await env.createUser();
    const id = await inviteAccount(shop, person, "support", shop.admin);

    expect((await answer(person, id, "accept")).status).toBe(200);
  });

  test("is refused when the merchant has been suspended", async () => {
    const shop = await createShop();
    const person = await env.createUser();
    const id = await inviteAccount(shop, person);
    await env.admin.query("UPDATE merchants SET status = 'suspended' WHERE id = $1", [
      shop.merchant.id,
    ]);

    const result = await answer(person, id, "accept");

    expect(result.status).toBe(410);
    expect((await mine(person)).body.data).toEqual([]);
  });
});

describe("limits on inviting", () => {
  test("a merchant may send only so many invitations a day, and the provider is asked nothing past it", async () => {
    const shop = await createShop();
    for (let count = 0; count < INVITATIONS_PER_DAY; count += 1) {
      await env.admin.query(
        `INSERT INTO audit_log (merchant_id, actor_user_id, action, target) VALUES ($1, $2, 'team.invitation_created', $3)`,
        [shop.merchant.id, shop.owner.id, randomUUID()],
      );
    }
    const before = env.identityAdmin.invited.length;

    const result = await invite(shop.owner, { email: freshAddress(), role: "support" });

    expect(result.status).toBe(429);
    expect(result.body.error.code).toBe("invitation_limit");
    expect(env.identityAdmin.invited.length).toBe(before);
  });

  test("invitations of a day ago do not count against today's", async () => {
    const shop = await createShop();
    for (let count = 0; count < INVITATIONS_PER_DAY; count += 1) {
      await env.admin.query(
        `INSERT INTO audit_log (merchant_id, actor_user_id, action, target, occurred_at)
         VALUES ($1, $2, 'team.invitation_created', $3, now() - interval '2 days')`,
        [shop.merchant.id, shop.owner.id, randomUUID()],
      );
    }

    expect((await invite(shop.owner, { email: freshAddress(), role: "support" })).status).toBe(201);
  });

  test("an admin may not revoke an invitation for an owner", async () => {
    const shop = await createShop();
    const id = await inviteAccount(shop, await env.createUser(), "owner", shop.owner);

    expect(await revoke(shop.admin, id)).toBe(403);
    expect((await rowOf(id)).revoked_at).toBeNull();
    expect(await revoke(shop.owner, id)).toBe(204);
  });

  test("an accept and a decline at the same moment: one wins, the other is told it is closed", async () => {
    const shop = await createShop();
    const person = await env.createUser();
    const id = await inviteAccount(shop, person);

    const [accepted, declined] = await Promise.all([
      answer(person, id, "accept"),
      answer(person, id, "decline"),
    ]);

    const members =
      (
        await env.admin.query("SELECT 1 FROM memberships WHERE merchant_id = $1 AND user_id = $2", [
          shop.merchant.id,
          person.id,
        ])
      ).rowCount ?? 0;
    // Never a membership for a declined invitation, nor a "declined" for one that was accepted.
    if (members === 1) {
      expect([accepted.status, declined.status]).toEqual([200, 410]);
    } else {
      expect([accepted.status, declined.status]).toEqual([410, 204]);
    }
  });

  test("two invitations of one person at the same moment make one", async () => {
    const shop = await createShop();
    const person = await env.createUser();
    const email = freshAddress();
    env.identityAdmin.assignUser(email.toLowerCase(), person.id);

    const results = await Promise.all([
      invite(shop.owner, { email, role: "analyst" }),
      invite(shop.owner, { email, role: "analyst" }),
    ]);

    expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
    expect((await listFor(shop.owner)).body.data).toHaveLength(1);
  });
});

/** Runs as the API's database role, scoped to a person and maybe a merchant, as a request is. */
async function asApp<Result>(
  userId: string,
  work: (client: pg.PoolClient) => Promise<Result>,
  merchantId?: string,
): Promise<Result> {
  const client = await env.appPool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    if (merchantId !== undefined) {
      await client.query("SELECT set_config('app.merchant_id', $1, true)", [merchantId]);
    }
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function codeOf(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
  } catch (error) {
    return (error as { code?: string }).code ?? "no code";
  }
  return "no error";
}

const INSERT_INVITATION = `INSERT INTO invitations (merchant_id, invited_user_id, role, invited_by)
                           VALUES ($1, $2, $3, $4)`;

describe("what the database itself allows", () => {
  test("an owner or an admin of the selected merchant may insert an invitation as themselves", async () => {
    const shop = await createShop();

    for (const actor of [shop.owner, shop.admin]) {
      const code = await codeOf(() =>
        asApp(
          actor.id,
          (client) =>
            client.query(INSERT_INVITATION, [shop.merchant.id, randomUUID(), "analyst", actor.id]),
          shop.merchant.id,
        ),
      );
      expect(code).toBe("no error");
    }
  });

  test.each([
    ["a developer", "developer", "analyst"],
    ["an admin making an owner", "admin", "owner"],
  ])("%s may not insert one", async (_label, actorRole, role) => {
    const shop = await createShop();
    const actor = actorRole === "admin" ? shop.admin : shop.developer;

    const code = await codeOf(() =>
      asApp(
        actor.id,
        (client) =>
          client.query(INSERT_INVITATION, [shop.merchant.id, randomUUID(), role, actor.id]),
        shop.merchant.id,
      ),
    );

    expect(code).toBe(WITH_CHECK_VIOLATION);
  });

  test("nobody may insert one for another merchant, or in another person's name", async () => {
    const shop = await createShop();
    const other = await createShop();

    const elsewhere = await codeOf(() =>
      asApp(
        shop.owner.id,
        (client) =>
          client.query(INSERT_INVITATION, [
            other.merchant.id,
            randomUUID(),
            "analyst",
            shop.owner.id,
          ]),
        shop.merchant.id,
      ),
    );
    const impersonated = await codeOf(() =>
      asApp(
        shop.owner.id,
        (client) =>
          client.query(INSERT_INVITATION, [
            shop.merchant.id,
            randomUUID(),
            "analyst",
            shop.admin.id,
          ]),
        shop.merchant.id,
      ),
    );

    expect(elsewhere).toBe(WITH_CHECK_VIOLATION);
    expect(impersonated).toBe(WITH_CHECK_VIOLATION);
  });

  test("the API's role cannot insert a membership, or change an invitation's role or person", async () => {
    const shop = await createShop();
    const person = await env.createUser();
    const id = await inviteAccount(shop, person);

    const membership = await codeOf(() =>
      asApp(person.id, (client) =>
        client.query(
          "INSERT INTO memberships (merchant_id, user_id, role) VALUES ($1, $2, 'owner')",
          [shop.merchant.id, person.id],
        ),
      ),
    );
    const widen = await codeOf(() =>
      asApp(
        shop.owner.id,
        (client) => client.query("UPDATE invitations SET role = 'owner' WHERE id = $1", [id]),
        shop.merchant.id,
      ),
    );
    const retarget = await codeOf(() =>
      asApp(
        shop.owner.id,
        (client) =>
          client.query("UPDATE invitations SET invited_user_id = $2 WHERE id = $1", [
            id,
            randomUUID(),
          ]),
        shop.merchant.id,
      ),
    );

    expect(membership).toBe(INSUFFICIENT_PRIVILEGE);
    expect(widen).toBe(INSUFFICIENT_PRIVILEGE);
    expect(retarget).toBe(INSUFFICIENT_PRIVILEGE);
  });

  test("a person reads only their own invitations, and another merchant's staff only their merchant's", async () => {
    const shop = await createShop();
    const other = await createShop();
    const person = await env.createUser();
    const stranger = await env.createUser();
    await inviteAccount(shop, person);
    await inviteAccount(other, await env.createUser());

    const own = await asApp(person.id, (client) => client.query("SELECT 1 FROM invitations"));
    const none = await asApp(stranger.id, (client) => client.query("SELECT 1 FROM invitations"));
    const staff = await asApp(
      shop.owner.id,
      (client) => client.query("SELECT merchant_id FROM invitations"),
      shop.merchant.id,
    );

    expect(own.rowCount).toBe(1);
    expect(none.rowCount).toBe(0);
    expect(staff.rows.length).toBeGreaterThan(0);
    expect(staff.rows.every((row) => row.merchant_id === shop.merchant.id)).toBe(true);
  });

  test("an invited person sees the name of the merchant that invited them and no other", async () => {
    const shop = await createShop();
    const other = await createShop();
    const person = await env.createUser();
    await inviteAccount(shop, person);

    const seen = await asApp(person.id, (client) => client.query("SELECT id FROM merchants"));

    expect(seen.rows).toEqual([{ id: shop.merchant.id }]);
    expect(seen.rows.some((row) => row.id === other.merchant.id)).toBe(false);
  });

  test("an erased person's invitations are deleted with them, and nobody else's", async () => {
    const shop = await createShop();
    const person = await env.createUser();
    const other = await env.createUser();
    const mineId = await inviteAccount(shop, person);
    const othersId = await inviteAccount(shop, other);

    await asApp(person.id, (client) =>
      client.query("DELETE FROM invitations WHERE invited_user_id = $1", [person.id]),
    );

    expect(await rowOf(mineId)).toBeUndefined();
    expect(await rowOf(othersId)).toBeDefined();
  });

  test("the merchant's own staff cannot delete an invitation", async () => {
    const shop = await createShop();
    const id = await inviteAccount(shop, await env.createUser());

    const deleted = await asApp(
      shop.owner.id,
      (client) => client.query("DELETE FROM invitations WHERE id = $1", [id]),
      shop.merchant.id,
    );

    expect(deleted.rowCount).toBe(0);
    expect(await rowOf(id)).toBeDefined();
  });

  test("a developer of the merchant cannot read its invitations at the database either", async () => {
    const shop = await createShop();
    await inviteAccount(shop, await env.createUser());

    const seen = await asApp(
      shop.developer.id,
      (client) => client.query("SELECT id FROM invitations"),
      shop.merchant.id,
    );

    expect(seen.rowCount).toBe(0);
  });

  test("the function that accepts refuses a request acting inside a merchant", async () => {
    const shop = await createShop();
    const person = await env.createUser();
    const id = await inviteAccount(shop, person);

    const code = await codeOf(() =>
      asApp(
        person.id,
        (client) => client.query("SELECT accept_invitation($1, $2)", [id, "req_x"]),
        shop.merchant.id,
      ),
    );

    expect(code).toBe("55000");
  });

  test("only the API's role may call the function", async () => {
    const outsiders = await env.admin.query(
      `SELECT r.rolname FROM pg_roles r
       WHERE r.rolname IN ('acme_system', 'acme_webhook', 'acme_reports', 'acme_evals')
         AND has_function_privilege(r.rolname, 'accept_invitation(uuid, text)', 'EXECUTE')`,
    );

    expect(outsiders.rows).toEqual([]);
  });
});
