import { z } from "zod";
import { AiUnavailableError, HttpError } from "@/lib/orders/errors";
import type { Db } from "@/lib/orders/storage";
import { createApproval, sendMessage, type Staff } from "./approvals";
import { DATA_RULE, draft, fenced } from "./model";
import { priceListFacts } from "./pricing";
import { check, finishRun, recordEvent, startRun, str, type Row } from "./store";
import { validEmail } from "./support";

export const ORGANIZATION_KINDS = ["law_firm", "university", "attorney", "other"] as const;

const scoreSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      score: z.number().int().min(0).max(100),
      reason: z.string().max(200),
      keep: z.boolean(),
    }),
  ),
});

const sequenceSchema = z.object({
  email: z.object({ subject: z.string().min(3).max(120), body: z.string().min(40).max(1500) }),
  linkedin: z.string().min(20).max(300),
  followUp: z.object({ subject: z.string().min(3).max(120), body: z.string().min(40).max(900) }),
});

const replySchema = z.object({
  label: z.enum(["interested", "not_now", "no"]),
  nextStep: z.string().max(240),
});

export const REPLY_LABELS: Record<string, string> = { interested: "Interested", not_now: "Not now", no: "No" };

export type NewOrganization = {
  name: string;
  kind: (typeof ORGANIZATION_KINDS)[number];
  website?: string | null;
  doNotContact?: boolean;
  contact?: { name: string; role?: string | null; email?: string | null } | null;
};

/** Staff add the organization and, when they know it, the right person there. */
export async function addOrganization(db: Db, input: NewOrganization, staff: Staff): Promise<string> {
  const name = input.name.trim();
  if (!name) throw new HttpError("Enter the organization's name.", 400);
  const created = await db
    .from("ops_organizations")
    .insert({
      name: name.slice(0, 200),
      kind: input.kind,
      website: input.website?.trim().slice(0, 300) || null,
      do_not_contact: input.doNotContact === true,
    })
    .select("id")
    .single();
  check(created.error);
  const organizationId = String((created.data as Row).id);
  const contactName = input.contact?.name.trim();
  if (contactName) {
    const email = input.contact?.email ? validEmail(input.contact.email) : null;
    if (input.contact?.email && !email) throw new HttpError("That contact email does not look right.", 400);
    const contact = await db.from("ops_contacts").insert({
      organization_id: organizationId,
      name: contactName.slice(0, 200),
      role: input.contact?.role?.trim().slice(0, 200) || null,
      email,
    });
    check(contact.error);
  }
  await recordEvent(db, {
    section: "sales_out",
    actor: staff.name,
    kind: "human",
    text: `Added ${name} to the prospect list`,
    action: "organization.added",
    actorId: staff.userId,
  });
  return organizationId;
}

/**
 * Prospect list agent. Scores the organizations staff added and proposes which to keep.
 * Do-not-contact names are removed before the list goes to staff.
 */
