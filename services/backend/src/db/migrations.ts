import { fileURLToPath } from "node:url";
import { runner } from "node-pg-migrate";
import type pg from "pg";

const MIGRATIONS_DIR = fileURLToPath(new URL("../../migrations", import.meta.url));
const MIGRATIONS_TABLE = "schema_migrations";
const APP_ROLE = "acme_app";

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
 * Lets the application role log in. Kept out of the migrations so that no
 * password is ever written to a file under version control.
 */
export async function setAppRolePassword(client: pg.Client, password: string): Promise<void> {
  // ALTER ROLE takes no bind parameters, so the value is quoted by the driver.
  await client.query(`ALTER ROLE ${APP_ROLE} LOGIN PASSWORD ${client.escapeLiteral(password)}`);
}

export async function seedDemoMerchant(client: pg.Client): Promise<void> {
  await client.query(
    `INSERT INTO merchants (id, name, is_demo)
     VALUES ($1, 'Demo Merchant', true)
     ON CONFLICT (id) DO NOTHING`,
    [DEMO_MERCHANT_ID],
  );
}
