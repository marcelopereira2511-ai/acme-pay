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

// WCAG 2.2, criterion 2.5.8: a target is at least 24 by 24 CSS pixels. A link inside a sentence is
// exempt (the criterion's "inline" case), so a link whose own paragraph holds other text is skipped;
// everything else that can be pressed must be big enough, on a phone, on every screen that has any.
const TARGET_SCREENS = [
  "/payments",
  "/payments/pay-paid-refunded",
  "/balance",
  "/disputes",
  "/notifications",
  "/inbox",
  "/reviews",
  "/endpoints",
  "/endpoints/c0a80001-1111-4111-8111-aaaaaaaaaa01",
  "/team",
  "/audit",
  "/account",
  "/account/password",
  "/account/recovery-codes",
  "/invitations",
  "/support",
  "/reports",
  "/evals",
];
const MIN_TARGET = 24;

for (const path of TARGET_SCREENS) {
  test(`${path} has no touch target under 24 pixels`, async ({ page }) => {
    await page.goto(path);
    await page.waitForLoadState("networkidle");

    const small = await page.evaluate((min) => {
      const found: string[] = [];
      const candidates = document.querySelectorAll<HTMLElement>(
        "main a[href], main button, aside button, nav a[href], main select, main summary, main label:has(input[type=checkbox]), main label:has(input[type=radio])",
      );
      for (const element of candidates) {
        const rect = element.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        if (element.closest(".sr-only") !== null) continue;
        if (element.getAttribute("aria-hidden") === "true") continue;
        const inSentence =
          element.tagName === "A" &&
          element.parentElement?.tagName === "P" &&
          (element.parentElement.textContent ?? "").trim() !== (element.textContent ?? "").trim();
        if (inSentence) continue;
        if (rect.width < min || rect.height < min) {
          const label = (element.textContent ?? "").trim().slice(0, 30) || element.className;
          found.push(
            `${element.tagName.toLowerCase()} "${label}" ${Math.round(rect.width)}x${Math.round(rect.height)}`,
          );
        }
      }
      return found;
    }, MIN_TARGET);

    expect(small).toEqual([]);
  });
}

// What a keyboard reaches first is what is first on the screen (WCAG 2.4.3): under 900 pixels the
// account used to sit above the navigation on the screen while the keyboard reached the navigation
// first. The header's own controls, taken in markup order, never go back up the page.
test("the header's controls are reached in the order they appear on a phone", async ({ page }) => {
  await page.goto("/payments");
  await page.waitForLoadState("networkidle");

  const positions = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("aside a[href], aside button")]
      .filter((element) => element.getBoundingClientRect().height > 0)
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          name: (element.textContent ?? "").trim().slice(0, 20),
          top: rect.top,
          left: rect.left,
        };
      }),
  );

  expect(positions.length).toBeGreaterThan(3);
  for (let index = 1; index < positions.length; index += 1) {
    const before = positions[index - 1];
    const here = positions[index];
    if (before === undefined || here === undefined) {
      continue;
    }
    const goesBackUp = here.top < before.top - 2;
    const goesLeftOnTheSameLine = Math.abs(here.top - before.top) <= 2 && here.left < before.left;
    expect(goesBackUp || goesLeftOnTheSameLine, `${before.name} then ${here.name}`).toBe(false);
  }
});
