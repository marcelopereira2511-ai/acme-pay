import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sendWebhook } from "../src/deliveries/sender.ts";

// The one place the application makes a request to an address a merchant chose. Every refusal
// here is a refusal to go somewhere, so each is tested against a real server that would have
// answered, to show that the request never got there.

interface Seen {
  readonly method: string | undefined;
  readonly path: string | undefined;
  readonly headers: IncomingMessage["headers"];
  readonly body: string;
}

let server: Server;
let origin: string;
let handler: (request: IncomingMessage, response: ServerResponse, seen: Seen) => void;
let requests: Seen[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const seen: Seen = {
        method: request.method,
        path: request.url,
        headers: request.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      requests.push(seen);
      handler(request, response, seen);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const LOCAL = { timeoutMs: 2000, allowInsecureLocal: true } as const;
const body = JSON.stringify({ type: "payment.paid" });
const headers = {
  "webhook-id": "dlv_1",
  "webhook-timestamp": "1700000000",
  "webhook-signature": "v1,abc",
};

function reset(answer: typeof handler) {
  requests = [];
  handler = answer;
}

describe("a delivery that goes through", () => {
  it("posts the body and the signature headers as given, and nothing of ours besides", async () => {
    reset((_request, response) => response.writeHead(200).end("ok"));

    const outcome = await sendWebhook({ url: `${origin}/hook?x=1`, body, headers }, LOCAL);

    expect(outcome).toEqual({ ok: true, status: 200 });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: "POST", path: "/hook?x=1", body });
    expect(requests[0]?.headers).toMatchObject({
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(body)),
      "user-agent": expect.stringMatching(/^AcmePay/),
      ...headers,
    });
    expect(requests[0]?.headers.cookie).toBeUndefined();
    expect(requests[0]?.headers.authorization).toBeUndefined();
  });

  it.each([200, 201, 202, 204])("counts a %s as delivered", async (status) => {
    reset((_request, response) => response.writeHead(status).end());

    expect(await sendWebhook({ url: origin, body, headers }, LOCAL)).toEqual({ ok: true, status });
  });

  it("does not wait for a response body that never ends", async () => {
    reset((_request, response) => {
      response.writeHead(200);
      response.write("start");
    });
    const started = Date.now();

    const outcome = await sendWebhook({ url: origin, body, headers }, LOCAL);

    expect(outcome).toEqual({ ok: true, status: 200 });
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it("sends a body that holds multi-byte text with the length in bytes", async () => {
    reset((_request, response) => response.writeHead(200).end());
    const text = JSON.stringify({ note: "café €" });

    await sendWebhook({ url: origin, body: text, headers }, LOCAL);

    expect(requests[0]?.headers["content-length"]).toBe(String(Buffer.byteLength(text)));
    expect(requests[0]?.body).toBe(text);
  });
});

describe("a delivery that does not", () => {
  it.each([400, 404, 410, 429, 500, 503])(
    "%s is a refusal by the receiver, with its status",
    async (status) => {
      reset((_request, response) => response.writeHead(status).end());

      expect(await sendWebhook({ url: origin, body, headers }, LOCAL)).toEqual({
        ok: false,
        reason: "http_status",
        status,
      });
    },
  );

  it.each([301, 302, 307, 308])("%s is not followed, whatever it points at", async (status) => {
    reset((_request, response) =>
      response.writeHead(status, { location: "http://169.254.169.254/latest/meta-data" }).end(),
    );

    const outcome = await sendWebhook({ url: origin, body, headers }, LOCAL);

    expect(outcome).toEqual({ ok: false, reason: "redirect", status });
    expect(requests).toHaveLength(1);
  });

  it("gives up on a receiver that does not answer, in the time it was given", async () => {
    reset(() => {
      // Never answers.
    });
    const started = Date.now();

    const outcome = await sendWebhook({ url: origin, body, headers }, { ...LOCAL, timeoutMs: 300 });

    expect(outcome).toEqual({ ok: false, reason: "timeout" });
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it("says a connection that cannot be made is a connection failure", async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));

    const outcome = await sendWebhook({ url: `http://127.0.0.1:${port}/`, body, headers }, LOCAL);

    expect(outcome).toEqual({ ok: false, reason: "connection" });
  });

  it("never puts what the other side said into the outcome", async () => {
    reset((_request, response) => response.writeHead(500).end("secret internal detail"));

    const outcome = await sendWebhook({ url: origin, body, headers }, LOCAL);

    expect(JSON.stringify(outcome)).not.toContain("secret internal detail");
  });
});

