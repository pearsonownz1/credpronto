import { createHash } from "node:crypto";
import { z } from "zod";
import { getOrderByHash } from "@/lib/orders/db";
import { sendPlainEmail } from "@/lib/orders/email";
import { AiUnavailableError, HttpError } from "@/lib/orders/errors";
import type { Db } from "@/lib/orders/storage";
import { hashOrderToken, isOrderToken } from "@/lib/orders/token";
import type { Staff } from "./approvals";
import { DATA_RULE, draft, fenced } from "./model";
import { priceListFacts } from "./pricing";
import { check, finishRun, orderRef, recordEvent, startRun, str, type Row } from "./store";

/** Below this the agent does not answer. A person does. */
export const CONFIDENCE_FLOOR = 0.8;

const ESCALATE_CATEGORIES = new Set(["refund", "complaint", "legal", "correction"]);

const answerSchema = z.object({
  answer: z.string().min(1).max(900),
  confidence: z.number().min(0).max(1),
  category: z.enum(["price", "turnaround", "status", "how_to", "refund", "complaint", "legal", "correction", "other"]),
});

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const STATUS_WORDS: Record<string, string> = {
  draft: "The upload has started. Nothing has been paid yet.",
  quoted: "The price is ready. The order has not been paid yet.",
  needs_review: "A person is checking the documents before the price is final.",
  confirmed: "The details are confirmed and the translation is about to start.",
  processing: "The translation is being prepared.",
  preview_ready: "The preview is ready for the customer to check. The order has not been paid yet.",
  correction_requested: "The changes the customer asked for are being made to the preview.",
  paid: "The order is paid. Staff are reviewing and certifying it.",
  approved: "Staff have certified it. The delivery email is on its way.",
  delivered: "The order was delivered by email with a download link.",
  cancelled: "The order was cancelled.",
  failed: "The order hit a problem and has stopped.",
};

export function sessionHash(sessionId: string): string {
  return createHash("sha256").update(sessionId, "utf8").digest("hex");
}

export function validEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim();
  return email.length <= 320 && EMAIL_PATTERN.test(email) ? email : null;
}

type OrderFacts = { orderId: string; stage: "in_progress" | "after_delivery"; facts: string };

async function orderFacts(db: Db, token: unknown): Promise<OrderFacts | null> {
  if (typeof token !== "string" || !isOrderToken(token)) return null;
  const order = await getOrderByHash(db, hashOrderToken(token));
  if (!order) return null;
  const lines = [
    `Order ${orderRef(order.id)}.`,
    `Status: ${STATUS_WORDS[order.status] ?? order.status}`,
    order.etaAt ? `Estimated ready time: ${new Date(order.etaAt).toUTCString()}. This is an estimate.` : null,
    order.mailStatus === "shipped"
      ? `The mailed copy was shipped${order.mailCarrier ? ` by ${order.mailCarrier}` : ""}${order.mailTracking ? `, tracking number ${order.mailTracking}` : ""}.`
      : order.mailStatus === "pending"
        ? "A mailed copy was ordered and has not shipped yet."
        : null,
  ].filter(Boolean);
  return {
    orderId: order.id,
    stage: order.status === "delivered" ? "after_delivery" : "in_progress",
    facts: lines.join("\n"),
  };
}

const SUPPORT_SYSTEM = [
  "You are the CredPronto support agent on credpronto.com. CredPronto sells certified translations and credential evaluations.",
  "Answer only from the facts below. Never guess a price, a date, a policy or an order status.",
  "If the facts do not answer the question, say so briefly and set confidence below 0.5.",
  "Refund requests, complaints, legal or immigration advice, and requests to change a delivered document are for a person: set that category and do not try to resolve them.",
  "Keep the answer under 90 words, plain text, no markdown. Give the next step when there is one.",
  "confidence is how sure you are that the answer is fully supported by the facts.",
  DATA_RULE,
].join(" ");

export type ChatInput = {
  sessionId: string;
  message: string;
  name?: unknown;
  email?: unknown;
  orderToken?: unknown;
};

export type ChatReply = {
  reply: string;
  escalated: boolean;
  needsEmail: boolean;
};

function escalationReply(email: string | null): string {
  return email
    ? `I've passed this to a person on our team. They'll reply to ${email}.`
    : "I've passed this to a person on our team. What email address should they reply to?";
}

