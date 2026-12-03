import pg from "pg";
import { z } from "zod";
import { loadEnv } from "../shared/config.ts";
import {
  runMigrations,
  type ServiceRole,
  seedDemoMerchant,
  setRolePassword,
} from "./migrations.ts";

const MIN_PASSWORD_LENGTH = 12;

const migrateEnvSchema = z.object({
  /** Connection string of the role that owns the schema. Never the app role. */
  MIGRATION_DATABASE_URL: z.string().min(1),
  /** When set, the app role is allowed to log in with this password. */
  APP_DATABASE_PASSWORD: z.string().min(MIN_PASSWORD_LENGTH).optional(),
  /** The same, for the role the webhook receiver connects as. */
  WEBHOOK_DATABASE_PASSWORD: z.string().min(MIN_PASSWORD_LENGTH).optional(),
  /** The same, for the role the worker connects as. */
  SYSTEM_DATABASE_PASSWORD: z.string().min(MIN_PASSWORD_LENGTH).optional(),
  /** The same, for the role the evals job adds its runs as. */
  EVALS_DATABASE_PASSWORD: z.string().min(MIN_PASSWORD_LENGTH).optional(),
  SEED_DEMO_MERCHANT: z.enum(["true", "false"]).default("false"),
  /** Only docker-compose.yml sets this. Anywhere else, a local default password is refused. */
  ALLOW_LOCAL_DEFAULT_PASSWORDS: z.enum(["true", "false"]).default("false"),
});

// The defaults in docker-compose.yml end with this marker, so that they can
// never be used to open the application role outside a laptop by accident.
const LOCAL_DEFAULT_MARKER = "_local_only";

function isLocalDefault(password: string): boolean {
  return password.endsWith(LOCAL_DEFAULT_MARKER);
}

function log(message: string): void {
  process.stdout.write(`${message}\n`);
}

async function main(): Promise<void> {
  const env = loadEnv(migrateEnvSchema);
  const rolePasswords: ReadonlyArray<readonly [ServiceRole, string, string | undefined]> = [
    ["acme_app", "APP_DATABASE_PASSWORD", env.APP_DATABASE_PASSWORD],
    ["acme_webhook", "WEBHOOK_DATABASE_PASSWORD", env.WEBHOOK_DATABASE_PASSWORD],
    ["acme_system", "SYSTEM_DATABASE_PASSWORD", env.SYSTEM_DATABASE_PASSWORD],
    ["acme_evals", "EVALS_DATABASE_PASSWORD", env.EVALS_DATABASE_PASSWORD],
  ];
  const set = rolePasswords.filter(([, , password]) => password !== undefined);
  for (const [, name, password] of set) {
    if (
      password !== undefined &&
      isLocalDefault(password) &&
      env.ALLOW_LOCAL_DEFAULT_PASSWORDS !== "true"
    ) {
      throw new Error(`${name} is a local development default; set a real password`);
    }
  }
  // Two roles with one password are one role in practice.
  const values = set.map(([, , password]) => password);
  if (new Set(values).size !== values.length) {
    throw new Error("each of the database role passwords must differ");
  }
  await runMigrations(env.MIGRATION_DATABASE_URL, log);

  const client = new pg.Client({ connectionString: env.MIGRATION_DATABASE_URL });
  await client.connect();
  try {
    for (const [role, , password] of set) {
      if (password !== undefined) {
        await setRolePassword(client, role, password);
        log(`${role} can log in`);
      }
    }
    if (env.SEED_DEMO_MERCHANT === "true") {
      await seedDemoMerchant(client);
      log("demo merchant present");
    }
  } finally {
    await client.end();
  }
}

try {
  await main();
} catch (error) {
  process.stderr.write(`migration failed: ${error instanceof Error ? error.message : "unknown"}\n`);
  process.exit(1);
}
