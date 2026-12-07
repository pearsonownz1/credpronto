import { BUSINESS_TIME_ZONE } from "@/lib/orders/business-hours";
import type { Db } from "@/lib/orders/storage";
import { syncCartLeads } from "./carts";
import { refreshAdDaysIfDue } from "./google";
import { syncWonLeads } from "./leads";
import { refreshTracking } from "./shippo";
import { sendDueFollowUps } from "./outbound";
import { check, finishRun, isMissingTable, num, orderRef, recordEvent, startRun, str, type Row } from "./store";

const DAY_MS = 24 * 60 * 60 * 1000;

export function laneFor(order: { order_type?: unknown; service_type?: unknown }): "translation" | "evaluation" | "letter" {
  const kind = String(order.order_type ?? order.service_type ?? "translation");
  if (kind === "evaluation" || order.service_type === "evaluation") return "evaluation";
  if (kind === "expert_letter" || order.service_type === "expert_letter") return "letter";
  return "translation";
}

const LANE_WORDS = { translation: "translation", evaluation: "evaluation", letter: "expert letter" } as const;

/**
 * Intake agent. Runs every five minutes. Each paid order gets one pipeline record and a lane.
 * The same tick moves paid leads to Won and sends follow-up emails that are due.
 */
export async function runIntakeTick(
  db: Db,
  now = new Date(),
): Promise<{ tables: boolean; pickedUp: number; won: number; followUps: number; carts: number; reminders: number; tracking: number }> {
  const since = new Date(now.getTime() - 14 * DAY_MS).toISOString();
  const paid = await db
    .from("orders")
    .select("id, service_type, order_type, paid_at, customers(name, email)")
    .not("paid_at", "is", null)
    .gte("paid_at", since)
    .order("paid_at", { ascending: true })
    .limit(500);
  if (paid.error) throw new Error(paid.error.message);
  const orders = (paid.data as Row[] | null) ?? [];

  const known = await db
    .from("ops_pipeline_records")
    .select("order_id")
    .in("order_id", orders.length > 0 ? orders.map((order) => String(order.id)) : ["00000000-0000-0000-0000-000000000000"]);
  if (isMissingTable(known.error)) return { tables: false, pickedUp: 0, won: 0, followUps: 0, carts: 0, reminders: 0, tracking: 0 };
  check(known.error);
  const have = new Set(((known.data as Row[] | null) ?? []).map((row) => String(row.order_id)));
  const fresh = orders.filter((order) => !have.has(String(order.id)));

  let pickedUp = 0;
  if (fresh.length > 0) {
    const run = await startRun(db, { agentId: "intake", section: "orders", trigger: "5-minute check for new paid orders" });
    for (const order of fresh) {
      const lane = laneFor(order);
      const inserted = await db.from("ops_pipeline_records").insert({ order_id: String(order.id), lane });
      // Two ticks can overlap. The unique key keeps one record per order.
      if (inserted.error?.code === "23505") continue;
      check(inserted.error);
      pickedUp += 1;
      await recordEvent(db, {
        section: "orders",
        actor: "Intake agent",
        kind: "agent",
        text: `Picked up order ${orderRef(String(order.id))} and put it in the ${LANE_WORDS[lane]} lane`,
        action: "order.picked_up",
        orderId: String(order.id),
      });
    }
    await finishRun(db, run, { status: "done", summary: `Picked up ${pickedUp} paid order${pickedUp === 1 ? "" : "s"}` });
  }

  const won = await syncWonLeads(db);
  const followUps = await sendDueFollowUps(db, now);
  // The steps below depend on Settings and the second migration. One failing never stops the tick.
  const extra = { carts: 0, reminders: 0, tracking: 0 };
  try {
    const carts = await syncCartLeads(db, now);
    extra.carts = carts.created;
    extra.reminders = carts.reminders;
  } catch (error) {
    console.error(`cart leads failed: ${error instanceof Error ? error.message : "unknown"}`);
  }
  try {
    extra.tracking = await refreshTracking(db, now);
  } catch (error) {
    console.error(`tracking refresh failed: ${error instanceof Error ? error.message : "unknown"}`);
  }
  await refreshAdDaysIfDue(db, now);
  return { tables: true, pickedUp, won, followUps, ...extra };
}

/** Monday of the week that contains `date`, in the business time zone, as YYYY-MM-DD. */
export function weekStart(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: BUSINESS_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const offset = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(get("weekday"));
  const day = new Date(Date.UTC(Number(get("year")), Number(get("month")) - 1, Number(get("day"))));
  day.setUTCDate(day.getUTCDate() - Math.max(0, offset));
  return day.toISOString().slice(0, 10);
}