/**
 * Support agent. Answers a price question from the price list and a status question from the
 * live order. A refund, a complaint, a legal question, or anything under the confidence floor
 * goes to a person and the agent's draft is not shown to the customer.
 */
export async function answerChat(db: Db, input: ChatInput): Promise<ChatReply> {
  const hash = sessionHash(input.sessionId);
  const text = input.message.trim().slice(0, 2000);
  // People often type their address straight into the chat when asked for it.
  const email = validEmail(input.email) ?? validEmail(text.match(/[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+/)?.[0]);
  const name = typeof input.name === "string" && input.name.trim() ? input.name.trim().slice(0, 200) : null;
  const order = await orderFacts(db, input.orderToken);

  const found = await db.from("ops_tickets").select("*").eq("session_hash", hash).maybeSingle();
  check(found.error);
  let ticket = found.data as Row | null;
  if (!ticket) {
    const created = await db
      .from("ops_tickets")
      .insert({
        session_hash: hash,
        stage: order?.stage ?? "pre_sale",
        order_id: order?.orderId ?? null,
        subject: text.slice(0, 140),
        name,
        email,
      })
      .select("*")
      .single();
    check(created.error);
    ticket = created.data as Row;
  } else {
    const patch: Row = { updated_at: new Date().toISOString() };
    if (email) patch.email = email;
    if (name) patch.name = name;
    if (order && !ticket.order_id) {
      patch.order_id = order.orderId;
      patch.stage = order.stage;
    }
    const updated = await db.from("ops_tickets").update(patch).eq("id", String(ticket.id)).select("*").single();
    check(updated.error);
    ticket = updated.data as Row;
  }
  const ticketId = String(ticket.id);
  const who = str(ticket.name) ?? str(ticket.email) ?? "Website visitor";
  const knownEmail = str(ticket.email);

  const saved = await db.from("ops_ticket_messages").insert({ ticket_id: ticketId, author: "customer", body: text });
  check(saved.error);
  await recordEvent(db, {
    section: "support",
    actor: who,
    kind: "customer",
    text: `Asked: “${text.slice(0, 160)}”`,
    action: "ticket.message",
    ticketId,
    orderId: str(ticket.order_id),
  });

  // Once a person has the ticket, the agent stays out of it.
  if (ticket.status === "escalated") {
    return { reply: escalationReply(knownEmail), escalated: true, needsEmail: !knownEmail };
  }

  const history = await db
    .from("ops_ticket_messages")
    .select("author, body")
    .eq("ticket_id", ticketId)
    .order("created_at", { ascending: false })
    .limit(8);
  check(history.error);
  const thread = ((history.data as Row[] | null) ?? [])
    .reverse()
    .map((row) => `${String(row.author)}: ${String(row.body)}`)
    .join("\n");

  const agentId = order ? "support_progress" : "support_pre";
  const run = await startRun(db, {
    agentId,
    section: "support",
    trigger: order ? "A customer asked about their order" : "A visitor asked a question",
    ticketId,
    orderId: order?.orderId ?? null,
  });

  let reason: string | null = null;
  let confidence: number | null = null;
  let answer: string | null = null;
  try {
    const drafted = await draft(
      answerSchema,
      `${SUPPORT_SYSTEM}\n\nPrice list facts:\n${priceListFacts()}${order ? `\n\nLive order facts:\n${order.facts}` : "\n\nNo order is linked to this chat. For an order status, ask the customer to open the link in their order email and use the chat on that page."}`,
      fenced("conversation", thread),
    );
    confidence = drafted.output.confidence;
    if (ESCALATE_CATEGORIES.has(drafted.output.category)) reason = `A ${drafted.output.category} question`;
    else if (confidence < CONFIDENCE_FLOOR) reason = `The agent was ${Math.round(confidence * 100)}% sure`;
    else answer = drafted.output.answer;
    await finishRun(db, run, {
      status: "done",
      summary: reason ? `Sent to a person: ${reason}` : "Answered",
      model: drafted.model,
      inputTokens: drafted.inputTokens,
      outputTokens: drafted.outputTokens,
    });
  } catch (error) {
    if (!(error instanceof AiUnavailableError)) {
      await finishRun(db, run, { status: "failed", error: error instanceof Error ? error.message : "Failed" });
      throw error;
    }
    reason = "The AI model did not answer";
    await finishRun(db, run, { status: "failed", error: reason });
  }

  if (answer) {
    const reply = await db.from("ops_ticket_messages").insert({ ticket_id: ticketId, author: "agent", body: answer });
    check(reply.error);
    const solved = await db
      .from("ops_tickets")
      .update({ status: "solved", resolved_by: "agent", confidence, updated_at: new Date().toISOString() })
      .eq("id", ticketId);
    check(solved.error);
    await recordEvent(db, {
      section: "support",
      actor: order ? "Support agent · in progress" : "Support agent · before the sale",
      kind: "agent",
      text: `Answered “${text.slice(0, 80)}${text.length > 80 ? "…" : ""}” from ${order ? "the live order" : "the price list"}`,
      action: "ticket.answered",
      ticketId,
    });
    return { reply: answer, escalated: false, needsEmail: false };
  }

  const escalated = await db
    .from("ops_tickets")
    .update({
      status: "escalated",
      resolved_by: null,
      escalation_reason: reason,
      confidence,
      updated_at: new Date().toISOString(),
    })
    .eq("id", ticketId);
  check(escalated.error);
  const handoff = escalationReply(knownEmail);
  const note = await db.from("ops_ticket_messages").insert({ ticket_id: ticketId, author: "agent", body: handoff });
  check(note.error);
  await recordEvent(db, {
    section: "support",
    actor: "Support agent",
    kind: "agent",
    text: `Sent ${who}'s question to a person: ${reason ?? "unsure"}`,
    action: "ticket.escalated",
    ticketId,
  });
  return { reply: handoff, escalated: true, needsEmail: !knownEmail };
}

/** The visitor's own thread, so a staff reply shows up in the chat window. */
export async function chatThread(
  db: Db,
  sessionId: string,
): Promise<{ messages: { author: string; body: string; at: string }[]; escalated: boolean }> {
  const found = await db.from("ops_tickets").select("id, status").eq("session_hash", sessionHash(sessionId)).maybeSingle();
  check(found.error);
  const ticket = found.data as Row | null;
  if (!ticket) return { messages: [], escalated: false };
  const { data, error } = await db
    .from("ops_ticket_messages")
    .select("author, body, created_at")
    .eq("ticket_id", String(ticket.id))
    .order("created_at", { ascending: true })
    .limit(100);
  check(error);
  return {
    messages: ((data as Row[] | null) ?? []).map((row) => ({
      author: String(row.author),
      body: String(row.body),
      at: String(row.created_at),
    })),
    escalated: ticket.status === "escalated",
  };
}

/** A person answers an escalated ticket. The answer is emailed when the ticket has an address. */
export async function replyToTicket(
  db: Db,
  input: { ticketId: string; body: string; staff: Staff },
): Promise<{ emailed: boolean; detail: string | null }> {
  const body = input.body.trim();
  if (!body) throw new HttpError("Write a reply first.", 400);
  const found = await db.from("ops_tickets").select("*").eq("id", input.ticketId).maybeSingle();
  check(found.error);
  const ticket = found.data as Row | null;
  if (!ticket) throw new HttpError("Ticket not found", 404);

  const email = str(ticket.email);
  let emailed = false;
  let detail: string | null = null;
  if (email) {
    const sent = await sendPlainEmail({ to: email, subject: `Re: ${String(ticket.subject).slice(0, 120)}`, text: body });
    emailed = sent.sent;
    if (!sent.sent) {
      detail = sent.skipped ? "Email is not configured, so the reply was not emailed." : `The email did not send: ${sent.detail ?? "unknown error"}`;
    }
  } else {
    detail = "This ticket has no email address. The reply shows in the customer's chat window only.";
  }
  const saved = await db
    .from("ops_ticket_messages")
    .insert({ ticket_id: input.ticketId, author: "staff", body: body.slice(0, 5000) });
  check(saved.error);
  const solved = await db
    .from("ops_tickets")
    .update({ status: "solved", resolved_by: "person", updated_at: new Date().toISOString() })
    .eq("id", input.ticketId);
  check(solved.error);
  await recordEvent(db, {
    section: "support",
    actor: input.staff.name,
    kind: "human",
    text: `Answered ${str(ticket.name) ?? email ?? "a website visitor"}${emailed ? " by email" : ""}`,
    action: "ticket.staff_reply",
    actorId: input.staff.userId,
    ticketId: input.ticketId,
  });
  return { emailed, detail };
}
