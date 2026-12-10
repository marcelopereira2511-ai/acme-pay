import { randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import pg from "pg";
import { inject } from "vitest";
import type { SupportAgent } from "../../src/api/agents-client.ts";
import { type AiBudget, memoryAiBudget } from "../../src/api/ai-budget.ts";
import { CURRENT_TERMS_VERSION } from "../../src/api/legal.ts";
import { buildApiServer } from "../../src/api/server.ts";
import {
  AlreadyRegisteredError,
  type IdentityAdmin,
  IdentityAdminError,
} from "../../src/auth/identity-admin.ts";
import type { Role } from "../../src/auth/roles.ts";
import { createPool } from "../../src/db/pool.ts";
import type {
  PaymentProvider,
  ProviderDisputeStatus,
  ProviderRefundStatus,
} from "../../src/payments/provider.ts";
import type { ProviderStatus } from "../../src/payments/state.ts";
import { createStripeProvider } from "../../src/payments/stripe.ts";
import { loadConfig } from "../../src/shared/config.ts";
import { buildSimulatorServer } from "../../src/simulator/server.ts";
import type { Delivery } from "../../src/simulator/webhooks.ts";
import { buildWebhooksServer } from "../../src/webhooks/server.ts";
import type { DeliverySummary } from "../../src/worker/deliveries.ts";
import { createLogSender, type EmailSender, type EmailSummary } from "../../src/worker/emails.ts";
import type { InboxSummary } from "../../src/worker/inbox.ts";
import type { OutboxEvent, OutboxSummary } from "../../src/worker/outbox.ts";
import type { ReconcileSummary } from "../../src/worker/reconcile.ts";
import type { RetentionSummary } from "../../src/worker/retention.ts";
import { buildWorkerServer } from "../../src/worker/server.ts";
import { sharedTokenAuth } from "../../src/worker/task-auth.ts";
import { GENEROUS_AI_LIMITS } from "../helpers/deps.ts";
import { bearer, issueToken, type TokenOptions, testVerifier } from "../helpers/tokens.ts";

export const STEP_UP_MAX_AGE_SECONDS = 300;

/**
 * Budget for the servers built here. These tests exercise payments, refunds and
 * webhooks with one user and one address making dozens of requests, which the
 * real limits would refuse. The limits have their own tests (rate-limit*.test.ts).
 */
const UNLIMITED = 1_000_000;
export const WEBHOOK_SECRET = "whsec_integration_test_secret";
/** Rows the worker built here deletes from a table in one batch. */
export const RETENTION_TEST_LIMIT = 100;
export const TASK_TOKEN = "integration-test-task-token-0123456789";
export const WEBHOOK_SIGNING_KEY = "integration-test-webhook-signing-key-0123456789";
/** After this many failed attempts a webhook delivery is set aside. */
export const DELIVERY_MAX_ATTEMPTS = 3;
/** After this many failed attempts the inbox sets an event aside. */
export const INBOX_MAX_ATTEMPTS = 3;
/** Ages the worker is built with. Tests age rows past them instead of waiting. */
export const ORPHAN_AFTER_SECONDS = 2400;
export const REFUND_AFTER_SECONDS = 300;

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
  /** How many refunds the provider holds. */
  refundCount: () => Promise<number>;
  /** A payment that was waiting for its money will not get it. */
  failAsyncPayment: (providerPaymentId: string) => Promise<void>;
  /** The status refunds are created with from now on. */
  setNextRefundStatus: (status: ProviderRefundStatus) => Promise<void>;
  /** What later became of a refund. */
  setRefundStatus: (providerRefundId: string, status: ProviderRefundStatus) => Promise<void>;
  /** The customer's bank disputes a paid payment; answers with the provider's dispute id. */
  openDispute: (
    providerPaymentId: string,
    options?: { amount?: number; status?: ProviderDisputeStatus },
  ) => Promise<string>;
  /** What later became of a dispute. */
  setDisputeStatus: (providerDisputeId: string, status: ProviderDisputeStatus) => Promise<void>;
  /** Holds notifications back, or sends each more than once. */
  setDelivery: (delivery: {
    mode: "immediate" | "held" | "dropped";
    duplicates?: number;
  }) => Promise<void>;
  /** Sends the notifications held back, in order or backwards. */
  flush: (order?: "sent" | "reversed") => Promise<Delivery[]>;
}

