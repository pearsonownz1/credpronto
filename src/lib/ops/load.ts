import type { Db } from "@/lib/orders/storage";
import { DEFAULT_CLAUDE_MODEL } from "./integration-catalog";
import { integrationViews } from "./integrations";
import { aiConfigured, opsModelId } from "./model";
import { buildOpsState, emptyRaw, FEED_LIMIT, type RawOps } from "./state";
import { isMissingTable, str, type Row } from "./store";
import type { OpsSetup, OpsState } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

const ORDER_COLUMNS =
  "id, status, service_type, order_type, service, total_cents, created_at, paid_at, review_reason, source_language, progress, " +
  "mail_status, mail_tracking, mail_carrier, mail_shipped_at, shipping_city, shipping_state, " +
  "customers(name, email), deliveries(approved_at, delivered_at)";

export function opsSetup(tables: boolean): OpsSetup {
  return {
    tables,
    ai: aiConfigured(),
    email: Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM),
    model: opsModelId(),
    integrationTables: false,
    connected: [],
  };
}

type Result = { data: unknown; error: { message: string; code?: string } | null };

/** Rows from a table the app has always had. An error here is a real error. */
function rows(result: Result): Row[] {
  if (result.error) throw new Error(result.error.message);
  return (result.data as Row[] | null) ?? [];
}

/** Rows from an Agent Ops table. A missing table is reported once and reads as empty. */
function opsRows(result: Result, missing: { value: boolean }): Row[] {
  if (result.error) {
    if (isMissingTable(result.error)) {
      missing.value = true;
      return [];
    }
    throw new Error(result.error.message);
  }
  return (result.data as Row[] | null) ?? [];
}

