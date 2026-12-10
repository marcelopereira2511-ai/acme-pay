// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: "a" }));
vi.mock("next/navigation", () => ({ usePathname: () => "/payments" }));

import { Nav } from "../components/shell/Nav";

afterEach(cleanup);

function names(): string[] {
  return screen.getAllByRole("link").map((link) => link.textContent ?? "");
}

describe("the main navigation", () => {
  it.each(["owner", "admin"] as const)(
    "shows the endpoints, the review queue, Team and Audit log to %s",
    (role) => {
      render(<Nav role={role} />);

      expect(names()).toEqual([
        "Payments",
        "Notifications",
        "Webhooks",
        "Endpoints",
        "Review queue",
        "Support assistant",
        "Ask the data",
        "Agent evals",
        "Team",
        "Audit log",
      ]);
    },
  );

  it.each(["analyst"] as const)(
    "shows %s the review queue, and not the endpoints, Team or Audit log",
    (role) => {
      render(<Nav role={role} />);

      expect(names()).toEqual([
        "Payments",
        "Notifications",
        "Webhooks",
        "Review queue",
        "Support assistant",
        "Ask the data",
        "Agent evals",
      ]);
    },
  );

  it.each(["developer", "support"] as const)(
    "does not offer the endpoints, the review queue, Team or Audit log to %s, whom the API would refuse",
    (role) => {
      render(<Nav role={role} />);

      expect(names()).toEqual([
        "Payments",
        "Notifications",
        "Webhooks",
        "Support assistant",
        "Ask the data",
        "Agent evals",
      ]);
    },
  );
});

// The role is a prop here and not an ARIA role: spread, so the linter does not read it as one.
function navFor(role: "owner" | "support", unread: number) {
  return { role, unread };
}

describe("the count of notifications that are unread", () => {
  it("shows nothing when there are none", () => {
    render(<Nav {...navFor("owner", 0)} />);

    expect(screen.getByRole("link", { name: "Notifications" })).toBeTruthy();
  });

  it("shows the count, said as unread to a screen reader, on the Notifications link only", () => {
    render(<Nav {...navFor("owner", 3)} />);

    expect(screen.getByRole("link", { name: "Notifications 3 unread" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Payments" })).toBeTruthy();
  });

  it("stops at 99+", () => {
    render(<Nav {...navFor("support", 100)} />);

    expect(screen.getByRole("link", { name: "Notifications 99+ unread" })).toBeTruthy();
  });
});
