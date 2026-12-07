import { expect, test } from "@playwright/test";
import { signIn } from "./account";

test("the desk works on a phone: menu, events drawer, two-column KPIs", async ({ page }) => {
  await signIn(page, "admin@credpronto.com", "/admin/ops");
  const desk = page.getByTestId("ops-desk");
  await expect(desk).toBeVisible();

  // Nothing spills past the edge of the screen.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  const tiles = page.getByTestId("ops-kpis").locator(".ops-kpi");
  const first = await tiles.nth(0).boundingBox();
  const second = await tiles.nth(1).boundingBox();
  const third = await tiles.nth(2).boundingBox();
  expect(first && second && third).toBeTruthy();
  expect(second!.y).toBe(first!.y);
  expect(third!.y).toBeGreaterThan(first!.y);

  // The sidebar is a menu.
  await expect(desk.locator(".ops-side")).not.toBeInViewport();
  await page.getByTestId("ops-menu").click();
  await expect(desk.locator(".ops-side")).toBeInViewport();
  await desk.locator(".ops-nav").getByRole("button", { name: /Shipping/ }).click();
  await expect(desk.getByRole("heading", { level: 1 })).toContainText("Shipping");
  await expect(desk.locator(".ops-side")).not.toBeInViewport();

  // The live events are a drawer, and the tabs still work.
  await page.getByTestId("ops-feed-button").click();
  await expect(desk.locator(".ops-events")).toBeInViewport();
  await desk.getByRole("button", { name: "Close live events" }).click();
  await desk.getByRole("tab", { name: "Recipe" }).click();
  await expect(page.getByTestId("ops-big-picture")).toBeVisible();
  await expect(desk.getByRole("switch", { name: "Live feed" })).toBeVisible();
});
