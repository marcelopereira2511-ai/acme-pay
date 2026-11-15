import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import pg from "pg";
import { inject } from "vitest";
import { CURRENT_TERMS_VERSION } from "../../src/api/legal.ts";
import { buildApiServer } from "../../src/api/server.ts";
import type { Role } from "../../src/auth/roles.ts";
import { createPool } from "../../src/db/pool.ts";
import { loadConfig } from "../../src/shared/config.ts";
import { bearer, issueToken, type TokenOptions, testVerifier } from "../helpers/tokens.ts";

export const STEP_UP_MAX_AGE_SECONDS = 300;

export interface TestMerchant {
  id: string;
  name: string;
}

export interface TestUser {
  id: string;
  /** Request headers carrying a valid token for this user. */
  headers: (options?: Omit<TokenOptions, "userId">) => Promise<{ authorization: string }>;
}

export interface TestEnvironment {
  app: FastifyInstance;
  /** The pool the API uses, connected as the application role. */
  appPool: pg.Pool;
  /** Superuser connection for fixtures. Row-level security does not apply to it. */
  admin: pg.Client;
  createMerchant: (options?: { isDemo?: boolean }) => Promise<TestMerchant>;
  createUser: (options?: { acceptedTerms?: boolean }) => Promise<TestUser>;
  addMember: (merchant: TestMerchant, user: TestUser, role: Role) => Promise<void>;
  close: () => Promise<void>;
}

export interface EnvironmentOptions {
  /** Size of the API's pool. One forces every request onto the same connection. */
  poolSize?: number;
  now?: () => Date;
}

/** An API wired to the real database, with fixtures created through a superuser connection. */
export async function createTestEnvironment(
  options: EnvironmentOptions = {},
): Promise<TestEnvironment> {
  const admin = new pg.Client({ connectionString: inject("adminDatabaseUrl") });
  await admin.connect();

  const appPool = createPool({
    databaseUrl: inject("appDatabaseUrl"),
    maxConnections: options.poolSize ?? 5,
    applicationName: "acme-pay-test",
    onIdleError: () => {},
  });

  const app = buildApiServer(loadConfig({ NODE_ENV: "test" }), {
    pool: appPool,
    verifyToken: testVerifier,
    now: options.now ?? (() => new Date()),
    stepUpMaxAgeSeconds: STEP_UP_MAX_AGE_SECONDS,
  });

  return {
    app,
    appPool,
    admin,
    createMerchant: async ({ isDemo = false } = {}) => {
      const merchant = { id: randomUUID(), name: `Merchant ${randomUUID().slice(0, 8)}` };
      await admin.query("INSERT INTO merchants (id, name, is_demo) VALUES ($1, $2, $3)", [
        merchant.id,
        merchant.name,
        isDemo,
      ]);
      return merchant;
    },
    createUser: async ({ acceptedTerms = true } = {}) => {
      const id = randomUUID();
      if (acceptedTerms) {
        await admin.query(
          "INSERT INTO terms_acceptances (user_id, document, version) VALUES ($1, 'terms_of_service', $2)",
          [id, CURRENT_TERMS_VERSION],
        );
      }
      return {
        id,
        headers: async (tokenOptions = {}) =>
          bearer(await issueToken({ ...tokenOptions, userId: id })),
      };
    },
    addMember: async (merchant, user, role) => {
      await admin.query(
        "INSERT INTO memberships (merchant_id, user_id, role) VALUES ($1, $2, $3)",
        [merchant.id, user.id, role],
      );
    },
    close: async () => {
      // Closing the app also ends the API's pool.
      await app.close();
      await admin.end();
    },
  };
}
