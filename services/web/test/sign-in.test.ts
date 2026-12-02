import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const navigation = vi.hoisted(() => ({
  redirect: vi.fn((to: string): never => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { to });
  }),
}));
vi.mock("next/navigation", () => navigation);
vi.mock("next/headers", () => ({ cookies: async () => ({ delete: vi.fn(), set: vi.fn() }) }));
vi.mock("../lib/api/client", () => ({ acceptTerms: vi.fn() }));
vi.mock("../lib/api/session", () => ({ MERCHANT_COOKIE: "acme_merchant" }));
vi.mock("../lib/env", () => ({ usePreviewFixtures: false }));

const supabase = vi.hoisted(() => ({ signInWithPassword: vi.fn() }));
vi.mock("../lib/supabase/server", () => ({
  createClient: async () => ({ auth: { signInWithPassword: supabase.signInWithPassword } }),
}));

const proof = vi.hoisted(() => ({ verifyLoginProof: vi.fn() }));
vi.mock("../lib/altcha", () => proof);

import { signIn } from "../lib/actions";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    data.set(name, value);
  }
  return data;
}

const CREDENTIALS = { email: "person@example.com", password: "a-password" };

beforeEach(() => {
  vi.clearAllMocks();
  proof.verifyLoginProof.mockResolvedValue(true);
  supabase.signInWithPassword.mockResolvedValue({ error: null });
});

// F: a password is only tried after a solved challenge (threat model W11, ADR 0021).
describe("signing in", () => {
  it("does not ask Supabase anything without a solved challenge", async () => {
    proof.verifyLoginProof.mockResolvedValue(false);

    const result = await signIn({}, form(CREDENTIALS));

    expect(result.error).toMatch(/security check/);
    expect(supabase.signInWithPassword).not.toHaveBeenCalled();
  });

  it("says so, and asks Supabase nothing, when the check is not set up", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    proof.verifyLoginProof.mockRejectedValue(
      Object.assign(new Error("no secret"), { name: "ConfigError" }),
    );

    const result = await signIn({}, form({ ...CREDENTIALS, altcha: "solved" }));

    expect(result.error).toMatch(/not available/);
    expect(supabase.signInWithPassword).not.toHaveBeenCalled();
    // The operator is told which kind of failure; the message of it stays out of the log.
    expect(logged).toHaveBeenCalledWith(expect.any(String), "ConfigError");
    logged.mockRestore();
  });

  it("hands the form's payload to the check", async () => {
    await signIn({}, form({ ...CREDENTIALS, altcha: "the-payload" })).catch(() => undefined);

    expect(proof.verifyLoginProof).toHaveBeenCalledWith("the-payload");
  });

  it("asks Supabase once the challenge is solved, and goes on to the dashboard", async () => {
    const attempt = signIn({}, form({ ...CREDENTIALS, altcha: "solved" }));

    await expect(attempt).rejects.toMatchObject({ to: "/payments" });
    expect(supabase.signInWithPassword).toHaveBeenCalledWith(CREDENTIALS);
  });

  it("does not use up a challenge on a form that is not even complete", async () => {
    const result = await signIn({}, form({ email: "not-an-email", password: "x" }));

    expect(result.error).toMatch(/email and password/);
    expect(proof.verifyLoginProof).not.toHaveBeenCalled();
  });

  it("gives the same answer for a wrong password as before", async () => {
    supabase.signInWithPassword.mockResolvedValue({ error: new Error("invalid") });

    const result = await signIn({}, form({ ...CREDENTIALS, altcha: "solved" }));

    expect(result.error).toMatch(/credentials did not match/);
  });
});
