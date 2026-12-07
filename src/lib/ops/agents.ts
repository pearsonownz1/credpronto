import type { SectionId } from "./sections";

/** Who does the step. */
export type AgentActor = "claude" | "staff" | "customer";

/**
 * How the step runs in this build.
 * - live: an agent in the Agent Ops code does it.
 * - pipeline: the existing order pipeline already does it. The desk shows its work.
 * - person: a person does it on the existing staff or customer pages.
 * - not_connected: the outside system it needs is not connected. It does not run.
 */
export type AgentMode = "live" | "pipeline" | "person" | "not_connected";

export type Agent = {
  id: string;
  name: string;
  section: SectionId;
  step: number;
  actor: AgentActor;
  startsWhen: string;
  produces: string;
  people: string;
  /** True when the work waits for a person before it goes out. */
  approval: boolean;
  mode: AgentMode;
  /** Why it is not connected, or where the person does the step. */
  note?: string;
  /** False when a live step works from rules and records, without the AI model. */
  usesModel?: boolean;
  /** The service under Settings this step needs. Without it the step shows as not connected. */
  requires?: "shippo" | "google_ads" | "google_business";
};

export type RecipeStep = {
  step: number;
  title: string;
  subtitle: string;
  section: SectionId;
  footnote?: string;
};

export const RECIPE_STEPS: readonly RecipeStep[] = [
  { step: 1, title: "Marketing (inbound lane)", subtitle: "Gets people to the site", section: "marketing" },
  {
    step: 2,
    title: "Sales, inbound",
    subtitle: "A visitor submits the form on credpronto.com",
    section: "sales_in",
  },
  {
    step: 3,
    title: "Outbound sales",
    subtitle: "Or, at the same time: we start the conversation",
    section: "sales_out",
    footnote: "Both lanes end the same way: a paid order that joins the pipeline below.",
  },
  { step: 4, title: "Order", subtitle: "Either lane ends with a paid order", section: "orders" },
  { step: 5, title: "Production", subtitle: "A new paid order is waiting", section: "production" },
  {
    step: 6,
    title: "Review",
    subtitle: "A draft translation is ready. Nothing goes out without a person.",
    section: "qa",
    footnote:
      "If the reviewer sends it back, the draft is fixed with the reviewer's notes and it returns to this step.",
  },
  { step: 7, title: "Fulfillment", subtitle: "The reviewer approves it", section: "shipping" },
  { step: 8, title: "Customer support layer", subtitle: "Runs the whole time", section: "support" },
  { step: 9, title: "Correction loop (optional)", subtitle: "Only when a customer asks", section: "corrections" },
  {
    step: 10,
    title: "Learning",
    subtitle: "The order, and any correction, is complete",
    section: "learning",
    footnote: "Then it starts again: next week's content, outreach and models are better.",
  },
];

