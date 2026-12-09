import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, test, vi } from "vitest";
import { buildApiServer } from "../src/api/server.ts";
import type { IdentityAdmin } from "../src/auth/identity-admin.ts";
import { testApiDeps, testConfig } from "./helpers/deps.ts";
import { bearer, issueToken } from "./helpers/tokens.ts";

// What the two routes decide before they touch the database: who may call them
// and whether they can do their job at all. The pool in these tests has nothing
// behind it, so any query would fail the test.

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

const freshSecondFactor = { aal: "aal2" as const, totpAt: new Date() };

function build(identityAdmin?: IdentityAdmin): FastifyInstance {
  app = buildApiServer(testConfig(), testApiDeps(identityAdmin ? { identityAdmin } : {}));
  return app;
}

const neverCalled: IdentityAdmin = {
  deleteUser: vi.fn(async () => {
    throw new Error("the identity provider must not be called");
  }),
  inviteUser: vi.fn(async () => {
    throw new Error("the identity provider must not be called");
  }),
  removeAuthenticators: vi.fn(async () => {
    throw new Error("the identity provider must not be called");
  }),
};

describe("POST /v1/me/erasure, before the database", () => {
  test("needs a token", async () => {
    const response = await build(neverCalled).inject({ method: "POST", url: "/v1/me/erasure" });

    expect(response.statusCode).toBe(401);
  });

  test("needs a second factor verified recently, and says so", async () => {
    const token = await issueToken({ userId: randomUUID() });

    const response = await build(neverCalled).inject({
      method: "POST",
      url: "/v1/me/erasure",
      headers: bearer(token),
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe("step_up_required");
    expect(neverCalled.deleteUser).not.toHaveBeenCalled();
  });

  test("says it is unavailable, and touches nothing, when no admin key is configured", async () => {
    const token = await issueToken({ userId: randomUUID(), ...freshSecondFactor });

    const response = await build().inject({
      method: "POST",
      url: "/v1/me/erasure",
      headers: bearer(token),
    });

    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe("erasure_unavailable");
  });

  test("refuses a body that names anyone: the person erased is the token's, never another", async () => {
    const token = await issueToken({ userId: randomUUID(), ...freshSecondFactor });

    const response = await build(neverCalled).inject({
      method: "POST",
      url: "/v1/me/erasure",
      headers: bearer(token),
      payload: { user_id: randomUUID() },
    });

    expect(response.statusCode).toBe(400);
    expect(neverCalled.deleteUser).not.toHaveBeenCalled();
  });
});

describe("GET /v1/me/export, before the database", () => {
  test("needs a token", async () => {
    const response = await build().inject({ method: "GET", url: "/v1/me/export" });

    expect(response.statusCode).toBe(401);
  });

  test("needs a second factor verified recently, and says so", async () => {
    const token = await issueToken({ userId: randomUUID() });

    const response = await build().inject({
      method: "GET",
      url: "/v1/me/export",
      headers: bearer(token),
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe("step_up_required");
  });

  test("refuses a second factor that is too old", async () => {
    const token = await issueToken({
      userId: randomUUID(),
      aal: "aal2",
      totpAt: new Date(Date.now() - 10 * 60 * 1000),
    });

    const response = await build().inject({
      method: "GET",
      url: "/v1/me/export",
      headers: bearer(token),
    });

    expect(response.statusCode).toBe(403);
  });
});
