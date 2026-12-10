import type { LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { deriveSigningSecret } from "../../src/deliveries/signing.ts";
import {
  createEventsEnvironment,
  type EventsEnvironment,
  type TestMerchant,
  type TestUser,
  WEBHOOK_SIGNING_KEY,
} from "./fixtures.ts";

// The routes of outbound webhooks (ADR 0041): an owner or an admin registers up to five addresses,
// turns them on and off, rotates their secret, deletes them, reads the history of what was sent and
// asks for a test send or a resend. Every change asks for a recent second factor; the secret is
// shown when it is made and never again.

let env: EventsEnvironment;

beforeAll(async () => {
  env = await createEventsEnvironment();
});
afterAll(async () => {
  await env.close();
});

interface Shop {
  readonly merchant: TestMerchant;
  readonly owner: TestUser;
  readonly admin: TestUser;
  readonly developer: TestUser;
  readonly analyst: TestUser;
  readonly support: TestUser;
}

async function createShop(options: { isDemo?: boolean } = {}): Promise<Shop> {
  const merchant = await env.createMerchant(options);
  const roles = ["owner", "admin", "developer", "analyst", "support"] as const;
  const [owner, admin, developer, analyst, support] = await Promise.all(
    roles.map(async (role) => {
      const user = await env.createUser();
      await env.addMember(merchant, user, role);
      return user;
    }),
  );
  if (!owner || !admin || !developer || !analyst || !support) {
    throw new Error("users not made");
  }
  return { merchant, owner, admin, developer, analyst, support };
}

const SECOND_MS = 1000;

/** A session whose second factor was verified `secondsAgo` seconds ago (a minute, by default). */
function steppedUp(user: TestUser, secondsAgo = 60) {
  return user.headers({ aal: "aal2", totpAt: new Date(Date.now() - secondsAgo * SECOND_MS) });
}

interface EndpointBody {
  id: string;
  url: string;
  enabled: boolean;
  secret_version: number;
  created_at: string;
  secret?: string;
}

const ADDRESS = "https://hooks.example.com/in/token-in-the-path-abc123";

async function create(user: TestUser, url = ADDRESS, headers?: Record<string, string>) {
  const response = await env.app.inject({
    method: "POST",
    url: "/v1/webhook-endpoints",
    headers: headers ?? (await steppedUp(user)),
    payload: { url },
  });
  return {
    status: response.statusCode,
    body: response.json() as { data?: EndpointBody; error?: { code: string; message: string } },
  };
}

async function list(user: TestUser) {
  const response = await env.app.inject({
    method: "GET",
    url: "/v1/webhook-endpoints",
    headers: await user.headers(),
  });
  return {
    status: response.statusCode,
    data: (response.statusCode === 200 ? response.json().data : []) as EndpointBody[],
    text: response.body,
  };
}

async function auditOf(merchant: TestMerchant, action: string) {
  const result = await env.admin.query<{
    actor_user_id: string;
    target: string | null;
    detail: Record<string, unknown>;
  }>(
    "SELECT actor_user_id, target, detail FROM audit_log WHERE merchant_id = $1 AND action = $2 ORDER BY id",
    [merchant.id, action],
  );
  return result.rows;
}

async function addDeliveries(endpoint: string, merchant: TestMerchant, count: number) {
  await env.admin.query(
    `INSERT INTO webhook_deliveries (merchant_id, endpoint_id, event_type, body, status,
                                     attempts, last_status, last_failure, created_at)
     SELECT $1, $2, 'payment.paid', '{"secret":"body-not-for-the-history"}',
            CASE WHEN n % 2 = 0 THEN 'delivered' ELSE 'failed' END,
            n % 3, CASE WHEN n % 2 = 0 THEN 200 ELSE 500 END,
            CASE WHEN n % 2 = 0 THEN NULL ELSE 'http_status' END,
            now() - make_interval(secs => n)
     FROM generate_series(1, $3::int) AS n`,
    [merchant.id, endpoint, count],
  );
}

describe("who may use the routes", () => {
  test.each([["developer"], ["analyst"], ["support"]] as const)(
    "a %s can neither read nor change endpoints",
    async (role) => {
      const shop = await createShop();
      const user = shop[role];
      const made = (await create(shop.owner)).body.data as EndpointBody;
      const headers = await steppedUp(user);

      const responses = await Promise.all([
        env.app.inject({ method: "GET", url: "/v1/webhook-endpoints", headers }),
        env.app.inject({
          method: "POST",
          url: "/v1/webhook-endpoints",
          headers,
          payload: { url: ADDRESS },
        }),
        env.app.inject({
          method: "PATCH",
          url: `/v1/webhook-endpoints/${made.id}`,
          headers,
          payload: { enabled: false },
        }),
        env.app.inject({
          method: "POST",
          url: `/v1/webhook-endpoints/${made.id}/rotate-secret`,
          headers,
        }),
        env.app.inject({ method: "DELETE", url: `/v1/webhook-endpoints/${made.id}`, headers }),
        env.app.inject({
          method: "GET",
          url: `/v1/webhook-endpoints/${made.id}/deliveries`,
          headers,
        }),
        env.app.inject({ method: "POST", url: `/v1/webhook-endpoints/${made.id}/test`, headers }),
        env.app.inject({
          method: "POST",
          url: "/v1/webhook-deliveries/00000000-0000-4000-8000-000000000000/resend",
          headers,
        }),
      ]);

      expect(responses.map((response) => response.statusCode)).toEqual(Array(8).fill(403));
    },
  );

  test("an admin can, as an owner can", async () => {
    const shop = await createShop();

    expect((await create(shop.admin)).status).toBe(201);
    expect((await list(shop.admin)).status).toBe(200);
  });

  test("nobody without a token gets anything", async () => {
    const response = await env.app.inject({ method: "GET", url: "/v1/webhook-endpoints" });

    expect(response.statusCode).toBe(401);
  });
});

describe("making an endpoint", () => {
  test("shows its secret once, and the secret is the one the worker will sign with", async () => {
    const shop = await createShop();

    const made = await create(shop.owner);
    const listed = await list(shop.owner);

    expect(made.status).toBe(201);
    const endpoint = made.body.data as EndpointBody;
    expect(endpoint).toMatchObject({ url: ADDRESS, enabled: true, secret_version: 1 });
    expect(endpoint.secret).toBe(deriveSigningSecret(WEBHOOK_SIGNING_KEY, endpoint.id, 1));
    expect(listed.data.map((row) => row.id)).toEqual([endpoint.id]);
    expect(listed.text).not.toContain("whsec_");
    expect(Object.keys(listed.data[0] ?? {}).sort()).toEqual(
      ["created_at", "enabled", "id", "secret_version", "url"].sort(),
    );
  });

  test("asks for a recent second factor", async () => {
    const shop = await createShop();

    const without = await create(shop.owner, ADDRESS, await shop.owner.headers());
    const stale = await create(shop.owner, ADDRESS, await steppedUp(shop.owner, 3600));

    expect(without.status).toBe(403);
    expect(without.body.error?.code).toBe("step_up_required");
    expect(stale.body.error?.code).toBe("step_up_required");
    expect((await list(shop.owner)).data).toEqual([]);
  });

  test.each([
    ["an address that is not https", "http://hooks.example.com/in"],
    ["an address of a private network", "https://10.1.2.3/hook"],
    ["the metadata server", "https://169.254.169.254/latest"],
    ["a name that means this network", "https://printer.local/hook"],
    ["an address with a password", "https://user:pass@hooks.example.com/in"],
    ["a port below 1024 other than 443", "https://hooks.example.com:22/in"],
    ["an address that is not an address", "hooks.example.com"],
    ["an address that is too long", `https://hooks.example.com/${"a".repeat(2100)}`],
  ])("refuses %s, and says nothing of the address", async (_label, url) => {
    const shop = await createShop();

    const made = await create(shop.owner, url);

    expect(made.status).toBe(422);
    expect(made.body.error?.code).toBe("invalid_endpoint_url");
    expect(JSON.stringify(made.body)).not.toContain("hooks.example.com");
    expect((await list(shop.owner)).data).toEqual([]);
  });

  test.each([
    ["no body", undefined],
    ["no address", {}],
    ["an unknown field", { url: ADDRESS, enabled: false }],
    ["an address that is not text", { url: 42 }],
  ])("refuses a request with %s", async (_label, payload) => {
    const shop = await createShop();

    const response = await env.app.inject({
      method: "POST",
      url: "/v1/webhook-endpoints",
      headers: await steppedUp(shop.owner),
      ...(payload === undefined ? {} : { payload }),
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("validation_error");
  });

  test("a merchant has five at most, and the sixth is a conflict", async () => {
    const shop = await createShop();
    for (let n = 0; n < 5; n += 1) {
      expect((await create(shop.owner, `https://hooks.example.com/${n}`)).status).toBe(201);
    }

    const sixth = await create(shop.owner, "https://hooks.example.com/6");

    expect(sixth.status).toBe(409);
    expect(sixth.body.error?.code).toBe("endpoint_limit");
    expect((await list(shop.owner)).data).toHaveLength(5);
  });

  test("is audited with the address's host and not its path, which may be a secret", async () => {
    const shop = await createShop();

    const made = (await create(shop.admin)).body.data as EndpointBody;
    const [entry] = await auditOf(shop.merchant, "webhook_endpoint.created");

    expect(entry).toMatchObject({
      actor_user_id: shop.admin.id,
      target: made.id,
      detail: { host: "hooks.example.com" },
    });
    expect(JSON.stringify(entry)).not.toContain("token-in-the-path");
  });

  test("is refused for the demo merchant, which is read-only", async () => {
    const demo = await createShop({ isDemo: true });

    const made = await create(demo.owner);

    expect(made.status).toBe(403);
    expect(made.body.error?.code).toBe("demo_read_only");
  });
});

describe("what a merchant sees", () => {
  test("only its own endpoints, in the order they were made", async () => {
    const shop = await createShop();
    const stranger = await createShop();
    const first = (await create(shop.owner, "https://hooks.example.com/a")).body
      .data as EndpointBody;
    const second = (await create(shop.owner, "https://hooks.example.com/b")).body
      .data as EndpointBody;
    await create(stranger.owner, "https://hooks.example.com/theirs");

    const listed = await list(shop.owner);

    expect(listed.data.map((row) => row.id)).toEqual([first.id, second.id]);
  });

  test("another merchant's endpoint is not found by any route", async () => {
    const shop = await createShop();
    const stranger = await createShop();
    const theirs = (await create(stranger.owner)).body.data as EndpointBody;
    const headers = await steppedUp(shop.owner);

    const responses = await Promise.all([
      env.app.inject({
        method: "PATCH",
        url: `/v1/webhook-endpoints/${theirs.id}`,
        headers,
        payload: { enabled: false },
      }),
      env.app.inject({
        method: "POST",
        url: `/v1/webhook-endpoints/${theirs.id}/rotate-secret`,
        headers,
      }),
      env.app.inject({ method: "DELETE", url: `/v1/webhook-endpoints/${theirs.id}`, headers }),
      env.app.inject({
        method: "GET",
        url: `/v1/webhook-endpoints/${theirs.id}/deliveries`,
        headers,
      }),
      env.app.inject({ method: "POST", url: `/v1/webhook-endpoints/${theirs.id}/test`, headers }),
    ]);

    expect(responses.map((response) => response.statusCode)).toEqual(Array(5).fill(404));
    const still = await list(stranger.owner);
    expect(still.data[0]).toMatchObject({ id: theirs.id, enabled: true, secret_version: 1 });
  });

  test("an id that is not an id is a bad request, not a 500", async () => {
    const shop = await createShop();

    const response = await env.app.inject({
      method: "DELETE",
      url: "/v1/webhook-endpoints/not-an-id",
      headers: await steppedUp(shop.owner),
    });

    expect(response.statusCode).toBe(400);
  });
});

describe("changing an endpoint", () => {
  test("turns it off and on, and changes its address, each time with a second factor", async () => {
    const shop = await createShop();
    const made = (await create(shop.owner)).body.data as EndpointBody;
    const patch = async (payload: unknown, headers?: Record<string, string>) =>
      env.app.inject({
        method: "PATCH",
        url: `/v1/webhook-endpoints/${made.id}`,
        headers: headers ?? (await steppedUp(shop.owner)),
        payload: payload as Record<string, unknown>,
      });

    const off = await patch({ enabled: false });
    const moved = await patch({ url: "https://hooks.example.com/moved/second-secret" });
    const back = await patch({ enabled: true, url: "https://hooks.example.com/final" });
    const unprotected = await patch({ enabled: false }, await shop.owner.headers());

    expect(off.statusCode).toBe(200);
    expect(off.json().data).toMatchObject({ id: made.id, enabled: false, url: ADDRESS });
    expect(moved.json().data.url).toBe("https://hooks.example.com/moved/second-secret");
    expect(back.json().data).toMatchObject({
      enabled: true,
      url: "https://hooks.example.com/final",
      secret_version: 1,
    });
    expect(unprotected.statusCode).toBe(403);
    expect(unprotected.json().error.code).toBe("step_up_required");
    expect(off.body).not.toContain("whsec_");
  });

  test("checks a new address as it checks a first one", async () => {
    const shop = await createShop();
    const made = (await create(shop.owner)).body.data as EndpointBody;

    const response = await env.app.inject({
      method: "PATCH",
      url: `/v1/webhook-endpoints/${made.id}`,
      headers: await steppedUp(shop.owner),
      payload: { url: "https://169.254.169.254/latest" },
    });

    expect(response.statusCode).toBe(422);
    expect((await list(shop.owner)).data[0]?.url).toBe(ADDRESS);
  });

  test.each([
    ["nothing to change", {}],
    ["a field that cannot be changed", { secret_version: 9 }],
    ["an unknown field", { merchant_id: "00000000-0000-4000-8000-000000000000" }],
    ["an enabled that is not a boolean", { enabled: "yes" }],
  ])("refuses %s", async (_label, payload) => {
    const shop = await createShop();
    const made = (await create(shop.owner)).body.data as EndpointBody;

    const response = await env.app.inject({
      method: "PATCH",
      url: `/v1/webhook-endpoints/${made.id}`,
      headers: await steppedUp(shop.owner),
      payload,
    });

    expect(response.statusCode).toBe(400);
  });

  test("is audited with what was changed and the address's host, never its path", async () => {
    const shop = await createShop();
    const made = (await create(shop.owner)).body.data as EndpointBody;

    await env.app.inject({
      method: "PATCH",
      url: `/v1/webhook-endpoints/${made.id}`,
      headers: await steppedUp(shop.owner),
      payload: { url: "https://other.example.com/path-secret-xyz", enabled: false },
    });
    const [entry] = await auditOf(shop.merchant, "webhook_endpoint.updated");

    expect(entry).toMatchObject({
      actor_user_id: shop.owner.id,
      target: made.id,
      detail: { changed: ["enabled", "url"], host: "other.example.com" },
    });
    expect(JSON.stringify(entry)).not.toContain("path-secret-xyz");
  });
});

describe("rotating the secret", () => {
  test("raises the version, shows the new secret once, and every rotation is another", async () => {
    const shop = await createShop();
    const made = (await create(shop.owner)).body.data as EndpointBody;
    const rotate = async () =>
      env.app.inject({
        method: "POST",
        url: `/v1/webhook-endpoints/${made.id}/rotate-secret`,
        headers: await steppedUp(shop.owner),
      });

    const first = await rotate();
    const second = await rotate();

    expect(first.statusCode).toBe(200);
    expect(first.json().data).toMatchObject({ id: made.id, secret_version: 2 });
    expect(first.json().data.secret).toBe(deriveSigningSecret(WEBHOOK_SIGNING_KEY, made.id, 2));
    expect(second.json().data.secret).toBe(deriveSigningSecret(WEBHOOK_SIGNING_KEY, made.id, 3));
    expect(first.json().data.secret).not.toBe(made.secret);
    expect((await list(shop.owner)).data[0]?.secret_version).toBe(3);
    expect((await list(shop.owner)).text).not.toContain("whsec_");
  });

  test("asks for a second factor, and is audited with the version and never the secret", async () => {
    const shop = await createShop();
    const made = (await create(shop.owner)).body.data as EndpointBody;

    const refused = await env.app.inject({
      method: "POST",
      url: `/v1/webhook-endpoints/${made.id}/rotate-secret`,
      headers: await shop.owner.headers(),
    });
    await env.app.inject({
      method: "POST",
      url: `/v1/webhook-endpoints/${made.id}/rotate-secret`,
      headers: await steppedUp(shop.owner),
    });
    const entries = await auditOf(shop.merchant, "webhook_endpoint.secret_rotated");

    expect(refused.statusCode).toBe(403);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ target: made.id, detail: { secret_version: 2 } });
    expect(JSON.stringify(entries)).not.toContain("whsec_");
  });

  test("two rotations at the same moment make two versions, not one", async () => {
    const shop = await createShop();
    const made = (await create(shop.owner)).body.data as EndpointBody;
    const headers = await steppedUp(shop.owner);

    const both = await Promise.all(
      [1, 2].map(() =>
        env.app.inject({
          method: "POST",
          url: `/v1/webhook-endpoints/${made.id}/rotate-secret`,
          headers,
        }),
      ),
    );

    expect(both.map((response) => response.statusCode)).toEqual([200, 200]);
    expect(both.map((response) => response.json().data.secret_version).sort()).toEqual([2, 3]);
  });
});

describe("deleting an endpoint", () => {
  test("removes it and its history, with a second factor, and is audited", async () => {
    const shop = await createShop();
    const made = (await create(shop.owner)).body.data as EndpointBody;
    await addDeliveries(made.id, shop.merchant, 3);
    const refused = await env.app.inject({
      method: "DELETE",
      url: `/v1/webhook-endpoints/${made.id}`,
      headers: await shop.owner.headers(),
    });

    const removed = await env.app.inject({
      method: "DELETE",
      url: `/v1/webhook-endpoints/${made.id}`,
      headers: await steppedUp(shop.owner),
    });
    const again = await env.app.inject({
      method: "DELETE",
      url: `/v1/webhook-endpoints/${made.id}`,
      headers: await steppedUp(shop.owner),
    });

    expect(refused.statusCode).toBe(403);
    expect(removed.statusCode).toBe(204);
    expect(again.statusCode).toBe(404);
    expect((await list(shop.owner)).data).toEqual([]);
    const left = await env.admin.query("SELECT 1 FROM webhook_deliveries WHERE endpoint_id = $1", [
      made.id,
    ]);
    expect(left.rowCount).toBe(0);
    expect(await auditOf(shop.merchant, "webhook_endpoint.deleted")).toHaveLength(1);
  });

  test("a merchant that deleted one can make another", async () => {
    const shop = await createShop();
    const ids: string[] = [];
    for (let n = 0; n < 5; n += 1) {
      ids.push(
        ((await create(shop.owner, `https://hooks.example.com/${n}`)).body.data as EndpointBody).id,
      );
    }
    await env.app.inject({
      method: "DELETE",
      url: `/v1/webhook-endpoints/${ids[0]}`,
      headers: await steppedUp(shop.owner),
    });

    expect((await create(shop.owner, "https://hooks.example.com/new")).status).toBe(201);
  });

  test("while the worker holds a delivery of it, the answer is that it is busy, not a failure", async () => {
    const shop = await createShop();
    const made = (await create(shop.owner)).body.data as EndpointBody;
    await addDeliveries(made.id, shop.merchant, 1);

    await env.admin.query("BEGIN");
    let status: number;
    let code: string | undefined;
    try {
      await env.admin.query("SELECT 1 FROM webhook_deliveries WHERE endpoint_id = $1 FOR UPDATE", [
        made.id,
      ]);
      const response = await env.app.inject({
        method: "DELETE",
        url: `/v1/webhook-endpoints/${made.id}`,
        headers: await steppedUp(shop.owner),
      });
      status = response.statusCode;
      code = response.json().error?.code;
    } finally {
      await env.admin.query("COMMIT");
    }

    expect(status).toBe(503);
    expect(code).toBe("endpoint_busy");
    expect((await list(shop.owner)).data).toHaveLength(1);
  }, 40_000);
});

describe("the history of an endpoint", () => {
  test("is a page at a time, newest first, with the failure word and the status and never the body", async () => {
    const shop = await createShop();
    const made = (await create(shop.owner)).body.data as EndpointBody;
    await addDeliveries(made.id, shop.merchant, 7);
    const get = async (query: string) => {
      const response = await env.app.inject({
        method: "GET",
        url: `/v1/webhook-endpoints/${made.id}/deliveries${query}`,
        headers: await shop.admin.headers(),
      });
      return { status: response.statusCode, body: response.json(), text: response.body };
    };

    const first = await get("?limit=3");
    const second = await get(`?limit=3&cursor=${first.body.next_cursor}`);
    const third = await get(`?limit=3&cursor=${second.body.next_cursor}`);

    expect(first.body.data).toHaveLength(3);
    expect(second.body.data).toHaveLength(3);
    expect(third.body.data).toHaveLength(1);
    expect(third.body.next_cursor).toBeNull();
    const ids = [...first.body.data, ...second.body.data, ...third.body.data].map(
      (row: { id: string }) => row.id,
    );
    expect(new Set(ids).size).toBe(7);
    const times = [...first.body.data, ...second.body.data, ...third.body.data].map(
      (row: { created_at: string }) => row.created_at,
    );
    expect([...times].sort().reverse()).toEqual(times);
    // The newest is the seventh made, an odd one: it failed, with the receiver's status and a word.
    expect(first.body.data[0]).toEqual({
      id: expect.any(String),
      event_type: "payment.paid",
      status: "failed",
      attempts: expect.any(Number),
      last_status: 500,
      last_failure: "http_status",
      next_attempt_at: expect.any(String),
      created_at: expect.any(String),
      delivered_at: null,
      resent_from: null,
    });
    expect(first.text).not.toContain("body-not-for-the-history");
  });

  test.each([
    ["a limit of zero", "?limit=0"],
    ["a limit above the most", "?limit=101"],
    ["a cursor that is not one", "?cursor=nonsense"],
    ["an unknown parameter", "?status=failed"],
  ])("refuses %s", async (_label, query) => {
    const shop = await createShop();
    const made = (await create(shop.owner)).body.data as EndpointBody;

    const response = await env.app.inject({
      method: "GET",
      url: `/v1/webhook-endpoints/${made.id}/deliveries${query}`,
      headers: await shop.owner.headers(),
    });

    expect(response.statusCode).toBe(400);
  });
});

describe("a test send and a resend", () => {
  test("a test send makes a delivery for the worker, and is audited; a hundred waiting is too many", async () => {
    const shop = await createShop();
    const made = (await create(shop.owner)).body.data as EndpointBody;

    const sent = await env.app.inject({
      method: "POST",
      url: `/v1/webhook-endpoints/${made.id}/test`,
      headers: await shop.admin.headers(),
    });
    const id = sent.json().data.delivery_id as string;
    const row = await env.admin.query<{ event_type: string; status: string; endpoint_id: string }>(
      "SELECT event_type, status, endpoint_id FROM webhook_deliveries WHERE id = $1",
      [id],
    );
    await env.admin.query(
      `INSERT INTO webhook_deliveries (merchant_id, endpoint_id, event_type, body, next_attempt_at)
       SELECT $1, $2, 'x', '{}', now() + interval '1 hour' FROM generate_series(1, 100)`,
      [shop.merchant.id, made.id],
    );
    const tooMany = await env.app.inject({
      method: "POST",
      url: `/v1/webhook-endpoints/${made.id}/test`,
      headers: await shop.admin.headers(),
    });

    expect(sent.statusCode).toBe(201);
    expect(row.rows[0]).toEqual({
      event_type: "webhook.test",
      status: "pending",
      endpoint_id: made.id,
    });
    expect(tooMany.statusCode).toBe(409);
    expect(tooMany.json().error.code).toBe("too_many_pending");
    const [entry] = await auditOf(shop.merchant, "webhook_endpoint.tested");
    expect(entry).toMatchObject({ actor_user_id: shop.admin.id, target: made.id });
  });

  test("a resend repeats a delivery under a new id that points at the first, and is audited", async () => {
    const shop = await createShop();
    const made = (await create(shop.owner)).body.data as EndpointBody;
    await addDeliveries(made.id, shop.merchant, 1);
    const original = (
      await env.admin.query<{ id: string }>(
        "SELECT id FROM webhook_deliveries WHERE endpoint_id = $1",
        [made.id],
      )
    ).rows[0]?.id as string;

    const resent = await env.app.inject({
      method: "POST",
      url: `/v1/webhook-deliveries/${original}/resend`,
      headers: await shop.owner.headers(),
    });
    const copy = await env.admin.query<{ resent_from: string; status: string }>(
      "SELECT resent_from, status FROM webhook_deliveries WHERE id = $1",
      [resent.json().data.delivery_id],
    );

    expect(resent.statusCode).toBe(201);
    expect(copy.rows[0]).toEqual({ resent_from: original, status: "pending" });
    const [entry] = await auditOf(shop.merchant, "webhook_delivery.resent");
    expect(entry).toMatchObject({
      actor_user_id: shop.owner.id,
      target: original,
      detail: { endpoint_id: made.id, event_type: "payment.paid" },
    });
  });

  test("neither reaches another merchant's endpoint or delivery", async () => {
    const shop = await createShop();
    const stranger = await createShop();
    const theirs = (await create(stranger.owner)).body.data as EndpointBody;
    await addDeliveries(theirs.id, stranger.merchant, 1);
    const theirDelivery = (
      await env.admin.query<{ id: string }>(
        "SELECT id FROM webhook_deliveries WHERE endpoint_id = $1",
        [theirs.id],
      )
    ).rows[0]?.id as string;

    const test = await env.app.inject({
      method: "POST",
      url: `/v1/webhook-endpoints/${theirs.id}/test`,
      headers: await shop.owner.headers(),
    });
    const resend = await env.app.inject({
      method: "POST",
      url: `/v1/webhook-deliveries/${theirDelivery}/resend`,
      headers: await shop.owner.headers(),
    });

    expect([test.statusCode, resend.statusCode]).toEqual([404, 404]);
  });

  test("the demo merchant sends nothing", async () => {
    const demo = await createShop({ isDemo: true });
    const merchantEndpoint = await env.admin.query<{ id: string }>(
      "INSERT INTO webhook_endpoints (merchant_id, url) VALUES ($1, 'https://hooks.example.com/d') RETURNING id",
      [demo.merchant.id],
    );

    const response = await env.app.inject({
      method: "POST",
      url: `/v1/webhook-endpoints/${merchantEndpoint.rows[0]?.id}/test`,
      headers: await demo.owner.headers(),
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe("demo_read_only");
  });
});

describe("an address that is long only once it is normalised", () => {
  test("is a 422 on create and on change, never a 500", async () => {
    const shop = await createShop();
    const made = (await create(shop.owner)).body.data as EndpointBody;
    const long = `https://hooks.example.com/${"\u00e9".repeat(1000)}`;

    const creating = await create(shop.owner, long);
    const changing = await env.app.inject({
      method: "PATCH",
      url: `/v1/webhook-endpoints/${made.id}`,
      headers: await steppedUp(shop.owner),
      payload: { url: long },
    });

    expect(creating.status).toBe(422);
    expect(creating.body.error?.code).toBe("invalid_endpoint_url");
    expect(changing.statusCode).toBe(422);
  });
});

describe("what the runtime decides about an address on the machine itself", () => {
  const LOOPBACK = ["https://127.0.0.1/hook", "http://localhost:9/hook", "https://localhost/hook"];

  test("on a laptop an address of the machine is accepted, and a private network still is not", async () => {
    const shop = await createShop();

    const loopback = await create(shop.owner, "http://127.0.0.1:9999/hook");
    const privateNetwork = await create(shop.owner, "http://10.0.0.1/hook");

    expect(loopback.status).toBe(201);
    expect(privateNetwork.status).toBe(422);
  });

  test.each(LOOPBACK)("in the cloud %s is refused, on create and on change", async (address) => {
    const cloud = await createEventsEnvironment({ allowInsecureLocalWebhooks: false });
    try {
      const merchant = await cloud.createMerchant();
      const owner = await cloud.createUser();
      await cloud.addMember(merchant, owner, "owner");
      const headers = await owner.headers({
        aal: "aal2",
        totpAt: new Date(Date.now() - 60 * SECOND_MS),
      });
      const made = await cloud.app.inject({
        method: "POST",
        url: "/v1/webhook-endpoints",
        headers,
        payload: { url: "https://hooks.example.com/ok" },
      });

      const creating = await cloud.app.inject({
        method: "POST",
        url: "/v1/webhook-endpoints",
        headers,
        payload: { url: address },
      });
      const changing = await cloud.app.inject({
        method: "PATCH",
        url: `/v1/webhook-endpoints/${made.json().data.id}`,
        headers,
        payload: { url: address },
      });

      expect([creating.statusCode, changing.statusCode]).toEqual([422, 422]);
      expect(creating.json().error.code).toBe("invalid_endpoint_url");
    } finally {
      await cloud.close();
    }
  });
});

describe("every change is refused without a recent factor and for the demo merchant", () => {
  type Call = (id: string, headers: Record<string, string>) => Promise<LightMyRequestResponse>;
  const CHANGES: readonly (readonly [string, Call])[] = [
    [
      "a change of the address",
      (id, headers) =>
        env.app.inject({
          method: "PATCH",
          url: `/v1/webhook-endpoints/${id}`,
          headers,
          payload: { enabled: false },
        }),
    ],
    [
      "a rotation",
      (id, headers) =>
        env.app.inject({
          method: "POST",
          url: `/v1/webhook-endpoints/${id}/rotate-secret`,
          headers,
        }),
    ],
    [
      "a deletion",
      (id, headers) =>
        env.app.inject({ method: "DELETE", url: `/v1/webhook-endpoints/${id}`, headers }),
    ],
  ];

  test.each(CHANGES)("%s with a factor verified an hour ago is refused", async (_label, call) => {
    const shop = await createShop();
    const made = (await create(shop.owner)).body.data as EndpointBody;

    const response = await call(made.id, await steppedUp(shop.owner, 3600));

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe("step_up_required");
    expect((await list(shop.owner)).data).toHaveLength(1);
    expect((await list(shop.owner)).data[0]).toMatchObject({ enabled: true, secret_version: 1 });
  });

  test.each(CHANGES)("%s for the demo merchant is refused", async (_label, call) => {
    const demo = await createShop({ isDemo: true });
    const row = await env.admin.query<{ id: string }>(
      "INSERT INTO webhook_endpoints (merchant_id, url) VALUES ($1, 'https://hooks.example.com/d') RETURNING id",
      [demo.merchant.id],
    );

    const response = await call(row.rows[0]?.id as string, await steppedUp(demo.owner));

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe("demo_read_only");
    expect((await list(demo.owner)).data).toHaveLength(1);
  });

  test("a resend for the demo merchant is refused", async () => {
    const demo = await createShop({ isDemo: true });
    const row = await env.admin.query<{ id: string }>(
      "INSERT INTO webhook_endpoints (merchant_id, url) VALUES ($1, 'https://hooks.example.com/d') RETURNING id",
      [demo.merchant.id],
    );
    const endpoint = row.rows[0]?.id as string;
    await addDeliveries(endpoint, demo.merchant, 1);
    const delivery = (
      await env.admin.query<{ id: string }>(
        "SELECT id FROM webhook_deliveries WHERE endpoint_id = $1",
        [endpoint],
      )
    ).rows[0]?.id as string;

    const response = await env.app.inject({
      method: "POST",
      url: `/v1/webhook-deliveries/${delivery}/resend`,
      headers: await demo.owner.headers(),
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe("demo_read_only");
  });
});
