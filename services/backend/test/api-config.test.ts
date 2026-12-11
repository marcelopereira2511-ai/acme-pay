import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { loadApiConfig } from "../src/api/config.ts";
import { tokenVerifierOptionsOf, webhookSettingsOf } from "../src/api/dependencies.ts";
import { LOCAL_WEBHOOK_SIGNING_KEY } from "../src/shared/service-config.ts";

const SECRET = "sb_secret_unit_test_key_0123456789";

const baseEnv = {
  NODE_ENV: "test",
  DATABASE_URL: "postgres://acme_app:pw@localhost:5432/acme_pay",
  REDIS_URL: "redis://localhost:6379",
  AUTH_ISSUER: "https://abc.supabase.co/auth/v1",
  AUTH_JWKS_URL: "https://abc.supabase.co/auth/v1/.well-known/jwks.json",
  STRIPE_SECRET_KEY: "sk_test_abc123",
  PUBLIC_WEB_URL: "http://localhost:3000",
  WEBHOOK_SIGNING_KEY: LOCAL_WEBHOOK_SIGNING_KEY,
};

describe("the API's admin key for the identity provider", () => {
  test("is optional: without it the API runs and erasure is unavailable", () => {
    const config = loadApiConfig(baseEnv);

    expect(config.AUTH_ADMIN_KEY).toBeUndefined();
  });

  test("is read when given", () => {
    const config = loadApiConfig({ ...baseEnv, AUTH_ADMIN_KEY: SECRET });

    expect(config.AUTH_ADMIN_KEY).toBe(SECRET);
  });

  test.each([
    ["too short", "sb_secret_x"],
    ["with a space in it", "sb_secret_ unit test key 0123456789"],
    ["with a line break in it", "sb_secret_unit_test_key\n0123456789"],
  ])("is refused when %s, and the error does not repeat it", (_why, key) => {
    let message = "";
    try {
      loadApiConfig({ ...baseEnv, AUTH_ISSUER: baseEnv.AUTH_ISSUER, AUTH_ADMIN_KEY: key });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain("AUTH_ADMIN_KEY");
    expect(message).not.toContain(key.trim());
  });

  test("is refused when the issuer is not reached over https, since the key goes there", () => {
    expect(() =>
      loadApiConfig({
        ...baseEnv,
        AUTH_ISSUER: "http://abc.supabase.co/auth/v1",
        AUTH_ADMIN_KEY: SECRET,
      }),
    ).toThrow(/AUTH_ADMIN_KEY/);
  });

  test("is allowed to go to a local issuer over plain http, for development", () => {
    const config = loadApiConfig({
      ...baseEnv,
      AUTH_ISSUER: "http://localhost:54321/auth/v1",
      AUTH_ADMIN_KEY: SECRET,
    });

    expect(config.AUTH_ADMIN_KEY).toBe(SECRET);
  });

  // `${AUTH_ADMIN_KEY:-}` in docker-compose.yml and an empty line in .env.example
  // both give an empty string: the standard setup, which must start.
  test("an empty value counts as not set, as Compose and .env.example leave it", () => {
    const config = loadApiConfig({ ...baseEnv, AUTH_ADMIN_KEY: "" });

    expect(config.AUTH_ADMIN_KEY).toBeUndefined();
  });

  test.each([
    ["a trailing slash", "https://abc.supabase.co/auth/v1/"],
    ["the machine itself over IPv6", "http://[::1]:54321/auth/v1"],
  ])("is accepted for an issuer with %s", (_what, issuer) => {
    const config = loadApiConfig({ ...baseEnv, AUTH_ISSUER: issuer, AUTH_ADMIN_KEY: SECRET });

    expect(config.AUTH_ADMIN_KEY).toBe(SECRET);
  });

  test.each([
    ["a query string", "https://abc.supabase.co/auth/v1?x=1"],
    ["a fragment, which would swallow the admin path", "https://abc.supabase.co/auth/v1#frag"],
    ["credentials in it, which fetch refuses", "https://user:pass@abc.supabase.co/auth/v1"],
    ["a user name in it", "https://user@abc.supabase.co/auth/v1"],
    ["a look-alike host over plain http", "http://localhost.evil.example/auth/v1"],
  ])("is refused for an issuer with %s", (_what, issuer) => {
    expect(() =>
      loadApiConfig({ ...baseEnv, AUTH_ISSUER: issuer, AUTH_ADMIN_KEY: SECRET }),
    ).toThrow(/AUTH_ADMIN_KEY/);
  });

  test("names the variables, and does not crash on a raw error, when the issuer is not a URL at all", () => {
    let thrown: unknown;
    try {
      loadApiConfig({ ...baseEnv, AUTH_ISSUER: "not a url", AUTH_ADMIN_KEY: SECRET });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).name).toBe("ConfigError");
    expect((thrown as Error).message).toContain("AUTH_ISSUER");
    expect((thrown as Error).message).not.toContain(SECRET);
  });

  test("is refused when the issuer does not end in /auth/v1, because the admin address is built from it", () => {
    expect(() =>
      loadApiConfig({
        ...baseEnv,
        AUTH_ISSUER: "https://abc.supabase.co/somewhere",
        AUTH_ADMIN_KEY: SECRET,
      }),
    ).toThrow(/AUTH_ADMIN_KEY/);
  });
});

