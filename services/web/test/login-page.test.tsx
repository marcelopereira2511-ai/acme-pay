// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: "a" }));
vi.mock("../app/(auth)/login/login-form", () => ({
  LoginForm: () => <form aria-label="sign-in" />,
}));
vi.mock("../lib/env", () => ({ usePreviewFixtures: false }));

const navigation = vi.hoisted(() => ({
  redirect: vi.fn((to: string): never => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { to });
  }),
}));
vi.mock("next/navigation", () => navigation);

const api = vi.hoisted(() => {
  class UnauthorizedError extends Error {}
  class AccountErasedError extends UnauthorizedError {}
  class SessionExpiredError extends UnauthorizedError {}
  return { getMe: vi.fn(), UnauthorizedError, AccountErasedError, SessionExpiredError };
});
vi.mock("../lib/api/client", () => api);

import LoginPage from "../app/(auth)/login/page";

const NOTICE = "Your session ended after a long time. Sign in again.";

async function show(search: { erased?: string } = {}) {
  render(await LoginPage({ searchParams: Promise.resolve(search) }));
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

describe("the sign-in page after a session ran out", () => {
  it("shows the form, with a status that says the session ended", async () => {
    api.getMe.mockRejectedValue(new api.SessionExpiredError("ended"));

    await show();

    expect(screen.getByRole("status").textContent).toBe(NOTICE);
    expect(screen.getByRole("form", { name: "sign-in" })).toBeTruthy();
    expect(navigation.redirect).not.toHaveBeenCalled();
  });

  it("does not redirect, so there is no loop between the page and the sign-in", async () => {
    api.getMe.mockRejectedValue(new api.SessionExpiredError("ended"));

    await show();

    expect(navigation.redirect).not.toHaveBeenCalled();
  });

  it("shows no such notice for a plain unauthenticated visitor", async () => {
    api.getMe.mockRejectedValue(new api.UnauthorizedError("no session"));

    await show();

    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("form", { name: "sign-in" })).toBeTruthy();
  });

  it("still sends a live session to the dashboard", async () => {
    api.getMe.mockResolvedValue({});

    await expect(show()).rejects.toMatchObject({ to: "/payments" });
  });

  it("still sends an account whose erasure stopped half way to the account page", async () => {
    api.getMe.mockRejectedValue(new api.AccountErasedError("erased"));

    await expect(show()).rejects.toMatchObject({ to: "/account" });
  });

  it("lets any other failure through instead of showing the form", async () => {
    api.getMe.mockRejectedValue(new Error("api down"));

    await expect(show()).rejects.toThrow("api down");
  });
});
