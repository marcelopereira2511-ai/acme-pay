import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const supabase = vi.hoisted(() => ({ listFactors: vi.fn() }));
vi.mock("../lib/supabase/server", () => ({
  createClient: async () => ({ auth: { mfa: { listFactors: supabase.listFactors } } }),
}));

const env = vi.hoisted(() => ({ usePreviewFixtures: false }));
vi.mock("../lib/env", () => env);

import { authenticatorState } from "../lib/second-factor";

function factors(...all: { factor_type: string; status: string }[]) {
  return { data: { all }, error: null };
}

beforeEach(() => {
  vi.clearAllMocks();
  env.usePreviewFixtures = false;
});

describe("whether an account has an authenticator app", () => {
  it("is ready when a confirmed app is set up", async () => {
    supabase.listFactors.mockResolvedValue(factors({ factor_type: "totp", status: "verified" }));

    expect(await authenticatorState()).toBe("ready");
  });

  it("is missing when the account has no factor at all", async () => {
    supabase.listFactors.mockResolvedValue(factors());

    expect(await authenticatorState()).toBe("missing");
  });

  it("is missing when an app was started and never confirmed", async () => {
    supabase.listFactors.mockResolvedValue(factors({ factor_type: "totp", status: "unverified" }));

    expect(await authenticatorState()).toBe("missing");
  });

  it("is missing when the only confirmed factor is not an authenticator app", async () => {
    supabase.listFactors.mockResolvedValue(factors({ factor_type: "phone", status: "verified" }));

    expect(await authenticatorState()).toBe("missing");
  });

  it("is unavailable, never ready, when the factors cannot be listed", async () => {
    supabase.listFactors.mockResolvedValue({ data: null, error: new Error("down") });

    expect(await authenticatorState()).toBe("unavailable");
  });

  it("is unavailable when asking Supabase throws", async () => {
    supabase.listFactors.mockRejectedValue(new Error("network"));

    expect(await authenticatorState()).toBe("unavailable");
  });

  it("is ready in the preview build, which has no Supabase", async () => {
    env.usePreviewFixtures = true;

    expect(await authenticatorState()).toBe("ready");
    expect(supabase.listFactors).not.toHaveBeenCalled();
  });
});
