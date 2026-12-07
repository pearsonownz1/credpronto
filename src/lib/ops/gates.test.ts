import { writeFileSync } from "node:fs";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AiUnavailableError, HttpError } from "@/lib/orders/errors";
import { FakeStore } from "./__fixtures__/fake-db";

const email = vi.hoisted(() => ({ sendPlainEmail: vi.fn() }));
const model = vi.hoisted(() => ({ draft: vi.fn() }));
const orders = vi.hoisted(() => ({ getOrderByHash: vi.fn() }));

vi.mock("@/lib/orders/email", () => ({ sendPlainEmail: email.sendPlainEmail, appOrigin: () => "https://credpronto.test" }));
vi.mock("@/lib/orders/db", () => ({ getOrderByHash: orders.getOrderByHash }));
vi.mock("./model", () => ({
  draft: model.draft,
  fenced: (label: string, value: string) => `<${label}>${value}</${label}>`,
  DATA_RULE: "",
  aiConfigured: () => true,
  opsModelId: () => "test/model",
}));

import { decideApproval, FOLLOW_UP_DELAY_MS, retryApproval } from "./approvals";
import { runIntakeTick, runWeeklyLearning } from "./jobs";
import { captureLead, draftOutreach, draftQuote, syncWonLeads } from "./leads";
import { draftBlog, draftFollowOns, markPublished } from "./marketing";
import { addOrganization, draftSequence, recordReply, scoreProspects, sendDueFollowUps } from "./outbound";
import { answerChat, replyToTicket } from "./support";

const staff = { userId: "11111111-1111-4111-8111-111111111111", name: "reviewer@example.test" };
const drafted = <T,>(output: T) => ({ output, model: "test/model", inputTokens: 10, outputTokens: 20 });
const SESSION = "22222222-2222-4222-8222-222222222222";
const used = new Map<string, Set<string>>();

let store: FakeStore;
let db: FakeStore["db"];

beforeEach(() => {
  store = new FakeStore();
  db = store.db;
  email.sendPlainEmail.mockReset().mockResolvedValue({ sent: true, skipped: false });
  model.draft.mockReset();
  orders.getOrderByHash.mockReset().mockResolvedValue(null);
});

afterAll(() => {
  // With OPS_COLUMNS_OUT set, the columns this code touched are written out so they can be
  // checked against a real database.
  if (process.env.OPS_COLUMNS_OUT) {
    writeFileSync(process.env.OPS_COLUMNS_OUT, JSON.stringify(Object.fromEntries([...used].map(([table, columns]) => [table, [...columns]]))));
  }
});

function remember() {
  for (const [table, columns] of store.used) {
    const set = used.get(table) ?? new Set<string>();
    for (const column of columns) set.add(column);
    used.set(table, set);
  }
}

async function leadWithDraft() {
  model.draft
    .mockResolvedValueOnce(drafted({ score: 86, reason: "Clear document", service: "certified_translation" }))
    .mockResolvedValueOnce(drafted({ subject: "Your translation", body: "Hello. You can start your certified translation on our site today." }));
  const lead = await captureLead(db, { source: "form", name: "Ada Test", email: "ada@example.test", need: "Birth certificate" });
  await draftOutreach(db, lead.leadId);
  const approval = store.rows("ops_approvals")[0];
  return { leadId: lead.leadId, approvalId: String(approval.id) };
}

const lead = (id: string) => store.rows("ops_leads").find((row) => row.id === id)!;

