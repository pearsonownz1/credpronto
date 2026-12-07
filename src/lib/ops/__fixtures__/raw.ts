import { emptyRaw, type RawOps } from "../state";

/** Fixed clock for the tests: Sunday 6 December 2026, 2:45 pm Pacific. */
export const NOW = new Date("2026-12-06T22:45:00.000Z");

const at = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString();
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function order(n: number, patch: Record<string, unknown>): Record<string, unknown> {
  return {
    id: uuid(n),
    status: "paid",
    service_type: "translation",
    order_type: "translation",
    service: null,
    total_cents: 1990,
    created_at: at(30),
    paid_at: null,
    review_reason: null,
    source_language: "es",
    progress: null,
    mail_status: null,
    mail_tracking: null,
    mail_carrier: null,
    mail_shipped_at: null,
    shipping_city: null,
    shipping_state: null,
    customers: { name: `Test Customer ${n}`, email: `customer${n}@example.test` },
    deliveries: [],
    ...patch,
  };
}

/** Rows shaped like the database returns them. Used only by tests. */
export function fixtureRaw(): RawOps {
  const raw = emptyRaw({ tables: true, ai: true, email: true, model: "test/model", integrationTables: true, connected: ["shippo"] });
  raw.orders = [
    order(1, { paid_at: at(1), total_cents: 2985 }),
    order(2, { paid_at: at(5), total_cents: 3995, order_type: "evaluation", service_type: "evaluation", service: "course_by_course" }),
    order(3, {
      status: "delivered",
      paid_at: at(9),
      total_cents: 2285,
      mail_status: "pending",
      shipping_city: "Sacramento",
      shipping_state: "CA",
      deliveries: [{ approved_at: at(7), delivered_at: at(7) }],
    }),
    order(4, { status: "processing", progress: { step: "translating", pagesRead: 2, pagesTotal: 5 } }),
    order(5, { status: "needs_review", review_reason: "image_quality" }),
    order(6, {
      status: "delivered",
      paid_at: at(40),
      mail_status: "shipped",
      mail_carrier: "USPS",
      mail_tracking: "TEST-TRACKING-1",
      mail_shipped_at: at(20),
      deliveries: [{ approved_at: at(38), delivered_at: at(38) }],
    }),
  ];
  raw.qaRuns = [
    { order_id: uuid(1), attempt: 1, status: "fail", score: 60 },
    { order_id: uuid(1), attempt: 2, status: "pass", score: 96 },
  ];
  raw.pipeline = [{ order_id: uuid(1), lane: "translation", created_at: at(0.9) }];
  raw.orderEvents = [
    { id: "e1", order_id: uuid(1), type: "paid", created_at: at(1), orders: raw.orders[0] },
    { id: "e2", order_id: uuid(3), type: "approved", created_at: at(7), orders: raw.orders[2] },
    { id: "e3", order_id: uuid(3), type: "landing_view", created_at: at(8), orders: raw.orders[2] },
  ];
  raw.finalCorrections = [
    { id: uuid(50), order_id: uuid(6), request_text: "The first name has no accent on my passport.", status: "open", created_at: at(3), fixed_at: null },
  ];
  raw.delivered = [
    { deliveredAt: at(7), paidAt: at(9) },
    { deliveredAt: at(38), paidAt: at(40) },
    { deliveredAt: at(50), paidAt: at(56) },
  ];
  raw.leads = [
    { id: uuid(101), source: "form", stage: "new", name: "Test Lead One", email: "lead1@example.test", need: "Birth certificate, Spanish to English", service: "certified_translation", score: 86, score_reason: "Clear document and purpose", came_from: "Contact form on credpronto.com", created_at: at(2), stage_changed_at: at(2) },
    { id: uuid(102), source: "form", stage: "contacted", name: "Test Lead Two", email: "lead2@example.test", service: "credential_evaluation", score: 71, created_at: at(6), stage_changed_at: at(4) },
    { id: uuid(103), source: "manual", stage: "opportunity", name: "Test Lead Three", email: "lead3@example.test", service: "course_by_course", quote_cents: 3995, created_at: at(20), stage_changed_at: at(3) },
    { id: uuid(104), source: "form", stage: "won", name: "Test Customer 1", email: "customer1@example.test", order_id: uuid(1), created_at: at(26), stage_changed_at: at(1) },
    { id: uuid(105), source: "outbound", stage: "contacted", name: "Test Contact", email: "contact@example.test", company: "Test Immigration Law Group", created_at: at(28), stage_changed_at: at(27) },
  ];
  raw.messages = [
    { id: uuid(201), lead_id: uuid(102), channel: "email", direction: "out", purpose: "outreach", subject: "Your credential evaluation", body: "Hi, thanks for writing.", status: "sent", sent_at: at(4), created_at: at(5) },
    { id: uuid(202), lead_id: uuid(101), channel: "email", direction: "out", purpose: "outreach", subject: "Your translation", body: "Hi, you can start at /translate.", status: "pending_approval", created_at: at(1.9) },
  ];
  raw.approvals = [
    { id: uuid(301), kind: "outreach_message", section: "sales_in", agent_id: "outreach", title: "First message to Test Lead One", summary: "To lead1@example.test\nSubject: Your translation", payload: { messageId: uuid(202) }, status: "pending", requested_at: at(1.9), lead_id: uuid(101) },
    { id: uuid(302), kind: "outreach_message", section: "sales_in", agent_id: "outreach", title: "First message to Test Lead Two", payload: {}, status: "approved", requested_at: at(5), decided_at: at(4), decided_by_name: "reviewer@example.test", executed_at: at(4), lead_id: uuid(102) },
    { id: uuid(303), kind: "quote", section: "sales_in", agent_id: "opportunity", title: "Quote for Test Lead Three", payload: {}, status: "approved", requested_at: at(3.2), decided_at: at(3.1), decided_by_name: "reviewer@example.test", executed_at: null, execution_error: "Email is not configured, so nothing was sent.", lead_id: uuid(103) },
  ];
  raw.runs = [
    { id: uuid(401), agent_id: "outreach", section: "sales_in", trigger: "A new lead card appeared", status: "waiting", progress: 80, summary: "Drafted the first message to Test Lead One", started_at: at(1.9), finished_at: null },
    { id: uuid(402), agent_id: "intake", section: "orders", trigger: "5-minute check for new paid orders", status: "done", progress: 100, summary: "Picked up 1 paid order", started_at: at(0.05), finished_at: at(0.05) },
    { id: uuid(403), agent_id: "blog", section: "marketing", trigger: "Topic: apostille vs certified translation", status: "running", progress: 10, started_at: at(0.01), finished_at: null },
  ];
  raw.events = [
    { id: uuid(501), created_at: at(0.05), section: "orders", actor: "Intake agent", kind: "agent", text: "Picked up order #00000000 and put it in the translation lane", order_id: uuid(1) },
    { id: uuid(502), created_at: at(1.9), section: "sales_in", actor: "Outreach agent", kind: "agent", text: "Drafted the first message to Test Lead One. Waiting for staff approval", lead_id: uuid(101) },
    { id: uuid(503), created_at: at(2), section: "sales_in", actor: "Lead capture agent", kind: "agent", text: "Created lead for Test Lead One (score 86)", lead_id: uuid(101) },
    { id: uuid(504), created_at: at(4), section: "sales_in", actor: "reviewer@example.test", kind: "human", text: "Approved: First message to Test Lead Two", lead_id: uuid(102) },
    { id: uuid(505), created_at: at(0.004), section: "support", actor: "Website visitor", kind: "customer", text: "Asked: “How much is a birth certificate translation?”" },
    { id: uuid(506), created_at: at(3), section: "nonsense", actor: "x", kind: "agent", text: "dropped" },
  ];
  raw.tickets = [
    { id: uuid(601), stage: "pre_sale", status: "solved", resolved_by: "agent", subject: "How much is a birth certificate translation?", confidence: 0.94, created_at: at(0.01), updated_at: at(0.004) },
    { id: uuid(602), stage: "in_progress", status: "escalated", resolved_by: null, name: "Test Customer 3", email: "customer3@example.test", order_id: uuid(3), subject: "I want a refund for the mailed copy", escalation_reason: "A refund question", created_at: at(2), updated_at: at(2) },
  ];
  raw.ticketMessages = [
    { id: uuid(701), ticket_id: uuid(602), author: "customer", body: "I want a refund for the mailed copy", created_at: at(2) },
    { id: uuid(702), ticket_id: uuid(602), author: "agent", body: "I've passed this to a person on our team.", created_at: at(1.99) },
  ];
  raw.pieces = [
    { id: uuid(801), channel: "blog", title: "Apostille or certified translation?", body: "Draft body", status: "approved", created_at: at(50) },
    { id: uuid(802), channel: "x", title: "X thread: Apostille or certified translation?", body: "1/4 ...", status: "pending_approval", parent_id: uuid(801), created_at: at(200) },
  ];
  raw.organizations = [
    { id: uuid(901), name: "Test Immigration Law Group", kind: "law_firm", score: 82, score_reason: "Immigration practice", status: "kept", do_not_contact: false, created_at: at(60) },
    { id: uuid(902), name: "Test University Admissions", kind: "university", status: "found", do_not_contact: false, created_at: at(10) },
  ];
  raw.contacts = [{ id: uuid(951), organization_id: uuid(901), name: "Test Contact", role: "Managing attorney", email: "contact@example.test", do_not_contact: false }];
  raw.learning = [
    { id: uuid(990), week_start: "2026-11-30", created_at: at(1), stats: { approvals: 12, corrections: 1, staffEditsPerPage: 0.2, turnaroundHours: 3.3, paidOrders: 14, paidOrdersBySource: { google: 9, direct: 5 } } },
  ];
  return raw;
}