export async function scoreProspects(db: Db): Promise<{ scored: number }> {
  const found = await db
    .from("ops_organizations")
    .select("id, name, kind, website, do_not_contact")
    .eq("status", "found")
    .order("created_at", { ascending: true })
    .limit(40);
  check(found.error);
  const organizations = (found.data as Row[] | null) ?? [];
  if (organizations.length === 0) throw new HttpError("There are no new organizations to score.", 400);

  const run = await startRun(db, {
    agentId: "prospect_list",
    section: "sales_out",
    trigger: `${organizations.length} new organization${organizations.length === 1 ? "" : "s"} to score`,
  });
  try {
    const drafted = await draft(
      scoreSchema,
      [
        "You score prospect organizations for CredPronto, which sells certified translations and credential evaluations.",
        "Good prospects regularly need these for clients or applicants: immigration law firms, universities and admissions offices, licensing boards, HR and relocation teams.",
        "Score each 0 to 100 from the name, kind and website only. Do not invent facts about them. Say so in the reason when there is too little to judge.",
        "Return one item per organization, using the id given. keep is true when the score is 60 or more.",
        DATA_RULE,
      ].join(" "),
      fenced(
        "organizations",
        organizations
          .map((row) => `id=${String(row.id)} | ${String(row.name)} | ${String(row.kind)} | ${str(row.website) ?? "no website"}`)
          .join("\n"),
      ),
    );
    const byId = new Map(drafted.output.items.map((item) => [item.id, item]));
    const keep: string[] = [];
    for (const row of organizations) {
      const item = byId.get(String(row.id));
      if (!item) continue;
      const updated = await db
        .from("ops_organizations")
        .update({ score: item.score, score_reason: item.reason, status: "scored" })
        .eq("id", String(row.id));
      check(updated.error);
      if (item.keep && row.do_not_contact !== true) keep.push(String(row.id));
    }
    if (keep.length > 0) {
      const names = organizations.filter((row) => keep.includes(String(row.id))).map((row) => String(row.name));
      await createApproval(db, {
        kind: "target_list",
        section: "sales_out",
        agentId: "prospect_list",
        title: `Target list: ${keep.length} organization${keep.length === 1 ? "" : "s"}`,
        summary: names.join("\n"),
        payload: { organizationIds: keep },
        runId: run.id,
      });
    }
    await finishRun(db, run, {
      status: keep.length > 0 ? "waiting" : "done",
      summary: `Scored ${byId.size}, proposed ${keep.length} to keep`,
      model: drafted.model,
      inputTokens: drafted.inputTokens,
      outputTokens: drafted.outputTokens,
    });
    await recordEvent(db, {
      section: "sales_out",
      actor: "Prospect list agent",
      kind: "agent",
      text: `Scored ${byId.size} organization${byId.size === 1 ? "" : "s"} and proposed ${keep.length} to keep. Waiting for staff to approve the list`,
      action: "prospects.scored",
    });
    return { scored: byId.size };
  } catch (error) {
    const reason = error instanceof AiUnavailableError ? "The AI model did not answer. Nothing was scored." : error instanceof Error ? error.message : "Failed";
    await finishRun(db, run, { status: "failed", error: reason });
    throw new HttpError(reason, error instanceof AiUnavailableError ? 503 : 500);
  }
}

