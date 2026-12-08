import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// Real library, stubbed network. What is under test is what the response of the reset
// form would carry for each answer of the identity provider, and that is made by the
// provider's library and Next's cookie store together, so neither is replaced.
const config = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_stub";
  process.env.SITE_URL = "http://127.0.0.1:3000";
  return {};
});
void config;

interface Write {
  readonly name: string;
  readonly value: string;
}

const jar = vi.hoisted(() => ({ writes: [] as Write[], held: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [...jar.held].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string) => {
      jar.writes.push({ name, value });
      if (value === "") {
        jar.held.delete(name);
      } else {
        jar.held.set(name, value);
      }
    },
  }),
}));

const proof = vi.hoisted(() => ({ verifyLoginProof: vi.fn() }));
vi.mock("../lib/altcha", () => proof);

import { requestPasswordReset } from "../lib/password-actions";
import { createClient } from "../lib/supabase/server";

const MIN_RESET_MS = 1500;

function answer(status: number, body: unknown = {}): () => Response {
  return () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
}

const ANSWERS: ReadonlyArray<readonly [string, () => Response]> = [
  ["accepts the address", answer(200)],
  [
    "limits an address asked about again within the window",
    answer(429, { error_code: "over_email_send_rate_limit", msg: "wait" }),
  ],
  [
    "will not write to the address",
    answer(400, { error_code: "email_address_not_authorized", msg: "no" }),
  ],
  ["refuses the request", answer(422, { error_code: "validation_failed", msg: "no" })],
];

/** What a response would carry: which cookies it sets and which it deletes. */
function carried(): string[] {
  return jar.writes
    .map(
      (write) =>
        `${write.name.replace(/sb-[^-]+-/, "sb-<project>-").replace(/flow-[0-9a-f]+/, "flow-<id>")} ${write.value === "" ? "deleted" : "set"}`,
    )
    .toSorted();
}

function stubProvider(respond: () => Response): void {
  vi.stubGlobal("fetch", async (url: string) => {
    if (!String(url).includes("/recover")) {
      throw new Error(`unexpected request to ${url}`);
    }
    return respond();
  });
}

beforeEach(() => {
  jar.writes.length = 0;
  jar.held.clear();
  proof.verifyLoginProof.mockResolvedValue(true);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function askThroughTheAction(respond: () => Response) {
  stubProvider(respond);
  const form = new FormData();
  form.set("email", "someone@example.com");
  form.set("altcha", "solved");
  const result = requestPasswordReset({}, form);
  await vi.advanceTimersByTimeAsync(MIN_RESET_MS);
  return result;
}

describe("what the reset form's response carries, whatever the provider answered", () => {
  it("is the same set of cookies for every answer, and none of them is a deletion", async () => {
    const seen = new Map<string, string[]>();
    for (const [label, respond] of ANSWERS) {
      jar.writes.length = 0;
      jar.held.clear();
      await askThroughTheAction(respond);
      seen.set(label, carried());
    }

    const [first, ...rest] = [...seen.values()];
    expect(first?.length).toBeGreaterThan(0);
    expect(first?.every((entry) => entry.endsWith(" set"))).toBe(true);
    for (const others of rest) {
      expect(others).toEqual(first);
    }
  });

  it("answers the same for each of them", async () => {
    for (const [, respond] of ANSWERS.slice(0, 3)) {
      expect(await askThroughTheAction(respond)).toEqual({ sent: true });
    }
  });

  it("would not, with the library's own habit of deleting what it wrote on a refusal", async () => {
    // The control: the same library, asked the plain way. It is what makes the test above
    // able to fail, and it will say so if a later release of the library stops doing this.
    const ask = async (respond: () => Response) => {
      jar.writes.length = 0;
      jar.held.clear();
      stubProvider(respond);
      const supabase = await createClient();
      await supabase.auth.resetPasswordForEmail("someone@example.com", {
        redirectTo: "http://127.0.0.1:3000/auth/callback",
      });
      return carried();
    };

    const accepted = await ask(answer(200));
    const limited = await ask(
      answer(429, { error_code: "over_email_send_rate_limit", msg: "wait" }),
    );

    expect(limited).not.toEqual(accepted);
    expect(limited.some((entry) => entry.endsWith(" deleted"))).toBe(true);
  });
});