describe("outgoing messages wait for a person", () => {
  it("creates a scored card and a draft, and sends nothing", async () => {
    const { leadId } = await leadWithDraft();
    expect(lead(leadId)).toMatchObject({ stage: "new", score: 86, service: "certified_translation" });
    expect(store.rows("ops_messages")[0]).toMatchObject({ status: "pending_approval", purpose: "outreach" });
    expect(store.rows("ops_approvals")[0]).toMatchObject({ status: "pending", kind: "outreach_message" });
    expect(store.rows("ops_agent_runs").find((run) => run.agent_id === "outreach")).toMatchObject({ status: "waiting", finished_at: null });
    expect(email.sendPlainEmail).not.toHaveBeenCalled();
    remember();
  });

  it("sends the email and moves the card only after Approve, and logs who approved", async () => {
    const { leadId, approvalId } = await leadWithDraft();
    const result = await decideApproval(db, { id: approvalId, decision: "approve", note: "ok", staff });
    expect(result).toEqual({ status: "approved", executed: true, error: null });
    expect(email.sendPlainEmail).toHaveBeenCalledTimes(1);
    expect(email.sendPlainEmail.mock.calls[0][0]).toMatchObject({ to: "ada@example.test", subject: "Your translation" });
    expect(lead(leadId).stage).toBe("contacted");
    expect(store.rows("ops_messages")[0].status).toBe("sent");
    expect(store.rows("ops_approvals")[0]).toMatchObject({ decided_by: staff.userId, decided_by_name: staff.name, note: "ok" });
    expect(store.rows("ops_approvals")[0].executed_at).toBeTruthy();
    const events = store.rows("ops_events").map((row) => `${row.kind}:${row.text}`);
    expect(events).toContain("human:Approved: First message to Ada Test");
    expect(events).toContain("agent:Contacted Ada Test by email");
    remember();
  });

  it("refuses a second decision on the same item", async () => {
    const { approvalId } = await leadWithDraft();
    await decideApproval(db, { id: approvalId, decision: "approve", staff });
    await expect(decideApproval(db, { id: approvalId, decision: "approve", staff })).rejects.toBeInstanceOf(HttpError);
    expect(email.sendPlainEmail).toHaveBeenCalledTimes(1);
  });

  it("sends nothing and leaves the card when staff send it back", async () => {
    const { leadId, approvalId } = await leadWithDraft();
    const result = await decideApproval(db, { id: approvalId, decision: "send_back", note: "too long", staff });
    expect(result).toEqual({ status: "sent_back", executed: false, error: null });
    expect(email.sendPlainEmail).not.toHaveBeenCalled();
    expect(lead(leadId).stage).toBe("new");
    expect(store.rows("ops_messages")[0].status).toBe("sent_back");
    remember();
  });

  it("does not move the card when email is not configured, and finishes on retry", async () => {
    const { leadId, approvalId } = await leadWithDraft();
    email.sendPlainEmail.mockResolvedValueOnce({ sent: false, skipped: true });
    const result = await decideApproval(db, { id: approvalId, decision: "approve", staff });
    expect(result.executed).toBe(false);
    expect(result.error).toBe("Email is not configured, so nothing was sent.");
    expect(lead(leadId).stage).toBe("new");
    expect(store.rows("ops_messages")[0].status).toBe("failed");
    expect(store.rows("ops_approvals")[0].executed_at).toBeNull();

    expect(await retryApproval(db, approvalId)).toEqual({ executed: true, error: null });
    expect(lead(leadId).stage).toBe("contacted");
    await expect(retryApproval(db, approvalId)).rejects.toBeInstanceOf(HttpError);
    remember();
  });

  it("builds a quote from the live prices and holds it for approval", async () => {
    model.draft.mockResolvedValueOnce(drafted({ score: 70, reason: "ok", service: "certified_translation" }));
    const { leadId } = await captureLead(db, { source: "manual", name: "Ben Test", email: "ben@example.test" });
    await draftQuote(db, leadId, { service: "translation", quantity: 1, mail: true, notarization: false });
    const approval = store.rows("ops_approvals")[0];
    expect(approval.title).toBe("Quote for Ben Test · $22.90");
    expect(String(store.rows("ops_messages")[0].body)).toContain("Total: $22.90");
    expect(email.sendPlainEmail).not.toHaveBeenCalled();
    await decideApproval(db, { id: String(approval.id), decision: "approve", staff });
    expect(lead(leadId)).toMatchObject({ stage: "opportunity", quote_cents: 2290 });
    expect(store.rows("ops_events").map((row) => row.text)).toContain("Created opportunity for Ben Test · $22.90");
    remember();
  });

  it("keeps one card when the same person writes twice in a week", async () => {
    model.draft.mockResolvedValue(drafted({ score: 50, reason: "ok", service: "other" }));
    const first = await captureLead(db, { source: "form", name: "Cy Test", email: "cy@example.test" });
    const second = await captureLead(db, { source: "form", name: "Cy Test", email: "CY@example.test" });
    expect(second).toEqual({ leadId: first.leadId, duplicate: true });
    expect(store.rows("ops_leads")).toHaveLength(1);
  });
});