/** Stands in for the identity provider's admin API, which is not reachable from tests. */
export interface FakeIdentityAdmin extends IdentityAdmin {
  /** The user ids it was asked to delete and did, in order. */
  readonly deleted: string[];
  /** Makes the next N deletions fail, as if the identity provider were down. */
  failNext: (count: number) => void;
  /** The invitations it sent, in order. */
  readonly invited: {
    readonly email: string;
    readonly redirectTo: string;
    readonly userId: string;
  }[];
  /** Makes the next N invitations fail, as if the identity provider were down. */
  failNextInvite: (count: number) => void;
  /** Says which user id an address has, as the provider would after it made the account. */
  assignUser: (email: string, userId: string) => void;
  /** Says an address already has an account, so inviting it is refused. */
  markRegistered: (email: string) => void;
  /** The user ids whose authenticators it was asked to remove and did, in order. */
  readonly authenticatorsRemoved: string[];
  /** Makes the next N removals fail, as if the identity provider were down. */
  failNextRemoval: (count: number) => void;
}

function createFakeIdentityAdmin(): FakeIdentityAdmin {
  const deleted: string[] = [];
  const invited: { email: string; redirectTo: string; userId: string }[] = [];
  const userIds = new Map<string, string>();
  const registered = new Set<string>();
  const authenticatorsRemoved: string[] = [];
  let failuresLeft = 0;
  let inviteFailuresLeft = 0;
  let removalFailuresLeft = 0;
  return {
    deleted,
    invited,
    authenticatorsRemoved,
    failNextRemoval: (count) => {
      removalFailuresLeft = count;
    },
    removeAuthenticators: async (userId) => {
      if (removalFailuresLeft > 0) {
        removalFailuresLeft -= 1;
        throw new IdentityAdminError("identity provider unavailable");
      }
      authenticatorsRemoved.push(userId);
      return 1;
    },
    failNext: (count) => {
      failuresLeft = count;
    },
    failNextInvite: (count) => {
      inviteFailuresLeft = count;
    },
    assignUser: (email, userId) => {
      userIds.set(email, userId);
    },
    markRegistered: (email) => {
      registered.add(email);
    },
    inviteUser: async (email, redirectTo) => {
      if (inviteFailuresLeft > 0) {
        inviteFailuresLeft -= 1;
        throw new IdentityAdminError("identity provider unavailable");
      }
      if (registered.has(email)) {
        throw new AlreadyRegisteredError();
      }
      const userId = userIds.get(email) ?? randomUUID();
      invited.push({ email, redirectTo, userId });
      return { userId };
    },
    deleteUser: async (userId) => {
      if (failuresLeft > 0) {
        failuresLeft -= 1;
        throw new Error("identity provider unavailable");
      }
      deleted.push(userId);
    },
  };
}

export interface TestEnvironment {
  app: FastifyInstance;
  simulator: TestSimulator;
  identityAdmin: FakeIdentityAdmin;
  /** The pool the API uses, connected as the application role. */
  appPool: pg.Pool;
  /** Superuser connection for fixtures. Row-level security does not apply to it. */
  admin: pg.Client;
  createMerchant: (options?: { isDemo?: boolean }) => Promise<TestMerchant>;
  createUser: (options?: { acceptedTerms?: boolean }) => Promise<TestUser>;
  addMember: (merchant: TestMerchant, user: TestUser, role: Role) => Promise<void>;
  close: () => Promise<void>;
}