/** Sequence agent. Three steps for one contact, held for staff. A lead card appears in the pipeline. */
export async function draftSequence(db: Db, contactId: string): Promise<void> {
  const found = await db
    .from("ops_contacts")
    .select("*, ops_organizations(id, name, kind, status, do_not_contact)")
    .eq("id", contactId)
    .maybeSingle();
  check(found.error);
  const contact = found.data as Row | null;
  if (!contact) throw new HttpError("Contact not found", 404);
  const organization = contact.ops_organizations as Row | null;
  if (!organization) throw new HttpError("That contact has no organization.", 400);
  if (organization.status !== "kept") throw new HttpError("Staff must approve the organization on the target list first.", 409);
  if (contact.do_not_contact === true || organization.do_not_contact === true) {
    throw new HttpError("This contact is marked do not contact.", 409);
  }
  const email = str(contact.email);
  if (!email) throw new HttpError("Add an email address for this contact first.", 400);
  const existing = await db.from("ops_leads").select("id").eq("contact_id", contactId).limit(1);
  check(existing.error);
  if ((existing.data as Row[] | null)?.length) throw new HttpError("This contact already has a sequence.", 409);

  const run = await startRun(db, { agentId: "sequence", section: "sales_out", trigger: `Contact ready: ${String(contact.name)}` });
  try {
    const drafted = await draft(
      sequenceSchema,
      [
        "You write a three-step outreach sequence from CredPronto to one person at an organization that may need certified translations or credential evaluations for its clients or applicants.",
        "Step 1 is a first email under 120 words. Step 2 is a LinkedIn connection note under 280 characters. Step 3 is a short follow-up email under 80 words.",
        "Be specific to their kind of organization, plain and polite. One clear ask: a short call or a reply.",
        "State a price only if it is in the price list. Do not invent customers, statistics, partnerships, guarantees or delivery times. Sign off as CredPronto.",
        "Plain text only.",
        DATA_RULE,
        `Price list:\n${priceListFacts()}`,
      ].join("\n"),
      fenced(
        "contact",
        `Name: ${String(contact.name)}\nRole: ${str(contact.role) ?? "unknown"}\nOrganization: ${String(organization.name)} (${String(organization.kind)})`,
      ),
    );
    const lead = await db
      .from("ops_leads")
      .insert({
        source: "outbound",
        name: String(contact.name),
        email,
        company: String(organization.name),
        need: "Outbound sequence",
        contact_id: contactId,
      })
      .select("id")
      .single();
    check(lead.error);
    const leadId = String((lead.data as Row).id);
    const rows = [
      { channel: "email", sequence_step: 1, subject: drafted.output.email.subject, body: drafted.output.email.body },
      { channel: "linkedin", sequence_step: 2, subject: null, body: drafted.output.linkedin },
      { channel: "email", sequence_step: 3, subject: drafted.output.followUp.subject, body: drafted.output.followUp.body },
    ].map((row) => ({
      ...row,
      lead_id: leadId,
      contact_id: contactId,
      direction: "out",
      purpose: "sequence",
      status: "pending_approval",
    }));
    const messages = await db.from("ops_messages").insert(rows).select("id");
    check(messages.error);
    await createApproval(db, {
      kind: "sequence",
      section: "sales_out",
      agentId: "sequence",
      title: `Sequence for ${String(contact.name)} at ${String(organization.name)}`,
      summary: [
        `To ${email}`,
        `1. Email now. Subject: ${drafted.output.email.subject}\n${drafted.output.email.body}`,
        `2. LinkedIn note, sent by hand:\n${drafted.output.linkedin}`,
        `3. Follow-up email in 4 days if there is no reply. Subject: ${drafted.output.followUp.subject}\n${drafted.output.followUp.body}`,
      ].join("\n\n"),
      payload: { messageIds: ((messages.data as Row[] | null) ?? []).map((row) => String(row.id)) },
      runId: run.id,
      leadId,
    });
    await finishRun(db, run, {
      status: "waiting",
      summary: `Drafted a 3-step sequence for ${String(contact.name)}`,
      model: drafted.model,
      inputTokens: drafted.inputTokens,
      outputTokens: drafted.outputTokens,
    });
    await recordEvent(db, {
      section: "sales_out",
      actor: "Sequence agent",
      kind: "agent",
      text: `Drafted a 3-step sequence for ${String(contact.name)} at ${String(organization.name)}. Waiting for approval`,
      action: "sequence.drafted",
      leadId,
    });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    const reason = error instanceof AiUnavailableError ? "The AI model did not answer. No sequence was drafted." : error instanceof Error ? error.message : "Failed";
    await finishRun(db, run, { status: "failed", error: reason });
    throw new HttpError(reason, error instanceof AiUnavailableError ? 503 : 500);
  }
}

/**
 * Reply agent. Staff record what the prospect wrote. The reply stops any follow-up that has not
 * gone out, and the agent labels it. It never sends anything back.
 */
