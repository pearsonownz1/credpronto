import { accountLink } from "@/lib/orders/email";
import type { Db } from "@/lib/orders/storage";
import { createApproval, sendMessage } from "./approvals";
import { loadIntegration } from "./integrations";
import { serviceLabel } from "./state";
import { check, finishRun, isMissingTable, money, num, recordEvent, startRun, str, type Row } from "./store";

const DAY_MS = 24 * 60 * 60 * 1000;
/** A started order becomes a card once it has sat unpaid this long. */
const CART_AGE_MS = 30 * 60 * 1000;
/** Orders with a price that the customer has not paid for. */
const CART_STATUSES = ["quoted", "confirmed", "preview_ready", "correction_requested"];

export type CartSettings = { hours: number; mode: "approve" | "auto" | "off" };

/** Staff approve each reminder unless Settings says otherwise. */
export async function cartSettings(db: Db): Promise<CartSettings> {
  const stored = await loadIntegration(db, "cart_reminders").catch(() => null);
  const hours = Number(stored?.config.hours);
  const mode = stored?.config.mode;
  return {
    hours: Number.isFinite(hours) && hours > 0 ? Math.min(hours, 24 * 14) : 2,
    mode: mode === "auto" || mode === "off" ? mode : "approve",
  };
}

function leadService(order: Row): string {
  if (order.order_type === "evaluation" || order.service_type === "evaluation") {
    return order.service === "course_by_course" ? "course_by_course" : "credential_evaluation";
  }
  if (order.service_type === "expert_letter") return "expert_opinion_letter";
  return "certified_translation";
}

export function reminderEmail(input: { name: string | null; service: string; totalCents: number | null }): { subject: string; body: string } {
  const first = input.name?.trim().split(/\s+/)[0];
  return {
    subject: "Your CredPronto order is waiting",
    body: [
      `Hi${first ? ` ${first}` : ""},`,
      "",
      `You started a ${input.service.toLowerCase()} with CredPronto${input.totalCents != null ? ` (${money(input.totalCents)})` : ""} and it is saved.`,
      "",
      "To pick up where you left off, open the link in the first email we sent you, or sign in with this email address here:",
      accountLink(),
      "",
      "You only pay once you are happy with what you see. Reply to this email if you have a question.",
      "",
      "CredPronto",
    ].join("\n"),
  };
}

/**
 * Cart leads. Someone who starts an order and has not paid gets a card under New lead.
 * After the wait set in Settings, a reminder email is drafted. It is held for staff unless
 * Settings says to send it automatically. A sent reminder moves the card to Contacted.
 */