describe("the model is unavailable", () => {
  it("still creates the card, with no score and no made-up draft", async () => {
    model.draft.mockRejectedValue(new AiUnavailableError("down"));
    const { leadId } = await captureLead(db, { source: "form", name: "Dee Test", email: "dee@example.test" });
    expect(lead(leadId).score).toBeNull();
    const result = await draftOutreach(db, leadId);
    expect(result).toEqual({ drafted: false, reason: "The AI model did not answer. No message was drafted." });
    expect(store.rows("ops_messages")).toHaveLength(0);
    expect(store.rows("ops_approvals")).toHaveLength(0);
    expect(store.rows("ops_events").map((row) => row.text)).toContain("Created lead for Dee Test (not scored)");
    remember();
  });
});

describe("support chat", () => {
  it("answers a price question from the price list and marks it solved by the agent", async () => {
    model.draft.mockResolvedValueOnce(drafted({ answer: "A certified translation is $9.95 per page.", confidence: 0.95, category: "price" }));
    const reply = await answerChat(db, { sessionId: SESSION, message: "How much is a translation?" });
    expect(reply).toEqual({ reply: "A certified translation is $9.95 per page.", escalated: false, needsEmail: false });
    expect(store.rows("ops_tickets")[0]).toMatchObject({ status: "solved", resolved_by: "agent", stage: "pre_sale" });
    expect(String(model.draft.mock.calls[0][1])).toContain("$9.95 per page");
    remember();
  });

  it.each([
    ["a refund", { answer: "Sure, refunded.", confidence: 0.99, category: "refund" }, "A refund question"],
    ["a complaint", { answer: "Sorry.", confidence: 0.99, category: "complaint" }, "A complaint question"],
    ["a legal question", { answer: "Yes you qualify.", confidence: 0.99, category: "legal" }, "A legal question"],
    ["an unsure answer", { answer: "Maybe two days.", confidence: 0.79, category: "turnaround" }, "The agent was 79% sure"],
  ])("sends %s to a person and never shows the agent's draft", async (_name, output, reason) => {
    model.draft.mockResolvedValueOnce(drafted(output));
    const reply = await answerChat(db, { sessionId: SESSION, message: "I have a question" });
    expect(reply.escalated).toBe(true);
    expect(reply.needsEmail).toBe(true);
    expect(reply.reply).not.toContain(output.answer);
    expect(store.rows("ops_tickets")[0]).toMatchObject({ status: "escalated", escalation_reason: reason });
    expect(store.rows("ops_ticket_messages").map((row) => row.body)).not.toContain(output.answer);
  });

  it("sends everything to a person when the model does not answer", async () => {
    model.draft.mockRejectedValueOnce(new AiUnavailableError("down"));
    const reply = await answerChat(db, { sessionId: SESSION, message: "Hello?", email: "eve@example.test" });
    expect(reply).toEqual({ reply: "I've passed this to a person on our team. They'll reply to eve@example.test.", escalated: true, needsEmail: false });
  });

  it("stays out of a ticket a person already has, and picks up an email typed into the chat", async () => {
    model.draft.mockResolvedValueOnce(drafted({ answer: "x", confidence: 0.2, category: "other" }));
    await answerChat(db, { sessionId: SESSION, message: "Something odd" });
    const reply = await answerChat(db, { sessionId: SESSION, message: "you can reach me at fay@example.test" });
    expect(model.draft).toHaveBeenCalledTimes(1);
    expect(reply.needsEmail).toBe(false);
    expect(store.rows("ops_tickets")).toHaveLength(1);
    expect(store.rows("ops_tickets")[0].email).toBe("fay@example.test");
  });

  it("answers an order question only when the chat carries that order's link token", async () => {
    const token = "a".repeat(43);
    orders.getOrderByHash.mockResolvedValue({ id: "33333333-3333-4333-8333-333333333333", status: "paid", etaAt: null, mailStatus: null, mailCarrier: null, mailTracking: null });
    model.draft.mockResolvedValue(drafted({ answer: "Your order is paid and staff are certifying it.", confidence: 0.9, category: "status" }));
    await answerChat(db, { sessionId: SESSION, message: "Where is my order?", orderToken: token });
    expect(String(model.draft.mock.calls[0][1])).toContain("Staff are reviewing and certifying it");
    expect(store.rows("ops_tickets")[0]).toMatchObject({ stage: "in_progress", order_id: "33333333-3333-4333-8333-333333333333" });

    store = new FakeStore();
    await answerChat(store.db, { sessionId: SESSION, message: "Where is my order?", orderToken: "not-a-token" });
    expect(String(model.draft.mock.calls[1][1])).toContain("No order is linked to this chat");
    expect(orders.getOrderByHash).toHaveBeenCalledTimes(1);
  });

  it("emails a person's answer and records who answered", async () => {
    model.draft.mockResolvedValueOnce(drafted({ answer: "x", confidence: 0.99, category: "refund" }));
    await answerChat(db, { sessionId: SESSION, message: "I want a refund", email: "gil@example.test" });
    const ticketId = String(store.rows("ops_tickets")[0].id);
    const result = await replyToTicket(db, { ticketId, body: "We have refunded the mailed copy.", staff });
    expect(result.emailed).toBe(true);
    expect(email.sendPlainEmail.mock.calls[0][0]).toMatchObject({ to: "gil@example.test", text: "We have refunded the mailed copy." });
    expect(store.rows("ops_tickets")[0]).toMatchObject({ status: "solved", resolved_by: "person" });
    remember();
  });
});

