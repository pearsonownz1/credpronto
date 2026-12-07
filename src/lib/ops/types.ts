import type { SectionId } from "./sections";

export type EventKind = "agent" | "human" | "customer";

/** One line in the live feed. `t` is an ISO timestamp. */
export type OpsEvent = {
  id: string;
  t: string;
  sec: SectionId;
  who: string;
  text: string;
  kind: EventKind;
  orderId: string | null;
  leadId: string | null;
};

export type ApprovalKind = "outreach_message" | "quote" | "sequence" | "target_list" | "marketing_piece" | "cart_reminder";

export type OpsApproval = {
  id: string;
  kind: ApprovalKind;
  section: SectionId;
  agentId: string;
  title: string;
  summary: string | null;
  payload: Record<string, unknown>;
  status: "pending" | "approved" | "sent_back";
  requestedAt: string;
  decidedAt: string | null;
  decidedByName: string | null;
  note: string | null;
  executedAt: string | null;
  executionError: string | null;
  leadId: string | null;
  pieceId: string | null;
  organizationId: string | null;
};

export type LeadStage = "new" | "contacted" | "opportunity" | "won" | "lost";

export type OpsMessage = {
  id: string;
  leadId: string | null;
  channel: "email" | "sms" | "linkedin";
  direction: "out" | "in";
  purpose: "outreach" | "quote" | "sequence" | "reply" | "cart_reminder";
  subject: string | null;
  body: string;
  status: string;
  sequenceStep: number | null;
  sendAfter: string | null;
  sentAt: string | null;
  error: string | null;
  createdAt: string;
};

export type OpsLead = {
  id: string;
  source: "form" | "chat" | "outbound" | "manual" | "cart";
  stage: LeadStage;
  name: string;
  email: string | null;
  phone: string | null;
  company: string | null;
  need: string | null;
  service: string | null;
  score: number | null;
  scoreReason: string | null;
  cameFrom: string | null;
  orderId: string | null;
  quoteCents: number | null;
  createdAt: string;
  stageChangedAt: string;
  messages: OpsMessage[];
};

export type OpsTicketMessage = { id: string; author: "customer" | "agent" | "staff"; body: string; createdAt: string };

export type OpsTicket = {
  id: string;
  stage: "pre_sale" | "in_progress" | "after_delivery";
  status: "open" | "escalated" | "solved";
  resolvedBy: "agent" | "person" | null;
  name: string | null;
  email: string | null;
  orderId: string | null;
  subject: string;
  escalationReason: string | null;
  confidence: number | null;
  createdAt: string;
  updatedAt: string;
  messages: OpsTicketMessage[];
};

export type OpsPiece = {
  id: string;
  channel: string;
  title: string;
  body: string;
  status: "pending_approval" | "approved" | "sent_back" | "ready" | "published" | "posted";
  parentId: string | null;
  publishedUrl: string | null;
  publishedAt: string | null;
  createdAt: string;
};

export type OpsContact = {
  id: string;
  organizationId: string;
  name: string;
  role: string | null;
  email: string | null;
  phone: string | null;
  doNotContact: boolean;
};

export type OpsOrganization = {
  id: string;
  name: string;
  kind: "law_firm" | "university" | "attorney" | "other";
  website: string | null;
  score: number | null;
  scoreReason: string | null;
  status: "found" | "scored" | "kept" | "dropped";
  doNotContact: boolean;
  createdAt: string;
  contacts: OpsContact[];
};

/** An existing order, as the desk shows it. */
export type OpsOrder = {
  id: string;
  ref: string;
  customer: string;
  email: string | null;
  service: string;
  status: string;
  totalCents: number | null;
  createdAt: string;
  paidAt: string | null;
  approvedAt: string | null;
  deliveredAt: string | null;
  lane: string | null;
  pickedUpAt: string | null;
  reviewReason: string | null;
  sourceLanguage: string | null;
  progressStep: string | null;
  pagesRead: number | null;
  pagesTotal: number | null;
  qaStatus: string | null;
  qaScore: number | null;
  mail: {
    status: string | null;
    carrier: string | null;
    tracking: string | null;
    shippedAt: string | null;
    cityState: string | null;
  } | null;
};

export type OpsCorrection = {
  id: string;
  orderId: string;
  orderRef: string;
  customer: string;
  kind: "preview" | "final";
  request: string;
  status: string;
  createdAt: string;
  fixedAt: string | null;
};

export type OpsShipment = {
  id: string;
  orderId: string;
  orderRef: string;
  service: string | null;
  amountCents: number | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  labelUrl: string | null;
  trackingStatus: string | null;
  trackingDetail: string | null;
  deliveredAt: string | null;
  boughtByName: string | null;
  createdAt: string;
};

export type OpsAdDay = { day: string; impressions: number; clicks: number; costCents: number };

export type OpsLearningRun = {
  id: string;
  weekStart: string;
  createdAt: string;
  stats: Record<string, unknown>;
};

export type OpsAgentState = {
  status: "idle" | "running" | "waiting" | "done" | "failed" | "off";
  lastAction: string | null;
  lastAt: string | null;
  log: { at: string; text: string; status: string }[];
};

export type KpiKey = "leads" | "opps" | "orders" | "rev" | "tat" | "csat";

export type OpsKpi = {
  key: KpiKey;
  label: string;
  /** Null when there is nothing to measure yet. */
  value: number | null;
  format: "integer" | "money" | "hours" | "rating";
  color: string;
  betterWhen: "up" | "down";
  /** Hourly points for today, oldest first. Empty when there is no series. */
  series: number[];
  /** Change since 8:00 this morning. Null before then, or when there is nothing to compare. */
  delta: number | null;
  /** Shown under the tile when the number cannot be measured. */
  note: string | null;
};

export type OpsSectionState = {
  count: number | null;
  status: "idle" | "running" | "done";
  progress: number;
  current: string | null;
  lastEvent: string | null;
  needsPerson: number;
};

export type OpsSetup = {
  /** False until the Agent Ops migration has been applied. */
  tables: boolean;
  ai: boolean;
  email: boolean;
  model: string;
  /** False until the integrations migration has been applied. */
  integrationTables: boolean;
  /** Ids of the services that are connected under Settings. */
  connected: string[];
};

export type OpsState = {
  generatedAt: string;
  setup: OpsSetup;
  sections: Record<SectionId, OpsSectionState>;
  kpis: OpsKpi[];
  events: OpsEvent[];
  approvals: OpsApproval[];
  audit: OpsApproval[];
  agents: Record<string, OpsAgentState>;
  leads: OpsLead[];
  tickets: OpsTicket[];
  pieces: OpsPiece[];
  organizations: OpsOrganization[];
  orders: OpsOrder[];
  corrections: OpsCorrection[];
  learning: OpsLearningRun[];
  shipments: OpsShipment[];
  adDays: OpsAdDay[];
  status: { agentsOnline: number; agentsTotal: number; eventsPerMinute: number };
};
