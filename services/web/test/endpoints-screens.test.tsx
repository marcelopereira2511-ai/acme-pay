// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: "a" }));
const actions = vi.hoisted(() => ({
  addEndpoint: vi.fn(),
  setEndpointEnabled: vi.fn(),
  rotateEndpointSecret: vi.fn(),
  removeEndpoint: vi.fn(),
  sendEndpointTest: vi.fn(),
  resendDelivery: vi.fn(),
}));
vi.mock("../lib/webhook-endpoint-actions", () => actions);

import { DeliveriesTable } from "../app/(app)/endpoints/[id]/deliveries-table";
import { AddEndpointForm } from "../app/(app)/endpoints/add-endpoint-form";
import { EndpointActions } from "../app/(app)/endpoints/endpoint-actions";
import { EndpointsStatus } from "../app/(app)/endpoints/endpoints-status";
import { EndpointsTable } from "../app/(app)/endpoints/endpoints-table";
import { SecretHolder } from "../app/(app)/endpoints/secret-holder";
import type { WebhookDelivery, WebhookEndpoint } from "../lib/api/types";

const MERCHANT = "00000000-0000-4000-8000-000000000001";
const SECRET = `whsec_${"Q".repeat(43)}=`;
const ENDPOINT: WebhookEndpoint = {
  id: "c0a80001-1111-4111-8111-aaaaaaaaaa01",
  url: "https://hooks.example.com/in/path-token-123",
  enabled: true,
  secret_version: 2,
  created_at: "2026-12-01T10:00:00.000Z",
};

