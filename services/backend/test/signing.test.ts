import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  deriveSigningSecret,
  SIGNATURE_VERSION,
  signWebhook,
  signWithKey,
  webhookHeaders,
} from "../src/deliveries/signing.ts";

const MASTER = "m".repeat(48);
const ENDPOINT = "7f3a1c52-9d11-4b0e-8a64-0e6d2b9c1f10";

describe("deriveSigningSecret", () => {
  it("is a whsec_ secret over 32 bytes of base64, as the Standard Webhooks libraries expect", () => {
    const secret = deriveSigningSecret(MASTER, ENDPOINT, 1);

    expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    expect(Buffer.from(secret.slice("whsec_".length), "base64")).toHaveLength(32);
  });

  it("is the same every time for the same key, endpoint and version", () => {
    expect(deriveSigningSecret(MASTER, ENDPOINT, 1)).toBe(deriveSigningSecret(MASTER, ENDPOINT, 1));
  });

  it("differs for another endpoint, another version and another key", () => {
    const base = deriveSigningSecret(MASTER, ENDPOINT, 1);

    expect(deriveSigningSecret(MASTER, "00000000-0000-4000-8000-000000000000", 1)).not.toBe(base);
    expect(deriveSigningSecret(MASTER, ENDPOINT, 2)).not.toBe(base);
    expect(deriveSigningSecret("n".repeat(48), ENDPOINT, 1)).not.toBe(base);
  });

  it("does not let an endpoint's id and version run together into another's", () => {
    // 'a' + 11 and 'a1' + 1: the parts are separated, so these are different secrets.
    expect(deriveSigningSecret(MASTER, "a", 11)).not.toBe(deriveSigningSecret(MASTER, "a1", 1));
  });

  it("refuses a key that is too short to be a key", () => {
    expect(() => deriveSigningSecret("short", ENDPOINT, 1)).toThrow(/key/i);
  });

  it("refuses a version that is not a positive whole number", () => {
    expect(() => deriveSigningSecret(MASTER, ENDPOINT, 0)).toThrow(/version/i);
    expect(() => deriveSigningSecret(MASTER, ENDPOINT, 1.5)).toThrow(/version/i);
  });
});

describe("signWebhook", () => {
  const secret = deriveSigningSecret(MASTER, ENDPOINT, 1);
  const body = JSON.stringify({ type: "payment.paid", data: { amount_minor: 1050 } });

  it("is v1, a comma and the base64 HMAC-SHA256 of id.timestamp.body under the decoded secret", () => {
    const expected = createHmac("sha256", Buffer.from(secret.slice("whsec_".length), "base64"))
      .update(`msg_1.1700000000.${body}`)
      .digest("base64");

    expect(signWebhook(secret, "msg_1", 1_700_000_000, body)).toBe(`v1,${expected}`);
    expect(SIGNATURE_VERSION).toBe("v1");
  });

  it("changes with the body, the id, the timestamp and the secret", () => {
    const base = signWebhook(secret, "msg_1", 1_700_000_000, body);

    expect(signWebhook(secret, "msg_1", 1_700_000_000, `${body} `)).not.toBe(base);
    expect(signWebhook(secret, "msg_2", 1_700_000_000, body)).not.toBe(base);
    expect(signWebhook(secret, "msg_1", 1_700_000_001, body)).not.toBe(base);
    expect(
      signWebhook(deriveSigningSecret(MASTER, ENDPOINT, 2), "msg_1", 1_700_000_000, body),
    ).not.toBe(base);
  });

  it("refuses a secret that is not one of ours", () => {
    expect(() => signWebhook("not-a-secret", "msg_1", 1, body)).toThrow(/secret/i);
  });
});

describe("signWithKey", () => {
  it("matches the published test vector of Standard Webhooks, which is what makes it interoperable", () => {
    // From the standard's reference implementation: not computed by this code.
    const key = Buffer.from("MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", "base64");

    expect(
      signWithKey(key, "msg_p5jXN8AQM9LWM0D4loKWxJek", 1_614_265_330, '{"test": 2432232314}'),
    ).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  });

  it("refuses a timestamp that is not a whole number of seconds", () => {
    const key = Buffer.alloc(32, 1);

    for (const timestamp of [Number.NaN, 1.5, Number.POSITIVE_INFINITY]) {
      expect(() => signWithKey(key, "msg_1", timestamp, "{}")).toThrow(/timestamp/i);
    }
  });
});

describe("webhookHeaders", () => {
  it("refuses a moment that is not a date", () => {
    const secret = deriveSigningSecret(MASTER, ENDPOINT, 1);

    expect(() =>
      webhookHeaders({ secret, deliveryId: "dlv_1", sentAt: new Date(Number.NaN), body: "{}" }),
    ).toThrow(/timestamp/i);
  });

  it("are the three headers of the standard, with the timestamp in seconds", () => {
    const secret = deriveSigningSecret(MASTER, ENDPOINT, 1);
    const body = "{}";

    const headers = webhookHeaders({
      secret,
      deliveryId: "dlv_1",
      sentAt: new Date(1_700_000_000_500),
      body,
    });

    expect(headers).toEqual({
      "webhook-id": "dlv_1",
      "webhook-timestamp": "1700000000",
      "webhook-signature": signWebhook(secret, "dlv_1", 1_700_000_000, body),
    });
  });
});
