import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { guardedLookup, sendWebhook } from "../src/deliveries/sender.ts";

// The one place the application makes a request to an address a merchant chose. Every refusal
// here is a refusal to go somewhere, so each is tested against a real server that would have
// answered, and each asserts the reason it was refused for: a refusal for another reason (the
// scheme, say) must not pass for the one the test is named after.

interface Seen {
  readonly method: string | undefined;
  readonly path: string | undefined;
  readonly headers: IncomingMessage["headers"];
  readonly body: string;
}

let server: Server;
let port: number;
let origin: string;
let handler: (request: IncomingMessage, response: ServerResponse, seen: Seen) => void;
let requests: Seen[] = [];
let connections = 0;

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
  server.on("connection", () => {
    connections += 1;
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  origin = `http://127.0.0.1:${port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const LOCAL = { timeoutMs: 2000, allowInsecureLocal: true } as const;
const STRICT = { timeoutMs: 2000, allowInsecureLocal: false } as const;
const body = JSON.stringify({ type: "payment.paid" });
const headers = {
  "webhook-id": "dlv_1",
  "webhook-timestamp": "1700000000",
  "webhook-signature": "v1,abc",
};
const LOOPBACK = async () => [{ address: "127.0.0.1", family: 4 }];

function reset(answer: typeof handler) {
  requests = [];
  connections = 0;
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

  it("sends a body larger than a socket buffer whole", async () => {
    reset((_request, response) => response.writeHead(200).end());
    const big = JSON.stringify({ filler: "x".repeat(1_500_000) });

    const outcome = await sendWebhook(
      { url: origin, body: big, headers },
      { ...LOCAL, timeoutMs: 8000 },
    );

    expect(outcome).toEqual({ ok: true, status: 200 });
    expect(requests[0]?.body).toHaveLength(big.length);
  });

  it("reaches the machine itself by the name localhost on a development machine", async () => {
    reset((_request, response) => response.writeHead(200).end());

    const outcome = await sendWebhook({ url: `http://localhost:${port}/`, body, headers }, LOCAL);

    expect(outcome).toEqual({ ok: true, status: 200 });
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
    // The Location is the loopback server itself: a followed redirect would be a second request.
    reset((_request, response) =>
      response.writeHead(status, { location: `${origin}/second` }).end(),
    );

    const outcome = await sendWebhook({ url: `${origin}/first`, body, headers }, LOCAL);

    expect(outcome).toEqual({ ok: false, reason: "redirect", status });
    expect(requests.map((seen) => seen.path)).toEqual(["/first"]);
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

  it("gives up on a name that never resolves, in the same time: the timeout covers the lookup", async () => {
    const resolve = () => new Promise<never>(() => undefined);

    const outcome = await sendWebhook(
      { url: "https://hooks.example.test/", body, headers },
      { ...STRICT, timeoutMs: 300, resolve },
    );

    expect(outcome).toEqual({ ok: false, reason: "timeout" });
  });

  it("says a connection that cannot be made is a connection failure", async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const closedPort = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));

    const outcome = await sendWebhook(
      { url: `http://127.0.0.1:${closedPort}/`, body, headers },
      LOCAL,
    );

    expect(outcome).toEqual({ ok: false, reason: "connection" });
  });

  it("says a connection the receiver drops is a connection failure", async () => {
    reset((request) => request.socket.destroy());

    expect(await sendWebhook({ url: origin, body, headers }, LOCAL)).toEqual({
      ok: false,
      reason: "connection",
    });
  });

  it("never puts what the other side said into the outcome", async () => {
    reset((_request, response) => response.writeHead(500).end("secret internal detail"));

    const outcome = await sendWebhook({ url: origin, body, headers }, LOCAL);

    expect(JSON.stringify(outcome)).not.toContain("secret internal detail");
  });

  it.each([
    ["a line break", "a\nb"],
    ["a carriage return", "a\rb"],
    ["a character Node cannot send in a header", "caf€"],
  ])("is an outcome and not a rejection when a header holds %s", async (_label, value) => {
    reset((_request, response) => response.writeHead(200).end());

    const outcome = await sendWebhook(
      { url: origin, body, headers: { ...headers, "webhook-id": value } },
      LOCAL,
    );

    expect(outcome).toEqual({ ok: false, reason: "bad_request" });
    expect(requests).toHaveLength(0);
  });

  it("refuses a timeout that is not a positive number", () => {
    for (const timeoutMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => sendWebhook({ url: origin, body, headers }, { ...LOCAL, timeoutMs })).toThrow(
        RangeError,
      );
    }
  });
});