describe("outbound", () => {
  async function keptContact() {
    await addOrganization(db, { name: "Test Law Group", kind: "law_firm", contact: { name: "Hal Test", role: "Partner", email: "hal@example.test" } }, staff);
    await addOrganization(db, { name: "Blocked Firm", kind: "law_firm", doNotContact: true }, staff);
    const ids = store.rows("ops_organizations").map((row) => String(row.id));
    model.draft.mockResolvedValueOnce(drafted({ items: ids.map((id) => ({ id, score: 80, reason: "Immigration practice", keep: true })) }));
    await scoreProspects(db);
    return String(store.rows("ops_contacts")[0].id);
  }

  it("removes do-not-contact names before the list reaches staff, and keeps nothing until approved", async () => {
    await keptContact();
    const approval = store.rows("ops_approvals")[0];
    expect(approval).toMatchObject({ kind: "target_list", title: "Target list: 1 organization", summary: "Test Law Group" });
    expect(store.rows("ops_organizations").map((row) => row.status)).toEqual(["scored", "scored"]);
    await decideApproval(db, { id: String(approval.id), decision: "approve", staff });
    expect(store.rows("ops_organizations").map((row) => row.status)).toEqual(["kept", "scored"]);
    remember();
  });

  it("will not draft a sequence for an organization staff have not approved", async () => {
    const contactId = await keptContact();
    await expect(draftSequence(db, contactId)).rejects.toThrow("Staff must approve the organization");
  });

  it("sends step one on approval, leaves LinkedIn to staff, and schedules the follow-up", async () => {
    const contactId = await keptContact();
    await decideApproval(db, { id: String(store.rows("ops_approvals")[0].id), decision: "approve", staff });
    model.draft.mockResolvedValueOnce(
      drafted({
        email: { subject: "Translations for your clients", body: "Hello Hal. We prepare certified translations for immigration filings." },
        linkedin: "Hello Hal, we help immigration firms with certified translations.",
        followUp: { subject: "Following up", body: "Hello Hal. Following up on my note about certified translations." },
      }),
    );
    await draftSequence(db, contactId);
    expect(email.sendPlainEmail).not.toHaveBeenCalled();
    const sequence = store.rows("ops_approvals").find((row) => row.kind === "sequence")!;
    await decideApproval(db, { id: String(sequence.id), decision: "approve", staff });
    expect(email.sendPlainEmail).toHaveBeenCalledTimes(1);
    const steps = store.rows("ops_messages").sort((a, b) => Number(a.sequence_step) - Number(b.sequence_step));
    expect(steps.map((row) => row.status)).toEqual(["sent", "by_hand", "approved"]);
    expect(store.rows("ops_leads")[0]).toMatchObject({ source: "outbound", stage: "contacted" });

    const soon = new Date(new Date(String(steps[2].send_after)).getTime() - 60_000);
    expect(await sendDueFollowUps(db, soon)).toBe(0);
    const due = new Date(new Date(String(steps[2].send_after)).getTime() + 60_000);
    expect(new Date(String(steps[2].send_after)).getTime()).toBeGreaterThan(Date.now() + FOLLOW_UP_DELAY_MS - 60_000);
    expect(await sendDueFollowUps(db, due)).toBe(1);
    expect(email.sendPlainEmail).toHaveBeenCalledTimes(2);
    remember();
  });

  it("cancels the follow-up once the prospect replies", async () => {
    const contactId = await keptContact();
    await decideApproval(db, { id: String(store.rows("ops_approvals")[0].id), decision: "approve", staff });
    model.draft.mockResolvedValueOnce(
      drafted({
        email: { subject: "Hello", body: "Hello Hal. We prepare certified translations for immigration filings." },
        linkedin: "Hello Hal, we help immigration firms.",
        followUp: { subject: "Following up", body: "Hello Hal. Following up on my earlier note to you." },
      }),
    );
    await draftSequence(db, contactId);
    await decideApproval(db, { id: String(store.rows("ops_approvals").find((row) => row.kind === "sequence")!.id), decision: "approve", staff });
    model.draft.mockResolvedValueOnce(drafted({ label: "not_now", nextStep: "Check back in March." }));
    const leadId = String(store.rows("ops_leads")[0].id);
    expect(await recordReply(db, { leadId, text: "Not right now, thanks.", staff })).toEqual({ label: "not_now" });
    expect(store.rows("ops_messages").find((row) => row.sequence_step === 3)!.status).toBe("cancelled");
    expect(await sendDueFollowUps(db, new Date(Date.now() + 30 * 24 * 3_600_000))).toBe(0);
    expect(email.sendPlainEmail).toHaveBeenCalledTimes(1);
    remember();
  });
});

