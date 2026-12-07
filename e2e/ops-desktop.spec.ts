import { expect, test } from "@playwright/test";
import { signIn } from "./account";

test("a customer cannot open the Agent Ops desk", async ({ page }) => {
  await signIn(page, "maria.ruiz@email.com", "/admin/ops");
  await expect(page.getByTestId("forbidden")).toBeVisible();
  await expect(page.getByTestId("ops-desk")).toHaveCount(0);
  const response = await page.request.get("/api/admin/ops/state");
  expect(response.status()).toBe(403);
});

test("staff open the desk from the admin menu and see every section, with no made-up data", async ({ page }) => {
  await signIn(page, "admin@credpronto.com", "/admin");
  await page.getByRole("link", { name: "Agent Ops" }).click();
  await expect(page).toHaveURL(/\/admin\/ops$/);
  const desk = page.getByTestId("ops-desk");
  await expect(desk).toBeVisible();

  // The sidebar lists the sections in their groups and can be searched.
  for (const name of ["Overview", "Marketing", "Inbound", "Outbound", "Orders", "Translation", "QA & Review", "Shipping", "Support", "Corrections", "Learning", "Recipe"]) {
    await expect(desk.locator(".ops-nav").getByRole("button", { name, exact: false }).first()).toBeVisible();
  }
  await desk.locator(".ops-search input").fill("ship");
  await expect(desk.locator(".ops-nav-item")).toHaveCount(1);
  await desk.locator(".ops-search input").fill("");

  // Six KPI tiles, ten function cards, and an honest empty feed.
  await expect(page.getByTestId("ops-kpis").locator(".ops-kpi")).toHaveCount(6);
  await expect(page.getByTestId("ops-functions").locator(".ops-fn")).toHaveCount(10);
  await expect(page.getByTestId("ops-setup-notice")).toContainText("Agent Ops tables are not in the database yet");
  await expect(desk).not.toContainText("SAMPLE DATA");
  await expect(desk).not.toContainText("Jane Doe");

  // A function card opens its section. The address remembers it.
  await page.getByTestId("ops-functions").getByRole("button", { name: /QA & Review/ }).click();
  await expect(page).toHaveURL(/#live\/qa$/);
  await expect(desk.getByRole("heading", { level: 1 })).toContainText("QA & Review");
  await expect(desk.getByRole("link", { name: "Open the Certification page" })).toHaveAttribute("href", "/admin/certification");

  // Recipe shows the big picture and a card for every agent.
  await desk.getByRole("tab", { name: "Recipe" }).click();
  await expect(page).toHaveURL(/#recipe$/);
  await expect(page.getByTestId("ops-big-picture")).toContainText("Both lanes end in a paid order");
  await expect(desk.locator(".ops-agent")).toHaveCount(31);

  await desk.getByRole("tab", { name: "Agents" }).click();
  await expect(desk.locator(".ops-agent")).toHaveCount(31);

  // The live feed can be paused.
  const live = desk.getByRole("switch", { name: "Live feed" });
  await expect(live).toHaveAttribute("aria-checked", "true");
  await live.click();
  await expect(live).toHaveAttribute("aria-checked", "false");
  await expect(desk.locator(".ops-events .ops-live")).toHaveText("PAUSED");
});

test("the recipe address opens the Recipe tab directly", async ({ page }) => {
  await signIn(page, "admin@credpronto.com", "/admin");
  await expect(page.getByTestId("admin-orders")).toBeVisible();
  await page.goto("/admin/ops#recipe");
  await expect(page.getByTestId("ops-big-picture")).toBeVisible();
});

test("the public site offers the support chat and says so when it is unavailable", async ({ page }) => {
  await page.goto("/contact");
  await expect(page.getByTestId("contact-service")).toBeVisible();
  await page.getByTestId("support-chat-open").click();
  await page.getByTestId("support-chat-input").fill("How much is a translation?");
  await page.getByTestId("support-chat").getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByTestId("support-chat").getByRole("alert")).toContainText("Chat is not available right now");
});

test("settings lists the services to connect, with key fields that hide what is typed", async ({ page }) => {
  await signIn(page, "admin@credpronto.com", "/admin");
  await expect(page.getByTestId("admin-orders")).toBeVisible();
  await page.goto("/admin/settings");
  const settings = page.getByTestId("integration-settings");
  await expect(settings).toBeVisible();
  for (const id of ["anthropic", "shippo", "cart_reminders", "google_ads", "google_business", "x", "linkedin", "meta", "sms"]) {
    await expect(page.getByTestId(`integration-${id}`)).toBeVisible();
  }
  await expect(page.getByTestId("integration-anthropic").getByLabel("API key *")).toHaveAttribute("type", "password");
  await expect(page.getByTestId("integration-shippo").getByLabel("API token *")).toHaveAttribute("type", "password");
  await expect(page.getByTestId("integration-x")).toContainText("Not built yet");
  // Mock mode has no database, so the page says settings cannot be saved and the buttons are off.
  await expect(page.getByTestId("integration-tables-missing")).toBeVisible();
  await expect(page.getByTestId("integration-anthropic").getByRole("button", { name: "Save and check" })).toBeDisabled();
});