describe("where a delivery may not go", () => {
  it("never reaches a loopback server by its literal address, though one would have answered", async () => {
    reset((_request, response) => response.writeHead(200).end());

    const outcome = await sendWebhook({ url: `https://127.0.0.1:${port}/`, body, headers }, STRICT);

    expect(outcome).toEqual({ ok: false, reason: "blocked_address" });
    expect(connections).toBe(0);
  });

  it.each([
    ["an address literal in a private range", "https://10.1.2.3/hook", "blocked_address"],
    ["the metadata server", "https://169.254.169.254/latest/meta-data", "blocked_address"],
    ["an IPv6 loopback literal", "https://[::1]/hook", "blocked_address"],
    ["a loopback name", "https://localhost/hook", "blocked_address"],
    ["plain http", "http://example.com/hook", "not_https"],
    ["something that is not an address", "not a url", "bad_url"],
    ["a file", "file:///etc/passwd", "not_https"],
    ["credentials in the address", "https://user:pw@hooks.example.com/hook", "bad_url"],
    ["a port that is not a web server's", "https://hooks.example.com:22/hook", "bad_url"],
  ])("refuses %s before it makes a request", async (_label, url, reason) => {
    reset((_request, response) => response.writeHead(200).end());

    expect(await sendWebhook({ url, body, headers }, STRICT)).toEqual({ ok: false, reason });
    expect(connections).toBe(0);
  });

  it("sends no credentials from the address, which is refused with them", async () => {
    reset((_request, response) => response.writeHead(200).end());

    const outcome = await sendWebhook(
      { url: `http://user:pw@127.0.0.1:${port}/`, body, headers },
      LOCAL,
    );

    expect(outcome).toEqual({ ok: false, reason: "bad_url" });
    expect(requests).toHaveLength(0);
  });

  it("refuses a name that resolves to a loopback address, over https, and never connects to the server there", async () => {
    // A server is listening at that address and port. Were the guard missing, the connection would
    // be made and fail in the handshake (it speaks plain http): `connection`, not `blocked_address`.
    reset((_request, response) => response.writeHead(200).end());

    const outcome = await sendWebhook(
      { url: `https://hooks.example.test:${port}/`, body, headers },
      { ...STRICT, resolve: LOOPBACK },
    );

    expect(outcome).toEqual({ ok: false, reason: "blocked_address" });
    expect(connections).toBe(0);
  });

  it("refuses a name when any one of its addresses is private (a rebinding trick)", async () => {
    const resolve = async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ];
    reset((_request, response) => response.writeHead(200).end());

    const outcome = await sendWebhook(
      { url: `https://hooks.example.test:${port}/`, body, headers },
      { ...STRICT, resolve },
    );

    expect(outcome).toEqual({ ok: false, reason: "blocked_address" });
    expect(connections).toBe(0);
  });

  it.each([
    ["an IPv4-mapped loopback", "::ffff:7f00:1"],
    ["a 6to4 address holding a loopback address", "2002:7f00:1::"],
    ["a NAT64 address holding a loopback address", "64:ff9b::7f00:1"],
    ["the IPv6 loopback", "::1"],
    ["a unique local address", "fd00::1"],
  ])("refuses a name that resolves to %s", async (_label, address) => {
    const resolve = async () => [{ address, family: 6 }];

    const outcome = await sendWebhook(
      { url: "https://hooks.example.test/", body, headers },
      { ...STRICT, resolve },
    );

    expect(outcome).toEqual({ ok: false, reason: "blocked_address" });
  });

  it.each([
    ["a private address", "10.0.0.5"],
    ["a private address that starts as a loopback one does", "172.16.0.1"],
    ["the metadata server", "169.254.169.254"],
    ["a shared address", "100.64.0.1"],
  ])(
    "refuses a name that resolves to %s even on a development machine, which only lets the machine itself through",
    async (_label, address) => {
      const resolve = async () => [{ address, family: 4 }];

      const outcome = await sendWebhook(
        { url: "https://hooks.example.test/", body, headers },
        { ...LOCAL, resolve },
      );

      expect(outcome).toEqual({ ok: false, reason: "blocked_address" });
    },
  );

  it("refuses a name that resolves to nothing", async () => {
    const outcome = await sendWebhook(
      { url: "https://hooks.example.test/", body, headers },
      { ...STRICT, resolve: async () => [] },
    );

    expect(outcome).toEqual({ ok: false, reason: "blocked_address" });
  });

  it("says a name that does not resolve at all is a connection failure", async () => {
    const resolve = async () => {
      throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
    };

    const outcome = await sendWebhook(
      { url: "https://nowhere.example.test/", body, headers },
      { ...STRICT, resolve },
    );

    expect(outcome).toEqual({ ok: false, reason: "connection" });
  });

  it("goes over https when the address says so: a server that speaks plain http fails the handshake", async () => {
    reset((_request, response) => response.writeHead(200).end());

    const outcome = await sendWebhook(
      { url: `https://hooks.example.test:${port}/`, body, headers },
      { ...LOCAL, resolve: LOOPBACK },
    );

    expect(outcome).toEqual({ ok: false, reason: "connection" });
    expect(requests).toHaveLength(0);
  });

  it("does not send plain http to a public address, even on a development machine and under a name that says localhost", async () => {
    // The address says it is the machine itself, so the address check lets it through; the name
    // then resolves to a public address. Allowed over https, never over the clear.
    const resolve = async () => [{ address: "93.184.216.34", family: 4 }];
    reset((_request, response) => response.writeHead(200).end());

    const outcome = await sendWebhook(
      { url: `http://localhost:${port}/`, body, headers },
      { ...LOCAL, resolve },
    );

    expect(outcome).toEqual({ ok: false, reason: "blocked_address" });
  });

  it("does not send plain http to a public name at all", async () => {
    reset((_request, response) => response.writeHead(200).end());

    const outcome = await sendWebhook(
      { url: `http://hooks.example.test:${port}/`, body, headers },
      LOCAL,
    );

    expect(outcome).toEqual({ ok: false, reason: "not_https" });
  });

  it("connects to the address it checked, not to one it looks up again", async () => {
    // The resolver answers once with the loopback server's address, allowed here for development;
    // a second lookup would answer with a private address and fail.
    reset((_request, response) => response.writeHead(200).end());
    let calls = 0;
    const resolve = async () => {
      calls += 1;
      return calls === 1
        ? [{ address: "127.0.0.1", family: 4 }]
        : [{ address: "10.0.0.5", family: 4 }];
    };

    const outcome = await sendWebhook(
      { url: `http://localhost:${port}/`, body, headers },
      { ...LOCAL, resolve },
    );

    expect(outcome).toEqual({ ok: true, status: 200 });
    expect(calls).toBe(1);
  });
});

