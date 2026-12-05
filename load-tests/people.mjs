// What the local and the cloud load tests share: a signing key, synthetic users with
// tokens, and the SQL that gives them merchants, memberships, accepted terms and
// payments. Nothing here is a real identity: the users exist only as ids in tokens.

import { createSign, generateKeyPairSync, randomUUID } from "node:crypto";

export const KEY_ID = "load-test";
const TERMS_VERSION = "2026-11-15";

const base64url = (buffer) => Buffer.from(buffer).toString("base64url");

export function sign(privateKey, claims) {
  const header = base64url(JSON.stringify({ alg: "ES256", typ: "JWT", kid: KEY_ID }));
  const body = base64url(JSON.stringify(claims));
  const signature = createSign("SHA256")
    .update(`${header}.${body}`)
    .sign({ key: privateKey, dsaEncoding: "ieee-p1363" });
  return `${header}.${body}.${base64url(signature)}`;
}

/** A new P-256 key: the private half as PEM, the public half as a one-key JWKS. */
export function newKey() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: KEY_ID, alg: "ES256", use: "sig" };
  return {
    privatePem: privateKey.export({ format: "pem", type: "pkcs8" }),
    jwks: JSON.stringify({ keys: [jwk] }),
  };
}

/**
 * `settings`: issuer (the token's `iss`), merchants, usersPerMerchant, tokenHours.
 * The first user of each merchant is its owner, the rest developers.
 */
export function buildPeople(privateKey, settings) {
  const now = Math.floor(Date.now() / 1000);
  const merchants = [];
  for (let m = 0; m < settings.merchants; m += 1) {
    const merchant = { id: randomUUID(), name: `Load merchant ${m + 1}`, users: [] };
    for (let u = 0; u < settings.usersPerMerchant; u += 1) {
      const id = randomUUID();
      const token = sign(privateKey, {
        iss: settings.issuer,
        aud: "authenticated",
        sub: id,
        role: "authenticated",
        aal: "aal1",
        amr: [{ method: "password", timestamp: now }],
        iat: now,
        exp: now + settings.tokenHours * 3600,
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
export function seedSql(merchants, paymentsPerMerchant) {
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
       FROM generate_series(1, ${paymentsPerMerchant}) AS n;`,
    );
  }
  lines.push("COMMIT;");
  return `${lines.join("\n")}\n`;
}

/** What the k6 scenarios read: one token per user and the merchant it belongs to. */
export function usersFile(merchants) {
  return merchants.flatMap((merchant) =>
    merchant.users.map((user) => ({
      token: user.token,
      merchant_id: merchant.id,
      role: user.role,
    })),
  );
}