/** Everything the desk shows, read from the database in one pass. */
export async function loadRawOps(db: Db, now = new Date()): Promise<RawOps> {
  const dayAgo = new Date(now.getTime() - DAY_MS).toISOString();
  const weekAgo = new Date(now.getTime() - 7 * DAY_MS).toISOString();
  const monthAgo = new Date(now.getTime() - 30 * DAY_MS).toISOString();
  const missing = { value: false };
  // The integrations migration is separate. Its tables can be missing while the rest work.
  const missingIntegrations = { value: false };

  const [
    paidOrders,
    activeOrders,
    orderEvents,
    previewCorrections,
    finalCorrections,
    delivered,
    events,
    pendingApprovals,
    decidedApprovals,
    runs,
    leads,
    tickets,
    pieces,
    organizations,
    learning,
    shipments,
    adDays,
    views,
  ] = await Promise.all([
    db.from("orders").select(ORDER_COLUMNS).not("paid_at", "is", null).order("paid_at", { ascending: false }).limit(150),
    db
      .from("orders")
      .select(ORDER_COLUMNS)
      .in("status", ["processing", "needs_review", "correction_requested"])
      .order("created_at", { ascending: false })
      .limit(100),
    db
      .from("order_events")
      .select("id, order_id, type, created_at, orders(id, service_type, order_type, service, total_cents, customers(name, email))")
      .in("type", ["paid", "upload_done", "preview_ready", "approved", "translation_edited", "note_added", "downloaded", "refunded"])
      .gte("created_at", dayAgo)
      .order("created_at", { ascending: false })
      .limit(FEED_LIMIT),
    db.from("corrections").select("id, order_id, passage, note, status, created_at").eq("status", "open").order("created_at", { ascending: false }).limit(50),
    db
      .from("order_final_corrections")
      .select("id, order_id, request_text, status, created_at, fixed_at")
      .gte("created_at", monthAgo)
      .order("created_at", { ascending: false })
      .limit(50),
    db.from("deliveries").select("delivered_at, orders(paid_at)").not("delivered_at", "is", null).gte("delivered_at", weekAgo).limit(1000),
    db.from("ops_events").select("*").order("created_at", { ascending: false }).limit(FEED_LIMIT),
    db.from("ops_approvals").select("*").or("status.eq.pending,and(status.eq.approved,executed_at.is.null)").order("requested_at", { ascending: true }).limit(200),
    db.from("ops_approvals").select("*").neq("status", "pending").order("decided_at", { ascending: false }).limit(60),
    db.from("ops_agent_runs").select("*").order("started_at", { ascending: false }).limit(300),
    db.from("ops_leads").select("*").or(`stage.in.(new,contacted,opportunity),stage_changed_at.gte."${monthAgo}"`).order("created_at", { ascending: false }).limit(400),
    db.from("ops_tickets").select("*").order("updated_at", { ascending: false }).limit(100),
    db.from("ops_marketing_pieces").select("*").order("created_at", { ascending: false }).limit(120),
    db.from("ops_organizations").select("*").order("created_at", { ascending: false }).limit(200),
    db.from("ops_learning_runs").select("*").order("week_start", { ascending: false }).limit(12),
    db.from("ops_shipments").select("*").order("created_at", { ascending: false }).limit(60),
    db.from("ops_ad_days").select("*").order("day", { ascending: false }).limit(14),
    integrationViews(db).catch(() => ({ tables: false, items: [] })),
  ]);

  const orderMap = new Map<string, Row>();
  for (const row of [...rows(paidOrders), ...rows(activeOrders)]) orderMap.set(String(row.id), row);
  const orderIds = [...orderMap.keys()];
  const leadRows = opsRows(leads, missing);
  const ticketRows = opsRows(tickets, missing);
  const organizationRows = opsRows(organizations, missing);
  const none = ["00000000-0000-0000-0000-000000000000"];
  const idsOr = (list: Row[]) => (list.length > 0 ? list.map((row) => String(row.id)) : none);

  const [qaRuns, pipeline, messages, ticketMessages, contacts] = await Promise.all([
    db.from("order_qa_runs").select("order_id, attempt, status, score").in("order_id", orderIds.length > 0 ? orderIds : none),
    db.from("ops_pipeline_records").select("order_id, lane, created_at").in("order_id", orderIds.length > 0 ? orderIds : none),
    db.from("ops_messages").select("*").in("lead_id", idsOr(leadRows)).order("created_at", { ascending: true }).limit(1500),
    db.from("ops_ticket_messages").select("*").in("ticket_id", idsOr(ticketRows)).order("created_at", { ascending: true }).limit(1500),
    db.from("ops_contacts").select("*").in("organization_id", idsOr(organizationRows)).limit(600),
  ]);

  const approvalRows = [...opsRows(pendingApprovals, missing), ...opsRows(decidedApprovals, missing)];
  const seen = new Set<string>();
  const raw: RawOps = {
    ...emptyRaw(opsSetup(true)),
    orders: [...orderMap.values()],
    qaRuns: rows(qaRuns),
    pipeline: opsRows(pipeline, missing),
    orderEvents: rows(orderEvents),
    previewCorrections: rows(previewCorrections),
    finalCorrections: rows(finalCorrections),
    delivered: rows(delivered)
      .map((row) => {
        const order = Array.isArray(row.orders) ? (row.orders[0] as Row | undefined) : (row.orders as Row | null);
        return { deliveredAt: str(row.delivered_at), paidAt: str(order?.paid_at) };
      })
      .filter((row): row is { deliveredAt: string; paidAt: string } => row.deliveredAt != null && row.paidAt != null),
    events: opsRows(events, missing),
    approvals: approvalRows.filter((row) => (seen.has(String(row.id)) ? false : (seen.add(String(row.id)), true))),
    runs: opsRows(runs, missing),
    leads: leadRows,
    messages: opsRows(messages, missing),
    tickets: ticketRows,
    ticketMessages: opsRows(ticketMessages, missing),
    pieces: opsRows(pieces, missing),
    organizations: organizationRows,
    contacts: opsRows(contacts, missing),
    learning: opsRows(learning, missing),
    shipments: opsRows(shipments, missingIntegrations),
    adDays: opsRows(adDays, missingIntegrations),
  };
  const connected = views.items.filter((item) => item.configured).map((item) => item.id as string);
  const claude = views.items.find((item) => item.id === "anthropic" && item.configured);
  const setup = opsSetup(!missing.value);
  raw.setup = {
    ...setup,
    ai: setup.ai || Boolean(claude),
    model: claude ? claude.config.model || DEFAULT_CLAUDE_MODEL : setup.model,
    integrationTables: views.tables && !missingIntegrations.value,
    connected,
  };
  return raw;
}

export async function loadOpsState(db: Db, now = new Date()): Promise<OpsState> {
  return buildOpsState(await loadRawOps(db, now), now);
}

/** Mock mode has no database. The desk renders with nothing in it. */
export function emptyOpsState(now = new Date()): OpsState {
  return buildOpsState(emptyRaw(opsSetup(false)), now);
}