describe("guardedLookup", () => {
  const lookup = (options: Parameters<typeof guardedLookup>[0], hostname: string, all: boolean) =>
    new Promise<{ error: Error | null; result: unknown; family?: number | undefined }>(
      (resolve) => {
        guardedLookup(options)(hostname, { all }, (error, result, family) =>
          resolve({ error, result, family }),
        );
      },
    );
  const PUBLIC = [{ address: "93.184.216.34", family: 4 }];

  it("answers with every address when the connection asks for all of them", async () => {
    const answer = await lookup(
      { ...STRICT, resolve: async () => PUBLIC },
      "hooks.example.test",
      true,
    );

    expect(answer.error).toBeNull();
    expect(answer.result).toEqual(PUBLIC);
  });

  it("answers with one address and its family when the connection asks for one", async () => {
    const answer = await lookup(
      { ...STRICT, resolve: async () => PUBLIC },
      "hooks.example.test",
      false,
    );

    expect(answer.error).toBeNull();
    expect(answer.result).toBe("93.184.216.34");
    expect(answer.family).toBe(4);
  });

  it.each([true, false])(
    "refuses an address that is not public, asked with all=%s",
    async (all) => {
      const answer = await lookup(
        { ...STRICT, resolve: async () => [{ address: "10.0.0.1", family: 4 }] },
        "x.example.test",
        all,
      );

      expect(answer.error?.name).toBe("Blocked");
    },
  );
});
