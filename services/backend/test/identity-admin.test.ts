import { randomUUID } from "node:crypto";
import { describe, expect, test, vi } from "vitest";
import { createIdentityAdmin, IdentityAdminError } from "../src/auth/identity-admin.ts";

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