/** The parts that only exist once webhooks and the worker are running. */
export interface EventsEnvironment extends TestEnvironment {
  /** The webhook receiver, listening on a real port; the simulator posts to it. */
  webhooks: FastifyInstance;
  webhooksUrl: string;
  worker: FastifyInstance;
  /** A pool connected as the webhook role, as the receiver is. */
  webhookPool: pg.Pool;
  /** A pool connected as the system role, as the worker is. */
  systemPool: pg.Pool;
  /** The same Stripe client the API and the worker use. */
  provider: PaymentProvider;
  /** Everything the worker published, in order. */
  published: OutboxEvent[];
  /** Makes the next N publishes fail, as if the message bus were down. */
  failNextPublishes: (count: number) => void;
  runInbox: () => Promise<InboxSummary>;
  runOutbox: () => Promise<OutboxSummary>;
  runReconcile: () => Promise<ReconcileSummary>;
  runRetention: () => Promise<RetentionSummary>;
  runDeliveries: () => Promise<DeliverySummary>;
  runEmails: () => Promise<EmailSummary>;
  /** What the e-mail sender is asked to send. Tests replace it to make it fail or to read what it was given. */
  setEmailSender: (sender: EmailSender) => void;
}

export interface EnvironmentOptions {
  /** Builds the API as if no identity provider key were set, so what needs one is off. */
  withoutIdentityAdmin?: boolean;
  /** Size of the API's pool. One forces every request onto the same connection. */
  poolSize?: number;
  now?: () => Date;
  /** The most rows a CSV export holds. Unset: the default. */
  exportMaxRows?: number;
  /** The support assistant the API talks to. Unset: none is configured. */
  supportAgent?: SupportAgent;
  /** What a question to a model may cost. Unset: an allowance no test reaches by accident. */
  aiBudget?: AiBudget;
  /** Whether an address of the machine itself may be a webhook address, as on a laptop. Default: yes. */
  allowInsecureLocalWebhooks?: boolean;
}

interface Databases {
  readonly admin: string;
  readonly app: string;
  readonly webhook: string;
  readonly system: string;
}

function inDatabase(connectionString: string, database: string): string {
  const url = new URL(connectionString);
  url.pathname = `/${database}`;
  return url.toString();
}

/**
 * A database of its own, copied from the migrated template. The worker acts
 * on every merchant's rows, so a test of it cannot share a database with the
 * other test files, which run at the same time.
 */
async function createIsolatedDatabases(): Promise<Databases> {
  const name = `test_${randomBytes(8).toString("hex")}`;
  const admin = new pg.Client({ connectionString: inject("adminDatabaseUrl") });
  await admin.connect();
  try {
    // Identifiers cannot be bind parameters; both names are generated here.
    await admin.query(`CREATE DATABASE ${name} TEMPLATE ${inject("templateDatabase")}`);
  } finally {
    await admin.end();
  }
  return {
    admin: inDatabase(inject("adminDatabaseUrl"), name),
    app: inDatabase(inject("appDatabaseUrl"), name),
    webhook: inDatabase(inject("webhookDatabaseUrl"), name),
    system: inDatabase(inject("systemDatabaseUrl"), name),
  };
}

function sharedDatabases(): Databases {
  return {
    admin: inject("adminDatabaseUrl"),
    app: inject("appDatabaseUrl"),
    webhook: inject("webhookDatabaseUrl"),
    system: inject("systemDatabaseUrl"),
  };
}

