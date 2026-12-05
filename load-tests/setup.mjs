// Prepares a load test against the local stack: a signing key the API trusts
// (served by the `issuer` container), synthetic users with tokens, and the
// merchants, memberships and payments they own in the database.
//
//   node load-tests/setup.mjs keys   # before the stack starts: the issuer serves the key
//   node load-tests/setup.mjs seed   # after it has migrated: 20 merchants x 10 users
//
// See load-tests/README.md for the whole run. Everything it
// writes is under load-tests/.work (git-ignored) or in the local database.
// Nothing here is a real identity: the users exist only as ids in tokens.
// The cloud's counterpart is load-tests/cloud/prepare.mjs; both use people.mjs.

import { execFileSync } from "node:child_process";
import { createPrivateKey } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPeople, newKey, seedSql, usersFile } from "./people.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const WORK = join(HERE, ".work");
const ISSUER = "http://issuer:8099/auth/v1";
const MERCHANTS = Number(process.env.LOAD_MERCHANTS ?? 20);
const USERS_PER_MERCHANT = Number(process.env.LOAD_USERS_PER_MERCHANT ?? 10);
const PAYMENTS_PER_MERCHANT = Number(process.env.LOAD_PAYMENTS_PER_MERCHANT ?? 50);
const TOKEN_HOURS = 4;
const KEY_FILE = join(WORK, "signing-key.pem");
const PSQL_ARGS = ["-v", "ON_ERROR_STOP=1", "-q", "-U", "acme", "-d", "acme_pay"];
// Its own Compose project: its own database, never the development one.
const COMPOSE = [
  "compose",
  "-p",
  "acme-pay-load",
  "-f",
  "docker-compose.yml",
  "-f",
  "load-tests/compose.load.yml",
];

function writeKeys() {
  const { privatePem, jwks } = newKey();
  const dir = join(WORK, "issuer", "auth", "v1", ".well-known");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "jwks.json"), jwks);
  writeFileSync(KEY_FILE, privatePem, { mode: 0o600 });
}

function runSql(sql) {
  execFileSync("docker", [...COMPOSE, "exec", "-T", "postgres", "psql", ...PSQL_ARGS], {
    input: sql,
    stdio: ["pipe", "inherit", "inherit"],
    cwd: join(HERE, ".."),
  });
}

mkdirSync(WORK, { recursive: true });
const step = process.argv[2];
if (step === "keys") {
  writeKeys();
  process.stdout.write("signing key written; start the stack\n");
  process.exit(0);
}
if (step !== "seed") {
  process.stderr.write("usage: node load-tests/setup.mjs keys|seed\n");
  process.exit(2);
}
const privateKey = createPrivateKey(readFileSync(KEY_FILE));
const merchants = buildPeople(privateKey, {
  issuer: ISSUER,
  merchants: MERCHANTS,
  usersPerMerchant: USERS_PER_MERCHANT,
  tokenHours: TOKEN_HOURS,
});
runSql(seedSql(merchants, PAYMENTS_PER_MERCHANT));
const users = usersFile(merchants);
writeFileSync(join(WORK, "users.json"), JSON.stringify(users));
const payments = merchants.length * PAYMENTS_PER_MERCHANT;
process.stdout.write(
  `${merchants.length} merchants, ${users.length} users, ${payments} payments\n`,
);