export async function syncCartLeads(db: Db, now = new Date()): Promise<{ created: number; reminders: number }> {
  const found = await db
    .from("orders")
    .select("id, status, service_type, order_type, service, total_cents, created_at, customers(name, email)")
    .is("paid_at", null)
    .in("status", CART_STATUSES)
    .gte("created_at", new Date(now.getTime() - 14 * DAY_MS).toISOString())
    .lte("created_at", new Date(now.getTime() - CART_AGE_MS).toISOString())
    .order("created_at", { ascending: true })
    .limit(200);
  if (found.error) throw new Error(found.error.message);
  const orders = ((found.data as Row[] | null) ?? []).filter((order) => {
    const customer = (Array.isArray(order.customers) ? order.customers[0] : order.customers) as Row | null;
    return Boolean(str(customer?.email));
  });
  const orderById = new Map(orders.map((order) => [String(order.id), order]));

  const existing = await db.from("ops_leads").select("id, order_id, stage, name, email, created_at").eq("source", "cart").limit(1000);
  if (isMissingTable(existing.error)) return { created: 0, reminders: 0 };
  check(existing.error);
  const cards = (existing.data as Row[] | null) ?? [];
  const have = new Set(cards.map((card) => String(card.order_id)));

  let created = 0;
  for (const order of orders) {
    const orderId = String(order.id);
    if (have.has(orderId)) continue;
    const customer = (Array.isArray(order.customers) ? order.customers[0] : order.customers) as Row;
    const email = String(customer.email);
    const inserted = await db
      .from("ops_leads")
      .insert({
        source: "cart",
        name: str(customer.name) ?? email,
        email,
        need: `Started a ${serviceLabel(order).toLowerCase()} order · ${money(num(order.total_cents))}`,
        service: leadService(order),
        came_from: "Started an order on credpronto.com",
        order_id: orderId,
      })
      .select("id, order_id, stage, name, email, created_at")
      .single();
    // The unique index keeps one card per order when two ticks overlap.
    if (inserted.error?.code === "23505") continue;
    check(inserted.error);
    cards.push(inserted.data as Row);
    created += 1;
    await recordEvent(db, {
      section: "sales_in",
      actor: str(customer.name) ?? email,
      kind: "customer",
      text: `Started an order and has not paid · ${money(num(order.total_cents))}`,
      action: "cart.started",
      leadId: String((inserted.data as Row).id),
      orderId,
    });
  }

  const settings = await cartSettings(db);
  if (settings.mode === "off") return { created, reminders: 0 };
  const due = cards.filter((card) => {
    const order = orderById.get(String(card.order_id));
    return card.stage === "new" && order != null && now.getTime() - new Date(String(order.created_at)).getTime() >= settings.hours * 3_600_000;
  });
  if (due.length === 0) return { created, reminders: 0 };
  const sent = await db
    .from("ops_messages")
    .select("lead_id")
    .eq("purpose", "cart_reminder")
    .in("lead_id", due.map((card) => String(card.id)));
  check(sent.error);
  const reminded = new Set(((sent.data as Row[] | null) ?? []).map((row) => String(row.lead_id)));

  let reminders = 0;
  for (const card of due) {
    const leadId = String(card.id);
    if (reminded.has(leadId)) continue;
    const order = orderById.get(String(card.order_id)) as Row;
    const email = reminderEmail({ name: str(card.name), service: serviceLabel(order), totalCents: num(order.total_cents) });
    const run = await startRun(db, { agentId: "cart_reminder", section: "sales_in", trigger: "An order sat unpaid", leadId, orderId: String(order.id) });
    const message = await db
      .from("ops_messages")
      .insert({
        lead_id: leadId,
        channel: "email",
        direction: "out",
        purpose: "cart_reminder",
        subject: email.subject,
        body: email.body,
        status: settings.mode === "auto" ? "approved" : "pending_approval",
      })
      .select("id")
      .single();
    check(message.error);
    const messageId = String((message.data as Row).id);
    reminders += 1;
    if (settings.mode === "auto") {
      const result = await sendMessage(db, messageId, String(card.email));
      if (result.sent) {
        const stamp = new Date().toISOString();
        const moved = await db.from("ops_leads").update({ stage: "contacted", stage_changed_at: stamp, updated_at: stamp }).eq("id", leadId).eq("stage", "new");
        check(moved.error);
        await finishRun(db, run, { status: "done", summary: `Reminded ${String(card.name)} to finish checkout` });
        await recordEvent(db, { section: "sales_in", actor: "Cart reminder agent", kind: "agent", text: `Reminded ${String(card.name)} to finish checkout`, action: "cart.reminded", leadId });
      } else {
        await finishRun(db, run, { status: "failed", error: result.error });
      }
      continue;
    }
    await createApproval(db, {
      kind: "cart_reminder",
      section: "sales_in",
      agentId: "cart_reminder",
      title: `Checkout reminder to ${String(card.name)}`,
      summary: `To ${String(card.email)}\nSubject: ${email.subject}\n\n${email.body}`,
      payload: { messageId },
      runId: run.id,
      leadId,
    });
    await finishRun(db, run, { status: "waiting", summary: `Drafted a checkout reminder to ${String(card.name)}` });
    await recordEvent(db, {
      section: "sales_in",
      actor: "Cart reminder agent",
      kind: "agent",
      text: `Drafted a checkout reminder to ${String(card.name)}. Waiting for staff approval`,
      action: "cart.reminder_drafted",
      leadId,
    });
  }
  return { created, reminders };
}
