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
        "Webhooks",
        "Endpoints",
        "Review queue",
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

      expect(names()).toEqual(["Payments", "Webhooks", "Review queue", "Agent evals"]);
    },
  );

  it.each(["developer", "support"] as const)(
    "does not offer the endpoints, the review queue, Team or Audit log to %s, whom the API would refuse",
    (role) => {
      render(<Nav role={role} />);

      expect(names()).toEqual(["Payments", "Webhooks", "Agent evals"]);
    },
  );
});
