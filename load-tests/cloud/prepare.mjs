// Prepares the cloud load test's files, with no network and no cloud access:
//   - a signing key and the one-key JWKS the temporary issuer serves;
//   - synthetic users with tokens signed for that issuer, as users.json for k6;
//   - the SQL that gives them merchants, memberships, accepted terms and payments.
//
//   LOAD_ISSUER=https://<issuer service address>/auth/v1 node load-tests/cloud/prepare.mjs
//
// Everything lands in load-tests/cloud/.work (git-ignored). The tokens are good for
// four hours and only for the temporary issuer, which is deleted after the run.
// See load-tests/cloud/README.md for the whole run.

import { createPrivateKey } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPeople, newKey, seedSql, usersFile } from "../people.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const WORK = join(HERE, ".work");
const MERCHANTS = Number(process.env.LOAD_MERCHANTS ?? 20);
const USERS_PER_MERCHANT = Number(process.env.LOAD_USERS_PER_MERCHANT ?? 50);
const PAYMENTS_PER_MERCHANT = Number(process.env.LOAD_PAYMENTS_PER_MERCHANT ?? 50);
const TOKEN_HOURS = 4;

const issuer = process.env.LOAD_ISSUER;
if (!issuer?.startsWith("https://") || !issuer.endsWith("/auth/v1")) {
  process.stderr.write("LOAD_ISSUER must be https://<address>/auth/v1\n");
  process.exit(2);
}

rmSync(WORK, { recursive: true, force: true });
const jwksDir = join(WORK, "issuer", "auth", "v1", ".well-known");
mkdirSync(jwksDir, { recursive: true });

const { privatePem, jwks } = newKey();
writeFileSync(join(jwksDir, "jwks.json"), jwks);

const merchants = buildPeople(createPrivateKey(privatePem), {
  issuer,
  merchants: MERCHANTS,
  usersPerMerchant: USERS_PER_MERCHANT,
  tokenHours: TOKEN_HOURS,
});
const users = usersFile(merchants);
mkdirSync(join(WORK, "data"), { recursive: true });
writeFileSync(join(WORK, "data", "users.json"), JSON.stringify(users));
writeFileSync(join(WORK, "data", "seed.sql"), seedSql(merchants, PAYMENTS_PER_MERCHANT));

process.stdout.write(
  `${merchants.length} merchants, ${users.length} users, ` +
    `${merchants.length * PAYMENTS_PER_MERCHANT} payments; tokens valid ${TOKEN_HOURS} hours\n`,
);
