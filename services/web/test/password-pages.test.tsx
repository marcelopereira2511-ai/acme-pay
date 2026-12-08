import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const navigation = vi.hoisted(() => ({
  redirect: vi.fn((to: string): never => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { to });
  }),
}));
vi.mock("next/navigation", () => navigation);
vi.mock("next/link", () => ({ default: "a" }));

const session = vi.hoisted(() => ({ passwordSession: vi.fn() }));
vi.mock("../lib/password-session", () => session);

const env = vi.hoisted(() => ({ preview: false }));
vi.mock("../lib/env", () => ({
  get usePreviewFixtures() {
    return env.preview;
  },
}));
vi.mock("../lib/password-actions", () => ({ setNewPassword: vi.fn(), changePassword: vi.fn() }));

import ChangePasswordPage from "../app/(account)/account/password/page";
import ResetPasswordPage from "../app/(auth)/reset-password/page";

// The two pages that show the new-password form send away whoever may not use it yet,
// before anything is typed. The action checks the same again; this is the first check.
describe.each([
  {
    name: "the page the e-mailed link leads to",
    page: ResetPasswordPage,
    noSession: "/forgot-password?link=invalid",
    stepUp: "/step-up?next=%2Freset-password",
    codeWithoutAuthenticator: false,
  },
  {
    name: "the change-password page of the account",
    page: ChangePasswordPage,
    noSession: "/login",
    stepUp: "/step-up?next=%2Faccount%2Fpassword",
    codeWithoutAuthenticator: true,
  },
])("$name", ({ page, noSession, stepUp, codeWithoutAuthenticator }) => {
  beforeEach(() => {
    vi.clearAllMocks();
    env.preview = false;
    session.passwordSession.mockResolvedValue("ready");
  });

  it("shows the form to a person who may use it", async () => {
    await expect(page()).resolves.toBeTruthy();
    expect(session.passwordSession).toHaveBeenCalledWith({ codeWithoutAuthenticator });
  });

  it("starts over for a person with no session", async () => {
    session.passwordSession.mockResolvedValue("none");

    await expect(page()).rejects.toMatchObject({ to: noSession });
  });

  it("sends a person who has to show a code to the code screen, and back", async () => {
    session.passwordSession.mockResolvedValue("step_up");

    await expect(page()).rejects.toMatchObject({ to: stepUp });
  });

  it("does not ask the identity provider anything in the preview build, which has none", async () => {
    env.preview = true;

    await expect(page()).resolves.toBeTruthy();
    expect(session.passwordSession).not.toHaveBeenCalled();
  });
});
