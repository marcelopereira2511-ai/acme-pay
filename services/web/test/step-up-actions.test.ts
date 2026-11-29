import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const navigation = vi.hoisted(() => ({
  redirect: vi.fn((to: string): never => {
    throw Object.assign(new Error("NEXT_REDIRECT"), {
      digest: `NEXT_REDIRECT;replace;${to};307;`,
      to,
    });
  }),
}));
vi.mock("next/navigation", () => navigation);

const FACTOR = "33333333-3333-4333-8333-333333333333";

const auth = vi.hoisted(() => ({
  getUser: vi.fn(),
  mfa: {
    listFactors: vi.fn(),
    enroll: vi.fn(),
    unenroll: vi.fn(),
    challengeAndVerify: vi.fn(),
  },
}));
vi.mock("../lib/supabase/server", () => ({ createClient: async () => ({ auth }) }));

import { startEnrolment, verifyCode } from "../lib/step-up-actions";

const mfa = auth.mfa;

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    data.set(name, value);
  }
  return data;
}

const factor = (id: string, status: "verified" | "unverified") => ({
  id,
  friendly_name: "Acme Pay",
  factor_type: "totp",
  status,
});

let userCounter = 0;
/** A different person each test: the attempt counters live for the whole process. */
function signInAsNewUser(): string {
  const id = `user-${++userCounter}`;
  auth.getUser.mockResolvedValue({ data: { user: { id } }, error: null });
  return id;
}

beforeEach(() => {
  vi.clearAllMocks();
  signInAsNewUser();
  mfa.listFactors.mockResolvedValue({ data: { all: [] }, error: null });
  mfa.unenroll.mockResolvedValue({ data: {}, error: null });
  mfa.challengeAndVerify.mockResolvedValue({ data: {}, error: null });
  mfa.enroll.mockResolvedValue({
    data: {
      id: FACTOR,
      totp: { qr_code: "data:image/svg+xml;utf8,<svg/>", secret: "JBSWY3DPEHPK3PXP" },
    },
    error: null,
  });
});

describe("verifyCode", () => {
  const valid = { code: "123456", factorId: FACTOR, next: "/payments/abc" };

  it("checks the code against the factor and returns the person to where they were", async () => {
    await expect(verifyCode({}, form(valid))).rejects.toMatchObject({ to: "/payments/abc" });

    expect(mfa.challengeAndVerify).toHaveBeenCalledWith({ factorId: FACTOR, code: "123456" });
  });

  it("will not return anyone to another site", async () => {
    await expect(
      verifyCode({}, form({ ...valid, next: "https://evil.example/payments" })),
    ).rejects.toMatchObject({ to: "/payments" });
  });

  it.each(["", "12345", "1234567", "12345a", "123 456", "１２３４５６"])(
    "refuses the code %j without asking Supabase",
    async (code) => {
      const state = await verifyCode({}, form({ ...valid, code }));

      expect(state.error).toMatch(/6/);
      expect(mfa.challengeAndVerify).not.toHaveBeenCalled();
    },
  );

  it("refuses a factor id that is not a uuid", async () => {
    const state = await verifyCode({}, form({ ...valid, factorId: "../../x" }));

    expect(state.error).toBeDefined();
    expect(mfa.challengeAndVerify).not.toHaveBeenCalled();
  });

  it("says the code did not match, and nothing more, when Supabase refuses it", async () => {
    mfa.challengeAndVerify.mockResolvedValue({
      data: null,
      error: { status: 400, code: "mfa_verification_failed", message: "Invalid TOTP code entered" },
    });

    const state = await verifyCode({}, form(valid));

    expect(state.error).toMatch(/did not match/i);
    expect(state.error).not.toMatch(/Invalid TOTP|mfa_verification_failed/);
  });

  it("asks the person to wait when Supabase says there were too many attempts", async () => {
    mfa.challengeAndVerify.mockResolvedValue({
      data: null,
      error: { status: 429, code: "over_request_rate_limit", message: "rate limited" },
    });

    const state = await verifyCode({}, form(valid));

    expect(state.error).toMatch(/too many/i);
  });

  it("sends an expired session to sign-in instead of calling it a wrong code", async () => {
    mfa.challengeAndVerify.mockResolvedValue({
      data: null,
      error: { status: 401, code: "session_not_found", message: "session gone" },
    });

    await expect(verifyCode({}, form(valid))).rejects.toMatchObject({ to: "/login" });
  });

  it("sends a person who is not signed in to sign-in without asking Supabase for a code check", async () => {
    auth.getUser.mockResolvedValue({ data: { user: null }, error: { message: "no session" } });

    await expect(verifyCode({}, form(valid))).rejects.toMatchObject({ to: "/login" });
    expect(mfa.challengeAndVerify).not.toHaveBeenCalled();
  });

  describe("guessing", () => {
    const wrong = () =>
      mfa.challengeAndVerify.mockResolvedValue({
        data: null,
        error: { status: 400, code: "mfa_verification_failed", message: "no" },
      });

    it("stops asking Supabase after five wrong codes in a row, and says how long to wait", async () => {
      wrong();
      for (let i = 0; i < 5; i++) {
        await verifyCode({}, form(valid));
      }
      mfa.challengeAndVerify.mockClear();

      const state = await verifyCode({}, form(valid));

      expect(state.error).toMatch(/wait 5 minutes/i);
      expect(mfa.challengeAndVerify).not.toHaveBeenCalled();
    });

    it("counts per person: one person's wrong codes do not lock out another", async () => {
      wrong();
      for (let i = 0; i < 5; i++) {
        await verifyCode({}, form(valid));
      }

      signInAsNewUser();
      mfa.challengeAndVerify.mockResolvedValue({ data: {}, error: null });

      await expect(verifyCode({}, form(valid))).rejects.toMatchObject({ to: "/payments/abc" });
    });

    it("starts again after a correct code", async () => {
      wrong();
      for (let i = 0; i < 4; i++) {
        await verifyCode({}, form(valid));
      }
      mfa.challengeAndVerify.mockResolvedValue({ data: {}, error: null });
      await expect(verifyCode({}, form(valid))).rejects.toBeDefined();
      wrong();

      for (let i = 0; i < 4; i++) {
        const state = await verifyCode({}, form(valid));
        expect(state.error).toMatch(/did not match/i);
      }
    });
  });
});

