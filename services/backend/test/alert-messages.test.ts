import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { ALERT_MESSAGES } from "../src/shared/alert-messages.ts";

const MONITORING = new URL("../../../infra/terraform/modules/monitoring/main.tf", import.meta.url);

describe("alerts in the cloud", () => {
  test("every message an alert matches is one the code logs, word for word (F8)", () => {
    const terraform = readFileSync(MONITORING, "utf8");

    for (const message of Object.values(ALERT_MESSAGES)) {
      expect(terraform).toContain(`"${message}"`);
    }
  });
});
