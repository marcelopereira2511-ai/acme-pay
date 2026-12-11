import { expect, test } from "@playwright/test";

// A phone is about 375 CSS pixels wide. These run in the two Playwright projects (light and dark),
// on the preview build, with that width.
test.use({ viewport: { width: 375, height: 812 } });

// The navigation once shared one line with the brand and the account and was left with 2 pixels
// there, so a person on a phone could not leave the first screen (found in the cloud on
// 2026-12-11). It sits on a line of its own, as wide as the screen, and scrolls sideways.
test("the navigation is as wide as the screen and reaches every screen", async ({ page }) => {
  await page.goto("/payments");
  await page.waitForLoadState("networkidle");

  const nav = page.getByRole("navigation", { name: "Main" });
  const box = await nav.boundingBox();
  expect(box?.width ?? 0).toBeGreaterThan(300);

  const last = nav.getByRole("link", { name: "Audit log" });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await last.click();
  // `next dev` compiles a route the first time it is asked for.
  await expect(page).toHaveURL(/\/audit$/, { timeout: 30_000 });
});

// The brand and the account share the first line and both stay on the screen, even with a
// merchant name much longer than the one of the sample data.
test("a long merchant name is cut and does not stretch the page", async ({ page }) => {
  await page.goto("/payments");
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => {
    const name = document.querySelector("aside [class*='__name']");
    if (name) {
      name.textContent = "A merchant with a very long trading name that goes on and on and on";
    }
  });

  const trigger = page.locator("aside button").first();
  const box = await trigger.boundingBox();
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(375);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

// A table scrolls inside its own box; the page itself never scrolls sideways.
const SCREENS = [
  "/login",
  "/payments",
  "/payments/pay-paid-refunded",
  "/balance",
  "/disputes",
  "/notifications",
  "/inbox",
  "/reviews",
  "/endpoints",
  "/support",
  "/reports",
  "/evals",
  "/team",
  "/audit",
  "/account",
];

for (const path of SCREENS) {
  test(`${path} does not scroll sideways on a phone`, async ({ page }) => {
    await page.goto(path);
    await page.waitForLoadState("networkidle");

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );

    expect(overflow).toBeLessThanOrEqual(0);
  });
}
