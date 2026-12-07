import type { Db } from "@/lib/orders/storage";
import type { SectionId } from "./sections";
import type { EventKind } from "./types";

export type Row = Record<string, unknown>;

type DbError = { message: string; code?: string } | null;

/** The Agent Ops migration is applied separately. Until then its tables do not exist. */
export function isMissingTable(error: DbError): boolean {
  if (!error) return false;
  if (error.code === "42P01" || error.code === "PGRST205") return true;
  return /schema cache|does not exist/i.test(error.message) && /ops_/.test(error.message);
}

export class OpsTablesMissingError extends Error {
  constructor() {
    super("The Agent Ops tables have not been created yet. Apply the agent_ops migration.");
    this.name = "OpsTablesMissingError";
  }
}

/** Throws a clear error for a missing table, and the database message for anything else. */
export function check(error: DbError): void {
  if (!error) return;
  if (isMissingTable(error)) throw new OpsTablesMissingError();
  throw new Error(error.message);
}

export function str(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

export function num(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** The short order number staff see on the desk. */
export function orderRef(id: string): string {
  return `#${id.slice(0, 8).toUpperCase()}`;
}

export function money(cents: number | null | undefined): string {
  if (cents == null) return "—";
  return `$${(cents / 100).toFixed(2)}`;
}

export type NewEvent = {
  section: SectionId;
  actor: string;
  kind: EventKind;
  text: string;
  action?: string;
  actorId?: string | null;
  orderId?: string | null;
  leadId?: string | null;
  ticketId?: string | null;
};

/**
 * Writes one line to the live feed. The feed is a record of work that already happened,
 * so a failed write is logged and never undoes that work.
 */
export async function recordEvent(db: Db, event: NewEvent): Promise<void> {
  const text = event.text.replace(/\s+/g, " ").trim().slice(0, 500);
  if (!text) return;
  const { error } = await db.from("ops_events").insert({
    section: event.section,
    actor: event.actor.slice(0, 120),
    kind: event.kind,
    text,
    action: event.action ?? null,
    actor_id: event.actorId ?? null,
    order_id: event.orderId ?? null,
    lead_id: event.leadId ?? null,
    ticket_id: event.ticketId ?? null,
  });
  if (error && !isMissingTable(error)) console.error(`ops event not recorded: ${error.message}`);
}

export type RunHandle = { id: string | null; agentId: string; section: SectionId };

export async function startRun(
  db: Db,
  input: {
    agentId: string;
    section: SectionId;
    trigger: string;
    leadId?: string | null;
    orderId?: string | null;
    ticketId?: string | null;
  },
): Promise<RunHandle> {
  const { data, error } = await db
    .from("ops_agent_runs")
    .insert({
      agent_id: input.agentId,
      section: input.section,
      trigger: input.trigger.slice(0, 300),
      status: "running",
      progress: 10,
      lead_id: input.leadId ?? null,
      order_id: input.orderId ?? null,
      ticket_id: input.ticketId ?? null,
    })
    .select("id")
    .single();
  check(error);
  return { id: data ? String((data as Row).id) : null, agentId: input.agentId, section: input.section };
}

export async function finishRun(
  db: Db,
  run: RunHandle,
  result: {
    status: "done" | "failed" | "waiting";
    summary?: string;
    error?: string;
    model?: string | null;
    inputTokens?: number | null;
    outputTokens?: number | null;
  },
): Promise<void> {
  if (!run.id) return;
  const { error } = await db
    .from("ops_agent_runs")
    .update({
      status: result.status,
      progress: result.status === "failed" ? 0 : result.status === "waiting" ? 80 : 100,
      summary: result.summary?.slice(0, 500) ?? null,
      error: result.error?.slice(0, 500) ?? null,
      model: result.model ?? null,
      input_tokens: result.inputTokens ?? null,
      output_tokens: result.outputTokens ?? null,
      finished_at: result.status === "waiting" ? null : new Date().toISOString(),
    })
    .eq("id", run.id);
  if (error) console.error(`ops run not updated: ${error.message}`);
}