describe("where a delivery may not go", () => {
  const strict = { timeoutMs: 2000, allowInsecureLocal: false } as const;

  function reached() {
    return requests.length;
  }

  it("never reaches a loopback server, though one would have answered", async () => {
    reset((_request, response) => response.writeHead(200).end());

    const outcome = await sendWebhook({ url: origin, body, headers }, strict);

    expect(outcome.ok).toBe(false);
    expect(reached()).toBe(0);
  });

  it.each([
    ["an address literal in a private range", "https://10.1.2.3/hook", "blocked_address"],
    ["the metadata server", "https://169.254.169.254/latest/meta-data", "blocked_address"],
    ["an IPv6 loopback literal", "https://[::1]/hook", "blocked_address"],
    ["plain http", "http://example.com/hook", "not_https"],
    ["something that is not an address", "not a url", "bad_url"],
    ["a file", "file:///etc/passwd", "not_https"],
  ])("refuses %s before it makes a request", async (_label, url, reason) => {
    reset((_request, response) => response.writeHead(200).end());

    expect(await sendWebhook({ url, body, headers }, strict)).toEqual({ ok: false, reason });
    expect(reached()).toBe(0);
  });

  it("refuses a name that resolves to a private address, and goes to none of them", async () => {
    reset((_request, response) => response.writeHead(200).end());
    const resolve = async () => [{ address: "127.0.0.1", family: 4 }];

    const outcome = await sendWebhook(
      { url: "https://hooks.example.com/", body, headers },
      { ...strict, resolve },
    );

    expect(outcome).toEqual({ ok: false, reason: "blocked_address" });
    expect(reached()).toBe(0);
  });

  it("refuses a name when any one of its addresses is private (a rebinding trick)", async () => {
    reset((_request, response) => response.writeHead(200).end());
    const resolve = async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "10.0.0.5", family: 4 },
    ];

    const outcome = await sendWebhook(
      { url: "https://hooks.example.com/", body, headers },
      { ...strict, resolve },
    );

    expect(outcome).toEqual({ ok: false, reason: "blocked_address" });
  });

  it("refuses a name that resolves to nothing", async () => {
    const resolve = async () => [];

    const outcome = await sendWebhook(
      { url: "https://hooks.example.com/", body, headers },
      { ...strict, resolve },
    );

    expect(outcome.ok).toBe(false);
  });

  it("connects to the address it checked, not to one it looks up again", async () => {
    // The resolver answers once with the loopback server's address, which is allowed for this
    // test only; a second lookup would fail. One request that arrives proves one resolution.
    reset((_request, response) => response.writeHead(200).end());
    let calls = 0;
    const resolve = async () => {
      calls += 1;
      return calls === 1
        ? [{ address: "127.0.0.1", family: 4 }]
        : [{ address: "10.0.0.5", family: 4 }];
    };
    const port = new URL(origin).port;

    const outcome = await sendWebhook(
      { url: `http://hooks.example.test:${port}/`, body, headers },
      { ...LOCAL, resolve },
    );

    expect(outcome).toEqual({ ok: true, status: 200 });
    expect(calls).toBe(1);
  });

  it("refuses a name that does not resolve at all", async () => {
    const resolve = async () => {
      throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
    };

    const outcome = await sendWebhook(
      { url: "https://nowhere.example.test/", body, headers },
      { ...strict, resolve },
    );

    expect(outcome).toEqual({ ok: false, reason: "connection" });
  });
});
