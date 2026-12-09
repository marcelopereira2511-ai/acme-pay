import { randomUUID } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, test } from "vitest";
import { HttpError } from "../src/shared/errors.ts";
import { issueToken, TEST_AUDIENCE, TEST_ISSUER, testVerifier } from "./helpers/tokens.ts";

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
