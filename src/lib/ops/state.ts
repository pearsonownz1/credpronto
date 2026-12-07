import { BUSINESS_TIME_ZONE } from "@/lib/orders/business-hours";
import { AGENTS, agentsOnline } from "./agents";
import { isTranslating, OPEN_LEAD_STAGES, waitsForMail, waitsForReview } from "./catalog";
import { isSectionId, SECTION_IDS, type SectionId } from "./sections";
import { money, num, orderRef, str, type Row } from "./store";
import type {
  ApprovalKind,
  OpsAdDay,
  OpsAgentState,
  OpsApproval,
  OpsCorrection,
  OpsEvent,
  OpsKpi,
  OpsLead,
  OpsLearningRun,
  OpsMessage,
  OpsOrder,
  OpsOrganization,
  OpsPiece,
  OpsSectionState,
  OpsSetup,
  OpsShipment,
  OpsState,
  OpsTicket,
} from "./types";

/** The feed keeps about this many lines. */
export const FEED_LIMIT = 120;
const RUN_FRESH_MS = 10 * 60 * 1000;

/** Rows as the database returns them. The ops_ lists are empty until the migration is applied. */
export type RawOps = {
  setup: OpsSetup;
  orders: Row[];
  qaRuns: Row[];
  pipeline: Row[];
  orderEvents: Row[];
  previewCorrections: Row[];
  finalCorrections: Row[];
  /** Delivered in the last seven days: { delivered_at, paid_at }. */
  delivered: { deliveredAt: string; paidAt: string }[];
  events: Row[];
  approvals: Row[];
  runs: Row[];
  leads: Row[];
  messages: Row[];
  tickets: Row[];
  ticketMessages: Row[];
  pieces: Row[];
  organizations: Row[];
  contacts: Row[];
  learning: Row[];
  shipments: Row[];
  adDays: Row[];
};

export function emptyRaw(setup: OpsSetup): RawOps {
  return {
    setup,
    orders: [],
    qaRuns: [],
    pipeline: [],
    orderEvents: [],
    previewCorrections: [],
    finalCorrections: [],
    delivered: [],
    events: [],
    approvals: [],
    runs: [],
    leads: [],
    messages: [],
    tickets: [],
    ticketMessages: [],
    pieces: [],
    organizations: [],
    contacts: [],
    learning: [],
    shipments: [],
    adDays: [],
  };
}

function one(value: unknown): Row | null {
  if (Array.isArray(value)) return (value[0] as Row | undefined) ?? null;
  return value && typeof value === "object" ? (value as Row) : null;
}

function iso(value: unknown): string {
  return str(value) ?? new Date(0).toISOString();
}

export function serviceLabel(order: Row): string {
  const kind = String(order.order_type ?? order.service_type ?? "translation");
  if (kind === "evaluation" || order.service_type === "evaluation") {
    if (order.service === "course_by_course") return "Course-by-course evaluation";
    if (order.service === "diploma") return "Diploma evaluation";
    return "Credential evaluation";
  }
  if (kind === "expert_letter" || order.service_type === "expert_letter") return "Expert opinion letter";
  return "Certified translation";
}

function customerName(order: Row): { name: string; email: string | null } {
  const customer = one(order.customers);
  const email = str(customer?.email);
  return { name: str(customer?.name) ?? email ?? "Customer", email };
}

/** Midnight today in the business time zone, as a UTC instant. */
export function startOfBusinessDay(now: Date): Date {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: BUSINESS_TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const elapsed = (get("hour") * 3600 + get("minute") * 60 + get("second")) * 1000 + now.getMilliseconds();
  return new Date(now.getTime() - elapsed);
}

/** Each hour boundary since midnight, then now. */
function hourMarks(start: Date, now: Date): number[] {
  const marks: number[] = [];
  for (let t = start.getTime(); t < now.getTime(); t += 3_600_000) marks.push(t);
  marks.push(now.getTime());
  return marks;
}

type Sample = { at: number; value: number };

/** Running total of the samples at each mark. */
function cumulative(samples: Sample[], marks: number[]): number[] {
  const sorted = [...samples].sort((a, b) => a.at - b.at);
  return marks.map((mark) => sorted.reduce((sum, sample) => (sample.at <= mark ? sum + sample.value : sum), 0));
}