function deferred<T>() {
  let settle: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

function liveRegion(): HTMLElement {
  const region = screen.getAllByRole("status").find((element) => element.tagName === "P");
  if (region === undefined) {
    throw new Error("no live region");
  }
  return region;
}

beforeEach(() => {
  for (const action of Object.values(actions)) {
    action.mockReset().mockResolvedValue({ done: true });
  }
});
afterEach(cleanup);

function renderForm(count = 1) {
  return render(
    <EndpointsStatus>
      <SecretHolder>
        <AddEndpointForm merchantId={MERCHANT} count={count} />
      </SecretHolder>
    </EndpointsStatus>,
  );
}

function renderTable(endpoints = [ENDPOINT]) {
  return render(
    <EndpointsStatus>
      <SecretHolder>
        <EndpointsTable endpoints={endpoints} merchantId={MERCHANT} />
      </SecretHolder>
    </EndpointsStatus>,
  );
}

describe("the form that adds an endpoint", () => {
  it("sends the address and shows the secret once, taking the focus, until it is dismissed", async () => {
    actions.addEndpoint.mockResolvedValue({
      done: true,
      secret: { endpointId: ENDPOINT.id, secret: SECRET, version: 1 },
    });
    renderForm();

    fireEvent.change(screen.getByLabelText(/address that receives/i), {
      target: { value: "https://hooks.example.com/in" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add endpoint" }));

    const notice = await screen.findByRole("region", {
      name: /signing secret for hooks\.example\.com/i,
    });
    expect(document.activeElement).toBe(notice);
    expect(notice.textContent).toContain(SECRET);
    expect(notice.textContent).toMatch(/will not be shown again/i);
    const data = actions.addEndpoint.mock.calls[0]?.[1] as FormData;
    expect(data.get("url")).toBe("https://hooks.example.com/in");
    expect((screen.getByLabelText(/address that receives/i) as HTMLInputElement).value).toBe("");
    expect(liveRegion().textContent).toMatch(/endpoint added/i);

    fireEvent.click(screen.getByRole("button", { name: "I have copied it" }));

    expect(screen.queryByRole("region")).toBeNull();
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it("keeps what was typed and says why, when the address is refused", async () => {
    actions.addEndpoint.mockResolvedValue({ error: "That address cannot be used." });
    renderForm();

    fireEvent.change(screen.getByLabelText(/address that receives/i), {
      target: { value: "https://10.0.0.1/hook" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add endpoint" }));

    expect((await screen.findByRole("alert")).textContent).toMatch(/cannot be used/i);
    expect((screen.getByLabelText(/address that receives/i) as HTMLInputElement).value).toBe(
      "https://10.0.0.1/hook",
    );
    expect(screen.queryByRole("region")).toBeNull();
    fireEvent.change(screen.getByLabelText(/address that receives/i), { target: { value: "x" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each(["", "   ", "hooks", "https://a b"])("asks the API nothing for %j", (text) => {
    renderForm();

    fireEvent.change(screen.getByLabelText(/address that receives/i), { target: { value: text } });
    fireEvent.click(screen.getByRole("button", { name: "Add endpoint" }));

    expect(screen.getByRole("alert").textContent).toMatch(/starting with https/i);
    expect(actions.addEndpoint).not.toHaveBeenCalled();
  });

  it("sends once for a double click, and shows the button busy, not off, while it waits", async () => {
    const answer = deferred<{ done: boolean }>();
    actions.addEndpoint.mockReturnValue(answer.promise);
    renderForm();
    fireEvent.change(screen.getByLabelText(/address that receives/i), {
      target: { value: "https://hooks.example.com/in" },
    });
    const button = screen.getByRole("button", { name: "Add endpoint" });

    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.submit(button.closest("form") as HTMLFormElement);

    await waitFor(() => expect(screen.getByRole("button", { name: /adding/i })).toBeTruthy());
    expect(actions.addEndpoint).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /adding/i }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    expect((screen.getByRole("button", { name: /adding/i }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    await act(async () => answer.settle({ done: true }));
  });

  it("at five endpoints says so and does not ask", () => {
    renderForm(5);

    expect(screen.getByText(/the most there can be/i)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/address that receives/i), {
      target: { value: "https://hooks.example.com/in" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add endpoint" }));

    expect(actions.addEndpoint).not.toHaveBeenCalled();
  });
});

describe("the list of endpoints", () => {
  it("shows each address, whether it is on, and the version of its secret, never a secret", () => {
    renderTable([
      ENDPOINT,
      { ...ENDPOINT, id: "x2", enabled: false, secret_version: 1, url: "https://b.example.org/" },
    ]);

    expect(screen.getByText("https://hooks.example.com/in/path-token-123")).toBeTruthy();
    expect(screen.getByText("On")).toBeTruthy();
    expect(screen.getByText("Off")).toBeTruthy();
    expect(screen.getByText("version 2")).toBeTruthy();
    expect(screen.getByText("version 1")).toBeTruthy();
    expect(document.body.textContent).not.toContain("whsec_");
    expect(
      screen.getByRole("link", { name: "History of hooks.example.com" }).getAttribute("href"),
    ).toBe(`/endpoints/${ENDPOINT.id}`);
  });

  it("sends a test, and turns an endpoint off or on, saying so", async () => {
    renderTable([ENDPOINT]);

    fireEvent.click(screen.getByRole("button", { name: "Send test to hooks.example.com" }));
    await waitFor(() =>
      expect(actions.sendEndpointTest).toHaveBeenCalledWith(MERCHANT, ENDPOINT.id),
    );
    await waitFor(() => expect(liveRegion().textContent).toMatch(/test delivery .* queued/i));

    fireEvent.click(screen.getByRole("button", { name: "Turn off hooks.example.com" }));
    await waitFor(() =>
      expect(actions.setEndpointEnabled).toHaveBeenCalledWith(MERCHANT, ENDPOINT.id, false),
    );
  });

  it("sends a change once for a double click, and shows the row busy and not off while it waits", async () => {
    const answer = deferred<{ done: boolean }>();
    actions.sendEndpointTest.mockReturnValue(answer.promise);
    renderTable([ENDPOINT]);
    const button = screen.getByRole("button", {
      name: "Send test to hooks.example.com",
    });

    fireEvent.click(button);
    fireEvent.click(button);

    await waitFor(() => expect(button.getAttribute("aria-disabled")).toBe("true"));
    expect(actions.sendEndpointTest).toHaveBeenCalledTimes(1);
    expect((button as HTMLButtonElement).disabled).toBe(false);
    await act(async () => answer.settle({ done: true }));
    await waitFor(() => expect(button.getAttribute("aria-disabled")).toBe("false"));
  });

  it("asks before it rotates: the focus is on the question, Escape and Cancel put it back", async () => {
    renderTable([ENDPOINT]);

    fireEvent.click(screen.getByRole("button", { name: "Rotate secret of hooks.example.com" }));
    const confirm = screen.getByRole("button", {
      name: "Rotate: confirm for hooks.example.com",
    });
    expect(document.activeElement).toBe(confirm);
    expect(screen.getByText(/stops working at once/i)).toBeTruthy();
    expect(actions.rotateEndpointSecret).not.toHaveBeenCalled();

    fireEvent.keyDown(confirm, { key: "Escape" });
    const again = screen.getByRole("button", { name: "Rotate secret of hooks.example.com" });
    expect(document.activeElement).toBe(again);

    fireEvent.click(again);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(actions.rotateEndpointSecret).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Rotate secret of hooks.example.com" }),
    );
  });

  it("rotates after the answer 'yes', and shows the new secret once, saying the old one is gone", async () => {
    actions.rotateEndpointSecret.mockResolvedValue({
      done: true,
      secret: { endpointId: ENDPOINT.id, secret: SECRET, version: 3 },
    });
    renderTable([ENDPOINT]);

    fireEvent.click(screen.getByRole("button", { name: "Rotate secret of hooks.example.com" }));
    fireEvent.click(screen.getByRole("button", { name: "Rotate: confirm for hooks.example.com" }));

    const notice = await screen.findByRole("region", { name: /version 3/i });
    expect(notice.textContent).toContain(SECRET);
    expect(notice.textContent).toMatch(/previous secret has stopped working/i);
    expect(actions.rotateEndpointSecret).toHaveBeenCalledWith(MERCHANT, ENDPOINT.id);
  });

  it("removes only after the answer 'yes'", async () => {
    renderTable([ENDPOINT]);

    fireEvent.click(screen.getByRole("button", { name: "Remove hooks.example.com" }));
    expect(actions.removeEndpoint).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remove: confirm for hooks.example.com" }));

    await waitFor(() => expect(actions.removeEndpoint).toHaveBeenCalledWith(MERCHANT, ENDPOINT.id));
    await waitFor(() => expect(liveRegion().textContent).toMatch(/removed/i));
  });

  it("says what was refused, under the row, and does not claim it was done", async () => {
    actions.sendEndpointTest.mockResolvedValue({
      error: "This endpoint already has too many deliveries waiting.",
    });
    renderTable([ENDPOINT]);

    fireEvent.click(screen.getByRole("button", { name: "Send test to hooks.example.com" }));

    expect((await screen.findByRole("alert")).textContent).toMatch(/too many deliveries/i);
    expect(liveRegion().textContent ?? "").not.toMatch(/queued/i);
  });
});

const DELIVERIES: WebhookDelivery[] = [
  {
    id: "d0a80001-0000-4000-8000-000000000001",
    event_type: "payment.paid",
    status: "delivered",
    attempts: 1,
    last_status: 200,
    last_failure: null,
    next_attempt_at: "2026-12-09T10:00:00.000Z",
    created_at: "2026-12-09T10:00:00.000Z",
    delivered_at: "2026-12-09T10:00:01.000Z",
    resent_from: null,
  },
  {
    id: "d0a80002-0000-4000-8000-000000000002",
    event_type: "refund.succeeded",
    status: "failed",
    attempts: 8,
    last_status: 503,
    last_failure: "http_status",
    next_attempt_at: "2026-12-09T10:00:00.000Z",
    created_at: "2026-12-09T09:00:00.000Z",
    delivered_at: null,
    resent_from: "d0a80009-0000-4000-8000-000000000009",
  },
  {
    id: "d0a80003-0000-4000-8000-000000000003",
    event_type: "payment.paid",
    status: "pending",
    attempts: 0,
    last_status: null,
    last_failure: null,
    next_attempt_at: "2026-12-09T10:00:00.000Z",
    created_at: "2026-12-09T08:00:00.000Z",
    delivered_at: null,
    resent_from: null,
  },
];

describe("the history of an endpoint", () => {
  function renderHistory() {
    return render(
      <EndpointsStatus>
        <DeliveriesTable deliveries={DELIVERIES} merchantId={MERCHANT} endpointId={ENDPOINT.id} />
      </EndpointsStatus>,
    );
  }

  it("says what came of each delivery in words, with the receiver's status and no body", () => {
    renderHistory();

    expect(screen.getByText("Accepted")).toBeTruthy();
    expect(screen.getByText("The receiver answered with an error")).toBeTruthy();
    expect(screen.getByText("Waiting")).toBeTruthy();
    expect(screen.getByText("200")).toBeTruthy();
    expect(screen.getByText("503")).toBeTruthy();
    expect(screen.getByText(/resend of d0a80009/)).toBeTruthy();
    expect(screen.getByText("Delivered")).toBeTruthy();
    expect(screen.getByText("Failed")).toBeTruthy();
    expect(screen.getByText("Pending")).toBeTruthy();
  });

  it("offers a resend for a delivery that is done and not for one that is waiting", async () => {
    renderHistory();

    expect(screen.getAllByRole("button", { name: /resend/i })).toHaveLength(2);
    fireEvent.click(
      screen.getByRole("button", { name: /resend refund\.succeeded delivery d0a80002/i }),
    );

    await waitFor(() =>
      expect(actions.resendDelivery).toHaveBeenCalledWith(MERCHANT, ENDPOINT.id, DELIVERIES[1]?.id),
    );
    await waitFor(() => expect(liveRegion().textContent).toMatch(/queued to be sent again/i));
  });

  it("shows a failure word it does not know as a plain failure, never as written", () => {
    render(
      <EndpointsStatus>
        <DeliveriesTable
          deliveries={[
            { ...DELIVERIES[1], last_failure: "<img src=x onerror=alert(1)>" } as WebhookDelivery,
          ]}
          merchantId={MERCHANT}
          endpointId={ENDPOINT.id}
        />
      </EndpointsStatus>,
    );

    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText("Failed", { selector: "td" })).toBeTruthy();
  });
});

describe("where the focus goes", () => {
  it("to the field for a new address when the secret is dismissed, so the keyboard keeps its place", async () => {
    actions.addEndpoint.mockResolvedValue({
      done: true,
      secret: { endpointId: ENDPOINT.id, secret: SECRET, version: 1 },
    });
    renderForm();
    fireEvent.change(screen.getByLabelText(/address that receives/i), {
      target: { value: "https://hooks.example.com/in" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add endpoint" }));
    await screen.findByRole("region", { name: /signing secret/i });

    fireEvent.click(screen.getByRole("button", { name: "I have copied it" }));

    expect(document.activeElement).toBe(screen.getByLabelText(/address that receives/i));
  });

  it("to the field for a new address when the last endpoint is removed and no table is left", async () => {
    render(
      <EndpointsStatus>
        <SecretHolder>
          <AddEndpointForm merchantId={MERCHANT} count={0} />
          <EndpointActions merchantId={MERCHANT} endpoint={ENDPOINT} />
        </SecretHolder>
      </EndpointsStatus>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Remove hooks.example.com" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove: confirm for hooks.example.com" }));

    await waitFor(() => expect(actions.removeEndpoint).toHaveBeenCalled());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText(/address that receives/i)),
    );
  });

  it("says so when a second change is asked for while one is out, and starts nothing", async () => {
    const answer = deferred<{ done: boolean }>();
    actions.sendEndpointTest.mockReturnValue(answer.promise);
    renderTable([ENDPOINT]);

    fireEvent.click(screen.getByRole("button", { name: "Send test to hooks.example.com" }));
    fireEvent.click(screen.getByRole("button", { name: "Turn off hooks.example.com" }));

    await waitFor(() => expect(liveRegion().textContent).toMatch(/another change is being made/i));
    expect(actions.setEndpointEnabled).not.toHaveBeenCalled();
    await act(async () => answer.settle({ done: true }));
  });
});
