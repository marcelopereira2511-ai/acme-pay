import { describe, expect, test } from "vitest";
import { loadApiConfig } from "../src/api/config.ts";

const SECRET = "sb_secret_unit_test_key_0123456789";

const baseEnv = {
  NODE_ENV: "test",
  DATABASE_URL: "postgres://acme_app:pw@localhost:5432/acme_pay",
  REDIS_URL: "redis://localhost:6379",
  AUTH_ISSUER: "https://abc.supabase.co/auth/v1",
  AUTH_JWKS_URL: "https://abc.supabase.co/auth/v1/.well-known/jwks.json",
  STRIPE_SECRET_KEY: "sk_test_abc123",
  PUBLIC_WEB_URL: "http://localhost:3000",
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

describe("the API in the cloud", () => {
  const cloud = {
    ...baseEnv,
    RUNTIME: "cloud",
    REDIS_URL: "rediss://default:pw@redis.example:6380",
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
