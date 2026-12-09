import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, test, vi } from "vitest";
import { buildApiServer } from "../src/api/server.ts";
import type { IdentityAdmin } from "../src/auth/identity-admin.ts";
import { testApiDeps, testConfig } from "./helpers/deps.ts";
import { bearer, issueToken } from "./helpers/tokens.ts";

// The checks of the recovery routes that come before the database (ADR 0036): who is asking, what
// they have shown, and whether the deployment can do it at all. The pool here is never used, so a
// request that gets past one of these would fail loudly instead of reaching a row.

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

const CODE = "ABCD-EFGH-JKLM-NPQR";
const MINUTE_MS = 60_000;

function adminStub(): IdentityAdmin {
  const refuse = () => vi.fn(async () => Promise.reject(new Error("must not be called")));
  return { deleteUser: refuse(), inviteUser: refuse(), removeAuthenticators: refuse() };
}

function build(identityAdmin?: IdentityAdmin): FastifyInstance {
  app = buildApiServer(testConfig(), testApiDeps(identityAdmin ? { identityAdmin } : {}));
  return app;
}

async function recover(
  server: FastifyInstance,
  options: { passwordAt?: Date | null; payload?: unknown; token?: boolean } = {},
) {
  const headers =
    options.token === false
      ? undefined
      : bearer(
          await issueToken({
            userId: randomUUID(),
            ...(options.passwordAt === undefined ? {} : { passwordAt: options.passwordAt }),
          }),
        );
  return server.inject({
    method: "POST",
    url: "/v1/me/authenticator-recovery",
    ...(headers === undefined ? {} : { headers }),
    payload: (options.payload ?? { code: CODE }) as Record<string, unknown>,
  });
}

describe("POST /v1/me/authenticator-recovery, before the database", () => {
  test("needs a token", async () => {
    const response = await recover(build(adminStub()), { token: false });

    expect(response.statusCode).toBe(401);
  });

  test("needs a password verified in the last few minutes, and says so", async () => {
    const admin = adminStub();

    const response = await recover(build(admin), {
      passwordAt: new Date(Date.now() - 10 * MINUTE_MS),
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe("password_required");
    expect(admin.removeAuthenticators).not.toHaveBeenCalled();
  });

  test("a session that began with a link, with no password in it, is refused the same way", async () => {
    const response = await recover(build(adminStub()), { passwordAt: null });

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe("password_required");
  });

  test("says it is unavailable when no admin key is configured, before it looks at the code", async () => {
    // A code that could never be one: were the code read first, this would be a 403.
    const response = await recover(build(), { payload: { code: "not a code" } });

    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe("recovery_unavailable");
  });

  test.each([
    ["a body with no code", {}],
    ["a code that is not text", { code: 1234 }],
    ["a body that names a person", { code: CODE, user_id: randomUUID() }],
    ["a code of absurd length", { code: "A".repeat(10_000) }],
  ])("refuses %s as a bad request", async (_label, payload) => {
    const response = await recover(build(adminStub()), { payload });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("validation_error");
  });
});

describe("POST /v1/me/recovery-codes, before the database", () => {
  test("needs a recent second factor, not only a recent password", async () => {
    const response = await build(adminStub()).inject({
      method: "POST",
      url: "/v1/me/recovery-codes",
      headers: bearer(await issueToken({ userId: randomUUID() })),
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe("step_up_required");
  });

  test("a body that names a person is a bad request", async () => {
    const response = await build(adminStub()).inject({
      method: "POST",
      url: "/v1/me/recovery-codes",
      headers: bearer(await issueToken({ userId: randomUUID(), aal: "aal2", totpAt: new Date() })),
      payload: { user_id: randomUUID() },
    });

    expect(response.statusCode).toBe(400);
  });
});
