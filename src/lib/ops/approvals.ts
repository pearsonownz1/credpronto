import { sendPlainEmail } from "@/lib/orders/email";
import { HttpError } from "@/lib/orders/errors";
import type { Db } from "@/lib/orders/storage";
import { agentById } from "./agents";
import type { SectionId } from "./sections";
import { check, recordEvent, str, type Row } from "./store";
import type { ApprovalKind } from "./types";

/** The second sequence email goes out this long after the first, unless the prospect has replied. */
export const FOLLOW_UP_DELAY_MS = 4 * 24 * 60 * 60 * 1000;

export type Staff = { userId: string; name: string };

export async function createApproval(
  db: Db,
  input: {
    kind: ApprovalKind;
    section: SectionId;
    agentId: string;
    title: string;
    summary?: string | null;
    payload: Record<string, unknown>;
    runId?: string | null;
    leadId?: string | null;
    pieceId?: string | null;
    organizationId?: string | null;
  },
): Promise<string> {
  const { data, error } = await db
    .from("ops_approvals")
    .insert({
      kind: input.kind,
      section: input.section,
      agent_id: input.agentId,
      title: input.title.slice(0, 200),
      summary: input.summary?.slice(0, 2000) ?? null,
      payload: input.payload,
      run_id: input.runId ?? null,
      lead_id: input.leadId ?? null,
      piece_id: input.pieceId ?? null,
      organization_id: input.organizationId ?? null,
    })
    .select("id")
    .single();
  check(error);
  return String((data as Row).id);
}

type Outcome = { ok: true; event: string } | { ok: false; error: string };

