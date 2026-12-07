import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeStore } from "./__fixtures__/fake-db";

const email = vi.hoisted(() => ({ sendPlainEmail: vi.fn() }));
vi.mock("@/lib/orders/email", () => ({ sendPlainEmail: email.sendPlainEmail, accountLink: () => "https://credpronto.test/sign-in" }));
vi.mock("@/lib/orders/storage", () => ({ serviceDb: () => currentDb }));

import { decideApproval } from "./approvals";
import { syncCartLeads } from "./carts";
import { INTEGRATIONS } from "./integration-catalog";
import { testIntegration } from "./integration-tests";
import { decryptSecrets, encryptSecrets, integrationViews, loadIntegration, removeIntegration, saveIntegration } from "./integrations";
import { draft, forgetClaudeKey } from "./model";
import { buyLabel, ratesForOrder, refreshTracking } from "./shippo";
import { z } from "zod";

const staff = { userId: "11111111-1111-4111-8111-111111111111", name: "reviewer@example.test" };
const NOW = new Date("2026-12-06T22:45:00.000Z");
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

let store: FakeStore;
let db: FakeStore["db"];
let currentDb: FakeStore["db"];
const fetchMock = vi.fn();

function reply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

beforeEach(() => {
  process.env.OPS_SECRETS_KEY = "test-secret";
  store = new FakeStore();
  db = store.db;
  currentDb = db;
  forgetClaudeKey();
  email.sendPlainEmail.mockReset().mockResolvedValue({ sent: true, skipped: false });
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const shippoValues = {
  apiToken: "shippo_test_abcdef1234",
  fromName: "CredPronto",
  fromStreet1: "1 Test Way",
  fromCity: "Sacramento",
  fromState: "CA",
  fromZip: "95833",
  fromPhone: "5550100",
  fromEmail: "ship@example.test",
};

describe("stored keys", () => {
  it("encrypts keys and reads them back only with the server key", () => {
    const stored = encryptSecrets({ apiKey: "sk-ant-secret-value" });
    expect(stored).not.toContain("sk-ant-secret-value");
    expect(decryptSecrets(stored)).toEqual({ apiKey: "sk-ant-secret-value" });
    process.env.OPS_SECRETS_KEY = "another";
    expect(() => decryptSecrets(stored)).toThrow("Enter them again");
  });

  it("never sends a key to the page, only its last four characters", async () => {
    await saveIntegration(db, "anthropic", { apiKey: "sk-ant-secret-value-9876", model: "" }, staff);
    const row = store.rows("ops_integrations")[0];
    expect(JSON.stringify(row)).not.toContain("sk-ant-secret-value-9876");
    const views = await integrationViews(db);
    const view = views.items.find((item) => item.id === "anthropic")!;
    expect(view.configured).toBe(true);
    expect(view.keys).toEqual({ apiKey: "ends in 9876" });
    expect(JSON.stringify(views)).not.toContain("sk-ant-secret");
  });

  it("keeps the stored key when the field is left blank, and requires required fields", async () => {
    await saveIntegration(db, "shippo", shippoValues, staff);
    await saveIntegration(db, "shippo", { ...shippoValues, apiToken: "", fromCity: "Roseville" }, staff);
    const stored = await loadIntegration(db, "shippo");
    expect(stored?.secrets.apiToken).toBe("shippo_test_abcdef1234");
    expect(stored?.config.fromCity).toBe("Roseville");
    await expect(saveIntegration(db, "shippo", { ...shippoValues, fromZip: "" }, staff)).rejects.toThrow("ZIP code is required");
    await expect(saveIntegration(db, "x", {}, staff)).rejects.toThrow("not built yet");
    await removeIntegration(db, "shippo");
    expect(await loadIntegration(db, "shippo")).toBeNull();
  });

  it("lists every service, with the unbuilt ones marked", () => {
    expect(INTEGRATIONS.filter((item) => item.available).map((item) => item.id)).toEqual(["anthropic", "shippo", "cart_reminders", "google_ads", "google_business"]);
    expect(INTEGRATIONS.filter((item) => !item.available).every((item) => item.fields.length === 0)).toBe(true);
  });
});

describe("Claude key", () => {
  it("checks the key against the model list without sending a prompt", async () => {
    await saveIntegration(db, "anthropic", { apiKey: "sk-ant-x", model: "" }, staff);
    fetchMock.mockResolvedValueOnce(reply({ data: [{ id: "claude-sonnet-5-5" }] }));
    expect(await testIntegration(db, "anthropic")).toEqual({ ok: true, message: "Connected. The agents will use claude-sonnet-5-5." });
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.anthropic.com/v1/models?limit=100");
    expect(fetchMock.mock.calls[0][1].headers["x-api-key"]).toBe("sk-ant-x");

    fetchMock.mockResolvedValueOnce(reply({ error: { message: "invalid x-api-key" } }, 401));
    const failed = await testIntegration(db, "anthropic");
    expect(failed.ok).toBe(false);
    expect(failed.message).toContain("invalid x-api-key");
    expect(store.rows("ops_integrations")[0]).toMatchObject({ test_ok: false });
  });

  it("drafts through the Claude API with the stored key and checks the answer against the schema", async () => {
    await saveIntegration(db, "anthropic", { apiKey: "sk-ant-x", model: "claude-haiku-5-5" }, staff);
    forgetClaudeKey();
    fetchMock.mockResolvedValueOnce(reply({ content: [{ type: "tool_use", input: { score: 80 } }], usage: { input_tokens: 12, output_tokens: 5 } }));
    const result = await draft(z.object({ score: z.number() }), "system", "prompt");
    expect(result).toEqual({ output: { score: 80 }, model: "claude-haiku-5-5", inputTokens: 12, outputTokens: 5 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    const sent = JSON.parse(init.body);
    expect(sent.model).toBe("claude-haiku-5-5");
    expect(sent.tool_choice).toEqual({ type: "tool", name: "answer" });
    expect(sent.tools[0].input_schema.properties.score.type).toBe("number");

    fetchMock.mockResolvedValue(reply({ content: [{ type: "tool_use", input: { score: "high" } }] }));
    await expect(draft(z.object({ score: z.number() }), "system", "prompt")).rejects.toThrow();
  });
});

describe("Shippo labels", () => {
  const orderId = "44444444-4444-4444-8444-444444444444";
  beforeEach(async () => {
    await saveIntegration(db, "shippo", shippoValues, staff);
    store.seed("orders", [
      {
        id: orderId,
        mail_status: "pending",
        shipping_name: "Ada Test",
        shipping_line1: "9 Sample St",
        shipping_city: "Austin",
        shipping_state: "TX",
        shipping_postal_code: "78701",
        shipping_country: "US",
        customers: { name: "Ada Test", email: "ada@example.test" },
      },
    ]);
  });

  it("shows USPS rates with Priority first and buys nothing", async () => {
    fetchMock.mockResolvedValueOnce(
      reply({
        rates: [
          { object_id: "r_fedex", provider: "FedEx", amount: "9.00", servicelevel: { name: "Ground", token: "fedex_ground" } },
          { object_id: "r_ground", provider: "USPS", amount: "5.10", estimated_days: 4, servicelevel: { name: "Ground Advantage", token: "usps_ground_advantage" } },
          { object_id: "r_priority", provider: "USPS", amount: "8.45", estimated_days: 2, servicelevel: { name: "Priority Mail", token: "usps_priority" } },
        ],
      }),
    );
    const rates = await ratesForOrder(db, orderId);
    expect(rates.map((rate) => rate.rateId)).toEqual(["r_priority", "r_ground"]);
    expect(rates[0]).toMatchObject({ service: "Priority Mail", amountCents: 845, days: 2 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.goshippo.com/shipments/");
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe("ShippoToken shippo_test_abcdef1234");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).address_to).toMatchObject({ street1: "9 Sample St", zip: "78701" });
    expect(store.rows("ops_shipments")).toHaveLength(0);
  });

  it("buys the chosen label once, marks the order shipped, records who bought it, and emails tracking", async () => {
    fetchMock.mockResolvedValueOnce(
      reply({ object_id: "tx_1", status: "SUCCESS", tracking_number: "9400TEST", tracking_url_provider: "https://tools.usps.test/9400TEST", label_url: "https://shippo.test/label.pdf", rate: { amount: "8.45", servicelevel: { name: "Priority Mail" } } }),
    );
    const label = await buyLabel(db, { orderId, rateId: "r_priority", staff });
    expect(label).toEqual({ trackingNumber: "9400TEST", labelUrl: "https://shippo.test/label.pdf", amountCents: 845, emailed: true });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ rate: "r_priority", label_file_type: "PDF" });
    expect(store.rows("orders")[0]).toMatchObject({ mail_status: "shipped", mail_tracking: "9400TEST", mail_carrier: "USPS" });
    expect(store.rows("ops_shipments")[0]).toMatchObject({ transaction_id: "tx_1", amount_cents: 845, bought_by_name: staff.name });
    expect(email.sendPlainEmail.mock.calls[0][0].text).toContain("9400TEST");

    await expect(buyLabel(db, { orderId, rateId: "r_priority", staff })).rejects.toThrow("already marked shipped");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not mark the order shipped when Shippo refuses the label", async () => {
    fetchMock.mockResolvedValueOnce(reply({ object_id: "tx_2", status: "ERROR", messages: [{ text: "Insufficient balance." }] }));
    await expect(buyLabel(db, { orderId, rateId: "r_priority", staff })).rejects.toThrow("Insufficient balance.");
    expect(store.rows("orders")[0].mail_status).toBe("pending");
    expect(store.rows("ops_shipments")).toHaveLength(0);
    expect(email.sendPlainEmail).not.toHaveBeenCalled();
  });

  it("records a delivery when tracking says so", async () => {
    store.seed("ops_shipments", [{ id: "s1", order_id: orderId, tracking_number: "9400TEST", tracking_status: "PRE_TRANSIT", delivered_at: null, tracking_checked_at: null }]);
    fetchMock.mockResolvedValueOnce(reply({ tracking_status: { status: "DELIVERED", status_details: "Left in mailbox", status_date: "2026-12-06T20:00:00Z" } }));
    expect(await refreshTracking(db, NOW)).toBe(1);
    expect(store.rows("ops_shipments")[0]).toMatchObject({ tracking_status: "DELIVERED", delivered_at: "2026-12-06T20:00:00Z" });
    expect(store.rows("ops_events")[0].text).toBe("#44444444: Delivered");
  });
});

describe("cart leads", () => {
  function cart(id: string, hours: number, patch: Record<string, unknown> = {}) {
    return { id, status: "quoted", paid_at: null, service_type: "translation", order_type: "translation", total_cents: 1990, created_at: ago(hours), customers: { name: "Cal Test", email: `${id}@example.test` }, ...patch };
  }

  it("makes one card per unpaid order and holds the reminder for staff by default", async () => {
    store.seed("orders", [cart("o-old", 5), cart("o-new", 1), cart("o-fresh", 0.1), cart("o-paid", 5, { paid_at: ago(4) }), cart("o-draft", 5, { status: "draft" })]);
    const first = await syncCartLeads(db, NOW);
    expect(first).toEqual({ created: 2, reminders: 1 });
    const cards = store.rows("ops_leads");
    expect(cards.map((card) => card.order_id).sort()).toEqual(["o-new", "o-old"]);
    expect(cards[0]).toMatchObject({ source: "cart", stage: "new", need: "Started a certified translation order · $19.90" });
    expect(email.sendPlainEmail).not.toHaveBeenCalled();
    const approval = store.rows("ops_approvals")[0];
    expect(approval).toMatchObject({ kind: "cart_reminder", status: "pending" });

    expect(await syncCartLeads(db, NOW)).toEqual({ created: 0, reminders: 0 });

    await decideApproval(db, { id: String(approval.id), decision: "approve", staff });
    expect(email.sendPlainEmail).toHaveBeenCalledTimes(1);
    expect(email.sendPlainEmail.mock.calls[0][0]).toMatchObject({ to: "o-old@example.test", subject: "Your CredPronto order is waiting" });
    expect(cards.find((card) => card.order_id === "o-old")!.stage).toBe("contacted");
    expect(store.rows("ops_events").map((row) => row.text)).toContain("Reminded Cal Test to finish checkout");
  });

  it("sends the reminder itself only when Settings says so, and not at all when switched off", async () => {
    store.seed("orders", [cart("o-auto", 5)]);
    await saveIntegration(db, "cart_reminders", { hours: "3", mode: "auto" }, staff);
    expect(await syncCartLeads(db, NOW)).toEqual({ created: 1, reminders: 1 });
    expect(email.sendPlainEmail).toHaveBeenCalledTimes(1);
    expect(store.rows("ops_leads")[0].stage).toBe("contacted");
    expect(store.rows("ops_approvals")).toHaveLength(0);

    store = new FakeStore();
    db = store.db;
    store.seed("orders", [cart("o-off", 5)]);
    await saveIntegration(db, "cart_reminders", { mode: "off" }, staff);
    expect(await syncCartLeads(db, NOW)).toEqual({ created: 1, reminders: 0 });
    expect(email.sendPlainEmail).toHaveBeenCalledTimes(1);
  });
});