const CLOUD_SIGNING_KEY = Buffer.alloc(32, 9).toString("base64");

describe("the API in the cloud", () => {
  const cloud = {
    ...baseEnv,
    RUNTIME: "cloud",
    REDIS_URL: "rediss://default:pw@redis.example:6380",
    WEBHOOK_SIGNING_KEY: CLOUD_SIGNING_KEY,
    SESSION_MAX_AGE_SECONDS: "43200",
  };

  test("starts with TLS to Redis and the keys over https", () => {
    expect(loadApiConfig(cloud).RUNTIME).toBe("cloud");
  });

  test("refuses plain Redis, which it accepts on the laptop", () => {
    expect(() => loadApiConfig({ ...cloud, REDIS_URL: "redis://redis.example:6379" })).toThrow(
      "REDIS_URL",
    );
    expect(loadApiConfig(baseEnv).REDIS_URL).toBe("redis://localhost:6379");
  });

  test("refuses fetching the signing keys in the clear", () => {
    expect(() =>
      loadApiConfig({ ...cloud, AUTH_JWKS_URL: "http://abc.supabase.co/auth/v1/jwks" }),
    ).toThrow("AUTH_JWKS_URL");
  });
});

describe("the key outbound webhook secrets are derived from, for the API", () => {
  const cloud = {
    ...baseEnv,
    RUNTIME: "cloud",
    REDIS_URL: "rediss://default:pw@redis.example:6380",
    SESSION_MAX_AGE_SECONDS: "43200",
  };

  test("is required", () => {
    const { WEBHOOK_SIGNING_KEY: _unset, ...withoutKey } = baseEnv;

    expect(() => loadApiConfig(withoutKey)).toThrow("WEBHOOK_SIGNING_KEY");
  });

  test.each([
    ["the local key every checkout has", LOCAL_WEBHOOK_SIGNING_KEY],
    ["a key that is not base64 of 32 bytes", "x".repeat(40)],
    ["base64 of fewer than 32 bytes", Buffer.alloc(31, 9).toString("base64").padEnd(44, "A")],
  ])("is refused in the cloud: %s", (_label, key) => {
    expect(() => loadApiConfig({ ...cloud, WEBHOOK_SIGNING_KEY: key })).toThrow(
      "WEBHOOK_SIGNING_KEY",
    );
  });

  test("lets an address on the machine itself only where the runtime is a laptop", () => {
    const local = loadApiConfig(baseEnv);
    const inTheCloud = loadApiConfig({ ...cloud, WEBHOOK_SIGNING_KEY: CLOUD_SIGNING_KEY });

    expect(webhookSettingsOf(local)).toEqual({
      signingKey: LOCAL_WEBHOOK_SIGNING_KEY,
      allowInsecureLocal: true,
    });
    expect(webhookSettingsOf(inTheCloud)).toEqual({
      signingKey: CLOUD_SIGNING_KEY,
      allowInsecureLocal: false,
    });
  });
});