function runningAverage(samples: Sample[], marks: number[]): (number | null)[] {
  return marks.map((mark) => {
    const seen = samples.filter((sample) => sample.at <= mark);
    if (seen.length === 0) return null;
    return Math.round((seen.reduce((sum, sample) => sum + sample.value, 0) / seen.length) * 10) / 10;
  });
}

/** The change since 8:00 this morning. Null before 8:00. */
function sinceMorning(series: (number | null)[], marks: number[], start: Date): number | null {
  const morning = start.getTime() + 8 * 3_600_000;
  const index = marks.findIndex((mark) => mark >= morning);
  if (index < 0 || index === marks.length - 1) return null;
  const then = series[index];
  const latest = series[series.length - 1];
  if (then == null || latest == null) return null;
  return Math.round((latest - then) * 100) / 100;
}

function mapEvent(row: Row): OpsEvent | null {
  if (!isSectionId(row.section)) return null;
  const kind = row.kind === "human" || row.kind === "customer" ? row.kind : "agent";
  return {
    id: String(row.id),
    t: iso(row.created_at),
    sec: row.section,
    who: String(row.actor),
    text: String(row.text),
    kind,
    orderId: str(row.order_id),
    leadId: str(row.lead_id),
  };
}

/** A readable feed line for a row the order pipeline already records. Other types are left out. */
export function orderEventLine(row: Row): OpsEvent | null {
  const orderId = str(row.order_id);
  const order = one(row.orders);
  if (!orderId || !order) return null;
  const ref = orderRef(orderId);
  const who = customerName(order).name;
  const base = { id: `oe_${String(row.id)}`, t: iso(row.created_at), orderId, leadId: null };
  switch (String(row.type)) {
    case "paid":
      return {
        ...base,
        sec: "orders",
        who,
        kind: "customer",
        text: `Placed an order for a ${serviceLabel(order).toLowerCase()} · ${money(num(order.total_cents))}`,
      };
    case "upload_done":
      return { ...base, sec: "orders", who, kind: "customer", text: `Uploaded documents for ${ref}` };
    case "preview_ready":
      return { ...base, sec: "production", who: "Translation agent", kind: "agent", text: `Draft ready for ${ref}` };
    case "approved":
      return { ...base, sec: "qa", who: "Staff", kind: "human", text: `Approved ${ref}` };
    case "translation_edited":
      return { ...base, sec: "qa", who: "Staff", kind: "human", text: `Edited the translation for ${ref}` };
    case "note_added":
      return { ...base, sec: "orders", who: "Staff", kind: "human", text: `Added a note on ${ref}` };
    case "downloaded":
      return { ...base, sec: "shipping", who, kind: "customer", text: `Downloaded the certified file for ${ref}` };
    case "refunded":
      return { ...base, sec: "support", who: "Staff", kind: "human", text: `Refunded ${ref}` };
    default:
      return null;
  }
}

function mapApproval(row: Row): OpsApproval | null {
  if (!isSectionId(row.section)) return null;
  return {
    id: String(row.id),
    kind: String(row.kind) as ApprovalKind,
    section: row.section,
    agentId: String(row.agent_id),
    title: String(row.title),
    summary: str(row.summary),
    payload: (row.payload && typeof row.payload === "object" ? row.payload : {}) as Record<string, unknown>,
    status: row.status === "approved" || row.status === "sent_back" ? row.status : "pending",
    requestedAt: iso(row.requested_at),
    decidedAt: str(row.decided_at),
    decidedByName: str(row.decided_by_name),
    note: str(row.note),
    executedAt: str(row.executed_at),
    executionError: str(row.execution_error),
    leadId: str(row.lead_id),
    pieceId: str(row.piece_id),
    organizationId: str(row.organization_id),
  };
}

function mapMessage(row: Row): OpsMessage {
  return {
    id: String(row.id),
    leadId: str(row.lead_id),
    channel: row.channel === "sms" || row.channel === "linkedin" ? row.channel : "email",
    direction: row.direction === "in" ? "in" : "out",
    purpose: (["outreach", "quote", "sequence", "reply", "cart_reminder"] as const).find((value) => value === row.purpose) ?? "outreach",
    subject: str(row.subject),
    body: String(row.body ?? ""),
    status: String(row.status),
    sequenceStep: num(row.sequence_step),
    sendAfter: str(row.send_after),
    sentAt: str(row.sent_at),
    error: str(row.error),
    createdAt: iso(row.created_at),
  };
}