describe("startEnrolment", () => {
  it("returns what the person needs to add the app: a QR code, the secret and the factor", async () => {
    const state = await startEnrolment({});

    expect(state).toEqual({
      factorId: FACTOR,
      qrCode: "data:image/svg+xml;utf8,<svg/>",
      secret: "JBSWY3DPEHPK3PXP",
    });
    expect(mfa.enroll).toHaveBeenCalledWith(
      expect.objectContaining({ factorType: "totp", issuer: "Acme Pay" }),
    );
  });

  it("shows only an image as the QR code, never an address that could lead somewhere", async () => {
    mfa.enroll.mockResolvedValue({
      data: {
        id: FACTOR,
        totp: { qr_code: "https://evil.example/qr.svg", secret: "JBSWY3DPEHPK3PXP" },
      },
      error: null,
    });

    const state = await startEnrolment({});

    expect(state.error).toBeDefined();
    expect(state.qrCode).toBeUndefined();
    expect(state.secret).toBeUndefined();
  });

  it("clears an earlier attempt that was never confirmed, and leaves a confirmed factor alone", async () => {
    mfa.listFactors.mockResolvedValue({
      data: { all: [factor("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "unverified")] },
      error: null,
    });

    await startEnrolment({});

    expect(mfa.unenroll).toHaveBeenCalledTimes(1);
    expect(mfa.unenroll).toHaveBeenCalledWith({ factorId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" });
  });

  it("does not go on when clearing the earlier attempt failed", async () => {
    mfa.listFactors.mockResolvedValue({
      data: { all: [factor("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "unverified")] },
      error: null,
    });
    mfa.unenroll.mockResolvedValue({ data: null, error: { status: 500, message: "boom" } });

    const state = await startEnrolment({});

    expect(state.error).toMatch(/not available/i);
    expect(mfa.enroll).not.toHaveBeenCalled();
  });

  it("refuses to add a second factor to an account that already has one", async () => {
    mfa.listFactors.mockResolvedValue({
      data: { all: [factor("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "verified")] },
      error: null,
    });

    const state = await startEnrolment({});

    expect(state.error).toMatch(/already/i);
    expect(mfa.enroll).not.toHaveBeenCalled();
    expect(mfa.unenroll).not.toHaveBeenCalled();
  });

  it("gives no secret away when enrolment fails, and does not echo Supabase's message", async () => {
    mfa.enroll.mockResolvedValue({
      data: null,
      error: {
        status: 422,
        code: "mfa_totp_enroll_not_enabled",
        message: "TOTP enroll is disabled",
      },
    });

    const state = await startEnrolment({});

    expect(state.error).toBeDefined();
    expect(state.error).not.toMatch(/TOTP enroll is disabled|mfa_totp/);
    expect(state.secret).toBeUndefined();
    expect(state.qrCode).toBeUndefined();
  });

  it("sends a person who is not signed in to sign-in", async () => {
    auth.getUser.mockResolvedValue({ data: { user: null }, error: { message: "no session" } });

    await expect(startEnrolment({})).rejects.toMatchObject({ to: "/login" });
    expect(mfa.enroll).not.toHaveBeenCalled();
  });

  it("allows three starts in ten minutes and then asks the person to wait", async () => {
    for (let i = 0; i < 3; i++) {
      expect((await startEnrolment({})).factorId).toBe(FACTOR);
    }
    mfa.enroll.mockClear();

    const state = await startEnrolment({});

    expect(state.error).toMatch(/too many attempts/i);
    expect(mfa.enroll).not.toHaveBeenCalled();
  });
});