export const AGENTS: readonly Agent[] = [
  // 1. Marketing
  {
    id: "blog",
    name: "Blog agent",
    section: "marketing",
    step: 1,
    actor: "claude",
    startsWhen: "A weekly plan built from the questions customers ask most",
    produces: "A full blog post with a short FAQ",
    people: "Staff read it before it is published",
    approval: true,
    mode: "live",
  },
  {
    id: "x_thread",
    name: "X (Twitter) agent",
    section: "marketing",
    step: 1,
    actor: "claude",
    startsWhen: "A new blog post is published",
    produces: "A 4-post thread with the link",
    people: "Staff approve the queue",
    approval: true,
    mode: "live",
    note: "Drafts and waits for approval. Posting to X is not connected, so staff post the approved thread.",
  },
  {
    id: "social",
    name: "Social agent",
    section: "marketing",
    step: 1,
    actor: "claude",
    startsWhen: "A new blog post is published",
    produces: "Posts for LinkedIn, Facebook and Instagram",
    people: "Staff approve before they go out",
    approval: true,
    mode: "live",
    note: "Drafts and waits for approval. The social accounts are not connected, so staff post the approved copy.",
  },
  {
    id: "paid_ads",
    name: "Paid ads agent",
    section: "marketing",
    step: 1,
    actor: "claude",
    startsWhen: "A weekly ad budget is set",
    produces: "Google and Meta campaigns, a daily report on impressions, clicks and click rate",
    people: "Staff approve any change to the budget",
    approval: true,
    mode: "live",
    usesModel: false,
    requires: "google_ads",
    note: "Reads the daily Google Ads report once Google Ads is connected under Settings. It does not create campaigns or change a budget. Meta ads are not connected.",
  },
  {
    id: "content_channels",
    name: "Content channels agent",
    section: "marketing",
    step: 1,
    actor: "claude",
    startsWhen: "New content is ready",
    produces: "Search keywords, a newsletter, a short video script, a Google Business post",
    people: "No approval needed",
    approval: false,
    mode: "live",
    note: "Writes the copy. Staff can post the Google Business piece once that is connected under Settings. Sending the newsletter is not connected.",
  },
  // 2. Sales, inbound
  {
    id: "lead_capture",
    name: "Lead capture agent",
    section: "sales_in",
    step: 2,
    actor: "claude",
    startsWhen: "Someone submits the form on credpronto.com",
    produces: "A scored lead card in the pipeline (New lead)",
    people: "No approval needed",
    approval: false,
    mode: "live",
  },
  {
    id: "outreach",
    name: "Outreach agent",
    section: "sales_in",
    step: 2,
    actor: "claude",
    startsWhen: "A new lead card appears",
    produces: "A drafted email. Card moves to Contacted.",
    people: "Staff approve every outgoing message",
    approval: true,
    mode: "live",
    note: "Email only. Text messages are not connected.",
  },
  {
    id: "opportunity",
    name: "Opportunity agent",
    section: "sales_in",
    step: 2,
    actor: "claude",
    startsWhen: "The lead replies and wants a quote",
    produces: "A quote and a link to order. Card moves to Opportunity.",
    people: "Staff approve the quote before it is sent",
    approval: true,
    mode: "live",
    usesModel: false,
  },
  {
    id: "cart_reminder",
    name: "Cart reminder agent",
    section: "sales_in",
    step: 2,
    actor: "claude",
    startsWhen: "Someone starts an order and has not paid",
    produces: "A card under New lead, then a reminder email. Card moves to Contacted.",
    people: "Staff approve each reminder, unless Settings says to send them automatically",
    approval: true,
    mode: "live",
    usesModel: false,
  },
  // 3. Outbound
  {
    id: "prospect_list",
    name: "Prospect list agent",
    section: "sales_out",
    step: 3,
    actor: "claude",
    startsWhen: "A weekly target is set, such as immigration law firms",
    produces: "A scored list of organizations, with do-not-contact names removed",
    people: "Staff approve the target list",
    approval: true,
    mode: "live",
    note: "Scores the organizations staff add. It does not search the web for new ones.",
  },
  {
    id: "contact_enrichment",
    name: "Contact enrichment agent",
    section: "sales_out",
    step: 3,
    actor: "claude",
    startsWhen: "A new prospect list is ready",
    produces: "The right person at each organization, with a checked email",
    people: "No approval needed",
    approval: false,
    mode: "not_connected",
    note: "No contact data provider is connected. Staff add the contact by hand.",
  },
  {
    id: "sequence",
    name: "Sequence agent",
    section: "sales_out",
    step: 3,
    actor: "claude",
    startsWhen: "Contacts are enriched",
    produces: "A 3-step plan: email, LinkedIn note, follow-up. A lead card appears in the pipeline.",
    people: "Staff approve every sequence before anything is sent",
    approval: true,
    mode: "live",
    note: "Sends the two emails. The LinkedIn note is written for staff to send by hand.",
  },
  {
    id: "reply",
    name: "Reply agent",
    section: "sales_out",
    step: 3,
    actor: "claude",
    startsWhen: "A prospect replies",
    produces: "A label (interested, not now, no) and the next step. Price questions go to support.",
    people: "Staff approve replies that make promises",
    approval: true,
    mode: "live",
    note: "Labels a reply that staff record. It does not read the mailbox and does not send replies.",
  },
  {
    id: "meeting",
    name: "Meeting and opportunity agent",
    section: "sales_out",
    step: 3,
    actor: "claude",
    startsWhen: "A prospect says yes to a call",
    produces: "A booked meeting, an opportunity card, and a quote",
    people: "Staff approve the quote",
    approval: true,
    mode: "not_connected",
    note: "No calendar is connected. Staff book the call, then draft the quote from the lead card.",
  },
  // 4. Order
  {
    id: "checkout",
    name: "Customer checkout",
    section: "orders",
    step: 4,
    actor: "customer",
    startsWhen: "The customer pays",
    produces: "A paid order, with the scan uploaded. The lead card moves to Won.",
    people: "No approval needed",
    approval: false,
    mode: "person",
    note: "Checkout on credpronto.com.",
  },
  // 5. Production
  {
    id: "intake",
    name: "Intake agent",
    section: "orders",
    step: 5,
    actor: "claude",
    startsWhen: "Every 5 minutes, it checks for new paid orders",
    produces: "A pipeline record and the right lane (translation, evaluation or letter)",
    people: "No approval needed",
    approval: false,
    mode: "live",
    usesModel: false,
  },
  {
    id: "translation",
    name: "Translation agent",
    section: "production",
    step: 5,
    actor: "claude",
    startsWhen: "A record is queued for translation",
    produces: "A draft translation in a certified layout, with unreadable items marked",
    people: "No approval needed",
    approval: false,
    mode: "pipeline",
  },
  // 6. Review
  {
    id: "qa",
    name: "QA agent",
    section: "qa",
    step: 6,
    actor: "claude",
    startsWhen: "A draft translation is ready",
    produces: "The draft next to the original, plus a checklist of names, dates, numbers and anything unclear",
    people: "No approval needed",
    approval: false,
    mode: "pipeline",
  },
  {
    id: "reviewer",
    name: "Human reviewer",
    section: "qa",
    step: 6,
    actor: "staff",
    startsWhen: "A review packet is ready",
    produces: "Approve or send back. Their name and the time go in the audit log.",
    people: "This is the main human step",
    approval: true,
    mode: "person",
    note: "On the Certification page.",
  },
  // 7. Fulfillment
  {
    id: "shipping",
    name: "Shipping agent",
    section: "shipping",
    step: 7,
    actor: "claude",
    startsWhen: "The order is approved and mailing was chosen",
    produces: "A printed certified copy, a USPS Priority label, a tracking number and a tracking email",
    people: "Staff check the printout and seal the envelope",
    approval: true,
    mode: "live",
    usesModel: false,
    requires: "shippo",
    note: "Once Shippo is connected under Settings, staff press Buy label, the tracking number is emailed, and tracking updates hourly. Staff still print and mail the copy.",
  },
  {
    id: "complete",
    name: "Order complete",
    section: "shipping",
    step: 7,
    actor: "staff",
    startsWhen: "The tracking shows delivered, or the digital copy is sent",
    produces: "The order is marked complete and the audit log is closed",
    people: "No approval needed",
    approval: false,
    mode: "person",
  },
  // 8. Support
  {
    id: "support_pre",
    name: "Support · before the sale",
    section: "support",
    step: 8,
    actor: "claude",
    startsWhen: "A visitor or prospect asks about price or turnaround",
    produces: "An answer taken from the price list. It never guesses.",
    people: "No approval needed",
    approval: false,
    mode: "live",
  },
  {
    id: "support_progress",
    name: "Support · while in progress",
    section: "support",
    step: 8,
    actor: "claude",
    startsWhen: "A customer asks “where is my order?”",
    produces: "An answer from the live order record, with the next step",
    people: "No approval needed",
    approval: false,
    mode: "live",
  },
  {
    id: "support_escalation",
    name: "Escalation to a person",
    section: "support",
    step: 8,
    actor: "staff",
    startsWhen: "A refund, a complaint, a legal question, or the agent is less than 80% sure",
    produces: "A summary of the order and the question, so the person can answer fast",
    people: "A person decides and sends the answer",
    approval: true,
    mode: "live",
  },
  {
    id: "support_after",
    name: "Support · after delivery",
    section: "support",
    step: 8,
    actor: "claude",
    startsWhen: "The order is delivered",
    produces: "A star rating, a thank-you, and a check for correction requests in the reply",
    people: "No approval needed",
    approval: false,
    mode: "not_connected",
    note: "The after-delivery rating email is not built. Customers ask for a fix from their order page.",
  },
  // 9. Corrections
  {
    id: "correction_triage",
    name: "Correction triage agent",
    section: "corrections",
    step: 9,
    actor: "claude",
    startsWhen: "A rating or message asks for a change",
    produces: "A decision: our error or a customer change, with the reason. One clear instruction for the translator.",
    people: "A person confirms if the agent is unsure",
    approval: true,
    mode: "person",
    note: "Staff read the request on the Corrections page and decide.",
  },
  {
    id: "revision",
    name: "Revision agent",
    section: "corrections",
    step: 9,
    actor: "claude",
    startsWhen: "The instruction is ready",
    produces: "Revision 2, with only the asked change",
    people: "No approval needed",
    approval: false,
    mode: "person",
    note: "Staff edit the final in the order studio.",
  },
  {
    id: "recheck",
    name: "Re-check agent",
    section: "corrections",
    step: 9,
    actor: "claude",
    startsWhen: "Revision 2 is ready",
    produces: "A check that only that line changed",
    people: "No approval needed",
    approval: false,
    mode: "person",
    note: "Staff compare the revision in the order studio.",
  },
  {
    id: "reapproval",
    name: "Human re-approval",
    section: "corrections",
    step: 9,
    actor: "staff",
    startsWhen: "The re-check is clear",
    produces: "Approval of revision 2, with name and time in the audit log",
    people: "Staff approve the new version",
    approval: true,
    mode: "person",
    note: "On the Corrections page.",
  },
  {
    id: "reissue",
    name: "Reissue agent",
    section: "corrections",
    step: 9,
    actor: "claude",
    startsWhen: "Revision 2 is approved",
    produces: "A new PDF, a new printed copy and a new tracking number if a mailed copy was ordered",
    people: "Staff check the new printout",
    approval: true,
    mode: "pipeline",
    note: "The corrected final is emailed by the existing correction flow. A mailed reissue is done by hand.",
  },
  // 10. Learning
  {
    id: "learning",
    name: "Weekly learning agent",
    section: "learning",
    step: 10,
    actor: "claude",
    startsWhen: "Every Sunday night",
    produces: "A weekly summary of approvals, corrections, staff edits, turnaround, and where paying customers came from",
    people: "Staff decide which model version is switched on",
    approval: true,
    mode: "live",
    usesModel: false,
    note: "Counts only, with no personal details. It does not train or switch a model.",
  },
];

const BY_ID = new Map<string, Agent>(AGENTS.map((agent) => [agent.id, agent]));

export function agentById(id: string): Agent | null {
  return BY_ID.get(id) ?? null;
}

export function agentsInSection(section: SectionId): Agent[] {
  return AGENTS.filter((agent) => agent.section === section);
}

export function agentsInStep(step: number): Agent[] {
  return AGENTS.filter((agent) => agent.step === step);
}

/**
 * Agents that can do work right now. A Claude agent needs the AI model and the Agent Ops tables.
 * Steps a person does, and steps the order pipeline already runs, count as online.
 */
export function agentsOnline(setup: { tables: boolean; ai: boolean; connected?: readonly string[] }): number {
  return AGENTS.filter((agent) => {
    if (agent.mode === "not_connected") return false;
    if (agent.requires && !(setup.connected ?? []).includes(agent.requires)) return false;
    if (agent.mode === "live") return setup.tables && (agent.actor !== "claude" || agent.usesModel === false || setup.ai);
    return true;
  }).length;
}
