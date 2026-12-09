import { createHmac } from "node:crypto";

// The signature scheme of Standard Webhooks (standardwebhooks.com), so a merchant can check a
// delivery with the library of their language: three headers, and an HMAC-SHA256 over
// "<id>.<timestamp>.<body>" under a key the endpoint's secret decodes to.

export const SIGNATURE_VERSION = "v1";

const SECRET_PREFIX = "whsec_";
const SECRET_BYTES = 32;
const SECRET_PATTERN = /^whsec_[A-Za-z0-9+/]{43}=$/;
const MIN_KEY_LENGTH = 32;
const MS_PER_SECOND = 1000;

/**
 * The signing secret of one endpoint, at one version. It is not stored: it is derived from a key
 * held by the services (a secret of its own, in the cloud's secret manager) and the endpoint's id
 * and version, so a stolen copy of the database holds nothing that signs, the dashboard shows it
 * once when it is made, and rotating is raising the version.
 */
export function deriveSigningSecret(
  masterKey: string,
  endpointId: string,
  version: number,
): string {
  if (masterKey.length < MIN_KEY_LENGTH) {
    throw new Error(`the webhook signing key must be at least ${MIN_KEY_LENGTH} characters`);
  }
  if (!Number.isInteger(version) || version < 1) {
    throw new Error("the secret's version must be a positive whole number");
  }
  const bytes = createHmac("sha256", masterKey)
    .update(`webhook-endpoint:${endpointId}:${version}`)
    .digest();
  return `${SECRET_PREFIX}${bytes.subarray(0, SECRET_BYTES).toString("base64")}`;
}

/** "v1,<base64>": the signature of one delivery. */
export function signWebhook(
  secret: string,
  deliveryId: string,
  timestampSeconds: number,
  body: string,
): string {
  if (!SECRET_PATTERN.test(secret)) {
    throw new Error("not a webhook signing secret");
  }
  const key = Buffer.from(secret.slice(SECRET_PREFIX.length), "base64");
  const signature = createHmac("sha256", key)
    .update(`${deliveryId}.${timestampSeconds}.${body}`)
    .digest("base64");
  return `${SIGNATURE_VERSION},${signature}`;
}

export interface HeaderInput {
  readonly secret: string;
  readonly deliveryId: string;
  readonly sentAt: Date;
  readonly body: string;
}

/** The three headers of a delivery. The timestamp is in seconds, as the standard says. */
export function webhookHeaders(input: HeaderInput): Record<string, string> {
  const timestamp = Math.floor(input.sentAt.getTime() / MS_PER_SECOND);
  return {
    "webhook-id": input.deliveryId,
    "webhook-timestamp": String(timestamp),
    "webhook-signature": signWebhook(input.secret, input.deliveryId, timestamp, input.body),
  };
}