describe("intake and won cards", () => {
  it("gives each paid order one pipeline record and moves the paying lead to Won", async () => {
    model.draft.mockResolvedValue(drafted({ score: 60, reason: "ok", service: "certified_translation" }));
    const { leadId } = await captureLead(db, { source: "form", name: "Ivy Test", email: "ivy@example.test" });
    const paidAt = new Date(Date.now() + 60_000).toISOString();
    store.seed("customers", [{ id: "c1", email: "Ivy@example.test", name: "Ivy Test" }]);
    store.seed("orders", [
      { id: "44444444-4444-4444-8444-444444444444", customer_id: "c1", service_type: "translation", order_type: "translation", paid_at: paidAt, total_cents: 1990 },
      { id: "55555555-5555-4555-8555-555555555555", customer_id: "c1", service_type: "evaluation", order_type: "evaluation", paid_at: paidAt, total_cents: 3995 },
    ]);
    const first = await runIntakeTick(db, new Date(Date.now() + 120_000));
    expect(first).toMatchObject({ tables: true, pickedUp: 2, won: 1 });
    expect(store.rows("ops_pipeline_records").map((row) => row.lane).sort()).toEqual(["evaluation", "translation"]);
    expect(lead(leadId)).toMatchObject({ stage: "won", order_id: "44444444-4444-4444-8444-444444444444" });

    const second = await runIntakeTick(db, new Date(Date.now() + 180_000));
    expect(second).toMatchObject({ pickedUp: 0, won: 0 });
    expect(store.rows("ops_pipeline_records")).toHaveLength(2);
    expect(await syncWonLeads(db)).toBe(0);
    remember();
  });
});

