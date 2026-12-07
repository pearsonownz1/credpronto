import { z } from "zod";
import { HttpError } from "@/lib/orders/errors";
import type { Db } from "@/lib/orders/storage";
import { decideApproval, retryApproval, type Staff } from "./approvals";
import { fetchAdDays, postGoogleBusiness } from "./google";
import { integrationById, isIntegrationId } from "./integration-catalog";
import { testIntegration } from "./integration-tests";
import { removeIntegration, saveIntegration } from "./integrations";
import { forgetClaudeKey } from "./model";
import { buyLabel, ratesForOrder } from "./shippo";
import { runIntakeTick, runWeeklyLearning } from "./jobs";
import { captureLead, draftOutreach, draftQuote, LEAD_SERVICES } from "./leads";
import { draftBlog, draftFollowOns, markPublished } from "./marketing";
import { addOrganization, draftSequence, ORGANIZATION_KINDS, recordReply, scoreProspects } from "./outbound";
import { recordEvent } from "./store";
import { replyToTicket, validEmail } from "./support";

const id = z.string().uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
const optional = (max: number) => z.string().trim().max(max).optional();

export const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("decide"), id, decision: z.enum(["approve", "send_back"]), note: optional(2000) }),
  z.object({ action: z.literal("retry"), id }),
  z.object({
    action: z.literal("add_lead"),
    name: text(200),
    email: optional(320),
    company: optional(200),
    need: optional(5000),
    service: z.enum(LEAD_SERVICES).optional(),
  }),
  z.object({ action: z.literal("draft_outreach"), leadId: id }),
  z.object({
    action: z.literal("draft_quote"),
    leadId: id,
    service: z.enum(["translation", "diploma", "course_by_course"]),
    quantity: z.number().int().min(1).max(500),
    mail: z.boolean(),
    notarization: z.boolean(),
  }),
  z.object({ action: z.literal("record_reply"), leadId: id, text: text(5000) }),
  z.object({ action: z.literal("reply_ticket"), ticketId: id, body: text(5000) }),
  z.object({ action: z.literal("draft_blog"), topic: text(300) }),
  z.object({ action: z.literal("mark_published"), pieceId: id, url: text(500) }),
  z.object({
    action: z.literal("add_organization"),
    name: text(200),
    kind: z.enum(ORGANIZATION_KINDS),
    website: optional(300),
    doNotContact: z.boolean().optional(),
    contactName: optional(200),
    contactRole: optional(200),
    contactEmail: optional(320),
  }),
  z.object({ action: z.literal("score_prospects") }),
  z.object({ action: z.literal("draft_sequence"), contactId: id }),
  z.object({ action: z.literal("save_integration"), id: z.string().max(40), values: z.record(z.string().max(40), z.string().max(2000)) }),
  z.object({ action: z.literal("test_integration"), id: z.string().max(40) }),
  z.object({ action: z.literal("remove_integration"), id: z.string().max(40) }),
  z.object({ action: z.literal("get_rates"), orderId: id }),
  z.object({ action: z.literal("buy_label"), orderId: id, rateId: text(80) }),
  z.object({ action: z.literal("post_google_business"), pieceId: id }),
  z.object({ action: z.literal("refresh_ads") }),
  z.object({ action: z.literal("run_intake") }),
  z.object({ action: z.literal("run_learning") }),
]);

export type OpsAction = z.infer<typeof actionSchema>;

export type ActionResult = {
  /** One line for the person who pressed the button. */
  message: string;
  /** Work to finish after the response is sent. */
  later?: () => Promise<void>;
  /** Extra data for the button that asked, such as shipping rates. */
  data?: unknown;
};

export function parseAction(body: unknown): OpsAction {
  const parsed = actionSchema.safeParse(body);
  if (!parsed.success) throw new HttpError("That request is missing something or has a value that is too long.", 400);
  return parsed.data;
}