export async function recordReply(
  db: Db,
  input: { leadId: string; text: string; staff: Staff },
): Promise<{ label: string | null }> {
  const text = input.text.trim();
  if (!text) throw new HttpError("Paste the reply first.", 400);
  const found = await db.from("ops_leads").select("id, name, stage").eq("id", input.leadId).maybeSingle();
  check(found.error);
  const lead = found.data as Row | null;
  if (!lead) throw new HttpError("Lead not found", 404);

  const saved = await db.from("ops_messages").insert({
    lead_id: input.leadId,
    channel: "email",
    direction: "in",
    purpose: "reply",
    body: text.slice(0, 5000),
    status: "received",
  });
  check(saved.error);
  const cancelled = await db
    .from("ops_messages")
    .update({ status: "cancelled" })
    .eq("lead_id", input.leadId)
    .eq("status", "approved")
    .not("send_after", "is", null);
  check(cancelled.error);
  await recordEvent(db, {
    section: String(lead.stage) === "new" ? "sales_in" : "sales_out",
    actor: String(lead.name),
    kind: "customer",
    text: `Replied: “${text.slice(0, 140)}”`,
    action: "lead.replied",
    leadId: input.leadId,
  });

  const run = await startRun(db, { agentId: "reply", section: "sales_out", trigger: "A prospect replied", leadId: input.leadId });
  try {
    const drafted = await draft(
      replySchema,
      [
        "Label a prospect's reply to an outreach email from CredPronto as interested, not_now, or no.",
        "Give the next step for staff in one short sentence. A price question goes to support. Do not write a reply to the prospect.",
        DATA_RULE,
      ].join(" "),
      fenced("reply", text),
    );
    if (drafted.output.label === "no") {
      const now = new Date().toISOString();
      const lost = await db.from("ops_leads").update({ stage: "lost", stage_changed_at: now, updated_at: now }).eq("id", input.leadId);
      check(lost.error);
    }
    await finishRun(db, run, {
      status: "done",
      summary: `${REPLY_LABELS[drafted.output.label]}: ${drafted.output.nextStep}`,
      model: drafted.model,
      inputTokens: drafted.inputTokens,
      outputTokens: drafted.outputTokens,
    });
    await recordEvent(db, {
      section: "sales_out",
      actor: "Reply agent",
      kind: "agent",
      text: `${String(lead.name)} replied: ${REPLY_LABELS[drafted.output.label].toLowerCase()}. Next: ${drafted.output.nextStep}`,
      action: "reply.labelled",
      leadId: input.leadId,
    });
    return { label: drafted.output.label };
  } catch (error) {
    if (!(error instanceof AiUnavailableError)) {
      await finishRun(db, run, { status: "failed", error: error instanceof Error ? error.message : "Failed" });
      throw error;
    }
    await finishRun(db, run, { status: "failed", error: "The AI model did not answer. The reply is recorded without a label." });
    return { label: null };
  }
}

/**
 * Sends approved follow-up emails that are due. A follow-up is skipped when the prospect has
 * replied or the card is no longer in Contacted.
 */
export async function sendDueFollowUps(db: Db, now = new Date()): Promise<number> {
  const due = await db
    .from("ops_messages")
    .select("id, lead_id")
    .eq("status", "approved")
    .eq("channel", "email")
    .lte("send_after", now.toISOString())
    .limit(50);
  check(due.error);
  let sent = 0;
  for (const message of (due.data as Row[] | null) ?? []) {
    const leadId = str(message.lead_id);
    if (!leadId) continue;
    const lead = await db.from("ops_leads").select("id, name, email, stage").eq("id", leadId).maybeSingle();
    check(lead.error);
    const row = lead.data as Row | null;
    const replies = await db.from("ops_messages").select("id").eq("lead_id", leadId).eq("direction", "in").limit(1);
    check(replies.error);
    const to = row ? str(row.email) : null;
    if (!row || !to || row.stage !== "contacted" || (replies.data as Row[] | null)?.length) {
      const skip = await db.from("ops_messages").update({ status: "cancelled" }).eq("id", String(message.id));
      check(skip.error);
      continue;
    }
    const result = await sendMessage(db, String(message.id), to);
    if (!result.sent) continue;
    sent += 1;
    await recordEvent(db, {
      section: "sales_out",
      actor: "Sequence agent",
      kind: "agent",
      text: `Sent the follow-up email to ${String(row.name)}`,
      action: "sequence.follow_up_sent",
      leadId,
    });
  }
  return sent;
}
