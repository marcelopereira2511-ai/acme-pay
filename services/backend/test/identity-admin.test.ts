import { randomUUID } from "node:crypto";
import { describe, expect, test, vi } from "vitest";
import {
  AlreadyRegisteredError,
  createIdentityAdmin,
  IdentityAdminError,
} from "../src/auth/identity-admin.ts";

const ISSUER = "https://abc.supabase.co/auth/v1";
const SECRET = "sb_secret_unit_test_key_0123456789";
// The shape of a legacy key: a JWT, which the client tells by its "eyJ" start.
// Built in pieces on purpose: a whole JWT written out is what a secret scanner
// looks for, and this one is only the shape.
const LEGACY_KEY = ["eyJ", "legacy", "key"].join(".");

type Respond = (url: string, init: RequestInit) => Response | Promise<Response>;

function adminWith(respond: Respond, options: { timeoutMs?: number; secretKey?: string } = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchStub = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return respond(String(input), init ?? {});
  });
  const admin = createIdentityAdmin({
    issuer: ISSUER,
    secretKey: options.secretKey ?? SECRET,
    timeoutMs: options.timeoutMs ?? 1000,
    fetch: fetchStub as unknown as typeof fetch,
  });
  return { admin, calls };
}

const ok = () => new Response("{}", { status: 200 });
const notFound = (body: string) => () => new Response(body, { status: 404 });