function mapOrder(row: Row, qa: Map<string, Row>, pipeline: Map<string, Row>): OpsOrder {
  const id = String(row.id);
  const customer = customerName(row);
  const delivery = one(row.deliveries);
  const progress = row.progress && typeof row.progress === "object" ? (row.progress as Row) : null;
  const latestQa = qa.get(id);
  const record = pipeline.get(id);
  const mailStatus = str(row.mail_status);
  const cityState = [str(row.shipping_city), str(row.shipping_state)].filter(Boolean).join(", ");
  return {
    id,
    ref: orderRef(id),
    customer: customer.name,
    email: customer.email,
    service: serviceLabel(row),
    status: String(row.status),
    totalCents: num(row.total_cents),
    createdAt: iso(row.created_at),
    paidAt: str(row.paid_at),
    approvedAt: str(delivery?.approved_at),
    deliveredAt: str(delivery?.delivered_at),
    lane: str(record?.lane),
    pickedUpAt: str(record?.created_at),
    reviewReason: str(row.review_reason),
    sourceLanguage: str(row.source_language),
    progressStep: str(progress?.step),
    pagesRead: num(progress?.pagesRead),
    pagesTotal: num(progress?.pagesTotal),
    qaStatus: str(latestQa?.status),
    qaScore: num(latestQa?.score),
    mail: mailStatus
      ? {
          status: mailStatus,
          carrier: str(row.mail_carrier),
          tracking: str(row.mail_tracking),
          shippedAt: str(row.mail_shipped_at),
          cityState: cityState || null,
        }
      : null,
  };
}