describe("the longest a session may last", () => {
  const cloud = {
    ...baseEnv,
    RUNTIME: "cloud",
    REDIS_URL: "rediss://default:pw@redis.example:6380",
    WEBHOOK_SIGNING_KEY: CLOUD_SIGNING_KEY,
    SESSION_MAX_AGE_SECONDS: "43200",
  };

  test("is optional on the laptop: unset means no limit", () => {
    expect(loadApiConfig(baseEnv).SESSION_MAX_AGE_SECONDS).toBeUndefined();
  });

  test("an empty value counts as unset on the laptop, as Compose may leave it", () => {
    expect(
      loadApiConfig({ ...baseEnv, SESSION_MAX_AGE_SECONDS: "" }).SESSION_MAX_AGE_SECONDS,
    ).toBeUndefined();
  });

  test.each([
    ["15 minutes, the shortest", "900", 900],
    ["30 days, the longest", "2592000", 2_592_000],
    ["half a day", "43200", 43_200],
  ])("accepts %s", (_label, value, expected) => {
    expect(
      loadApiConfig({ ...baseEnv, SESSION_MAX_AGE_SECONDS: value }).SESSION_MAX_AGE_SECONDS,
    ).toBe(expected);
  });

  test.each([
    ["one second under the shortest", "899"],
    ["one second over the longest", "2592001"],
    ["zero", "0"],
    ["negative", "-900"],
    ["a fraction", "900.5"],
    ["not a number", "twelve hours"],
  ])("refuses %s", (_label, value) => {
    expect(() => loadApiConfig({ ...baseEnv, SESSION_MAX_AGE_SECONDS: value })).toThrow(
      "SESSION_MAX_AGE_SECONDS",
    );
  });

  test("is required in the cloud, where a session with no end is not acceptable", () => {
    const { SESSION_MAX_AGE_SECONDS: _unset, ...without } = cloud;

    expect(() => loadApiConfig(without)).toThrow("SESSION_MAX_AGE_SECONDS");
    expect(() => loadApiConfig({ ...cloud, SESSION_MAX_AGE_SECONDS: "" })).toThrow(
      "SESSION_MAX_AGE_SECONDS",
    );
  });

  test("is read in the cloud when given", () => {
    expect(loadApiConfig(cloud).SESSION_MAX_AGE_SECONDS).toBe(43_200);
  });

  test("reaches the token verifier, and with no value it sets no limit", () => {
    const limited = tokenVerifierOptionsOf(loadApiConfig(cloud));
    const unlimited = tokenVerifierOptionsOf(loadApiConfig(baseEnv));

    expect(limited.maxSessionAgeSeconds).toBe(43_200);
    expect(unlimited.maxSessionAgeSeconds).toBeUndefined();
    expect("maxSessionAgeSeconds" in unlimited).toBe(false);
  });
});

describe("the Terraform variable for the longest session", () => {
  test("has the same bounds and default the API enforces", () => {
    const text = readFileSync(
      new URL("../../../infra/terraform/variables.tf", import.meta.url),
      "utf8",
    );
    const block = text.slice(text.indexOf('variable "session_max_age_seconds"'));
    const variable = block.slice(0, block.indexOf('variable "vertex_region"'));

    expect(variable).toContain(">= 900");
    expect(variable).toContain("<= 2592000");
    expect(variable).toContain("default     = 43200");
    expect(() => loadApiConfig({ ...baseEnv, SESSION_MAX_AGE_SECONDS: "899" })).toThrow();
    expect(loadApiConfig({ ...baseEnv, SESSION_MAX_AGE_SECONDS: "900" })).toBeDefined();
    expect(loadApiConfig({ ...baseEnv, SESSION_MAX_AGE_SECONDS: "2592000" })).toBeDefined();
  });
});
