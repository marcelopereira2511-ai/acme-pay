import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { assertRecentSecondFactor } from "../../auth/step-up.ts";
import { checkEndpointUrl, type UrlProblem } from "../../deliveries/endpoint-url.ts";
import { deriveSigningSecret } from "../../deliveries/signing.ts";
import { forbidden, HttpError, notFound } from "../../shared/errors.ts";
import { parseInput } from "../../shared/validation.ts";
import { type MerchantContext, withMerchantContext } from "../context.ts";
import type { ApiDependencies } from "../dependencies.ts";
import { createKeysetCursor } from "../keyset-cursor.ts";

const HTTP_CREATED = 201;
const HTTP_NO_CONTENT = 204;
const HTTP_CONFLICT = 409;
const HTTP_UNPROCESSABLE = 422;
const HTTP_UNAVAILABLE = 503;

// The database's own codes (migration 0018) and Postgres's for a statement that ran out of time.
const FIVE_ENDPOINTS = "WE409";
const NO_SUCH_ENDPOINT = "WE404";
const NO_SUCH_DELIVERY = "WD404";
const TOO_MANY_PENDING = "WD409";
const QUERY_CANCELED = "57014";

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;
const MAX_CURSOR_LENGTH = 255;
// More than `checkEndpointUrl` accepts, so that an address that is too long is told so (422) and
// only something absurd is a malformed request.
const MAX_ADDRESS_INPUT = 10_000;

const idParams = z.strictObject({ id: z.uuid() });

const addressSchema = z.string().min(1).max(MAX_ADDRESS_INPUT);

const createSchema = z.strictObject({ url: addressSchema });

const changeSchema = z
  .strictObject({ url: addressSchema.optional(), enabled: z.boolean().optional() })
  .refine((body) => body.url !== undefined || body.enabled !== undefined, "nothing to change");

const historyQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
  cursor: z.string().min(1).max(MAX_CURSOR_LENGTH).optional(),
});

const cursors = createKeysetCursor(z.uuid());

/** What is said of an address that was refused: a fixed sentence, never the address. */
const PROBLEM_MESSAGE: Readonly<Record<UrlProblem, string>> = {
  not_a_url: "The address is not a valid URL",
  too_long: "The address is too long",
  credentials: "The address must not contain a user name or a password",
  bad_port: "The address uses a port that is not allowed",
  not_https: "The address must start with https://",
  blocked_host: "The address points to a machine or a network that is not on the public internet",
};

interface EndpointRow {
  id: string;
  url: string;
  enabled: boolean;
  secret_version: number;
  created_at: Date;
}

interface DeliveryRow {
  id: string;
  event_type: string;
  status: string;
  attempts: number;
  last_status: number | null;
  last_failure: string | null;
  next_attempt_at: Date;
  created_at: Date;
  delivered_at: Date | null;
  resent_from: string | null;
  cursor_time: string;
}

const ENDPOINT_COLUMNS = "id, url, enabled, secret_version, created_at";

function databaseCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : undefined;
}

function presentEndpoint(row: EndpointRow) {
  return {
    id: row.id,
    url: row.url,
    enabled: row.enabled,
    secret_version: row.secret_version,
    created_at: row.created_at.toISOString(),
  };
}

/** Writes need a merchant that is not the demo, and a second factor verified a moment ago. */
function assertMayChange(context: MerchantContext, deps: ApiDependencies): void {
  if (context.isDemo) {
    throw forbidden("demo_read_only", "The demo merchant is read-only for this action");
  }
  assertRecentSecondFactor(context.identity, deps.now(), deps.stepUpMaxAgeSeconds);
}

function assertNotDemo(context: MerchantContext): void {
  if (context.isDemo) {
    throw forbidden("demo_read_only", "The demo merchant is read-only for this action");
  }
}

/** The address as the sender will read it (normalised), or a 422 that does not repeat it. */
function checkedAddress(input: string, deps: ApiDependencies): URL {
  const checked = checkEndpointUrl(input, {
    allowInsecureLocal: deps.webhooks.allowInsecureLocal,
  });
  if (!checked.ok) {
    throw new HttpError(
      HTTP_UNPROCESSABLE,
      "invalid_endpoint_url",
      PROBLEM_MESSAGE[checked.reason],
    );
  }
  return checked.url;
}

function secretOf(deps: ApiDependencies, row: EndpointRow): string {
  return deriveSigningSecret(deps.webhooks.signingKey, row.id, row.secret_version);
}