describe("the identity provider's admin client", () => {
  test("deletes the user at the issuer's own admin address", async () => {
    const userId = randomUUID();
    const { admin, calls } = adminWith(ok);

    await admin.deleteUser(userId);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${ISSUER}/admin/users/${userId}`);
    expect(calls[0]?.init.method).toBe("DELETE");
  });

  describe("the key", () => {
    test("a new-style secret key goes in the apikey header alone, since it is not a JWT to check", async () => {
      const { admin, calls } = adminWith(ok);

      await admin.deleteUser(randomUUID());

      const headers = new Headers(calls[0]?.init.headers);
      expect(headers.get("apikey")).toBe(SECRET);
      expect(headers.get("authorization")).toBeNull();
    });

    test("a legacy key, which is a JWT, goes in both", async () => {
      const { admin, calls } = adminWith(ok, { secretKey: LEGACY_KEY });

      await admin.deleteUser(randomUUID());

      const headers = new Headers(calls[0]?.init.headers);
      expect(headers.get("apikey")).toBe(LEGACY_KEY);
      expect(headers.get("authorization")).toBe(`Bearer ${LEGACY_KEY}`);
    });
  });

  test("asks for a real deletion, not a soft one that keeps the e-mail", async () => {
    const { admin, calls } = adminWith(ok);

    await admin.deleteUser(randomUUID());

    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ should_soft_delete: false });
  });

  test("does not follow a redirect, which would carry the key to another host", async () => {
    const { admin, calls } = adminWith(ok);

    await admin.deleteUser(randomUUID());

    expect(calls[0]?.init.redirect).toBe("error");
  });

  describe("the time it is given", () => {
    // Stands for a provider that never answers: it settles only when the request
    // is given up on, and then as fetch does, by rejecting.
    const hangs: Respond = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });

    test("a provider that never answers is given up on after it, and that is a failure", async () => {
      const { admin } = adminWith(hangs, { timeoutMs: 20 });

      const started = Date.now();
      const error = await admin.deleteUser(randomUUID()).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(IdentityAdminError);
      expect(Date.now() - started).toBeLessThan(900);
    });

    test("a provider that answers in time is not cut short", async () => {
      const slowButFine: Respond = () =>
        new Promise((resolve) => setTimeout(() => resolve(ok()), 40));
      const { admin } = adminWith(slowButFine, { timeoutMs: 1000 });

      await expect(admin.deleteUser(randomUUID())).resolves.toBeUndefined();
    });
  });

  describe("a 404", () => {
    test.each([
      [
        "Supabase's own answer",
        '{"code":404,"error_code":"user_not_found","msg":"User not found"}',
      ],
      ["an answer that only says the message", '{"msg":"User not found"}'],
    ])("is a user that is already gone, and so a success, when it is %s", async (_what, body) => {
      const { admin } = adminWith(notFound(body));

      await expect(admin.deleteUser(randomUUID())).resolves.toBeUndefined();
    });

    test.each([
      ["a page of HTML from something in front", "<html>Not Found</html>"],
      ["no body", ""],
      ["an empty object", "{}"],
      ["another kind of missing", '{"error_code":"route_not_found","msg":"No such path"}'],
      ["a literal null", "null"],
    ])("is a failure when it is %s, because the address may be wrong", async (_what, body) => {
      const { admin } = adminWith(notFound(body));

      await expect(admin.deleteUser(randomUUID())).rejects.toBeInstanceOf(IdentityAdminError);
    });
  });

  test.each([401, 403, 429, 500, 503])("a %i is a failure", async (status) => {
    const { admin } = adminWith(() => new Response("{}", { status }));

    await expect(admin.deleteUser(randomUUID())).rejects.toBeInstanceOf(IdentityAdminError);
  });

  test("a network failure is a failure", async () => {
    const { admin } = adminWith(() => {
      throw new TypeError("fetch failed");
    });

    await expect(admin.deleteUser(randomUUID())).rejects.toBeInstanceOf(IdentityAdminError);
  });

  test("an error carries the status and nothing the provider said, and never the key", async () => {
    const { admin } = adminWith(
      () => new Response(`bad key ${SECRET} for person@example.com`, { status: 401 }),
    );

    const error = await admin.deleteUser(randomUUID()).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(IdentityAdminError);
    const text = JSON.stringify({
      message: (error as Error).message,
      status: (error as IdentityAdminError).status,
      stack: (error as Error).stack,
    });
    expect(text).toContain("401");
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("person@example.com");
  });

  test("a 404 whose body holds the key does not carry it into the error either", async () => {
    const { admin } = adminWith(notFound(`<html>${SECRET}</html>`));

    const error = await admin.deleteUser(randomUUID()).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(IdentityAdminError);
    expect(`${(error as Error).message}${(error as Error).stack}`).not.toContain(SECRET);
  });

  test.each(["not-a-uuid", "../../auth/v1/admin/users", `${randomUUID()}/../x`, ""])(
    "refuses an id that is not a uuid, %j, without calling out",
    async (userId) => {
      const { admin, calls } = adminWith(ok);

      await expect(admin.deleteUser(userId)).rejects.toBeInstanceOf(IdentityAdminError);
      expect(calls).toHaveLength(0);
    },
  );
});

describe("inviting a person through the identity provider", () => {
  const REDIRECT = "https://dashboard.example.com/auth/callback";
  const invited = (id: string) => () => new Response(JSON.stringify({ id }), { status: 200 });

  test("asks the issuer's invite address, with the address in the body and where to land in the query", async () => {
    const userId = randomUUID();
    const { admin, calls } = adminWith(invited(userId));

    const result = await admin.inviteUser("someone@example.test", REDIRECT);

    expect(result).toEqual({ userId });
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]?.url ?? "");
    expect(`${url.origin}${url.pathname}`).toBe(`${ISSUER}/invite`);
    expect(url.searchParams.get("redirect_to")).toBe(REDIRECT);
    expect(calls[0]?.init.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ email: "someone@example.test" });
  });

  test("sends the key as the other admin calls do, and refuses a redirect so it cannot be sent on", async () => {
    const { admin, calls } = adminWith(invited(randomUUID()));

    await admin.inviteUser("someone@example.test", REDIRECT);

    const headers = new Headers(calls[0]?.init.headers);
    expect(headers.get("apikey")).toBe(SECRET);
    expect(headers.get("authorization")).toBeNull();
    expect(calls[0]?.init.redirect).toBe("error");
  });

  test("an address that already has an account is its own error", async () => {
    const { admin } = adminWith(
      () => new Response(JSON.stringify({ error_code: "email_exists", msg: "x" }), { status: 422 }),
    );

    await expect(admin.inviteUser("someone@example.test", REDIRECT)).rejects.toBeInstanceOf(
      AlreadyRegisteredError,
    );
  });

  test("so is one the provider words as already registered, with no code", async () => {
    const { admin } = adminWith(
      () =>
        new Response(
          JSON.stringify({ msg: "A user with this email address has already been registered" }),
          {
            status: 422,
          },
        ),
    );

    await expect(admin.inviteUser("someone@example.test", REDIRECT)).rejects.toBeInstanceOf(
      AlreadyRegisteredError,
    );
  });

  test.each([
    ["a server error", () => new Response("{}", { status: 500 })],
    ["a rate limit", () => new Response("{}", { status: 429 })],
    ["an answer that is not JSON", () => new Response("<html>", { status: 200 })],
    [
      "an answer with no user id",
      () => new Response(JSON.stringify({ id: "nope" }), { status: 200 }),
    ],
  ])("%s is a failure that names neither the key nor the address", async (_label, respond) => {
    const { admin } = adminWith(respond);

    const error = await admin.inviteUser("someone@example.test", REDIRECT).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(IdentityAdminError);
    expect(error).not.toBeInstanceOf(AlreadyRegisteredError);
    expect(String((error as Error).message)).not.toContain(SECRET);
    expect(String((error as Error).message)).not.toContain("someone@example.test");
  });

  test("a 422 for another reason is not taken for an address that has an account", async () => {
    const { admin } = adminWith(
      () =>
        new Response(JSON.stringify({ error_code: "email_address_invalid", msg: "bad" }), {
          status: 422,
        }),
    );

    const error = await admin.inviteUser("someone@example.test", REDIRECT).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(IdentityAdminError);
    expect(error).not.toBeInstanceOf(AlreadyRegisteredError);
  });

  test("an answer far longer than a user is refused", async () => {
    const { admin } = adminWith(
      () =>
        new Response(JSON.stringify({ id: randomUUID(), pad: "x".repeat(70_000) }), {
          status: 200,
        }),
    );

    await expect(admin.inviteUser("someone@example.test", REDIRECT)).rejects.toBeInstanceOf(
      IdentityAdminError,
    );
  });

  test("an unreachable provider is a failure too", async () => {
    const { admin } = adminWith(() => {
      throw new TypeError("fetch failed");
    });

    await expect(admin.inviteUser("someone@example.test", REDIRECT)).rejects.toBeInstanceOf(
      IdentityAdminError,
    );
  });
});

describe("removing a person's authenticators through the identity provider", () => {
  const factor = (id: string, type = "totp", status = "verified") => ({
    id,
    factor_type: type,
    status,
  });

  const FACTOR_MISSING = JSON.stringify({ error_code: "mfa_factor_not_found", msg: "gone" });

  /**
   * Lists the given factors until a deletion has been asked for, and then lists none (what the
   * provider would do), unless `keep` says it keeps them whatever is asked. Every deletion is
   * answered with the given status and body.
   */
  function provider(
    factors: unknown,
    deleteStatus = 200,
    options: { keep?: boolean; deleteBody?: string } = {},
  ): Respond {
    let deleted = false;
    return (_url, init) => {
      if (init.method === "DELETE") {
        deleted = true;
        return new Response(options.deleteBody ?? "{}", { status: deleteStatus });
      }
      const shown = deleted && options.keep !== true ? [] : factors;
      return new Response(JSON.stringify(shown), { status: 200 });
    };
  }

  test("lists the user's factors and deletes each at the issuer's own admin address", async () => {
    const userId = randomUUID();
    const [first, second] = [randomUUID(), randomUUID()];
    const { admin, calls } = adminWith(
      provider([factor(first), factor(second, "totp", "unverified")]),
    );

    const removed = await admin.removeAuthenticators(userId);

    expect(removed).toBe(2);
    expect(calls.map((call) => [call.init.method ?? "GET", call.url])).toEqual([
      ["GET", `${ISSUER}/admin/users/${userId}/factors`],
      ["DELETE", `${ISSUER}/admin/users/${userId}/factors/${first}`],
      ["DELETE", `${ISSUER}/admin/users/${userId}/factors/${second}`],
      // Read back: success is a list with nothing in it.
      ["GET", `${ISSUER}/admin/users/${userId}/factors`],
    ]);
  });

  test("removes every kind of factor, so the person can start again from nothing", async () => {
    const { admin, calls } = adminWith(
      provider([factor(randomUUID(), "phone"), factor(randomUUID(), "webauthn")]),
    );

    expect(await admin.removeAuthenticators(randomUUID())).toBe(2);
    expect(calls.filter((call) => call.init.method === "DELETE")).toHaveLength(2);
  });

  test("a user with no factors costs one call and removes none", async () => {
    const { admin, calls } = adminWith(provider([]));

    expect(await admin.removeAuthenticators(randomUUID())).toBe(0);
    expect(calls).toHaveLength(1);
  });

  test("a factor that the provider says is already gone counts as removed", async () => {
    const { admin } = adminWith(
      provider([factor(randomUUID())], 404, { deleteBody: FACTOR_MISSING }),
    );

    expect(await admin.removeAuthenticators(randomUUID())).toBe(1);
  });

  test.each([
    ["no body", ""],
    ["a page of HTML, as a proxy in front would answer", "<html>not found</html>"],
    ["another error code", JSON.stringify({ error_code: "user_not_found" })],
  ])("a 404 with %s is not taken for a factor already gone", async (_label, body) => {
    const { admin } = adminWith(provider([factor(randomUUID())], 404, { deleteBody: body }));

    const error = await admin.removeAuthenticators(randomUUID()).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(IdentityAdminError);
    expect((error as IdentityAdminError).status).toBe(404);
  });

  test("answers that look like success are not success while a factor is still listed", async () => {
    const { admin } = adminWith(provider([factor(randomUUID())], 200, { keep: true }));

    const error = await admin.removeAuthenticators(randomUUID()).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(IdentityAdminError);
    expect(String((error as Error).message)).toMatch(/still there/);
  });

  test("sends the key as the other admin calls do and refuses a redirect", async () => {
    const { admin, calls } = adminWith(provider([factor(randomUUID())]));

    await admin.removeAuthenticators(randomUUID());

    for (const call of calls) {
      const headers = new Headers(call.init.headers);
      expect(headers.get("apikey")).toBe(SECRET);
      expect(headers.get("authorization")).toBeNull();
      expect(call.init.redirect).toBe("error");
    }
  });

  test.each(["not-a-uuid", "../../auth/v1/admin/users", ""])(
    "refuses a user id that is not a uuid, %j, without calling out",
    async (userId) => {
      const { admin, calls } = adminWith(provider([]));

      await expect(admin.removeAuthenticators(userId)).rejects.toBeInstanceOf(IdentityAdminError);
      expect(calls).toHaveLength(0);
    },
  );

  test("never puts a factor id that is not a uuid into a path", async () => {
    const { admin, calls } = adminWith(provider([factor("../../users")]));

    await expect(admin.removeAuthenticators(randomUUID())).rejects.toBeInstanceOf(
      IdentityAdminError,
    );
    expect(calls.filter((call) => call.init.method === "DELETE")).toHaveLength(0);
  });

  test.each([
    ["a list that is an error", () => new Response("{}", { status: 500 })],
    ["a list that is not JSON", () => new Response("<html>", { status: 200 })],
    ["a list that is not a list", () => new Response('{"factors":1}', { status: 200 })],
  ])("%s is a failure that does not name the key", async (_label, respond) => {
    const { admin } = adminWith(respond);

    const error = await admin.removeAuthenticators(randomUUID()).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(IdentityAdminError);
    expect(String((error as Error).message)).not.toContain(SECRET);
  });

  test("a refused deletion is a failure, and the ones after it are not tried", async () => {
    const { admin, calls } = adminWith(provider([factor(randomUUID()), factor(randomUUID())], 500));

    const error = await admin.removeAuthenticators(randomUUID()).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(IdentityAdminError);
    expect((error as IdentityAdminError).status).toBe(500);
    expect(calls.filter((call) => call.init.method === "DELETE")).toHaveLength(1);
  });

  test("a list far longer than a person's factors is refused", async () => {
    const { admin } = adminWith(
      () => new Response(JSON.stringify([{ pad: "x".repeat(70_000) }]), { status: 200 }),
    );

    await expect(admin.removeAuthenticators(randomUUID())).rejects.toBeInstanceOf(
      IdentityAdminError,
    );
  });

  test("an unreachable provider is a failure too", async () => {
    const { admin } = adminWith(() => {
      throw new TypeError("fetch failed");
    });

    await expect(admin.removeAuthenticators(randomUUID())).rejects.toBeInstanceOf(
      IdentityAdminError,
    );
  });
});
