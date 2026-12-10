import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

// Every screen of the preview build, checked by axe for WCAG 2.0 and 2.1, levels A
// and AA, in light and in dark (the two Playwright projects). A violation fails the
// test with axe's own description of what and where.
const SCREENS = [
  { name: "sign-in", path: "/login" },
  { name: "forgot password", path: "/forgot-password" },
  { name: "choose a new password", path: "/reset-password" },
  { name: "change password", path: "/account/password" },
  { name: "payments", path: "/payments" },
  { name: "notifications", path: "/notifications" },
  { name: "payment detail", path: "/payments/pay-paid-refunded" },
  { name: "webhook inbox", path: "/inbox" },
  { name: "review queue", path: "/reviews" },
  { name: "balance", path: "/balance" },
  { name: "disputes", path: "/disputes" },
  { name: "webhook endpoints", path: "/endpoints" },
  { name: "webhook endpoint history", path: "/endpoints/c0a80001-1111-4111-8111-aaaaaaaaaa01" },
  { name: "support assistant", path: "/support" },
  { name: "ask the data", path: "/reports" },
  { name: "agent evals", path: "/evals" },
  { name: "team", path: "/team" },
  { name: "invitations", path: "/invitations" },
  { name: "welcome", path: "/welcome" },
  { name: "audit log", path: "/audit" },
  { name: "account", path: "/account" },
  { name: "recovery codes", path: "/account/recovery-codes" },
  { name: "recover authenticator", path: "/recover-authenticator" },
  { name: "not found", path: "/payments/no-such-payment" },
];

async function violations(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  return results.violations.map((v) => ({
    rule: v.id,
    impact: v.impact,
    nodes: v.nodes.map((n) => n.target.join(" ")).slice(0, 3),
  }));
}

for (const screen of SCREENS) {
  test(`${screen.name} has no WCAG A or AA violation`, async ({ page }) => {
    await page.goto(screen.path);
    await page.waitForLoadState("networkidle");

    expect(await violations(page)).toEqual([]);
  });
}

test("the first Tab reaches the skip link, which moves focus to the content", async ({ page }) => {
  await page.goto("/payments");
  await page.keyboard.press("Tab");

  const skip = page.getByRole("link", { name: "Skip to content" });
  await expect(skip).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#main$/);
});

test("every payment in the list is reachable by keyboard and named", async ({ page }) => {
  await page.goto("/payments");

  const links = page.getByRole("table").getByRole("link");
  const count = await links.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i += 1) {
    await expect(links.nth(i)).toHaveAccessibleName(/.+/);
  }
});

test("every copy button's name begins with the text it shows (WCAG 2.5.3)", async ({ page }) => {
  await page.goto("/inbox");
  const buttons = page.getByRole("button", { name: /, copy/ });
  const count = await buttons.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i += 1) {
    const shown = ((await buttons.nth(i).locator(".mono").textContent()) ?? "").trim();
    const name = (await buttons.nth(i).getAttribute("aria-label")) ?? "";
    expect(name.startsWith(shown)).toBe(true);
  }
});

test("the refund dialog opens and closes from the keyboard, and gives focus back", async ({
  page,
}) => {
  await page.goto("/payments/pay-paid-refunded");
  // Until the page has hydrated, a key press reaches a button with no handler yet.
  await page.waitForLoadState("networkidle");
  const open = page.getByRole("button", { name: "Refund", exact: true });
  await open.focus();
  await page.keyboard.press("Enter");

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  expect(await violations(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
});

test("the remove-member dialog opens and closes from the keyboard, and gives focus back", async ({
  page,
}) => {
  await page.goto("/team");
  // Until the page has hydrated, a key press reaches a button with no handler yet.
  await page.waitForLoadState("networkidle");
  const open = page.getByRole("button", { name: /^Remove member/ }).first();
  await open.focus();
  await page.keyboard.press("Enter");

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  expect(await violations(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
});

test("the account menu opens from the keyboard and closes with Escape", async ({ page }) => {
  await page.goto("/payments");
  await page.waitForLoadState("networkidle");
  // The account menu's button is named by who is signed in and where.
  const menu = page.getByRole("button", { name: /Demo Merchant/ });
  await menu.focus();
  await page.keyboard.press("Enter");

  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(menu).toBeFocused();
});