/** Every button on the desk lands here, after the staff check. */
export async function performAction(db: Db, action: OpsAction, staff: Staff): Promise<ActionResult> {
  switch (action.action) {
    case "decide": {
      const result = await decideApproval(db, { id: action.id, decision: action.decision, note: action.note, staff });
      if (result.status === "sent_back") return { message: "Sent back. Nothing went out." };
      return { message: result.executed ? "Approved and done." : `Approved, but the step did not finish: ${result.error}` };
    }
    case "retry": {
      const result = await retryApproval(db, action.id);
      return { message: result.executed ? "Done." : `Still not finished: ${result.error}` };
    }
    case "add_lead": {
      const email = action.email ? validEmail(action.email) : null;
      if (action.email && !email) throw new HttpError("That email address does not look right.", 400);
      const lead = await captureLead(db, {
        source: "manual",
        name: action.name,
        email,
        company: action.company,
        need: action.need,
        service: action.service,
      });
      if (lead.duplicate) return { message: "That person already has an open card." };
      await recordEvent(db, {
        section: "sales_in",
        actor: staff.name,
        kind: "human",
        text: `Added ${action.name} as a lead`,
        action: "lead.added",
        actorId: staff.userId,
        leadId: lead.leadId,
      });
      return {
        message: "Lead added.",
        later: async () => {
          await draftOutreach(db, lead.leadId);
        },
      };
    }
    case "draft_outreach": {
      const result = await draftOutreach(db, action.leadId);
      return { message: result.drafted ? "First message drafted. It is waiting for approval." : (result.reason ?? "No message was drafted.") };
    }
    case "draft_quote":
      await draftQuote(db, action.leadId, action);
      return { message: "Quote drafted. It is waiting for approval." };
    case "record_reply": {
      const result = await recordReply(db, { leadId: action.leadId, text: action.text, staff });
      return { message: result.label ? `Reply recorded and labelled ${result.label.replace("_", " ")}.` : "Reply recorded. The AI model did not answer, so it has no label." };
    }
    case "reply_ticket": {
      const result = await replyToTicket(db, { ticketId: action.ticketId, body: action.body, staff });
      return { message: result.emailed ? "Reply sent by email." : (result.detail ?? "Reply saved.") };
    }
    case "draft_blog":
      await draftBlog(db, action.topic);
      return { message: "Post drafted. It is waiting for you to read it." };
    case "mark_published": {
      const piece = await markPublished(db, { pieceId: action.pieceId, url: action.url, staff });
      return { message: "Marked published. The channel agents are drafting.", later: () => draftFollowOns(db, piece.pieceId) };
    }
    case "add_organization":
      await addOrganization(
        db,
        {
          name: action.name,
          kind: action.kind,
          website: action.website,
          doNotContact: action.doNotContact,
          contact: action.contactName ? { name: action.contactName, role: action.contactRole, email: action.contactEmail } : null,
        },
        staff,
      );
      return { message: "Organization added." };
    case "score_prospects": {
      const result = await scoreProspects(db);
      return { message: `Scored ${result.scored}. The proposed list is waiting for approval.` };
    }
    case "draft_sequence":
      await draftSequence(db, action.contactId);
      return { message: "Sequence drafted. It is waiting for approval." };
    case "save_integration": {
      if (!isIntegrationId(action.id)) throw new HttpError("Unknown service.", 400);
      await saveIntegration(db, action.id, action.values, staff);
      forgetClaudeKey();
      await recordEvent(db, { section: "overview", actor: staff.name, kind: "human", text: `Saved the ${integrationById(action.id).name} settings`, action: "integration.saved", actorId: staff.userId });
      if (!integrationById(action.id).testable) return { message: "Saved." };
      const result = await testIntegration(db, action.id);
      return { message: result.ok ? `Saved. ${result.message}` : `Saved, but the check failed: ${result.message}` };
    }
    case "test_integration": {
      if (!isIntegrationId(action.id)) throw new HttpError("Unknown service.", 400);
      const result = await testIntegration(db, action.id);
      if (!result.ok) throw new HttpError(result.message, 409);
      return { message: result.message };
    }
    case "remove_integration": {
      if (!isIntegrationId(action.id)) throw new HttpError("Unknown service.", 400);
      await removeIntegration(db, action.id);
      forgetClaudeKey();
      await recordEvent(db, { section: "overview", actor: staff.name, kind: "human", text: `Removed the ${integrationById(action.id).name} settings`, action: "integration.removed", actorId: staff.userId });
      return { message: "Removed. The stored keys are deleted." };
    }
    case "get_rates": {
      const rates = await ratesForOrder(db, action.orderId);
      return { message: "Rates loaded. Nothing has been bought.", data: { rates } };
    }
    case "buy_label": {
      const label = await buyLabel(db, { orderId: action.orderId, rateId: action.rateId, staff });
      return {
        message: `Label bought. Tracking ${label.trackingNumber ?? "not returned"}. ${label.emailed ? "The customer was emailed." : "The customer was not emailed."}`,
        data: label,
      };
    }
    case "post_google_business":
      await postGoogleBusiness(db, { pieceId: action.pieceId, staff });
      return { message: "Posted to Google Business." };
    case "refresh_ads": {
      const days = await fetchAdDays(db);
      return { message: `Read ${days} day${days === 1 ? "" : "s"} from Google Ads.` };
    }
    case "run_intake": {
      const result = await runIntakeTick(db);
      if (!result.tables) throw new HttpError("The Agent Ops tables have not been created yet.", 503);
      return {
        message: `Checked: ${result.pickedUp} order${result.pickedUp === 1 ? "" : "s"} picked up, ${result.carts} new cart card${result.carts === 1 ? "" : "s"}, ${result.reminders} reminder${result.reminders === 1 ? "" : "s"} drafted, ${result.won} card${result.won === 1 ? "" : "s"} moved to Won.`,
      };
    }
    case "run_learning": {
      const result = await runWeeklyLearning(db);
      if (!result.tables) throw new HttpError("The Agent Ops tables have not been created yet.", 503);
      return { message: `Recorded the week of ${result.weekStart}.` };
    }
  }
}
