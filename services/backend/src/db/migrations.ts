import { fileURLToPath } from "node:url";
import { runner } from "node-pg-migrate";
import type pg from "pg";

const MIGRATIONS_DIR = fileURLToPath(new URL("../../migrations", import.meta.url));
const MIGRATIONS_TABLE = "schema_migrations";

/**
 * The roles services connect as. None owns anything or can bypass row-level
 * security. `acme_app` is the API; `acme_webhook` is the webhook receiver
 * (inbox only); `acme_system` is the worker (ADR 0010); `acme_evals` only adds an
 * evaluation run (ADR 0024).
 */
export type ServiceRole = "acme_app" | "acme_webhook" | "acme_system" | "acme_evals";

/** Fixed id so the demo merchant is the same on every machine and after every reset. */
export const DEMO_MERCHANT_ID = "00000000-0000-4000-8000-000000000001";

export type Log = (message: string) => void;

/** Applies every pending migration. Must run as a role that owns the schema, never as the app role. */
export async function runMigrations(databaseUrl: string, log: Log): Promise<void> {
  await runner({
    databaseUrl,
    dir: MIGRATIONS_DIR,
    migrationsTable: MIGRATIONS_TABLE,
    direction: "up",
    checkOrder: true,
    log,
  });
}

/**
 * Lets a service role log in. Kept out of the migrations so that no password
 * is ever written to a file under version control.
 */
export async function setRolePassword(
  client: pg.Client,
  role: ServiceRole,
  password: string,
): Promise<void> {
  // ALTER ROLE takes no bind parameters, so the value is quoted by the driver.
  // The role name is one of two literals, never input.
  await client.query(`ALTER ROLE ${role} LOGIN PASSWORD ${client.escapeLiteral(password)}`);
}

export async function seedDemoMerchant(client: pg.Client): Promise<void> {
  await client.query(
    `INSERT INTO merchants (id, name, is_demo)
     VALUES ($1, 'Demo Merchant', true)
     ON CONFLICT (id) DO NOTHING`,
    [DEMO_MERCHANT_ID],
  );
}