async function audit(
  context: MerchantContext,
  action: string,
  target: string,
  detail: Record<string, unknown>,
): Promise<void> {
  // Written in the same transaction: there is no change without its audit record. An address's path
  // and query can be a secret and the log is kept five years: only its host is written.
  await context.client.query(
    `INSERT INTO audit_log (merchant_id, actor_user_id, action, target, detail, trace_id)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      context.merchantId,
      context.identity.userId,
      action,
      target,
      JSON.stringify(detail),
      context.traceId,
    ],
  );
}

async function createEndpoint(context: MerchantContext, address: URL): Promise<EndpointRow> {
  try {
    const result = await context.client.query<EndpointRow>(
      `INSERT INTO webhook_endpoints (merchant_id, url) VALUES ($1, $2) RETURNING ${ENDPOINT_COLUMNS}`,
      [context.merchantId, address.href],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error("the endpoint was not made");
    }
    await audit(context, "webhook_endpoint.created", row.id, { host: address.hostname });
    return row;
  } catch (error) {
    if (databaseCode(error) === FIVE_ENDPOINTS) {
      throw new HttpError(HTTP_CONFLICT, "endpoint_limit", "A merchant has at most five endpoints");
    }
    throw error;
  }
}

async function changeEndpoint(
  context: MerchantContext,
  id: string,
  body: z.infer<typeof changeSchema>,
  address: URL | undefined,
): Promise<EndpointRow> {
  const result = await context.client.query<EndpointRow>(
    `UPDATE webhook_endpoints
     SET url = COALESCE($2, url), enabled = COALESCE($3, enabled)
     WHERE id = $1
     RETURNING ${ENDPOINT_COLUMNS}`,
    [id, address?.href ?? null, body.enabled ?? null],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw notFound();
  }
  await audit(context, "webhook_endpoint.updated", id, {
    changed: [
      ...(body.enabled === undefined ? [] : ["enabled"]),
      ...(address === undefined ? [] : ["url"]),
    ].sort(),
    ...(address === undefined ? {} : { host: address.hostname }),
  });
  return row;
}

async function deleteEndpoint(context: MerchantContext, id: string): Promise<void> {
  let deleted: { rows: { url: string }[] };
  try {
    deleted = await context.client.query<{ url: string }>(
      "DELETE FROM webhook_endpoints WHERE id = $1 RETURNING url",
      [id],
    );
  } catch (error) {
    // The cascade to its deliveries waits for the row the worker holds while it sends: if that
    // outlasts the statement's time, say it is busy and nothing was removed.
    if (databaseCode(error) === QUERY_CANCELED) {
      throw new HttpError(
        HTTP_UNAVAILABLE,
        "endpoint_busy",
        "The endpoint is being used; try again in a moment",
      );
    }
    throw error;
  }
  const row = deleted.rows[0];
  if (row === undefined) {
    throw notFound();
  }
  await audit(context, "webhook_endpoint.deleted", id, {
    host: URL.canParse(row.url) ? new URL(row.url).hostname : null,
  });
}

/**
 * The routes of outbound webhooks (ADR 0041), for the owners and admins of a merchant. The address
 * is checked here as it is registered and again by the sender at every delivery; the secret is
 * derived, not stored, so it is shown when it is made or rotated and never again.
 */
export function registerWebhookEndpointRoutes(app: FastifyInstance, deps: ApiDependencies): void {
  app.get("/webhook-endpoints", async (request) =>
    withMerchantContext(deps.pool, request, "webhook_endpoints:manage", async (context) => {
      const result = await context.client.query<EndpointRow>(
        `SELECT ${ENDPOINT_COLUMNS} FROM webhook_endpoints
         WHERE merchant_id = $1 ORDER BY created_at, id`,
        [context.merchantId],
      );
      return { data: result.rows.map(presentEndpoint) };
    }),
  );

  app.post("/webhook-endpoints", async (request, reply) => {
    const body = parseInput(createSchema, request.body);
    const created = await withMerchantContext(
      deps.pool,
      request,
      "webhook_endpoints:manage",
      async (context) => {
        assertMayChange(context, deps);
        const row = await createEndpoint(context, checkedAddress(body.url, deps));
        return { ...presentEndpoint(row), secret: secretOf(deps, row) };
      },
    );
    return reply.code(HTTP_CREATED).send({ data: created });
  });

  app.patch("/webhook-endpoints/:id", async (request) => {
    const { id } = parseInput(idParams, request.params);
    const body = parseInput(changeSchema, request.body);
    return withMerchantContext(deps.pool, request, "webhook_endpoints:manage", async (context) => {
      assertMayChange(context, deps);
      const address = body.url === undefined ? undefined : checkedAddress(body.url, deps);
      return { data: presentEndpoint(await changeEndpoint(context, id, body, address)) };
    });
  });

  app.post("/webhook-endpoints/:id/rotate-secret", async (request) => {
    const { id } = parseInput(idParams, request.params);
    return withMerchantContext(deps.pool, request, "webhook_endpoints:manage", async (context) => {
      assertMayChange(context, deps);
      // The database raises the version by one and allows nothing else (migration 0018); two at the
      // same moment queue on the row and make two versions.
      const result = await context.client.query<EndpointRow>(
        `UPDATE webhook_endpoints SET secret_version = secret_version + 1
         WHERE id = $1 RETURNING ${ENDPOINT_COLUMNS}`,
        [id],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw notFound();
      }
      // The version, never the secret.
      await audit(context, "webhook_endpoint.secret_rotated", id, {
        secret_version: row.secret_version,
      });
      return { data: { ...presentEndpoint(row), secret: secretOf(deps, row) } };
    });
  });

  app.delete("/webhook-endpoints/:id", async (request, reply) => {
    const { id } = parseInput(idParams, request.params);
    await withMerchantContext(deps.pool, request, "webhook_endpoints:manage", async (context) => {
      assertMayChange(context, deps);
      await deleteEndpoint(context, id);
    });
    return reply.code(HTTP_NO_CONTENT).send();
  });

  app.get("/webhook-endpoints/:id/deliveries", async (request) => {
    const { id } = parseInput(idParams, request.params);
    const query = parseInput(historyQuerySchema, request.query);
    const after = cursors.decode(query.cursor);
    return withMerchantContext(deps.pool, request, "webhook_endpoints:manage", async (context) => {
      const visible = await context.client.query(
        "SELECT 1 FROM webhook_endpoints WHERE id = $1 AND merchant_id = $2",
        [id, context.merchantId],
      );
      if (visible.rowCount !== 1) {
        throw notFound();
      }
      // The body is not read: what was sent is what the merchant's own server received. The index
      // is (endpoint, newest first), and the row-level policy keeps it to this merchant.
      const result = await context.client.query<DeliveryRow>(
        `SELECT id, event_type, status, attempts, last_status, last_failure, next_attempt_at,
                created_at, delivered_at, resent_from,
                to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS cursor_time
         FROM webhook_deliveries
         WHERE endpoint_id = $1
           AND ($2::text IS NULL
                OR (created_at, id) < (($2::text || '+00')::timestamptz, $3::uuid))
         ORDER BY created_at DESC, id DESC
         LIMIT $4`,
        [id, after?.[0] ?? null, after?.[1] ?? null, query.limit + 1],
      );
      const page = result.rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        data: page.map((row) => ({
          id: row.id,
          event_type: row.event_type,
          status: row.status,
          attempts: row.attempts,
          last_status: row.last_status,
          last_failure: row.last_failure,
          next_attempt_at: row.next_attempt_at.toISOString(),
          created_at: row.created_at.toISOString(),
          delivered_at: row.delivered_at?.toISOString() ?? null,
          resent_from: row.resent_from,
        })),
        next_cursor:
          result.rows.length > query.limit && last !== undefined ? cursors.encode(last) : null,
      };
    });
  });

  app.post("/webhook-endpoints/:id/test", async (request, reply) => {
    const { id } = parseInput(idParams, request.params);
    const made = await withMerchantContext(
      deps.pool,
      request,
      "webhook_endpoints:manage",
      async (context) => {
        assertNotDemo(context);
        const deliveryId = await callFunction(context, "send_test_webhook", id, NO_SUCH_ENDPOINT);
        await audit(context, "webhook_endpoint.tested", id, {});
        return deliveryId;
      },
    );
    return reply.code(HTTP_CREATED).send({ data: { delivery_id: made } });
  });

  app.post("/webhook-deliveries/:id/resend", async (request, reply) => {
    const { id } = parseInput(idParams, request.params);
    const made = await withMerchantContext(
      deps.pool,
      request,
      "webhook_endpoints:manage",
      async (context) => {
        assertNotDemo(context);
        const original = await context.client.query<{ endpoint_id: string; event_type: string }>(
          "SELECT endpoint_id, event_type FROM webhook_deliveries WHERE id = $1 AND merchant_id = $2",
          [id, context.merchantId],
        );
        const row = original.rows[0];
        if (row === undefined) {
          throw notFound();
        }
        const deliveryId = await callFunction(
          context,
          "resend_webhook_delivery",
          id,
          NO_SUCH_DELIVERY,
        );
        await audit(context, "webhook_delivery.resent", id, {
          endpoint_id: row.endpoint_id,
          event_type: row.event_type,
        });
        return deliveryId;
      },
    );
    return reply.code(HTTP_CREATED).send({ data: { delivery_id: made } });
  });
}

/** A test send or a resend: a database function that writes the row for the caller. */
async function callFunction(
  context: MerchantContext,
  name: "send_test_webhook" | "resend_webhook_delivery",
  id: string,
  notFoundCode: string,
): Promise<string> {
  try {
    const result = await context.client.query<{ id: string }>(`SELECT ${name}($1) AS id`, [id]);
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error("the delivery was not made");
    }
    return row.id;
  } catch (error) {
    const code = databaseCode(error);
    if (code === notFoundCode) {
      throw notFound();
    }
    if (code === TOO_MANY_PENDING) {
      throw new HttpError(
        HTTP_CONFLICT,
        "too_many_pending",
        "This endpoint already has too many deliveries waiting",
      );
    }
    throw error;
  }
}
