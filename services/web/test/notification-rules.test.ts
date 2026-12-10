import { describe, expect, it } from "vitest";
import { describeNotification, unreadBadge } from "../lib/notification-rules";

const ENDPOINT = "c0a80001-1111-4111-8111-aaaaaaaaaa01";

describe("what a notification says and where it leads", () => {
  it("a finding leads to the review queue", () => {
    expect(describeNotification("review.opened", "5b1c0d2e-7a41-4c3b-9f10-2d6e8a4b7c01")).toEqual({
      text: expect.stringMatching(/failed here was paid at the provider/i),
      href: "/reviews",
    });
  });

  it("provider events set aside lead to the inbox", () => {
    expect(describeNotification("webhook.failed", "any").href).toBe("/inbox");
  });

  it("failed deliveries lead to the history of the endpoint they were for", () => {
    expect(describeNotification("delivery.failed", ENDPOINT)).toEqual({
      text: expect.stringMatching(/webhook endpoints failed/i),
      href: `/endpoints/${ENDPOINT}`,
    });
  });

  it.each(["x", "../../team", "https://evil.example/", `${ENDPOINT}/../..`, ""])(
    "makes no link from %j, which is not an id",
    (ref) => {
      expect(describeNotification("delivery.failed", ref).href).toBeUndefined();
    },
  );

  it("says a kind it does not know plainly, and leads nowhere", () => {
    expect(describeNotification("<script>alert(1)</script>", "x")).toEqual({
      text: "Something happened that this page does not describe yet.",
    });
  });
});

describe("the count on the navigation", () => {
  it.each([
    [0, undefined],
    [-3, undefined],
    [Number.NaN, undefined],
    [1.5, undefined],
    [1, "1"],
    [99, "99"],
    [100, "99+"],
  ])("%s is %j", (count, shown) => {
    expect(unreadBadge(count)).toBe(shown);
  });
});