function ids(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

async function loadLead(db: Db, leadId: string | null): Promise<Row | null> {
  if (!leadId) return null;
  const { data, error } = await db.from("ops_leads").select("*").eq("id", leadId).maybeSingle();
  check(error);
  return (data as Row | null) ?? null;
}

async function moveLead(db: Db, lead: Row, stage: "contacted" | "opportunity", extra: Row = {}): Promise<void> {
  const order = ["new", "contacted", "opportunity", "won"];
  const now = new Date().toISOString();
  // A card only moves forward. A quote sent to a lead that already paid does not pull it back.
  const forward = order.indexOf(stage) > order.indexOf(String(lead.stage));
  const patch: Row = { ...extra, updated_at: now };
  if (forward) {
    patch.stage = stage;
    patch.stage_changed_at = now;
  }
  const { error } = await db.from("ops_leads").update(patch).eq("id", String(lead.id));
  check(error);
}

/** Sends one approved email. Returns the reason when nothing was sent. */
export async function sendMessage(db: Db, messageId: string, to: string): Promise<{ sent: true } | { sent: false; error: string }> {
  const { data, error } = await db.from("ops_messages").select("*").eq("id", messageId).maybeSingle();
  check(error);
  const message = data as Row | null;
  if (!message) return { sent: false, error: "The drafted message no longer exists." };
  if (message.status === "sent") return { sent: true };
  const result = await sendPlainEmail({
    to,
    subject: str(message.subject) ?? "CredPronto",
    text: String(message.body),
  });
  if (!result.sent) {
    const reason = result.skipped ? "Email is not configured, so nothing was sent." : `The email did not send: ${result.detail ?? "unknown error"}`;
    const failed = await db.from("ops_messages").update({ status: "failed", error: reason }).eq("id", messageId);
    check(failed.error);
    return { sent: false, error: reason };
  }
  const sent = await db
    .from("ops_messages")
    .update({ status: "sent", sent_at: new Date().toISOString(), error: null })
    .eq("id", messageId);
  check(sent.error);
  return { sent: true };
}

async function executeLeadEmail(db: Db, approval: Row, stage: "contacted" | "opportunity"): Promise<Outcome> {
  const lead = await loadLead(db, str(approval.lead_id));
  if (!lead) return { ok: false, error: "The lead no longer exists." };
  const to = str(lead.email);
  if (!to) return { ok: false, error: "This lead has no email address." };
  const payload = (approval.payload ?? {}) as Row;
  const messageId = str(payload.messageId);
  if (!messageId) return { ok: false, error: "The approval does not name a message." };
  const result = await sendMessage(db, messageId, to);
  if (!result.sent) return { ok: false, error: result.error };
  const quoteCents = typeof payload.quoteCents === "number" ? payload.quoteCents : null;
  await moveLead(db, lead, stage, quoteCents != null ? { quote_cents: quoteCents } : {});
  const name = String(lead.name);
  return {
    ok: true,
    event:
      stage === "opportunity"
        ? `Created opportunity for ${name} · $${((quoteCents ?? 0) / 100).toFixed(2)}`
        : approval.kind === "cart_reminder"
          ? `Reminded ${name} to finish checkout`
          : `Contacted ${name} by email`,
  };
}

async function executeSequence(db: Db, approval: Row): Promise<Outcome> {
  const lead = await loadLead(db, str(approval.lead_id));
  if (!lead) return { ok: false, error: "The lead no longer exists." };
  const to = str(lead.email);
  if (!to) return { ok: false, error: "This contact has no email address." };
  const messageIds = ids(((approval.payload ?? {}) as Row).messageIds);
  const { data, error } = await db.from("ops_messages").select("*").in("id", messageIds);
  check(error);
  const messages = ((data as Row[] | null) ?? []).sort(
    (a, b) => Number(a.sequence_step ?? 0) - Number(b.sequence_step ?? 0),
  );
  const first = messages.find((message) => message.sequence_step === 1);
  if (!first) return { ok: false, error: "The sequence has no first email." };
  const result = await sendMessage(db, String(first.id), to);
  if (!result.sent) return { ok: false, error: result.error };
  for (const message of messages) {
    if (message.sequence_step === 1 || message.status !== "pending_approval") continue;
    const patch: Row =
      message.channel === "email"
        ? { status: "approved", send_after: new Date(Date.now() + FOLLOW_UP_DELAY_MS).toISOString() }
        : { status: "by_hand" };
    const updated = await db.from("ops_messages").update(patch).eq("id", String(message.id));
    check(updated.error);
  }
  await moveLead(db, lead, "contacted");
  return { ok: true, event: `Started the sequence for ${String(lead.name)}: first email sent` };
}

async function executeTargetList(db: Db, approval: Row): Promise<Outcome> {
  const organizationIds = ids(((approval.payload ?? {}) as Row).organizationIds);
  if (organizationIds.length === 0) return { ok: false, error: "The list is empty." };
  const { data, error } = await db
    .from("ops_organizations")
    .update({ status: "kept" })
    .in("id", organizationIds)
    .eq("do_not_contact", false)
    .select("id");
  check(error);
  const kept = ((data as Row[] | null) ?? []).length;
  return { ok: true, event: `Target list approved: ${kept} organization${kept === 1 ? "" : "s"} kept` };
}

async function executePiece(db: Db, approval: Row): Promise<Outcome> {
  const pieceId = str(approval.piece_id);
  if (!pieceId) return { ok: false, error: "The approval does not name a piece." };
  const { data, error } = await db
    .from("ops_marketing_pieces")
    .update({ status: "approved" })
    .eq("id", pieceId)
    .select("title, channel")
    .maybeSingle();
  check(error);
  if (!data) return { ok: false, error: "The piece no longer exists." };
  return { ok: true, event: `Approved for ${String((data as Row).channel)}: ${String((data as Row).title)}` };
}

async function execute(db: Db, approval: Row): Promise<Outcome> {
  switch (approval.kind as ApprovalKind) {
    case "outreach_message":
    case "cart_reminder":
      return executeLeadEmail(db, approval, "contacted");
    case "quote":
      return executeLeadEmail(db, approval, "opportunity");
    case "sequence":
      return executeSequence(db, approval);
    case "target_list":
      return executeTargetList(db, approval);
    case "marketing_piece":
      return executePiece(db, approval);
    default:
      return { ok: false, error: "Unknown approval kind." };
  }
}

async function runExecution(db: Db, approval: Row): Promise<{ executed: boolean; error: string | null }> {
  const id = String(approval.id);
  const section = approval.section as SectionId;
  const agent = agentById(String(approval.agent_id));
  let outcome: Outcome;
  try {
    outcome = await execute(db, approval);
  } catch (error) {
    outcome = { ok: false, error: error instanceof Error ? error.message : "The step failed." };
  }
  const runId = str(approval.run_id);
  if (!outcome.ok) {
    const failed = await db.from("ops_approvals").update({ execution_error: outcome.error.slice(0, 500) }).eq("id", id);
    check(failed.error);
    return { executed: false, error: outcome.error };
  }
  const done = await db
    .from("ops_approvals")
    .update({ executed_at: new Date().toISOString(), execution_error: null })
    .eq("id", id);
  check(done.error);
  if (runId) {
    await db
      .from("ops_agent_runs")
      .update({ status: "done", progress: 100, finished_at: new Date().toISOString() })
      .eq("id", runId);
  }
  await recordEvent(db, {
    section,
    actor: agent?.name ?? "Agent",
    kind: "agent",
    text: outcome.event,
    action: `${String(approval.kind)}.executed`,
    leadId: str(approval.lead_id),
  });
  return { executed: true, error: null };
}

async function markSentBack(db: Db, approval: Row): Promise<void> {
  const payload = (approval.payload ?? {}) as Row;
  const messageIds = [...ids(payload.messageIds), ...(str(payload.messageId) ? [String(payload.messageId)] : [])];
  if (messageIds.length > 0) {
    const { error } = await db.from("ops_messages").update({ status: "sent_back" }).in("id", messageIds);
    check(error);
  }
  const pieceId = str(approval.piece_id);
  if (pieceId) {
    const { error } = await db.from("ops_marketing_pieces").update({ status: "sent_back" }).eq("id", pieceId);
    check(error);
  }
  const runId = str(approval.run_id);
  if (runId) {
    await db
      .from("ops_agent_runs")
      .update({ status: "done", progress: 100, summary: "Sent back by staff", finished_at: new Date().toISOString() })
      .eq("id", runId);
  }
}

/**
 * The human gate. The gated work runs only inside this function, after the row has moved from
 * pending to approved under the named person. A second decision on the same row is refused.
 */
export async function decideApproval(
  db: Db,
  input: { id: string; decision: "approve" | "send_back"; note?: string | null; staff: Staff },
): Promise<{ status: "approved" | "sent_back"; executed: boolean; error: string | null }> {
  const status = input.decision === "approve" ? "approved" : "sent_back";
  const { data, error } = await db
    .from("ops_approvals")
    .update({
      status,
      decided_at: new Date().toISOString(),
      decided_by: input.staff.userId,
      decided_by_name: input.staff.name.slice(0, 200),
      note: input.note?.trim().slice(0, 2000) || null,
    })
    .eq("id", input.id)
    .eq("status", "pending")
    .select("*")
    .maybeSingle();
  check(error);
  const approval = data as Row | null;
  if (!approval) throw new HttpError("That item was already decided.", 409);

  await recordEvent(db, {
    section: approval.section as SectionId,
    actor: input.staff.name,
    kind: "human",
    text: `${status === "approved" ? "Approved" : "Sent back"}: ${String(approval.title)}`,
    action: `${String(approval.kind)}.${status}`,
    actorId: input.staff.userId,
    leadId: str(approval.lead_id),
  });

  if (status === "sent_back") {
    await markSentBack(db, approval);
    return { status, executed: false, error: null };
  }
  const result = await runExecution(db, approval);
  return { status, ...result };
}

/** Runs an approved step again after it failed, for example once email is configured. */
export async function retryApproval(db: Db, id: string): Promise<{ executed: boolean; error: string | null }> {
  const { data, error } = await db.from("ops_approvals").select("*").eq("id", id).maybeSingle();
  check(error);
  const approval = data as Row | null;
  if (!approval) throw new HttpError("Approval not found", 404);
  if (approval.status !== "approved") throw new HttpError("Only an approved item can be run.", 409);
  if (approval.executed_at) throw new HttpError("That item already ran.", 409);
  return runExecution(db, approval);
}
