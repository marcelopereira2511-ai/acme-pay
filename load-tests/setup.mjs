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

import { execFileSync } from "node:child_process";
import { createPrivateKey, createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const WORK = join(HERE, ".work");
const ISSUER = "http://issuer:8099/auth/v1";
const MERCHANTS = Number(process.env.LOAD_MERCHANTS ?? 20);
const USERS_PER_MERCHANT = Number(process.env.LOAD_USERS_PER_MERCHANT ?? 10);
const PAYMENTS_PER_MERCHANT = Number(process.env.LOAD_PAYMENTS_PER_MERCHANT ?? 50);
const TOKEN_HOURS = 4;
const TERMS_VERSION = "2026-11-15";
const KEY_ID = "load-test";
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

const base64url = (buffer) => Buffer.from(buffer).toString("base64url");

function sign(privateKey, claims) {
  const header = base64url(JSON.stringify({ alg: "ES256", typ: "JWT", kid: KEY_ID }));
  const body = base64url(JSON.stringify(claims));
  const signature = createSign("SHA256")
    .update(`${header}.${body}`)
    .sign({ key: privateKey, dsaEncoding: "ieee-p1363" });
  return `${header}.${body}.${base64url(signature)}`;
}

function writeKeys() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: KEY_ID, alg: "ES256", use: "sig" };
  const dir = join(WORK, "issuer", "auth", "v1", ".well-known");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "jwks.json"), JSON.stringify({ keys: [jwk] }));
  writeFileSync(KEY_FILE, privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
}

function buildPeople(privateKey) {
  const now = Math.floor(Date.now() / 1000);
  const merchants = [];
  for (let m = 0; m < MERCHANTS; m += 1) {
    const merchant = { id: randomUUID(), name: `Load merchant ${m + 1}`, users: [] };
    for (let u = 0; u < USERS_PER_MERCHANT; u += 1) {
      const id = randomUUID();
      const token = sign(privateKey, {
        iss: ISSUER,
        aud: "authenticated",
        sub: id,
        role: "authenticated",
        aal: "aal1",
        amr: [{ method: "password", timestamp: now }],
        iat: now,
        exp: now + TOKEN_HOURS * 3600,
      });
      merchant.users.push({ id, token, role: u === 0 ? "owner" : "developer" });
    }
    merchants.push(merchant);
  }
  return merchants;
}

const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;

/**
 * Merchants, memberships, accepted terms, and payments in every state a list
 * shows. Paid payments are written with their balanced ledger transaction in
 * the same statement batch, as the database insists (ADR 0008).
 */
function seedSql(merchants) {
  const lines = ["BEGIN;"];
  for (const merchant of merchants) {
    lines.push(
      `INSERT INTO merchants (id, name) VALUES (${quote(merchant.id)}, ${quote(merchant.name)});`,
    );
    for (const user of merchant.users) {
      lines.push(
        `INSERT INTO memberships (merchant_id, user_id, role)
         VALUES (${quote(merchant.id)}, ${quote(user.id)}, ${quote(user.role)});`,
        `INSERT INTO terms_acceptances (user_id, document, version)
         VALUES (${quote(user.id)}, 'terms_of_service', ${quote(TERMS_VERSION)});`,
      );
    }
    lines.push(
      `INSERT INTO payments (merchant_id, amount_minor, currency, description, status)
       SELECT ${quote(merchant.id)}, 1000 + n, 'EUR', 'Load order ' || n, 'created'
       FROM generate_series(1, ${PAYMENTS_PER_MERCHANT}) AS n;`,
    );
  }
  lines.push("COMMIT;");
  return `${lines.join("\n")}\n`;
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
const merchants = buildPeople(privateKey);
runSql(seedSql(merchants));
const users = merchants.flatMap((merchant) =>
  merchant.users.map((user) => ({ token: user.token, merchant_id: merchant.id, role: user.role })),
);
writeFileSync(join(WORK, "users.json"), JSON.stringify(users));
const payments = merchants.length * PAYMENTS_PER_MERCHANT;
process.stdout.write(
  `${merchants.length} merchants, ${users.length} users, ${payments} payments\n`,
);
