import { randomUUID } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, test } from "vitest";
import { HttpError } from "../src/shared/errors.ts";
import {
  issueToken,
  TEST_AUDIENCE,
  TEST_ISSUER,
  testVerifier,
  verifierWith,
} from "./helpers/tokens.ts";

async function expectRejected(token: string): Promise<void> {
  const error = await testVerifier(token).catch((caught: unknown) => caught);

  expect(error).toBeInstanceOf(HttpError);
  expect((error as HttpError).statusCode).toBe(401);
  expect((error as HttpError).code).toBe("unauthenticated");
}

describe("token verification", () => {
  test("accepts a valid token and reads the user id and assurance level", async () => {
    const userId = randomUUID();
    const token = await issueToken({ userId, aal: "aal1" });

    const identity = await testVerifier(token);

    expect(identity).toEqual({
      userId,
      assuranceLevel: "aal1",
      secondFactorVerifiedAt: undefined,
      passwordVerifiedAt: expect.any(Date),
      sessionStartedAt: expect.any(Date),
    });
  });

  test("reads when the password was verified from the amr claim", async () => {
    const passwordAt = new Date("2026-11-15T09:30:00Z");
    const token = await issueToken({ passwordAt });

    const identity = await testVerifier(token);

    expect(identity.passwordVerifiedAt).toEqual(passwordAt);
  });

  test("a session that came from a link has no password time", async () => {
    const token = await issueToken({ passwordAt: null });

    const identity = await testVerifier(token);

    expect(identity.passwordVerifiedAt).toBeUndefined();
  });

  test("the password time is the latest of several, not the first", async () => {
    const token = await issueToken({
      claims: {
        amr: [
          { method: "password", timestamp: 1_700_000_000 },
          { method: "password", timestamp: 1_700_000_900 },
        ],
      },
    });

    const identity = await testVerifier(token);

    expect(identity.passwordVerifiedAt).toEqual(new Date(1_700_000_900 * 1000));
  });

  test("reads when the second factor was verified from the amr claim", async () => {
    const totpAt = new Date("2026-11-15T10:00:00Z");
    const token = await issueToken({ aal: "aal2", totpAt });

    const identity = await testVerifier(token);

    expect(identity.assuranceLevel).toBe("aal2");
    expect(identity.secondFactorVerifiedAt).toEqual(totpAt);
  });

  test("rejects an expired token", async () => {
    const token = await issueToken({ expiresAt: new Date(Date.now() - 60_000) });

    await expectRejected(token);
  });

  test("rejects a token from another issuer", async () => {
    const token = await issueToken({ issuer: "https://other-project.supabase.co/auth/v1" });

    await expectRejected(token);
  });

  test("rejects a token for another audience", async () => {
    const token = await issueToken({ audience: "anon" });

    await expectRejected(token);
  });

  test("rejects a token signed with a shared secret instead of the issuer's key", async () => {
    const forged = await new SignJWT({ role: "authenticated", aal: "aal2" })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(randomUUID())
      .setIssuer(TEST_ISSUER)
      .setAudience(TEST_AUDIENCE)
      .setExpirationTime("5m")
      .sign(new TextEncoder().encode("a-secret-the-attacker-chose-themselves"));

    await expectRejected(forged);
  });

  test("rejects a service role token", async () => {
    const token = await issueToken({ claims: { role: "service_role" } });

    await expectRejected(token);
  });

  test("rejects an anonymous session", async () => {
    const token = await issueToken({ claims: { is_anonymous: true } });

    await expectRejected(token);
  });

  test("rejects a token whose subject is not a user id", async () => {
    const token = await issueToken({ userId: "not-a-uuid" });

    await expectRejected(token);
  });

  test("rejects text that is not a token", async () => {
    await expectRejected("not.a.token");
  });
});

describe("when a session began", () => {
  const BEGAN_AT = 1_700_000_000;

  test("is the earliest of every method, not only the password", async () => {
    const token = await issueToken({
      claims: {
        amr: [
          { method: "totp", timestamp: BEGAN_AT + 600 },
          { method: "otp", timestamp: BEGAN_AT },
          { method: "password", timestamp: BEGAN_AT + 300 },
        ],
      },
    });

    const identity = await testVerifier(token);

    expect(identity.sessionStartedAt).toEqual(new Date(BEGAN_AT * 1000));
  });

  test("is the sign-in itself for a session begun by an e-mailed link, which has no password", async () => {
    const token = await issueToken({
      claims: { amr: [{ method: "otp", timestamp: BEGAN_AT }] },
    });

    const identity = await testVerifier(token);

    expect(identity.sessionStartedAt).toEqual(new Date(BEGAN_AT * 1000));
    expect(identity.passwordVerifiedAt).toBeUndefined();
  });

  test("is unknown when the token lists no method at all", async () => {
    const token = await issueToken({ claims: { amr: [] } });

    const identity = await testVerifier(token);

    expect(identity.sessionStartedAt).toBeUndefined();
  });
});