/** Average hours from paid to delivered, for orders delivered in the window. Null when there were none. */
export async function averageTurnaroundHours(db: Db, from: string, to: string): Promise<number | null> {
  const { data, error } = await db
    .from("deliveries")
    .select("delivered_at, orders(paid_at)")
    .not("delivered_at", "is", null)
    .gte("delivered_at", from)
    .lt("delivered_at", to)
    .limit(1000);
  if (error) throw new Error(error.message);
  const hours: number[] = [];
  for (const row of (data as Row[] | null) ?? []) {
    const order = row.orders as Row | Row[] | null;
    const paidAt = str((Array.isArray(order) ? order[0] : order)?.paid_at);
    const deliveredAt = str(row.delivered_at);
    if (!paidAt || !deliveredAt) continue;
    const span = (new Date(deliveredAt).getTime() - new Date(paidAt).getTime()) / 3_600_000;
    if (Number.isFinite(span) && span >= 0) hours.push(span);
  }
  if (hours.length === 0) return null;
  return Math.round((hours.reduce((sum, value) => sum + value, 0) / hours.length) * 10) / 10;
}

async function count(db: Db, table: string, column: string, from: string, to: string, filter?: [string, string]): Promise<number> {
  let query = db.from(table).select("id", { count: "exact", head: true }).gte(column, from).lt(column, to);
  if (filter) query = query.eq(filter[0], filter[1]);
  const { count: total, error } = await query;
  if (error) throw new Error(error.message);
  return total ?? 0;
}

/**
 * Weekly learning agent. Records counts for the last seven days. It stores no names, emails or
 * document text, and it does not train or switch a model.
 */
export async function runWeeklyLearning(db: Db, now = new Date()): Promise<{ tables: boolean; weekStart: string }> {
  const to = now.toISOString();
  const from = new Date(now.getTime() - 7 * DAY_MS).toISOString();
  const before = new Date(now.getTime() - 14 * DAY_MS).toISOString();
  const week = weekStart(new Date(now.getTime() - DAY_MS));

  const probe = await db.from("ops_learning_runs").select("id").limit(1);
  if (isMissingTable(probe.error)) return { tables: false, weekStart: week };
  check(probe.error);

  const run = await startRun(db, { agentId: "learning", section: "learning", trigger: "Weekly run" });
  try {
    const [approvals, staffEdits, previewCorrections, finalCorrections, turnaround, previousTurnaround] = await Promise.all([
      count(db, "order_events", "created_at", from, to, ["type", "approved"]),
      count(db, "order_events", "created_at", from, to, ["type", "translation_edited"]),
      count(db, "corrections", "created_at", from, to),
      count(db, "order_final_corrections", "created_at", from, to),
      averageTurnaroundHours(db, from, to),
      averageTurnaroundHours(db, before, from),
    ]);

    const paid = await db.from("orders").select("billable_pages, utm_source").not("paid_at", "is", null).gte("paid_at", from).lt("paid_at", to).limit(2000);
    if (paid.error) throw new Error(paid.error.message);
    const paidRows = (paid.data as Row[] | null) ?? [];
    const pages = paidRows.reduce((sum, row) => sum + (num(row.billable_pages) ?? 0), 0);
    const sources: Record<string, number> = {};
    for (const row of paidRows) {
      const source = str(row.utm_source)?.slice(0, 40) ?? "direct";
      sources[source] = (sources[source] ?? 0) + 1;
    }

    const wonLeads = await db.from("ops_leads").select("source").eq("stage", "won").gte("stage_changed_at", from).lt("stage_changed_at", to);
    check(wonLeads.error);
    const wins: Record<string, number> = {};
    for (const row of (wonLeads.data as Row[] | null) ?? []) wins[String(row.source)] = (wins[String(row.source)] ?? 0) + 1;

    const gates = await db.from("ops_approvals").select("status").neq("status", "pending").gte("decided_at", from).lt("decided_at", to);
    check(gates.error);
    const gateRows = (gates.data as Row[] | null) ?? [];

    const stats = {
      approvals,
      corrections: previewCorrections + finalCorrections,
      finalCorrections,
      staffEdits,
      pagesPaid: pages,
      staffEditsPerPage: pages > 0 ? Math.round((staffEdits / pages) * 100) / 100 : null,
      turnaroundHours: turnaround,
      previousTurnaroundHours: previousTurnaround,
      paidOrders: paidRows.length,
      paidOrdersBySource: sources,
      wonLeadsBySource: wins,
      gatesApproved: gateRows.filter((row) => row.status === "approved").length,
      gatesSentBack: gateRows.filter((row) => row.status === "sent_back").length,
    };
    const saved = await db.from("ops_learning_runs").upsert({ week_start: week, stats }, { onConflict: "week_start" });
    check(saved.error);
    const summary = `Week of ${week}: ${approvals} approval${approvals === 1 ? "" : "s"}, ${stats.corrections} correction${stats.corrections === 1 ? "" : "s"}${turnaround != null ? `, turnaround ${turnaround} h` : ""}`;
    await finishRun(db, run, { status: "done", summary });
    await recordEvent(db, { section: "learning", actor: "Weekly learning agent", kind: "agent", text: summary, action: "learning.recorded" });
    return { tables: true, weekStart: week };
  } catch (error) {
    await finishRun(db, run, { status: "failed", error: error instanceof Error ? error.message : "Failed" });
    throw error;
  }
}
