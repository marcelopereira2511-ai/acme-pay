import { randomBytes } from "node:crypto";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import pg from "pg";
import type { TestProject } from "vitest/node";
import { runMigrations, setAppRolePassword } from "../../src/db/migrations.ts";

declare module "vitest" {
  export interface ProvidedContext {
    /** Superuser connection string: creates fixtures, bypasses row-level security. */
    adminDatabaseUrl: string;
    /** Connection string of the application role, the one the API uses. */
    appDatabaseUrl: string;
  }
}

/**
 * Starts one Postgres for the whole run, applies the real migrations and lets
 * the application role log in with a password generated for this run.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const container = await new PostgreSqlContainer("postgres:17-alpine").start();
  const adminDatabaseUrl = container.getConnectionUri();

  await runMigrations(adminDatabaseUrl, () => {});

  const appPassword = randomBytes(24).toString("hex");
  const admin = new pg.Client({ connectionString: adminDatabaseUrl });
  await admin.connect();
  try {
    await setAppRolePassword(admin, appPassword);
  } finally {
    await admin.end();
  }

  const appDatabaseUrl = new URL(adminDatabaseUrl);
  appDatabaseUrl.username = "acme_app";
  appDatabaseUrl.password = appPassword;

  project.provide("adminDatabaseUrl", adminDatabaseUrl);
  project.provide("appDatabaseUrl", appDatabaseUrl.toString());

  return async () => {
    await container.stop();
  };
}
