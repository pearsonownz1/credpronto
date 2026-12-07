import { z } from "zod";
import { appOrigin } from "@/lib/orders/email";
import { AiUnavailableError, HttpError } from "@/lib/orders/errors";
import type { Db } from "@/lib/orders/storage";
import { createApproval } from "./approvals";
import { isLeadService, LEAD_SERVICE_LABELS, LEAD_SERVICES, type LeadService } from "./catalog";
import { DATA_RULE, draft, fenced } from "./model";
import { buildQuote, priceListFacts, QUOTE_SERVICES, type QuoteService } from "./pricing";
import { check, finishRun, money, recordEvent, startRun, str, type Row } from "./store";

export { isLeadService, LEAD_SERVICE_LABELS, LEAD_SERVICES, type LeadService };

const scoreSchema = z.object({
  score: z.number().int().min(0).max(100),
  reason: z.string().max(200),
  service: z.enum(LEAD_SERVICES),
});

const emailSchema = z.object({
  subject: z.string().min(3).max(120),
  body: z.string().min(40).max(1800),
});

export type NewLead = {
  source: "form" | "chat" | "manual";
  name: string;
  email: string | null;
  phone?: string | null;
  company?: string | null;
  need?: string | null;
  service?: LeadService | null;
  cameFrom?: string | null;
};

const SCORE_SYSTEM = [
  "You score inbound leads for CredPronto, which sells certified translations and credential evaluations.",
  "Score 0 to 100 for how likely this person is to place an order soon.",
  "A clear document and a clear purpose score high. Spam, sales pitches and unrelated requests score low.",
  "Give one short plain reason. Pick the service that fits the request.",
  DATA_RULE,
].join(" ");

const OUTREACH_SYSTEM = [
  "You write the first reply to a person who filled in the contact form on credpronto.com.",
  "Write a short, plain, friendly email in the first person plural. No more than 140 words.",
  "Answer what they asked. Tell them the next step and where to start.",
  "State a price only if it is in the price list below, and never promise a delivery time.",
  "Do not invent discounts, guarantees, names of staff, or policies. Sign off as CredPronto.",
  "Plain text only. No markdown.",
  DATA_RULE,
].join(" ");