export function buildOpsState(raw: RawOps, now = new Date()): OpsState {
  const nowMs = now.getTime();
  const dayStart = startOfBusinessDay(now);
  const marks = hourMarks(dayStart, now);
  const today = (value: string | null) => value != null && new Date(value).getTime() >= dayStart.getTime();

  const qaByOrder = new Map<string, Row>();
  for (const run of raw.qaRuns) {
    const key = String(run.order_id);
    const seen = qaByOrder.get(key);
    if (!seen || Number(run.attempt) > Number(seen.attempt)) qaByOrder.set(key, run);
  }
  const pipelineByOrder = new Map<string, Row>(raw.pipeline.map((row) => [String(row.order_id), row]));
  const orders = raw.orders.map((row) => mapOrder(row, qaByOrder, pipelineByOrder));
  const orderById = new Map(orders.map((order) => [order.id, order]));

  const messagesByLead = new Map<string, OpsMessage[]>();
  for (const row of raw.messages) {
    const message = mapMessage(row);
    if (!message.leadId) continue;
    const list = messagesByLead.get(message.leadId) ?? [];
    list.push(message);
    messagesByLead.set(message.leadId, list);
  }
  const leads: OpsLead[] = raw.leads.map((row) => ({
    id: String(row.id),
    source: (["form", "chat", "outbound", "manual", "cart"] as const).find((value) => value === row.source) ?? "manual",
    stage: (["new", "contacted", "opportunity", "won", "lost"] as const).find((value) => value === row.stage) ?? "new",
    name: String(row.name),
    email: str(row.email),
    phone: str(row.phone),
    company: str(row.company),
    need: str(row.need),
    service: str(row.service),
    score: num(row.score),
    scoreReason: str(row.score_reason),
    cameFrom: str(row.came_from),
    orderId: str(row.order_id),
    quoteCents: num(row.quote_cents),
    createdAt: iso(row.created_at),
    stageChangedAt: iso(row.stage_changed_at),
    messages: (messagesByLead.get(String(row.id)) ?? []).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
  }));

  const ticketMessages = new Map<string, OpsTicket["messages"]>();
  for (const row of raw.ticketMessages) {
    const key = String(row.ticket_id);
    const list = ticketMessages.get(key) ?? [];
    list.push({
      id: String(row.id),
      author: row.author === "agent" || row.author === "staff" ? row.author : "customer",
      body: String(row.body),
      createdAt: iso(row.created_at),
    });
    ticketMessages.set(key, list);
  }
  const tickets: OpsTicket[] = raw.tickets.map((row) => ({
    id: String(row.id),
    stage: row.stage === "in_progress" || row.stage === "after_delivery" ? row.stage : "pre_sale",
    status: row.status === "escalated" || row.status === "solved" ? row.status : "open",
    resolvedBy: row.resolved_by === "agent" || row.resolved_by === "person" ? row.resolved_by : null,
    name: str(row.name),
    email: str(row.email),
    orderId: str(row.order_id),
    subject: String(row.subject),
    escalationReason: str(row.escalation_reason),
    confidence: num(row.confidence),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    messages: (ticketMessages.get(String(row.id)) ?? []).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
  }));

  const pieces: OpsPiece[] = raw.pieces.map((row) => ({
    id: String(row.id),
    channel: String(row.channel),
    title: String(row.title),
    body: String(row.body),
    status:
      (["pending_approval", "approved", "sent_back", "ready", "published", "posted"] as const).find((value) => value === row.status) ??
      "pending_approval",
    parentId: str(row.parent_id),
    publishedUrl: str(row.published_url),
    publishedAt: str(row.published_at),
    createdAt: iso(row.created_at),
  }));

  const organizations: OpsOrganization[] = raw.organizations.map((row) => ({
    id: String(row.id),
    name: String(row.name),
    kind: (["law_firm", "university", "attorney", "other"] as const).find((value) => value === row.kind) ?? "other",
    website: str(row.website),
    score: num(row.score),
    scoreReason: str(row.score_reason),
    status: (["found", "scored", "kept", "dropped"] as const).find((value) => value === row.status) ?? "found",
    doNotContact: row.do_not_contact === true,
    createdAt: iso(row.created_at),
    contacts: raw.contacts
      .filter((contact) => contact.organization_id === row.id)
      .map((contact) => ({
        id: String(contact.id),
        organizationId: String(contact.organization_id),
        name: String(contact.name),
        role: str(contact.role),
        email: str(contact.email),
        phone: str(contact.phone),
        doNotContact: contact.do_not_contact === true,
      })),
  }));

  const corrections: OpsCorrection[] = [
    ...raw.finalCorrections.map((row): OpsCorrection => {
      const order = orderById.get(String(row.order_id));
      return {
        id: String(row.id),
        orderId: String(row.order_id),
        orderRef: orderRef(String(row.order_id)),
        customer: order?.customer ?? "Customer",
        kind: "final",
        request: String(row.request_text ?? ""),
        status: String(row.status),
        createdAt: iso(row.created_at),
        fixedAt: str(row.fixed_at),
      };
    }),
    ...raw.previewCorrections.map((row): OpsCorrection => {
      const order = orderById.get(String(row.order_id));
      return {
        id: String(row.id),
        orderId: String(row.order_id),
        orderRef: orderRef(String(row.order_id)),
        customer: order?.customer ?? "Customer",
        kind: "preview",
        request: str(row.note) ?? str(row.passage) ?? "",
        status: String(row.status),
        createdAt: iso(row.created_at),
        fixedAt: null,
      };
    }),
  ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const learning: OpsLearningRun[] = raw.learning.map((row) => ({
    id: String(row.id),
    weekStart: String(row.week_start),
    createdAt: iso(row.created_at),
    stats: (row.stats && typeof row.stats === "object" ? row.stats : {}) as Record<string, unknown>,
  }));

  const shipments: OpsShipment[] = raw.shipments.map((row) => ({
    id: String(row.id),
    orderId: String(row.order_id),
    orderRef: orderRef(String(row.order_id)),
    service: str(row.service),
    amountCents: num(row.amount_cents),
    trackingNumber: str(row.tracking_number),
    trackingUrl: str(row.tracking_url),
    labelUrl: str(row.label_url),
    trackingStatus: str(row.tracking_status),
    trackingDetail: str(row.tracking_detail),
    deliveredAt: str(row.delivered_at),
    boughtByName: str(row.bought_by_name),
    createdAt: iso(row.created_at),
  }));
  const adDays: OpsAdDay[] = raw.adDays
    .map((row) => ({
      day: String(row.day),
      impressions: num(row.impressions) ?? 0,
      clicks: num(row.clicks) ?? 0,
      costCents: num(row.cost_cents) ?? 0,
    }))
    .sort((a, b) => b.day.localeCompare(a.day));

  const allApprovals = raw.approvals.map(mapApproval).filter((item): item is OpsApproval => item != null);
  const approvals = allApprovals
    .filter((item) => item.status === "pending" || (item.status === "approved" && !item.executedAt))
    .sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
  const audit = allApprovals
    .filter((item) => item.status !== "pending")
    .sort((a, b) => (b.decidedAt ?? "").localeCompare(a.decidedAt ?? ""));

  const events = [
    ...raw.events.map(mapEvent),
    ...raw.orderEvents.map(orderEventLine),
  ]
    .filter((event): event is OpsEvent => event != null)
    .sort((a, b) => b.t.localeCompare(a.t))
    .slice(0, FEED_LIMIT);

  // KPIs
  const leadSamples = leads.filter((lead) => today(lead.createdAt)).map((lead) => ({ at: new Date(lead.createdAt).getTime(), value: 1 }));
  const oppSamples = leads
    .filter((lead) => lead.stage === "opportunity")
    .map((lead) => ({ at: new Date(lead.stageChangedAt).getTime(), value: 1 }));
  const paidToday = orders.filter((order) => today(order.paidAt));
  const orderSamples = paidToday.map((order) => ({ at: new Date(order.paidAt as string).getTime(), value: 1 }));
  const revenueSamples = paidToday.map((order) => ({
    at: new Date(order.paidAt as string).getTime(),
    value: (order.totalCents ?? 0) / 100,
  }));
  const turnaroundSamples = raw.delivered
    .map((row) => ({
      at: new Date(row.deliveredAt).getTime(),
      value: (new Date(row.deliveredAt).getTime() - new Date(row.paidAt).getTime()) / 3_600_000,
    }))
    .filter((sample) => Number.isFinite(sample.value) && sample.value >= 0);

  const leadSeries = cumulative(leadSamples, marks);
  const oppSeries = cumulative(oppSamples, marks);
  const orderSeries = cumulative(orderSamples, marks);
  const revenueSeries = cumulative(revenueSamples, marks);
  const turnaroundSeries = runningAverage(turnaroundSamples, marks);
  const last = <T,>(series: T[]): T => series[series.length - 1];
  const tables = raw.setup.tables;

  const kpis: OpsKpi[] = [
    {
      key: "leads",
      label: "Leads today",
      value: tables ? last(leadSeries) : null,
      format: "integer",
      color: "#2563eb",
      betterWhen: "up",
      series: tables ? leadSeries : [],
      delta: tables ? sinceMorning(leadSeries, marks, dayStart) : null,
      note: tables ? null : "Needs the Agent Ops tables",
    },
    {
      key: "opps",
      label: "Open opportunities",
      value: tables ? last(oppSeries) : null,
      format: "integer",
      color: "#7c3aed",
      betterWhen: "up",
      series: tables ? oppSeries : [],
      delta: tables ? sinceMorning(oppSeries, marks, dayStart) : null,
      note: tables ? null : "Needs the Agent Ops tables",
    },
    {
      key: "orders",
      label: "Orders today",
      value: last(orderSeries),
      format: "integer",
      color: "#0d9488",
      betterWhen: "up",
      series: orderSeries,
      delta: sinceMorning(orderSeries, marks, dayStart),
      note: null,
    },
    {
      key: "rev",
      label: "Revenue today",
      value: last(revenueSeries),
      format: "money",
      color: "#db2777",
      betterWhen: "up",
      series: revenueSeries,
      delta: sinceMorning(revenueSeries, marks, dayStart),
      note: null,
    },
    {
      key: "tat",
      label: "Avg turnaround",
      value: last(turnaroundSeries),
      format: "hours",
      color: "#d97706",
      betterWhen: "down",
      series: turnaroundSeries.filter((value): value is number => value != null),
      delta: sinceMorning(turnaroundSeries, marks, dayStart),
      note: last(turnaroundSeries) == null ? "No deliveries in the last 7 days" : "Paid to delivered, last 7 days",
    },
    {
      key: "csat",
      label: "Customer rating",
      value: null,
      format: "rating",
      color: "#16a34a",
      betterWhen: "up",
      series: [],
      delta: null,
      note: "Ratings are not collected yet",
    },
  ];

  // Sections
  const weekAgo = nowMs - 7 * 24 * 3_600_000;
  const counts: Record<SectionId, number | null> = {
    overview: null,
    marketing: tables ? pieces.filter((piece) => new Date(piece.createdAt).getTime() >= weekAgo).length : null,
    sales_in: tables ? leads.filter((lead) => lead.source !== "outbound" && OPEN_LEAD_STAGES.includes(lead.stage)).length : null,
    sales_out: tables
      ? leads.filter((lead) => lead.source === "outbound" && (lead.stage === "contacted" || lead.stage === "opportunity")).length
      : null,
    orders: paidToday.length,
    production: orders.filter(isTranslating).length,
    qa: orders.filter(waitsForReview).length,
    shipping: orders.filter(waitsForMail).length,
    support: tables ? tickets.filter((ticket) => ticket.status !== "solved").length : null,
    corrections: corrections.filter((item) => item.status === "open" || item.status === "in_progress").length,
    learning: tables ? learning.length : null,
  };
  const waiting: Record<SectionId, number> = Object.fromEntries(SECTION_IDS.map((id) => [id, 0])) as Record<SectionId, number>;
  for (const approval of approvals) waiting[approval.section] += 1;
  waiting.qa += counts.qa ?? 0;
  waiting.shipping += counts.shipping ?? 0;
  waiting.support += tickets.filter((ticket) => ticket.status === "escalated").length;
  waiting.corrections += counts.corrections ?? 0;

  const sections = {} as Record<SectionId, OpsSectionState>;
  for (const id of SECTION_IDS) {
    const runs = raw.runs.filter((run) => run.section === id);
    const running = runs.find((run) => run.status === "running" && nowMs - new Date(iso(run.started_at)).getTime() < RUN_FRESH_MS);
    const finished = runs.find(
      (run) => run.status === "done" && run.finished_at != null && nowMs - new Date(iso(run.finished_at)).getTime() < RUN_FRESH_MS,
    );
    const pipelineBusy = id === "production" && (counts.production ?? 0) > 0;
    const runningAgent = running ? AGENTS.find((agent) => agent.id === running.agent_id) : null;
    sections[id] = {
      count: counts[id],
      status: running || pipelineBusy ? "running" : finished ? "done" : "idle",
      progress: running ? (num(running.progress) ?? 10) : finished ? 100 : 0,
      current: running
        ? `${runningAgent?.name ?? "Agent"}: ${String(running.trigger)}`
        : pipelineBusy
          ? `Translation agent: ${counts.production} order${counts.production === 1 ? "" : "s"} in progress`
          : null,
      lastEvent: events.find((event) => event.sec === id)?.text ?? null,
      needsPerson: waiting[id],
    };
  }
  sections.overview.needsPerson = SECTION_IDS.reduce((sum, id) => (id === "overview" ? sum : sum + waiting[id]), 0);

  // Agents
  const agents: Record<string, OpsAgentState> = {};
  for (const agent of AGENTS) {
    const runs = raw.runs
      .filter((run) => run.agent_id === agent.id)
      .sort((a, b) => iso(b.started_at).localeCompare(iso(a.started_at)));
    const latest = runs[0];
    const fromFeed = events.find((event) => event.who === agent.name);
    let status: OpsAgentState["status"] = "idle";
    if (agent.mode === "not_connected" || (agent.requires && !raw.setup.connected.includes(agent.requires))) status = "off";
    else if (agent.id === "translation" && (counts.production ?? 0) > 0) status = "running";
    else if (latest) {
      const state = String(latest.status);
      const fresh = nowMs - new Date(iso(latest.started_at)).getTime() < RUN_FRESH_MS;
      status = state === "running" ? (fresh ? "running" : "failed") : state === "waiting" ? "waiting" : state === "failed" ? "failed" : "done";
    }
    agents[agent.id] = {
      status,
      lastAction: str(latest?.summary) ?? str(latest?.error) ?? fromFeed?.text ?? null,
      lastAt: str(latest?.finished_at) ?? str(latest?.started_at) ?? fromFeed?.t ?? null,
      log: runs.slice(0, 5).map((run) => ({
        at: iso(run.started_at),
        text: str(run.summary) ?? str(run.error) ?? String(run.trigger),
        status: String(run.status),
      })),
    };
  }

  return {
    generatedAt: now.toISOString(),
    setup: raw.setup,
    sections,
    kpis,
    events,
    approvals,
    audit: audit.slice(0, 60),
    agents,
    leads,
    tickets,
    pieces,
    organizations,
    orders,
    corrections,
    learning,
    shipments,
    adDays,
    status: {
      agentsOnline: agentsOnline({ tables: raw.setup.tables, ai: raw.setup.ai, connected: raw.setup.connected }),
      agentsTotal: AGENTS.length,
      eventsPerMinute: events.filter((event) => nowMs - new Date(event.t).getTime() <= 60_000).length,
    },
  };
}
