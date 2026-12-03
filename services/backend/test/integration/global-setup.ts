import { randomBytes } from "node:crypto";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import pg from "pg";
import type { TestProject } from "vitest/node";
import { runMigrations, type ServiceRole, setRolePassword } from "../../src/db/migrations.ts";

const TEMPLATE_DATABASE = "acme_template";

declare module "vitest" {
  export interface ProvidedContext {
    /** Superuser connection string: creates fixtures, bypasses row-level security. */
    adminDatabaseUrl: string;
    /** Connection string of the application role, the one the API uses. */
    appDatabaseUrl: string;
    /** Connection string of the webhook role, the one the receiver uses. */
    webhookDatabaseUrl: string;
    /** Connection string of the system role, the one the worker uses. */
    systemDatabaseUrl: string;
    /** Connection string of the evals role, which may only add an evaluation run. */
    evalsDatabaseUrl: string;
    /**
     * Name of a migrated database nobody connects to. A test file that needs
     * the whole database to itself copies it (see fixtures.ts).
     */
    templateDatabase: string;
  }
}

/**
 * Starts one Postgres for the whole run, applies the real migrations and lets
 * the three service roles log in with passwords generated for this run.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const container = await new PostgreSqlContainer("postgres:17-alpine").start();
  const adminDatabaseUrl = container.getConnectionUri();

  await runMigrations(adminDatabaseUrl, () => {});

  const passwords: Record<ServiceRole, string> = {
    acme_app: randomBytes(24).toString("hex"),
    acme_webhook: randomBytes(24).toString("hex"),
    acme_system: randomBytes(24).toString("hex"),
    acme_evals: randomBytes(24).toString("hex"),
  };
  const admin = new pg.Client({ connectionString: adminDatabaseUrl });
  await admin.connect();
  try {
    for (const role of Object.keys(passwords) as ServiceRole[]) {
      await setRolePassword(admin, role, passwords[role]);
    }
    await admin.query(`CREATE DATABASE ${TEMPLATE_DATABASE}`);
  } finally {
    await admin.end();
  }

  const templateUrl = new URL(adminDatabaseUrl);
  templateUrl.pathname = `/${TEMPLATE_DATABASE}`;
  await runMigrations(templateUrl.toString(), () => {});

  const urlFor = (role: ServiceRole): string => {
    const url = new URL(adminDatabaseUrl);
    url.username = role;
    url.password = passwords[role];
    return url.toString();
  };

  project.provide("adminDatabaseUrl", adminDatabaseUrl);
  project.provide("appDatabaseUrl", urlFor("acme_app"));
  project.provide("webhookDatabaseUrl", urlFor("acme_webhook"));
  project.provide("systemDatabaseUrl", urlFor("acme_system"));
  project.provide("evalsDatabaseUrl", urlFor("acme_evals"));
  project.provide("templateDatabase", TEMPLATE_DATABASE);

  return async () => {
    await container.stop();
  };
}