function simulatorClient(simulatorUrl: string): TestSimulator {
  const call = async (path: string, body?: unknown): Promise<unknown> => {
    const response = await fetch(`${simulatorUrl}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", authorization: "Bearer sk_test_ci" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      throw new Error(`simulator answered ${response.status} to ${path}`);
    }
    return response.json();
  };
  return {
    setStatus: async (id, status) => {
      await call(`/simulate/payments/${id}/status`, { status });
    },
    failNextRequests: async (count) => {
      await call("/simulate/faults", { fail_next_requests: count });
    },
    paymentCount: async () => ((await call("/simulate/payments")) as { count: number }).count,
    refundCount: async () => ((await call("/simulate/refunds")) as { count: number }).count,
    failAsyncPayment: async (id) => {
      await call(`/simulate/payments/${id}/async-failure`, {});
    },
    setNextRefundStatus: async (status) => {
      await call("/simulate/refunds/next", { status });
    },
    setRefundStatus: async (id, status) => {
      await call(`/simulate/refunds/${id}/status`, { status });
    },
    openDispute: async (id, options = {}) =>
      ((await call(`/simulate/payments/${id}/dispute`, options)) as { id: string }).id,
    setDisputeStatus: async (id, status) => {
      await call(`/simulate/disputes/${id}/status`, { status });
    },
    setDelivery: async ({ mode, duplicates = 0 }) => {
      await call("/simulate/webhooks/delivery", { mode, duplicates });
    },
    flush: async (order = "sent") =>
      ((await call("/simulate/webhooks/flush", { order })) as { deliveries: Delivery[] })
        .deliveries,
  };
}

async function build(
  options: EnvironmentOptions,
  withEvents: boolean,
): Promise<EventsEnvironment | TestEnvironment> {
  const databases = withEvents ? await createIsolatedDatabases() : sharedDatabases();
  const testConfig = loadConfig({ NODE_ENV: "test" });
  const now = options.now ?? (() => new Date());

  const admin = new pg.Client({ connectionString: databases.admin });
  await admin.connect();

  const appPool = createPool({
    databaseUrl: databases.app,
    maxConnections: options.poolSize ?? 5,
    applicationName: "acme-pay-test",
    onIdleError: () => {},
  });

  // The worker runs as the system role; the receiver as the narrower webhook
  // role. Separate pools so a test can prove what each role can and cannot do.
  const systemPool = withEvents
    ? createPool({
        databaseUrl: databases.system,
        maxConnections: 5,
        applicationName: "acme-pay-test-system",
        onIdleError: () => {},
      })
    : undefined;
  const webhookPool = withEvents
    ? createPool({
        databaseUrl: databases.webhook,
        maxConnections: 5,
        applicationName: "acme-pay-test-webhook",
        onIdleError: () => {},
      })
    : undefined;
  // The webhook receiver listens on a real port, so the simulator delivers
  // to it over HTTP exactly as the provider would.
  const webhooks =
    webhookPool === undefined
      ? undefined
      : buildWebhooksServer(testConfig, {
          pool: webhookPool,
          webhookSecret: WEBHOOK_SECRET,
          toleranceSeconds: 300,
          now,
          rateLimits: { ipPerMinute: UNLIMITED },
        });
  const webhooksUrl =
    webhooks === undefined ? undefined : await webhooks.listen({ host: "127.0.0.1", port: 0 });

  // The real Stripe client, built on Stripe's SDK, talking over HTTP to the
  // simulator on a free port.
  const simulatorApp = buildSimulatorServer(testConfig, {
    webhook:
      webhooksUrl === undefined
        ? undefined
        : { url: `${webhooksUrl}/webhooks/stripe`, secret: WEBHOOK_SECRET },
  });
  const simulatorUrl = await simulatorApp.listen({ host: "127.0.0.1", port: 0 });
  const provider = createStripeProvider({
    secretKey: "sk_test_ci",
    baseUrl: simulatorUrl,
    timeoutMs: 5000,
    // No retries inside the SDK: the tests decide exactly how many calls fail.
    maxRetries: 0,
  });

  const identityAdmin = createFakeIdentityAdmin();
  const app = buildApiServer(testConfig, {
    provider,
    ...(options.withoutIdentityAdmin === true ? {} : { identityAdmin }),
    publicWebUrl: "https://dashboard.example.com",
    // The receivers of these tests are on the machine itself, over plain http.
    webhooks: {
      signingKey: WEBHOOK_SIGNING_KEY,
      allowInsecureLocal: options.allowInsecureLocalWebhooks ?? true,
    },
    pool: appPool,
    verifyToken: testVerifier,
    now,
    stepUpMaxAgeSeconds: STEP_UP_MAX_AGE_SECONDS,
    rateLimits: { userPerMinute: UNLIMITED, sensitive: {} },
    aiBudget: options.aiBudget ?? memoryAiBudget(GENEROUS_AI_LIMITS),
    ...(options.supportAgent === undefined ? {} : { supportAgent: options.supportAgent }),
    ...(options.exportMaxRows === undefined ? {} : { exportMaxRows: options.exportMaxRows }),
  });

  const base: TestEnvironment = {
    app,
    simulator: simulatorClient(simulatorUrl),
    identityAdmin,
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
  if (
    systemPool === undefined ||
    webhookPool === undefined ||
    webhooks === undefined ||
    webhooksUrl === undefined
  ) {
    return base;
  }

  const published: OutboxEvent[] = [];
  let publishFailuresLeft = 0;
  let emailSender: EmailSender = createLogSender();
  const worker = buildWorkerServer(testConfig, {
    // A pool of its own, as the worker is its own process.
    pool: createPool({
      databaseUrl: databases.system,
      maxConnections: 5,
      applicationName: "acme-pay-test-worker",
      onIdleError: () => {},
    }),
    provider,
    publisher: {
      publish: async (event) => {
        if (publishFailuresLeft > 0) {
          publishFailuresLeft -= 1;
          throw new Error("message bus unavailable");
        }
        published.push(event);
      },
    },
    authenticateTask: sharedTokenAuth(TASK_TOKEN),
    // No waiting between attempts: a failed event is due again at once.
    inbox: { limit: 100, maxAttempts: INBOX_MAX_ATTEMPTS, retryBaseSeconds: 0 },
    outbox: { limit: 100, retryBaseSeconds: 0 },
    // The receivers of these tests are on the machine itself, over plain http.
    deliveries: {
      limit: 100,
      maxAttempts: DELIVERY_MAX_ATTEMPTS,
      retryBaseSeconds: 0,
      runBudgetMs: 60_000,
      concurrency: 1,
      signingKey: WEBHOOK_SIGNING_KEY,
      sender: { timeoutMs: 2000, allowInsecureLocal: true },
    },
    emails: {
      limit: 100,
      maxAttempts: DELIVERY_MAX_ATTEMPTS,
      retryBaseSeconds: 0,
      runBudgetMs: 60_000,
      sendTimeoutMs: 2000,
      sender: {
        send: (message, log) => emailSender.send(message, log),
      },
    },
    retention: { limit: RETENTION_TEST_LIMIT },
    reconcile: {
      limit: 100,
      // Zero: anything unfinished is asked about on every run.
      paymentStaleSeconds: 0,
      orphanAfterSeconds: ORPHAN_AFTER_SECONDS,
      refundAfterSeconds: REFUND_AFTER_SECONDS,
    },
  });
  const runTask = async <Summary>(task: string): Promise<Summary> => {
    const response = await worker.inject({
      method: "POST",
      url: `/tasks/${task}`,
      headers: bearer(TASK_TOKEN),
    });
    if (response.statusCode !== 200) {
      throw new Error(`worker answered ${response.statusCode} to ${task}: ${response.body}`);
    }
    return response.json().data as Summary;
  };

  return {
    ...base,
    webhooks,
    webhooksUrl,
    worker,
    webhookPool,
    systemPool,
    provider,
    published,
    failNextPublishes: (count) => {
      publishFailuresLeft = count;
    },
    runInbox: () => runTask<InboxSummary>("inbox"),
    runOutbox: () => runTask<OutboxSummary>("outbox"),
    runReconcile: () => runTask<ReconcileSummary>("reconcile"),
    runRetention: () => runTask<RetentionSummary>("retention"),
    runDeliveries: () => runTask<DeliverySummary>("deliveries"),
    runEmails: () => runTask<EmailSummary>("emails"),
    setEmailSender: (sender) => {
      emailSender = sender;
    },
    close: async () => {
      await worker.close();
      // Closing the receiver also ends the webhook pool.
      await webhooks.close();
      await base.close();
    },
  };
}

/** An API wired to the real database, with fixtures created through a superuser connection. */
export async function createTestEnvironment(
  options: EnvironmentOptions = {},
): Promise<TestEnvironment> {
  return build(options, false);
}

/**
 * The whole payment path in a database of its own: API, webhook receiver and
 * worker, with the simulator sending signed notifications to the receiver.
 */
export async function createEventsEnvironment(
  options: EnvironmentOptions = {},
): Promise<EventsEnvironment> {
  return (await build(options, true)) as EventsEnvironment;
}