describe("marketing", () => {
  it("holds the post for staff, and only a published post starts the channel agents", async () => {
    model.draft.mockResolvedValueOnce(drafted({ title: "Apostille or certified translation?", body: "A draft body. ".repeat(40) }));
    await draftBlog(db, "apostille vs certified translation");
    const piece = store.rows("ops_marketing_pieces")[0];
    expect(piece).toMatchObject({ channel: "blog", status: "pending_approval" });
    await expect(markPublished(db, { pieceId: String(piece.id), url: "https://credpronto.test/guides/a", staff })).rejects.toThrow("Only an approved blog post");

    await decideApproval(db, { id: String(store.rows("ops_approvals")[0].id), decision: "approve", staff });
    expect(piece.status).toBe("approved");
    await expect(markPublished(db, { pieceId: String(piece.id), url: "not a link", staff })).rejects.toThrow("full address");
    await markPublished(db, { pieceId: String(piece.id), url: "https://credpronto.test/guides/a", staff });
    expect(piece).toMatchObject({ status: "published", published_url: "https://credpronto.test/guides/a" });

    model.draft
      .mockResolvedValueOnce(drafted({ posts: ["one post text", "two post text", "three post text", "four post text"] }))
      .mockRejectedValueOnce(new AiUnavailableError("down"))
      .mockResolvedValueOnce(drafted({ keywords: ["a", "b", "c", "d", "e"], newsletter: "n", video: "v", google_business: "g" }));
    await draftFollowOns(db, String(piece.id));
    const byChannel = Object.fromEntries(store.rows("ops_marketing_pieces").map((row) => [row.channel, row.status]));
    // The thread waits for approval, the social agent failed without stopping the others, and the channel copy needs no approval.
    expect(byChannel).toEqual({ blog: "published", x: "pending_approval", keywords: "ready", newsletter: "ready", video: "ready", google_business: "ready" });
    expect(store.rows("ops_agent_runs").find((run) => run.agent_id === "social")).toMatchObject({ status: "failed" });
    remember();
  });

  it("reports that nothing was drafted when the model does not answer", async () => {
    model.draft.mockRejectedValueOnce(new AiUnavailableError("down"));
    await expect(draftBlog(db, "anything")).rejects.toThrow("Nothing was drafted");
    expect(store.rows("ops_marketing_pieces")).toHaveLength(0);
  });
});

describe("weekly learning", () => {
  it("stores counts for the week and no personal details", async () => {
    const now = new Date("2026-12-07T06:00:00.000Z");
    const inWeek = "2026-12-03T12:00:00.000Z";
    store.seed("order_events", [
      { id: "e1", type: "approved", created_at: inWeek },
      { id: "e2", type: "approved", created_at: inWeek },
      { id: "e3", type: "translation_edited", created_at: inWeek },
      { id: "e4", type: "approved", created_at: "2026-11-01T12:00:00.000Z" },
    ]);
    store.seed("order_final_corrections", [{ id: "f1", created_at: inWeek }]);
    store.seed("orders", [
      { id: "o1", paid_at: inWeek, billable_pages: 4, utm_source: "google" },
      { id: "o2", paid_at: inWeek, billable_pages: 1, utm_source: null },
    ]);
    const result = await runWeeklyLearning(db, now);
    expect(result).toEqual({ tables: true, weekStart: "2026-11-30" });
    const run = store.rows("ops_learning_runs")[0];
    expect(run.stats).toMatchObject({
      approvals: 2,
      corrections: 1,
      staffEdits: 1,
      pagesPaid: 5,
      staffEditsPerPage: 0.2,
      paidOrders: 2,
      paidOrdersBySource: { google: 1, direct: 1 },
    });
    expect(JSON.stringify(run.stats)).not.toMatch(/@|name/i);
    await runWeeklyLearning(db, now);
    expect(store.rows("ops_learning_runs")).toHaveLength(1);
    remember();
  });
});