describe("the longest a session may last", () => {
  const LIMIT_SECONDS = 3600;
  const NOW = new Date("2026-12-10T12:00:00Z");
  const verifier = verifierWith({ maxSessionAgeSeconds: LIMIT_SECONDS, now: () => NOW });
  const startedSecondsAgo = (seconds: number) => ({
    claims: {
      amr: [{ method: "password", timestamp: Math.floor(NOW.getTime() / 1000) - seconds }],
    },
    // The token's own expiry is not what is under test.
    expiresAt: new Date(NOW.getTime() + 600_000),
  });

  async function expectExpired(token: string): Promise<void> {
    const error = await verifier(token).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).statusCode).toBe(401);
    expect((error as HttpError).code).toBe("session_expired");
  }

  test("lets a session younger than the limit through", async () => {
    const identity = await verifier(await issueToken(startedSecondsAgo(LIMIT_SECONDS - 1)));

    expect(identity.userId).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("lets a session exactly as old as the limit through", async () => {
    const identity = await verifier(await issueToken(startedSecondsAgo(LIMIT_SECONDS)));

    expect(identity.userId).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("refuses a session one second older than the limit", async () => {
    await expectExpired(await issueToken(startedSecondsAgo(LIMIT_SECONDS + 1)));
  });

  test("a refreshed token keeps the sign-in time of the old one", async () => {
    // A refresh issues a new token with a new `iat`, but the `amr` entry stays the original.
    const token = await issueToken({
      ...startedSecondsAgo(LIMIT_SECONDS + 60),
      claims: {
        amr: [
          { method: "password", timestamp: Math.floor(NOW.getTime() / 1000) - LIMIT_SECONDS - 60 },
        ],
        iat: Math.floor(NOW.getTime() / 1000),
      },
    });

    await expectExpired(token);
  });

  test("counts a session begun by an e-mailed link, which has no password entry", async () => {
    const token = await issueToken({
      claims: {
        amr: [{ method: "otp", timestamp: Math.floor(NOW.getTime() / 1000) - LIMIT_SECONDS - 1 }],
      },
      expiresAt: new Date(NOW.getTime() + 600_000),
    });

    await expectExpired(token);
  });

  test("uses the oldest method, so a late second factor does not make an old session young", async () => {
    const nowSeconds = Math.floor(NOW.getTime() / 1000);
    const token = await issueToken({
      claims: {
        amr: [
          { method: "password", timestamp: nowSeconds - LIMIT_SECONDS - 100 },
          { method: "totp", timestamp: nowSeconds - 10 },
        ],
      },
      aal: "aal2",
      expiresAt: new Date(NOW.getTime() + 600_000),
    });

    await expectExpired(token);
  });

  test("refuses a token that says nothing about when the session began", async () => {
    await expectExpired(
      await issueToken({
        claims: { amr: [] },
        expiresAt: new Date(NOW.getTime() + 600_000),
      }),
    );
  });

  test("a forged token learns nothing: it gets the generic answer, not the session one", async () => {
    const forged = await new SignJWT({
      role: "authenticated",
      aal: "aal1",
      amr: [{ method: "password", timestamp: 1 }],
    })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(randomUUID())
      .setIssuer(TEST_ISSUER)
      .setAudience(TEST_AUDIENCE)
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode("a-secret-that-is-long-enough-0123456789"));

    const error = await verifier(forged).catch((caught: unknown) => caught);

    expect((error as HttpError).code).toBe("unauthenticated");
  });

  test("an expired token is still the generic refusal, whatever the session's age", async () => {
    const token = await issueToken({
      ...startedSecondsAgo(LIMIT_SECONDS + 1),
      expiresAt: new Date(NOW.getTime() - 60_000),
    });

    const error = await verifier(token).catch((caught: unknown) => caught);

    expect((error as HttpError).code).toBe("unauthenticated");
  });

  test.each([
    ["a time too large to be a date", 1e13],
    ["a time in the future", Math.floor(NOW.getTime() / 1000) + 3600],
  ])("refuses a session that began at %s", async (_label, timestamp) => {
    await expectExpired(
      await issueToken({
        claims: { amr: [{ method: "password", timestamp }] },
        expiresAt: new Date(NOW.getTime() + 600_000),
      }),
    );
  });

  test("a start a few seconds ahead of this clock is within the clock's tolerance", async () => {
    const identity = await verifier(
      await issueToken({
        claims: { amr: [{ method: "password", timestamp: Math.floor(NOW.getTime() / 1000) + 3 }] },
        expiresAt: new Date(NOW.getTime() + 600_000),
      }),
    );

    expect(identity.userId).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("with no limit configured, an old session and one with no methods both pass", async () => {
    const old = await issueToken({
      claims: { amr: [{ method: "password", timestamp: 1_000_000_000 }] },
    });
    const none = await issueToken({ claims: { amr: [] } });

    await expect(testVerifier(old)).resolves.toBeDefined();
    await expect(testVerifier(none)).resolves.toBeDefined();
  });
});