function leadText(lead: Row): string {
  return [
    `Name: ${String(lead.name)}`,
    lead.company ? `Company: ${String(lead.company)}` : null,
    lead.service ? `Service asked for: ${String(lead.service)}` : null,
    `Message: ${str(lead.need) ?? "(none)"}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Lead capture agent. Creates the card in New lead and scores it. No approval is needed for the card.
 * When the model is unavailable the card is still created, with no score.
 */
export async function captureLead(db: Db, input: NewLead): Promise<{ leadId: string; duplicate: boolean }> {
  if (input.email) {
    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const existing = await db
      .from("ops_leads")
      .select("id")
      .eq("email", input.email)
      .in("stage", ["new", "contacted", "opportunity"])
      .gte("created_at", since)
      .limit(1);
    check(existing.error);
    const found = (existing.data as Row[] | null)?.[0];
    // The same person writing again this week is one card, not two.
    if (found) return { leadId: String(found.id), duplicate: true };
  }

  const inserted = await db
    .from("ops_leads")
    .insert({
      source: input.source,
      name: input.name.slice(0, 200),
      email: input.email,
      phone: input.phone ?? null,
      company: input.company?.slice(0, 200) || null,
      need: input.need?.slice(0, 5000) || null,
      service: input.service ?? null,
      came_from: input.cameFrom?.slice(0, 200) || null,
    })
    .select("*")
    .single();
  check(inserted.error);
  const lead = inserted.data as Row;
  const leadId = String(lead.id);

  const run = await startRun(db, {
    agentId: "lead_capture",
    section: "sales_in",
    trigger: input.source === "manual" ? "Staff added a lead" : "Form submitted on credpronto.com",
    leadId,
  });
  let scoreText = "not scored";
  try {
    const scored = await draft(scoreSchema, SCORE_SYSTEM, fenced("lead", leadText(lead)));
    const patch: Row = { score: scored.output.score, score_reason: scored.output.reason };
    if (!lead.service) patch.service = scored.output.service;
    const updated = await db.from("ops_leads").update(patch).eq("id", leadId);
    check(updated.error);
    scoreText = `score ${scored.output.score}`;
    await finishRun(db, run, {
      status: "done",
      summary: `Created lead for ${input.name} (${scoreText})`,
      model: scored.model,
      inputTokens: scored.inputTokens,
      outputTokens: scored.outputTokens,
    });
  } catch (error) {
    if (!(error instanceof AiUnavailableError)) throw error;
    await finishRun(db, run, {
      status: "done",
      summary: `Created lead for ${input.name}. Not scored: the AI model did not answer.`,
    });
  }
  await recordEvent(db, {
    section: "sales_in",
    actor: "Lead capture agent",
    kind: "agent",
    text: `Created lead for ${input.name} (${scoreText})`,
    action: "lead.created",
    leadId,
  });
  return { leadId, duplicate: false };
}

async function requireLead(db: Db, leadId: string): Promise<Row> {
  const { data, error } = await db.from("ops_leads").select("*").eq("id", leadId).maybeSingle();
  check(error);
  if (!data) throw new HttpError("Lead not found", 404);
  return data as Row;
}

/**
 * Outreach agent. Drafts the first email and holds it for staff. Nothing is sent here.
 * Returns the reason when no draft could be made.
 */
export async function draftOutreach(db: Db, leadId: string): Promise<{ drafted: boolean; reason?: string }> {
  const lead = await requireLead(db, leadId);
  if (!str(lead.email)) return { drafted: false, reason: "This lead has no email address." };
  const pending = await db
    .from("ops_approvals")
    .select("id")
    .eq("lead_id", leadId)
    .eq("kind", "outreach_message")
    .eq("status", "pending")
    .limit(1);
  check(pending.error);
  if ((pending.data as Row[] | null)?.length) return { drafted: false, reason: "A first message is already waiting for approval." };

  const run = await startRun(db, { agentId: "outreach", section: "sales_in", trigger: "A new lead card appeared", leadId });
  try {
    const drafted = await draft(
      emailSchema,
      `${OUTREACH_SYSTEM}\n\nPrice list:\n${priceListFacts()}\nSite: ${appOrigin()}`,
      fenced("lead", leadText(lead)),
    );
    const message = await db
      .from("ops_messages")
      .insert({
        lead_id: leadId,
        channel: "email",
        direction: "out",
        purpose: "outreach",
        subject: drafted.output.subject,
        body: drafted.output.body,
        status: "pending_approval",
      })
      .select("id")
      .single();
    check(message.error);
    await createApproval(db, {
      kind: "outreach_message",
      section: "sales_in",
      agentId: "outreach",
      title: `First message to ${String(lead.name)}`,
      summary: `To ${String(lead.email)}\nSubject: ${drafted.output.subject}\n\n${drafted.output.body}`,
      payload: { messageId: String((message.data as Row).id) },
      runId: run.id,
      leadId,
    });
    await finishRun(db, run, {
      status: "waiting",
      summary: `Drafted the first message to ${String(lead.name)}`,
      model: drafted.model,
      inputTokens: drafted.inputTokens,
      outputTokens: drafted.outputTokens,
    });
    await recordEvent(db, {
      section: "sales_in",
      actor: "Outreach agent",
      kind: "agent",
      text: `Drafted the first message to ${String(lead.name)}. Waiting for staff approval`,
      action: "outreach.drafted",
      leadId,
    });
    return { drafted: true };
  } catch (error) {
    if (!(error instanceof AiUnavailableError)) {
      await finishRun(db, run, { status: "failed", error: error instanceof Error ? error.message : "Failed" });
      throw error;
    }
    await finishRun(db, run, { status: "failed", error: "The AI model did not answer. No message was drafted." });
    return { drafted: false, reason: "The AI model did not answer. No message was drafted." };
  }
}

export type QuoteInput = { service: QuoteService; quantity: number; mail: boolean; notarization: boolean };

/**
 * Opportunity agent. Builds the quote from the live price constants and holds it for staff.
 * The email is a fixed template around those numbers, so it needs no model.
 */
export async function draftQuote(db: Db, leadId: string, input: QuoteInput): Promise<void> {
  const lead = await requireLead(db, leadId);
  if (!str(lead.email)) throw new HttpError("This lead has no email address.", 400);
  const quote = buildQuote(input);
  const service = QUOTE_SERVICES.find((item) => item.id === quote.service) ?? QUOTE_SERVICES[0];
  const first = String(lead.name).trim().split(/\s+/)[0] || "there";
  const body = [
    `Hi ${first},`,
    "",
    "Here is your quote from CredPronto:",
    "",
    ...quote.lines.map((line) => `  ${line.label}: ${money(line.cents)}`),
    `  Total: ${money(quote.totalCents)}`,
    "",
    quote.service === "translation"
      ? "This is an estimate from the page count you gave us. When you upload the document you see the exact price and a preview of the translation before you pay."
      : "You see the exact price for your documents before you pay.",
    "",
    `Start here: ${appOrigin()}${service.path}`,
    "",
    "Reply to this email if anything is unclear.",
    "",
    "CredPronto",
  ].join("\n");
  const subject = `Your CredPronto quote: ${money(quote.totalCents)}`;

  const run = await startRun(db, {
    agentId: "opportunity",
    section: "sales_in",
    trigger: "The lead wants a quote",
    leadId,
  });
  const message = await db
    .from("ops_messages")
    .insert({
      lead_id: leadId,
      channel: "email",
      direction: "out",
      purpose: "quote",
      subject,
      body,
      status: "pending_approval",
    })
    .select("id")
    .single();
  check(message.error);
  await createApproval(db, {
    kind: "quote",
    section: "sales_in",
    agentId: "opportunity",
    title: `Quote for ${String(lead.name)} · ${money(quote.totalCents)}`,
    summary: `To ${String(lead.email)}\nSubject: ${subject}\n\n${body}`,
    payload: { messageId: String((message.data as Row).id), quoteCents: quote.totalCents, lines: quote.lines },
    runId: run.id,
    leadId,
  });
  await finishRun(db, run, { status: "waiting", summary: `Quote for ${String(lead.name)} · ${money(quote.totalCents)}` });
  await recordEvent(db, {
    section: "sales_in",
    actor: "Opportunity agent",
    kind: "agent",
    text: `Drafted a quote for ${String(lead.name)} · ${money(quote.totalCents)}. Waiting for staff approval`,
    action: "quote.drafted",
    leadId,
  });
}

/**
 * A card moves to Won when the same email has paid for an order after the card was created.
 * Returns how many cards moved.
 */
export async function syncWonLeads(db: Db): Promise<number> {
  const open = await db
    .from("ops_leads")
    .select("id, name, email, created_at")
    .in("stage", ["new", "contacted", "opportunity"])
    .not("email", "is", null)
    .limit(500);
  check(open.error);
  const leads = (open.data as Row[] | null) ?? [];
  if (leads.length === 0) return 0;
  const emails = [...new Set(leads.map((lead) => String(lead.email).toLowerCase()))];
  const customers = await db.from("customers").select("id, email").in("email", emails);
  if (customers.error) throw new Error(customers.error.message);
  const customerByEmail = new Map<string, string>();
  for (const row of (customers.data as Row[] | null) ?? []) customerByEmail.set(String(row.email).toLowerCase(), String(row.id));
  if (customerByEmail.size === 0) return 0;
  const paid = await db
    .from("orders")
    .select("id, customer_id, paid_at, total_cents")
    .in("customer_id", [...customerByEmail.values()])
    .not("paid_at", "is", null)
    .order("paid_at", { ascending: true });
  if (paid.error) throw new Error(paid.error.message);
  const orders = (paid.data as Row[] | null) ?? [];

  let moved = 0;
  for (const lead of leads) {
    const customerId = customerByEmail.get(String(lead.email).toLowerCase());
    if (!customerId) continue;
    const order = orders.find(
      (row) => row.customer_id === customerId && String(row.paid_at) >= String(lead.created_at),
    );
    if (!order) continue;
    const now = new Date().toISOString();
    const updated = await db
      .from("ops_leads")
      .update({ stage: "won", order_id: String(order.id), stage_changed_at: now, updated_at: now })
      .eq("id", String(lead.id))
      .in("stage", ["new", "contacted", "opportunity"])
      .select("id");
    check(updated.error);
    if (!(updated.data as Row[] | null)?.length) continue;
    moved += 1;
    await recordEvent(db, {
      section: "sales_in",
      actor: String(lead.name),
      kind: "customer",
      text: `Paid for an order · ${money(typeof order.total_cents === "number" ? order.total_cents : null)}. Card moved to Won`,
      action: "lead.won",
      leadId: String(lead.id),
      orderId: String(order.id),
    });
  }
  return moved;
}
