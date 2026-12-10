import { describe, expect, test, vi } from "vitest";
import { createLogSender, type EmailMessage } from "../src/worker/emails.ts";

const MESSAGE: EmailMessage = {
  id: "42",
  kind: "review.opened",
  ref: "5b1c0d2e-7a41-4c3b-9f10-2d6e8a4b7c01",
  merchantId: "00000000-0000-4000-8000-000000000001",
  userId: "11111111-1111-4111-8111-111111111111",
};

describe("the sender for a stack with no mail provider", () => {
  test("says logged, never sent, because nothing went to anybody", async () => {
    const outcome = await createLogSender().send(MESSAGE, () => {});

    expect(outcome).toBe("logged");
  });

  test("writes the e-mail's id and kind to the log and nothing about the person or the subject", async () => {
    const log = vi.fn();

    await createLogSender().send(MESSAGE, log);

    expect(log).toHaveBeenCalledTimes(1);
    const [detail, text] = log.mock.calls[0] as [Record<string, unknown>, string];
    expect(detail).toEqual({ email_id: "42", kind: "review.opened" });
    expect(text).toMatch(/not sent/i);
    expect(JSON.stringify(log.mock.calls)).not.toContain(MESSAGE.userId);
    expect(JSON.stringify(log.mock.calls)).not.toContain(MESSAGE.ref);
  });
});
