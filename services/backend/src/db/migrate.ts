import pg from "pg";
import { z } from "zod";
import { loadEnv } from "../shared/config.ts";
import { runMigrations, seedDemoMerchant, setAppRolePassword } from "./migrations.ts";

const MIN_PASSWORD_LENGTH = 12;

const migrateEnvSchema = z.object({
  /** Connection string of the role that owns the schema. Never the app role. */
  MIGRATION_DATABASE_URL: z.string().min(1),
  /** When set, the app role is allowed to log in with this password. */
  APP_DATABASE_PASSWORD: z.string().min(MIN_PASSWORD_LENGTH).optional(),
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
  if (
    env.APP_DATABASE_PASSWORD !== undefined &&
    isLocalDefault(env.APP_DATABASE_PASSWORD) &&
    env.ALLOW_LOCAL_DEFAULT_PASSWORDS !== "true"
  ) {
    throw new Error("APP_DATABASE_PASSWORD is a local development default; set a real password");
  }
  await runMigrations(env.MIGRATION_DATABASE_URL, log);

  const client = new pg.Client({ connectionString: env.MIGRATION_DATABASE_URL });
  await client.connect();
  try {
    if (env.APP_DATABASE_PASSWORD !== undefined) {
      await setAppRolePassword(client, env.APP_DATABASE_PASSWORD);
      log("app role can log in");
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
