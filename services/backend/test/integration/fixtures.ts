import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import pg from "pg";
import { inject } from "vitest";
import { CURRENT_TERMS_VERSION } from "../../src/api/legal.ts";
import { buildApiServer } from "../../src/api/server.ts";
import type { Role } from "../../src/auth/roles.ts";
import { createPool } from "../../src/db/pool.ts";
import type { ProviderStatus } from "../../src/payments/state.ts";
import { createStripeProvider } from "../../src/payments/stripe.ts";
import { loadConfig } from "../../src/shared/config.ts";
import { buildSimulatorServer } from "../../src/simulator/server.ts";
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

/** Drives the provider simulator the way a customer or an outage would. */
export interface TestSimulator {
  /** What the customer did on the checkout page. */
  setStatus: (providerPaymentId: string, status: ProviderStatus) => Promise<void>;
  /** Makes the next N calls to the provider API answer 503. */
  failNextRequests: (count: number) => Promise<void>;
  /** How many payments the provider holds. */
  paymentCount: () => Promise<number>;
}

export interface TestEnvironment {
  app: FastifyInstance;
  simulator: TestSimulator;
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

  // The real Stripe client, built on Stripe's SDK, talking over HTTP to the
  // simulator on a free port.
  const simulatorApp = buildSimulatorServer(loadConfig({ NODE_ENV: "test" }));
  const simulatorUrl = await simulatorApp.listen({ host: "127.0.0.1", port: 0 });
  const simulate = async (path: string, body?: unknown): Promise<Response> =>
    fetch(`${simulatorUrl}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", authorization: "Bearer sk_test_ci" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const simulator: TestSimulator = {
    setStatus: async (providerPaymentId, status) => {
      const response = await simulate(`/simulate/payments/${providerPaymentId}/status`, { status });
      if (!response.ok) {
        throw new Error(`simulator refused the status change: ${response.status}`);
      }
    },
    failNextRequests: async (count) => {
      await simulate("/simulate/faults", { fail_next_requests: count });
    },
    paymentCount: async () => {
      const response = await simulate("/simulate/payments");
      return ((await response.json()) as { count: number }).count;
    },
  };

  const app = buildApiServer(loadConfig({ NODE_ENV: "test" }), {
    provider: createStripeProvider({
      secretKey: "sk_test_ci",
      baseUrl: simulatorUrl,
      timeoutMs: 5000,
      // No retries inside the SDK: the tests decide exactly how many calls fail.
      maxRetries: 0,
    }),
    publicWebUrl: "https://dashboard.example.com",
    pool: appPool,
    verifyToken: testVerifier,
    now: options.now ?? (() => new Date()),
    stepUpMaxAgeSeconds: STEP_UP_MAX_AGE_SECONDS,
  });

  return {
    app,
    simulator,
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
      await simulatorApp.close();
      await admin.end();
    },
  };
}
