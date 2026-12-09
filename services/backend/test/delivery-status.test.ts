import { describe, expect, test } from "vitest";
import { storableStatus } from "../src/worker/deliveries.ts";

// The table keeps a status only if it is a real HTTP one (100 to 599). A receiver can answer
// anything the parser reads, up to 999, and that must be a failure with no status, never a
// number the table refuses.
describe("the status a delivery keeps", () => {
  test.each([100, 200, 204, 302, 404, 500, 599])("keeps %i", (status) => {
    expect(storableStatus(status)).toBe(status);
  });

  test.each([undefined, 0, 1, 99, 600, 700, 999, -1, 1000])("keeps nothing for %s", (status) => {
    expect(storableStatus(status)).toBeNull();
  });
});
