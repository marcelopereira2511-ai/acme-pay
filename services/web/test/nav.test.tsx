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
  it.each(["owner", "admin"] as const)("shows Team and Audit log to %s", (role) => {
    render(<Nav role={role} />);

    expect(names()).toEqual(["Payments", "Webhooks", "Agent evals", "Team", "Audit log"]);
  });

  it.each(["developer", "analyst", "support"] as const)(
    "does not offer Team or Audit log to %s, whom the API would refuse",
    (role) => {
      render(<Nav role={role} />);

      expect(names()).toEqual(["Payments", "Webhooks", "Agent evals"]);
    },
  );
});
