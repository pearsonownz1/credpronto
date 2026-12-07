"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import {
  isTranslating,
  LEAD_SERVICE_LABELS,
  LEAD_SERVICES,
  QUOTE_SERVICES,
  waitsForMail,
  waitsForReview,
  type LeadService,
} from "@/lib/ops/catalog";
import type { SectionId } from "@/lib/ops/sections";
import type { LeadStage, OpsLead, OpsMessage, OpsOrder, OpsTicket } from "@/lib/ops/types";

type Rate = { rateId: string; service: string; token: string; amountCents: number; days: number | null };

const TRACK_WORDS: Record<string, string> = {
  PRE_TRANSIT: "Label created",
  TRANSIT: "In transit",
  DELIVERED: "Delivered",
  RETURNED: "Returned",
  FAILURE: "Delivery problem",
  UNKNOWN: "No scan yet",
};
import {
  Activity,
  Approvals,
  Card,
  dayTime,
  dollars,
  Empty,
  Metrics,
  NeedsTables,
  SectionAgents,
  useDesk,
} from "./parts";

const STATUS_WORDS: Record<string, string> = {
  draft: "Upload started",
  quoted: "Quoted",
  needs_review: "Needs a person",
  confirmed: "Confirmed",
  processing: "Translating",
  preview_ready: "Preview ready",
  correction_requested: "Preview changes asked",
  paid: "Paid · waiting for review",
  approved: "Certified",
  delivered: "Delivered",
  cancelled: "Cancelled",
  failed: "Failed",
};

const MESSAGE_WORDS: Record<string, string> = {
  pending_approval: "Waiting for approval",
  approved: "Approved · scheduled",
  sent: "Sent",
  failed: "Did not send",
  sent_back: "Sent back",
  by_hand: "Send by hand",
  cancelled: "Cancelled",
  received: "Received",
};

function OrderLink({ order }: { order: Pick<OpsOrder, "id" | "ref"> }) {
  return <a href={`/admin/orders/${order.id}`}>{order.ref}</a>;
}

function Page({ section, children, needsTables }: { section: SectionId; children: ReactNode; needsTables?: string }) {
  const { state } = useDesk();
  return (
    <div className="ops-stack">
      {needsTables && !state.setup.tables ? (
        <NeedsTables what={needsTables} />
      ) : (
        <>
          <Approvals section={section} />
          {children}
        </>
      )}
      <SectionAgents section={section} />
      <Activity section={section} />
    </div>
  );
}

function useForm<T extends Record<string, string | boolean>>(initial: T) {
  const [values, setValues] = useState<T>(initial);
  return {
    values,
    set: <K extends keyof T>(key: K, value: T[K]) => setValues((current) => ({ ...current, [key]: value })),
    reset: () => setValues(initial),
  };
}

function Text({ label, value, onChange, ...rest }: { label: string; value: string; onChange: (value: string) => void; type?: string; required?: boolean; placeholder?: string }) {
  return (
    <label className="ops-field">
      <span>{label}</span>
      <input className="ops-input" value={value} onChange={(event) => onChange(event.target.value)} {...rest} />
    </label>
  );
}

// ---------------------------------------------------------------------------
// Marketing
// ---------------------------------------------------------------------------

const CHANNEL_WORDS: Record<string, string> = {
  blog: "Blog post",
  x: "X thread",
  linkedin: "LinkedIn",
  facebook: "Facebook",
  instagram: "Instagram",
  newsletter: "Newsletter",
  video: "Video script",
  google_business: "Google Business",
  keywords: "Search keywords",
};

const PIECE_WORDS: Record<string, string> = {
  pending_approval: "Waiting for approval",
  approved: "Approved",
  sent_back: "Sent back",
  ready: "Ready to use",
  published: "Published",
  posted: "Posted",
};

export function MarketingSection() {
  const { state, act, busy } = useDesk();
  const [topic, setTopic] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const pieces = state.pieces;
  const adsOn = state.setup.connected.includes("google_ads");
  const businessOn = state.setup.connected.includes("google_business");
  const ads = state.adDays;
  const total = ads.reduce((sum, day) => ({ impressions: sum.impressions + day.impressions, clicks: sum.clicks + day.clicks, costCents: sum.costCents + day.costCents }), { impressions: 0, clicks: 0, costCents: 0 });
  return (
    <Page section="marketing" needsTables="Marketing">
      <Metrics
        items={[
          { label: "pieces this week", value: state.sections.marketing.count ?? 0 },
          { label: "waiting for approval", value: pieces.filter((piece) => piece.status === "pending_approval").length },
          { label: "approved", value: pieces.filter((piece) => piece.status === "approved").length },
          { label: "published posts", value: pieces.filter((piece) => piece.status === "published").length },
        ]}
      />
      <Card kicker="Start the blog agent">
        <form
          className="ops-form-row"
          onSubmit={async (event: FormEvent) => {
            event.preventDefault();
            if (await act({ action: "draft_blog", topic })) setTopic("");
          }}
        >
          <Text label="Topic, or a question customers keep asking" value={topic} onChange={setTopic} required />
          <button type="submit" className="ops-btn" disabled={busy || !topic.trim()} style={{ justifySelf: "start" }}>
            Draft a post
          </button>
        </form>
        <p className="ops-dim" style={{ marginTop: 8 }}>
          The draft waits for staff. After you publish the approved post on the site, record its address below and the X, social and
          content channel agents draft from it.
        </p>
      </Card>
      <Card
        kicker="Google Ads, last 7 days"
        right={
          adsOn ? (
            <button type="button" className="ops-btn small ghost" disabled={busy} onClick={() => act({ action: "refresh_ads" })}>
              Read the report now
            </button>
          ) : (
            <a href="/admin/settings">Connect Google Ads in Settings</a>
          )
        }
      >
        {!adsOn ? (
          <Empty>Google Ads is not connected, so no impressions, clicks or spend are shown.</Empty>
        ) : ads.length === 0 ? (
          <Empty>No report has been read yet. It refreshes every six hours.</Empty>
        ) : (
          <>
            <Metrics
              items={[
                { label: "impressions", value: total.impressions.toLocaleString("en-US") },
                { label: "clicks", value: total.clicks.toLocaleString("en-US") },
                { label: "click rate", value: total.impressions > 0 ? `${((total.clicks / total.impressions) * 100).toFixed(2)}%` : "—" },
                { label: "ad spend", value: dollars(total.costCents) },
              ]}
            />
            <div className="ops-table-wrap" style={{ marginTop: 8 }}>
              <table className="ops-table">
                <thead>
                  <tr>
                    <th>Day</th>
                    <th className="ops-num">Impressions</th>
                    <th className="ops-num">Clicks</th>
                    <th className="ops-num">Click rate</th>
                    <th className="ops-num">Spend</th>
                  </tr>
                </thead>
                <tbody>
                  {ads.map((day) => (
                    <tr key={day.day}>
                      <td>{day.day}</td>
                      <td className="ops-num">{day.impressions.toLocaleString("en-US")}</td>
                      <td className="ops-num">{day.clicks.toLocaleString("en-US")}</td>
                      <td className="ops-num">{day.impressions > 0 ? `${((day.clicks / day.impressions) * 100).toFixed(2)}%` : "—"}</td>
                      <td className="ops-num">{dollars(day.costCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="ops-dim" style={{ marginTop: 6 }}>Read-only. The desk does not create campaigns or change a budget.</p>
          </>
        )}
      </Card>
      <Card kicker="Pieces">
        {pieces.length === 0 ? (
          <Empty>No pieces yet. Give the blog agent a topic to start.</Empty>
        ) : (
          <ul className="ops-list">
            {pieces.map((piece) => (
              <li key={piece.id} style={{ display: "block" }}>
                <div className="ops-card-head" style={{ marginBottom: 2, flexWrap: "wrap" }}>
                  <span className="ops-pill tag">{CHANNEL_WORDS[piece.channel] ?? piece.channel}</span>
                  <b>{piece.title}</b>
                  <span className={`ops-pill ${piece.status === "pending_approval" ? "person" : piece.status === "sent_back" ? "bad" : "free"}`}>
                    {PIECE_WORDS[piece.status]}
                  </span>
                  <span className="ops-dim ops-right">{dayTime(piece.createdAt)}</span>
                </div>
                <button type="button" className="ops-dim" onClick={() => setOpen(open === piece.id ? null : piece.id)}>
                  {open === piece.id ? "Hide" : "Read"}
                </button>
                {piece.publishedUrl ? (
                  <>
                    {" · "}
                    <a href={piece.publishedUrl} target="_blank" rel="noreferrer">
                      Published post
                    </a>
                  </>
                ) : null}
                {open === piece.id ? <pre className="ops-pre">{piece.body}</pre> : null}
                {piece.channel === "google_business" && piece.status === "ready" ? (
                  <div className="ops-approval-actions">
                    {businessOn ? (
                      <button type="button" className="ops-btn small" disabled={busy} onClick={() => act({ action: "post_google_business", pieceId: piece.id })}>
                        Post to Google Business
                      </button>
                    ) : (
                      <a href="/admin/settings">Connect Google Business in Settings to post this</a>
                    )}
                  </div>
                ) : null}
                {piece.channel === "blog" && piece.status === "approved" ? (
                  <form
                    className="ops-approval-actions"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void act({ action: "mark_published", pieceId: piece.id, url: urls[piece.id] ?? "" });
                    }}
                  >
                    <input
                      className="ops-input"
                      type="url"
                      required
                      placeholder="https://credpronto.com/guides/…"
                      aria-label="Address of the published post"
                      value={urls[piece.id] ?? ""}
                      onChange={(event) => setUrls((current) => ({ ...current, [piece.id]: event.target.value }))}
                    />
                    <button type="submit" className="ops-btn small" disabled={busy}>
                      Mark published
                    </button>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </Page>
  );
}

// ---------------------------------------------------------------------------
// Inbound: the pipeline board
// ---------------------------------------------------------------------------

const COLUMNS: { stage: LeadStage; label: string }[] = [
  { stage: "new", label: "New lead" },
  { stage: "contacted", label: "Contacted" },
  { stage: "opportunity", label: "Opportunity" },
  { stage: "won", label: "Won" },
];

function serviceWords(lead: OpsLead): string {
  if (lead.service && lead.service in LEAD_SERVICE_LABELS) return LEAD_SERVICE_LABELS[lead.service as LeadService].toLowerCase();
  return lead.company ?? "service not set";
}

function MessageList({ messages }: { messages: OpsMessage[] }) {
  if (messages.length === 0) return <Empty>No messages yet.</Empty>;
  return (
    <div className="ops-thread">
      {messages.map((message) => (
        <div key={message.id} className={`ops-bubble${message.direction === "out" ? " out" : ""}`}>
          <small>
            {message.direction === "in"
              ? "Reply from the lead"
              : `${message.purpose === "quote" ? "Quote" : message.purpose === "sequence" ? `Sequence step ${message.sequenceStep ?? ""}` : message.purpose === "cart_reminder" ? "Checkout reminder" : "First message"} · ${message.channel} · ${MESSAGE_WORDS[message.status] ?? message.status}`}
            {message.sentAt ? ` · ${dayTime(message.sentAt)}` : ""}
          </small>
          {message.subject ? <b>{message.subject}</b> : null}
          {message.subject ? "\n" : ""}
          {message.body}
          {message.error ? <small style={{ color: "var(--red)" }}>{message.error}</small> : null}
        </div>
      ))}
    </div>
  );
}

function LeadPanel({ lead }: { lead: OpsLead }) {
  const { act, busy } = useDesk();
  const quote = useForm({ service: "translation", quantity: "1", mail: false as boolean, notarization: false as boolean });
  const [reply, setReply] = useState("");
  const hasOutreach = lead.source === "cart" || lead.messages.some((message) => message.purpose === "outreach" || message.purpose === "sequence");
  return (
    <div className="ops-cols">
      <Card kicker={lead.source === "outbound" ? "Outbound lead" : lead.source === "cart" ? "Started an order" : "Inbound lead"} title={lead.name}>
        <table className="ops-table">
          <tbody>
            <tr>
              <td className="ops-mute">Email</td>
              <td>{lead.email ?? "—"}</td>
            </tr>
            {lead.company ? (
              <tr>
                <td className="ops-mute">Company</td>
                <td>{lead.company}</td>
              </tr>
            ) : null}
            <tr>
              <td className="ops-mute">Need</td>
              <td style={{ whiteSpace: "pre-wrap" }}>{lead.need ?? "—"}</td>
            </tr>
            <tr>
              <td className="ops-mute">Came from</td>
              <td>{lead.cameFrom ?? (lead.source === "manual" ? "Added by staff" : lead.source)}</td>
            </tr>
            <tr>
              <td className="ops-mute">Lead score</td>
              <td>
                {lead.score == null ? "Not scored" : `${lead.score} / 100`}
                {lead.scoreReason ? <span className="ops-dim"> · {lead.scoreReason}</span> : null}
              </td>
            </tr>
            {lead.quoteCents != null ? (
              <tr>
                <td className="ops-mute">Quote sent</td>
                <td>{dollars(lead.quoteCents)}</td>
              </tr>
            ) : null}
            {lead.orderId ? (
              <tr>
                <td className="ops-mute">Order</td>
                <td>
                  <a href={`/admin/orders/${lead.orderId}`}>{lead.stage === "won" ? "Open the paid order" : "Open the unpaid order"}</a>
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
        {lead.stage !== "won" && lead.stage !== "lost" ? (
          <div className="ops-stack" style={{ gap: 10, marginTop: 10 }}>
            {!hasOutreach && lead.email ? (
              <button type="button" className="ops-btn small ghost" disabled={busy} onClick={() => act({ action: "draft_outreach", leadId: lead.id })} style={{ justifySelf: "start" }}>
                Draft the first message
              </button>
            ) : null}
            <form
              className="ops-form"
              onSubmit={(event) => {
                event.preventDefault();
                void act({
                  action: "draft_quote",
                  leadId: lead.id,
                  service: quote.values.service,
                  quantity: Math.max(1, Number(quote.values.quantity) || 1),
                  mail: quote.values.mail,
                  notarization: quote.values.notarization,
                });
              }}
            >
              <span className="ops-kicker">Draft a quote</span>
              <div className="ops-form-row">
                <label className="ops-field">
                  <span>Service</span>
                  <select className="ops-select" value={quote.values.service} onChange={(event) => quote.set("service", event.target.value)}>
                    {QUOTE_SERVICES.map((service) => (
                      <option key={service.id} value={service.id}>
                        {service.label}
                      </option>
                    ))}
                  </select>
                </label>
                <Text label="Pages or degrees" type="number" value={quote.values.quantity} onChange={(value) => quote.set("quantity", value)} />
              </div>
              <div className="ops-chips">
                <label className="ops-check">
                  <input type="checkbox" checked={quote.values.mail} onChange={(event) => quote.set("mail", event.target.checked)} /> Mailed hard copy
                </label>
                <label className="ops-check">
                  <input type="checkbox" checked={quote.values.notarization} onChange={(event) => quote.set("notarization", event.target.checked)} /> Notarization
                </label>
              </div>
              <button type="submit" className="ops-btn small" disabled={busy || !lead.email} style={{ justifySelf: "start" }}>
                Draft quote for approval
              </button>
            </form>
          </div>
        ) : null}
      </Card>
      <Card kicker="Messages and quotes">
        <MessageList messages={lead.messages} />
        <form
          className="ops-form"
          style={{ marginTop: 10 }}
          onSubmit={async (event) => {
            event.preventDefault();
            if (await act({ action: "record_reply", leadId: lead.id, text: reply })) setReply("");
          }}
        >
          <label className="ops-field">
            <span>Record a reply from this person</span>
            <textarea className="ops-textarea" value={reply} onChange={(event) => setReply(event.target.value)} placeholder="Paste what they wrote back" />
          </label>
          <button type="submit" className="ops-btn small ghost" disabled={busy || !reply.trim()} style={{ justifySelf: "start" }}>
            Record reply
          </button>
        </form>
      </Card>
    </div>
  );
}

export function InboundSection() {
  const { state, act, busy } = useDesk();
  const [selected, setSelected] = useState<string | null>(null);
  const form = useForm({ name: "", email: "", company: "", need: "", service: "" });
  const leads = state.leads.filter((lead) => lead.source !== "outbound" || lead.stage === "opportunity" || lead.stage === "won");
  const current = leads.find((lead) => lead.id === selected) ?? null;
  return (
    <Page section="sales_in" needsTables="The lead pipeline">
      <Card kicker="Pipeline" right={<span className="ops-dim">Cards move when the agent step is done and staff approved it</span>}>
        <div className="ops-kanban" data-testid="ops-kanban">
          {COLUMNS.map((column) => {
            const cards = leads.filter((lead) => lead.stage === column.stage);
            return (
              <div className="ops-col" key={column.stage}>
                <div className="ops-col-head">
                  <span>{column.label}</span>
                  <span>{cards.length}</span>
                </div>
                {cards.slice(0, 12).map((lead) => (
                  <button key={lead.id} type="button" className="ops-lead" aria-pressed={selected === lead.id} onClick={() => setSelected(selected === lead.id ? null : lead.id)}>
                    <b>{lead.name}</b>
                    <span>
                      {serviceWords(lead)}
                      {lead.score != null ? ` · ${lead.score}` : ""}
                    </span>
                  </button>
                ))}
                {cards.length > 12 ? <span className="ops-dim">+{cards.length - 12} more</span> : null}
              </div>
            );
          })}
        </div>
      </Card>
      {current ? <LeadPanel lead={current} /> : leads.length > 0 ? <Empty>Pick a card to see the form, the messages and the quote.</Empty> : null}
      <Card kicker="Add a lead by hand">
        <form
          className="ops-form"
          onSubmit={async (event) => {
            event.preventDefault();
            const ok = await act({
              action: "add_lead",
              name: form.values.name,
              email: form.values.email || undefined,
              company: form.values.company || undefined,
              need: form.values.need || undefined,
              service: form.values.service || undefined,
            });
            if (ok) form.reset();
          }}
        >
          <div className="ops-form-row">
            <Text label="Name" value={form.values.name} onChange={(value) => form.set("name", value)} required />
            <Text label="Email" type="email" value={form.values.email} onChange={(value) => form.set("email", value)} />
            <Text label="Company" value={form.values.company} onChange={(value) => form.set("company", value)} />
            <label className="ops-field">
              <span>Service</span>
              <select className="ops-select" value={form.values.service} onChange={(event) => form.set("service", event.target.value)}>
                <option value="">Let the agent sort it</option>
                {LEAD_SERVICES.map((service) => (
                  <option key={service} value={service}>
                    {LEAD_SERVICE_LABELS[service]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <Text label="What they need" value={form.values.need} onChange={(value) => form.set("need", value)} />
          <button type="submit" className="ops-btn small" disabled={busy || !form.values.name.trim()} style={{ justifySelf: "start" }}>
            Add lead
          </button>
        </form>
      </Card>
    </Page>
  );
}

// ---------------------------------------------------------------------------
// Outbound
// ---------------------------------------------------------------------------

const KIND_WORDS: Record<string, string> = { law_firm: "Law firm", university: "University", attorney: "Attorney", other: "Other" };
const ORG_WORDS: Record<string, string> = { found: "New", scored: "Scored", kept: "Kept", dropped: "Dropped" };

export function OutboundSection() {
  const { state, act, busy } = useDesk();
  const form = useForm({ name: "", kind: "law_firm", website: "", contactName: "", contactRole: "", contactEmail: "", doNotContact: false as boolean });
  const [selected, setSelected] = useState<string | null>(null);
  const organizations = state.organizations;
  const leads = state.leads.filter((lead) => lead.source === "outbound");
  const current = leads.find((lead) => lead.id === selected) ?? null;
  const withSequence = new Set(leads.map((lead) => lead.email?.toLowerCase()));
  return (
    <Page section="sales_out" needsTables="Outbound">
      <Metrics
        items={[
          { label: "organizations found", value: organizations.length },
          { label: "kept after scoring", value: organizations.filter((item) => item.status === "kept").length },
          { label: "contacted", value: leads.filter((lead) => lead.stage !== "new").length },
          { label: "replies", value: leads.filter((lead) => lead.messages.some((message) => message.direction === "in")).length },
        ]}
      />
      <Card
        kicker="Prospect list"
        right={
          <button type="button" className="ops-btn small" disabled={busy || !organizations.some((item) => item.status === "found")} onClick={() => act({ action: "score_prospects" })}>
            Score new organizations
          </button>
        }
      >
        {organizations.length === 0 ? (
          <Empty>No organizations yet. Add the law firms, universities and attorneys you want to reach.</Empty>
        ) : (
          <div className="ops-table-wrap">
            <table className="ops-table">
              <thead>
                <tr>
                  <th>Organization</th>
                  <th>Score</th>
                  <th>Status</th>
                  <th>Contact</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {organizations.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <b>{item.name}</b>
                      <div className="ops-dim">
                        {KIND_WORDS[item.kind]}
                        {item.website ? ` · ${item.website}` : ""}
                      </div>
                    </td>
                    <td>
                      {item.score ?? "—"}
                      {item.scoreReason ? <div className="ops-dim">{item.scoreReason}</div> : null}
                    </td>
                    <td>
                      <span className={`ops-pill ${item.doNotContact ? "bad" : item.status === "kept" ? "free" : ""}`}>
                        {item.doNotContact ? "Do not contact" : ORG_WORDS[item.status]}
                      </span>
                    </td>
                    <td>
                      {item.contacts.length === 0
                        ? "—"
                        : item.contacts.map((contact) => (
                            <div key={contact.id}>
                              {contact.name}
                              <span className="ops-dim">
                                {contact.role ? ` · ${contact.role}` : ""} {contact.email ? `· ${contact.email}` : "· no email"}
                              </span>
                            </div>
                          ))}
                    </td>
                    <td>
                      {item.status === "kept" && !item.doNotContact
                        ? item.contacts
                            .filter((contact) => contact.email && !contact.doNotContact && !withSequence.has(contact.email.toLowerCase()))
                            .map((contact) => (
                              <button key={contact.id} type="button" className="ops-btn small ghost" disabled={busy} onClick={() => act({ action: "draft_sequence", contactId: contact.id })}>
                                Draft sequence
                              </button>
                            ))
                        : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <Card kicker="Add an organization">
        <form
          className="ops-form"
          onSubmit={async (event) => {
            event.preventDefault();
            const ok = await act({
              action: "add_organization",
              name: form.values.name,
              kind: form.values.kind,
              website: form.values.website || undefined,
              doNotContact: form.values.doNotContact,
              contactName: form.values.contactName || undefined,
              contactRole: form.values.contactRole || undefined,
              contactEmail: form.values.contactEmail || undefined,
            });
            if (ok) form.reset();
          }}
        >
          <div className="ops-form-row">
            <Text label="Organization" value={form.values.name} onChange={(value) => form.set("name", value)} required />
            <label className="ops-field">
              <span>Kind</span>
              <select className="ops-select" value={form.values.kind} onChange={(event) => form.set("kind", event.target.value)}>
                {Object.entries(KIND_WORDS).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <Text label="Website" value={form.values.website} onChange={(value) => form.set("website", value)} />
          </div>
          <div className="ops-form-row">
            <Text label="Contact name" value={form.values.contactName} onChange={(value) => form.set("contactName", value)} />
            <Text label="Their role" value={form.values.contactRole} onChange={(value) => form.set("contactRole", value)} />
            <Text label="Their email" type="email" value={form.values.contactEmail} onChange={(value) => form.set("contactEmail", value)} />
          </div>
          <label className="ops-check">
            <input type="checkbox" checked={form.values.doNotContact} onChange={(event) => form.set("doNotContact", event.target.checked)} /> Do not contact
          </label>
          <button type="submit" className="ops-btn small" disabled={busy || !form.values.name.trim()} style={{ justifySelf: "start" }}>
            Add organization
          </button>
        </form>
      </Card>
      <Card kicker="Sequences and replies">
        {leads.length === 0 ? (
          <Empty>No sequences yet. Approve a target list, then draft a sequence for a contact.</Empty>
        ) : (
          <ul className="ops-list">
            {leads.map((lead) => (
              <li key={lead.id}>
                <div className="ops-grow">
                  <b>{lead.name}</b> <span className="ops-dim">{lead.company}</span>
                  <div className="ops-dim">
                    {lead.messages.filter((message) => message.status === "sent").length} sent ·{" "}
                    {lead.messages.filter((message) => message.direction === "in").length} replies
                  </div>
                </div>
                <span className="ops-pill tag">{COLUMNS.find((column) => column.stage === lead.stage)?.label ?? "Lost"}</span>
                <button type="button" className="ops-btn small ghost" onClick={() => setSelected(selected === lead.id ? null : lead.id)}>
                  {selected === lead.id ? "Close" : "Open"}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {current ? <LeadPanel lead={current} /> : null}
    </Page>
  );
}

// ---------------------------------------------------------------------------
// Orders, Translation, QA, Shipping, Corrections: the existing order data
// ---------------------------------------------------------------------------

export function OrdersTable({ orders, limit = 25 }: { orders: OpsOrder[]; limit?: number }) {
  if (orders.length === 0) return <Empty>No orders to show.</Empty>;
  return (
    <div className="ops-table-wrap">
      <table className="ops-table">
        <thead>
          <tr>
            <th>Order</th>
            <th>Customer</th>
            <th>Service</th>
            <th>Status</th>
            <th>Lane</th>
            <th className="ops-num">Total</th>
            <th>Paid</th>
          </tr>
        </thead>
        <tbody>
          {orders.slice(0, limit).map((order) => (
            <tr key={order.id}>
              <td>
                <OrderLink order={order} />
              </td>
              <td>{order.customer}</td>
              <td>{order.service}</td>
              <td>{STATUS_WORDS[order.status] ?? order.status}</td>
              <td>{order.lane ?? <span className="ops-dim">not picked up</span>}</td>
              <td className="ops-num">{dollars(order.totalCents)}</td>
              <td>{dayTime(order.paidAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function OrdersSection() {
  const { state, act, busy } = useDesk();
  const paid = state.orders.filter((order) => order.paidAt).sort((a, b) => (b.paidAt ?? "").localeCompare(a.paidAt ?? ""));
  const revenue = state.kpis.find((kpi) => kpi.key === "rev")?.value ?? 0;
  return (
    <Page section="orders">
      <Metrics
        items={[
          { label: "orders today", value: state.sections.orders.count ?? 0 },
          { label: "revenue today", value: `$${Math.round(revenue).toLocaleString("en-US")}` },
          { label: "picked up by intake", value: paid.filter((order) => order.lane).length },
          { label: "waiting for intake", value: state.setup.tables ? paid.filter((order) => !order.lane).length : "—" },
        ]}
      />
      <Card
        kicker="Paid orders"
        right={
          state.setup.tables ? (
            <button type="button" className="ops-btn small ghost" disabled={busy} onClick={() => act({ action: "run_intake" })}>
              Run the intake check now
            </button>
          ) : null
        }
      >
        <OrdersTable orders={paid} limit={40} />
        <p className="ops-dim" style={{ marginTop: 8 }}>
          <a href="/admin">Open the full orders board</a>
          {state.setup.tables ? "" : " · The lane column fills in once the Agent Ops tables exist and the intake agent runs."}
        </p>
      </Card>
    </Page>
  );
}

export function TranslationSection() {
  const { state } = useDesk();
  const working = state.orders.filter(isTranslating);
  const drafts = state.orders.filter((order) => order.status === "preview_ready" || order.status === "paid").slice(0, 15);
  return (
    <Page section="production">
      <Metrics
        items={[
          { label: "in progress", value: working.length },
          { label: "QA passed", value: state.orders.filter((order) => order.qaStatus === "pass").length },
          { label: "QA re-translated", value: state.orders.filter((order) => order.qaStatus === "retranslated").length },
        ]}
      />
      <Card kicker="Being translated now">
        {working.length === 0 ? (
          <Empty>Nothing is being translated right now.</Empty>
        ) : (
          <ul className="ops-list">
            {working.map((order) => (
              <li key={order.id}>
                <div className="ops-grow">
                  <OrderLink order={order} /> · {order.customer}
                  <div className="ops-dim">
                    {order.sourceLanguage ? `${order.sourceLanguage} to English · ` : ""}
                    {order.pagesTotal ? `${order.pagesRead ?? 0} of ${order.pagesTotal} pages` : "starting"}
                  </div>
                  <div className="ops-bar">
                    <i style={{ width: `${order.pagesTotal ? Math.round(((order.pagesRead ?? 0) / order.pagesTotal) * 100) : 5}%` }} />
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card kicker="Drafts ready">
        <p className="ops-dim" style={{ marginBottom: 6 }}>
          The original next to the English draft, with unreadable items marked, opens from the order number.
        </p>
        <OrdersTable orders={drafts} />
      </Card>
    </Page>
  );
}

export function QaSection() {
  const { state } = useDesk();
  const waiting = state.orders.filter(waitsForReview).sort((a, b) => (a.paidAt ?? a.createdAt).localeCompare(b.paidAt ?? b.createdAt));
  const approvals = state.events.filter((event) => event.sec === "qa" && event.kind === "human").slice(0, 10);
  return (
    <Page section="qa">
      <Metrics
        items={[
          { label: "waiting for a person", value: waiting.length },
          { label: "paid, to certify", value: waiting.filter((order) => order.status === "paid").length },
          { label: "held for a look", value: waiting.filter((order) => order.status === "needs_review").length },
        ]}
      />
      <Card kicker="Review queue" right={<a href="/admin/certification">Open the Certification page</a>}>
        {waiting.length === 0 ? (
          <Empty>Nothing is waiting for a reviewer.</Empty>
        ) : (
          <div className="ops-table-wrap">
            <table className="ops-table">
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Customer</th>
                  <th>Service</th>
                  <th>QA check</th>
                  <th>Why</th>
                  <th>Waiting since</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {waiting.map((order) => (
                  <tr key={order.id}>
                    <td>
                      <OrderLink order={order} />
                    </td>
                    <td>{order.customer}</td>
                    <td>{order.service}</td>
                    <td>{order.qaStatus ? `${order.qaStatus}${order.qaScore != null ? ` · ${order.qaScore}` : ""}` : "—"}</td>
                    <td>{order.status === "paid" ? "Paid. A person certifies before delivery." : (order.reviewReason ?? "Held")}</td>
                    <td>{dayTime(order.paidAt ?? order.createdAt)}</td>
                    <td>
                      <a className="ops-btn small" href={`/admin/orders/${order.id}`}>
                        Review
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="ops-dim" style={{ marginTop: 8 }}>
          Nothing is delivered until a signed-in staff member approves it on the order page.
        </p>
      </Card>
      <Card kicker="Staff decisions in the last day">
        {approvals.length === 0 ? (
          <Empty>No approvals or edits in the last day.</Empty>
        ) : (
          <ul className="ops-list">
            {approvals.map((event) => (
              <li key={event.id}>
                <span className="ops-grow">{event.text}</span>
                <span className="ops-dim">{dayTime(event.t)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </Page>
  );
}

function MailRow({ order }: { order: OpsOrder }) {
  const { state, run, busy } = useDesk();
  const [rates, setRates] = useState<Rate[] | null>(null);
  const shippo = state.setup.connected.includes("shippo");
  return (
    <li style={{ display: "block" }}>
      <div className="ops-row" style={{ borderBottom: 0, padding: 0 }}>
        <div className="ops-grow">
          <OrderLink order={order} /> · {order.customer}
          <div className="ops-dim">
            {order.mail?.cityState ?? "Address on the order page"} · {STATUS_WORDS[order.status] ?? order.status}
          </div>
        </div>
        {shippo ? (
          <button
            type="button"
            className="ops-btn small ghost"
            disabled={busy}
            onClick={async () => {
              const result = await run({ action: "get_rates", orderId: order.id });
              const found = (result.data as { rates?: Rate[] } | undefined)?.rates;
              setRates(result.ok && found ? found : null);
            }}
          >
            Get USPS rate
          </button>
        ) : null}
        <a className="ops-btn small ghost" href={`/admin/orders/${order.id}`}>
          Enter tracking by hand
        </a>
      </div>
      {rates ? (
        <div className="ops-rates">
          {rates.map((rate) => (
            <div className="ops-row" key={rate.rateId} style={{ padding: "4px 0" }}>
              <span className="ops-grow">
                {rate.service}
                {rate.days ? <span className="ops-dim"> · about {rate.days} day{rate.days === 1 ? "" : "s"}</span> : null}
              </span>
              <b>{dollars(rate.amountCents)}</b>
              <button
                type="button"
                className="ops-btn small"
                disabled={busy}
                data-testid="buy-label"
                onClick={async () => {
                  if (!window.confirm(`Buy this USPS label for ${dollars(rate.amountCents)}? Shippo charges your account.`)) return;
                  const result = await run({ action: "buy_label", orderId: order.id, rateId: rate.rateId });
                  if (result.ok) setRates(null);
                }}
              >
                Buy label
              </button>
            </div>
          ))}
          <p className="ops-dim">Nothing is charged until you press Buy label.</p>
        </div>
      ) : null}
    </li>
  );
}

export function ShippingSection() {
  const { state } = useDesk();
  const toMail = state.orders.filter(waitsForMail);
  const shipped = state.orders.filter((order) => order.mail?.status === "shipped").slice(0, 25);
  const labels = new Map(state.shipments.map((shipment) => [shipment.orderId, shipment]));
  const shippo = state.setup.connected.includes("shippo");
  return (
    <Page section="shipping">
      <Metrics
        items={[
          { label: "to mail", value: toMail.length },
          { label: "shipped", value: shipped.length },
          { label: "labels in transit", value: state.shipments.filter((shipment) => shipment.trackingStatus === "TRANSIT").length },
          { label: "labels delivered", value: state.shipments.filter((shipment) => shipment.deliveredAt).length },
        ]}
      />
      {!shippo ? (
        <p className="ops-notice">
          <strong>Shippo is not connected.</strong> <a href="/admin/settings">Add the Shippo key in Settings</a> to get USPS rates and buy labels
          here. Until then, staff enter the tracking number on the order page.
        </p>
      ) : null}
      <Card kicker="To print and mail">
        {toMail.length === 0 ? (
          <Empty>No hard copies are waiting to be mailed.</Empty>
        ) : (
          <ul className="ops-list">
            {toMail.map((order) => (
              <MailRow key={order.id} order={order} />
            ))}
          </ul>
        )}
        <p className="ops-dim" style={{ marginTop: 8 }}>
          Staff check the printout and seal the envelope. Buying a label marks the order shipped and emails the tracking number to the
          customer.
        </p>
      </Card>
      <Card kicker="Shipped">
        {shipped.length === 0 ? (
          <Empty>Nothing has shipped yet.</Empty>
        ) : (
          <div className="ops-table-wrap">
            <table className="ops-table">
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Customer</th>
                  <th>Tracking</th>
                  <th>Status</th>
                  <th>Label</th>
                  <th>Shipped</th>
                </tr>
              </thead>
              <tbody>
                {shipped.map((order) => {
                  const label = labels.get(order.id);
                  return (
                    <tr key={order.id}>
                      <td>
                        <OrderLink order={order} />
                      </td>
                      <td>{order.customer}</td>
                      <td>
                        {label?.trackingUrl ? (
                          <a href={label.trackingUrl} target="_blank" rel="noreferrer">
                            {order.mail?.tracking ?? "Track"}
                          </a>
                        ) : (
                          (order.mail?.tracking ?? "—")
                        )}
                        <div className="ops-dim">{order.mail?.carrier ?? ""}</div>
                      </td>
                      <td>
                        {label ? (TRACK_WORDS[label.trackingStatus ?? "UNKNOWN"] ?? "No scan yet") : <span className="ops-dim">Entered by hand</span>}
                        {label?.trackingDetail ? <div className="ops-dim">{label.trackingDetail}</div> : null}
                      </td>
                      <td>
                        {label?.labelUrl ? (
                          <a href={label.labelUrl} target="_blank" rel="noreferrer">
                            Print label
                          </a>
                        ) : (
                          "—"
                        )}
                        {label ? (
                          <div className="ops-dim">
                            {dollars(label.amountCents)} · {label.boughtByName}
                          </div>
                        ) : null}
                      </td>
                      <td>{dayTime(order.mail?.shippedAt ?? null)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </Page>
  );
}

const CORRECTION_WORDS: Record<string, string> = {
  open: "Open",
  in_progress: "Being fixed",
  fixed: "Fixed and reissued",
  resolved: "Resolved",
  dismissed: "Dismissed",
};

export function CorrectionsSection() {
  const { state } = useDesk();
  const list = state.corrections;
  return (
    <Page section="corrections">
      <Metrics
        items={[
          { label: "open", value: list.filter((item) => item.status === "open" || item.status === "in_progress").length },
          { label: "on a delivered final", value: list.filter((item) => item.kind === "final").length },
          { label: "on a preview", value: list.filter((item) => item.kind === "preview").length },
        ]}
      />
      <Card kicker="Change requests" right={<a href="/admin/corrections">Open the Corrections page</a>}>
        {list.length === 0 ? (
          <Empty>No customer has asked for a change.</Empty>
        ) : (
          <ul className="ops-list">
            {list.map((item) => (
              <li key={`${item.kind}${item.id}`}>
                <div className="ops-grow">
                  <a href={`/admin/orders/${item.orderId}`}>{item.orderRef}</a> · {item.customer}{" "}
                  <span className="ops-pill tag">{item.kind === "final" ? "Delivered final" : "Preview"}</span>
                  <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{item.request || "No note given"}</p>
                  <span className="ops-dim">
                    Asked {dayTime(item.createdAt)}
                    {item.fixedAt ? ` · fixed ${dayTime(item.fixedAt)}` : ""}
                  </span>
                </div>
                <span className={`ops-pill ${item.status === "open" ? "person" : item.status === "fixed" || item.status === "resolved" ? "free" : ""}`}>
                  {CORRECTION_WORDS[item.status] ?? item.status}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="ops-dim" style={{ marginTop: 8 }}>
          A person reads each request, makes the change in the order studio and approves the new version before it is reissued. Whether it
          was our error or a customer change is not recorded yet.
        </p>
      </Card>
    </Page>
  );
}

// ---------------------------------------------------------------------------
// Support
// ---------------------------------------------------------------------------

const TICKET_STAGE: Record<string, string> = { pre_sale: "Before the sale", in_progress: "While in progress", after_delivery: "After delivery" };

function TicketCard({ ticket }: { ticket: OpsTicket }) {
  const { act, busy } = useDesk();
  const [reply, setReply] = useState("");
  const [open, setOpen] = useState(ticket.status === "escalated");
  return (
    <li style={{ display: "block" }}>
      <div className="ops-card-head" style={{ marginBottom: 2, flexWrap: "wrap" }}>
        <b>{ticket.name ?? ticket.email ?? "Website visitor"}</b>
        <span className="ops-pill tag">{TICKET_STAGE[ticket.stage]}</span>
        <span className={`ops-pill ${ticket.status === "escalated" ? "person" : ticket.status === "solved" ? "free" : ""}`}>
          {ticket.status === "escalated" ? "Needs a person" : ticket.status === "solved" ? `Solved by ${ticket.resolvedBy === "person" ? "a person" : "the agent"}` : "Open"}
        </span>
        <span className="ops-dim ops-right">{dayTime(ticket.updatedAt)}</span>
      </div>
      <p>{ticket.subject}</p>
      <p className="ops-dim">
        {ticket.email ?? "No email given"}
        {ticket.orderId ? (
          <>
            {" · "}
            <a href={`/admin/orders/${ticket.orderId}`}>Open the order</a>
          </>
        ) : null}
        {ticket.escalationReason ? ` · Sent to a person: ${ticket.escalationReason}` : ""}
      </p>
      <button type="button" className="ops-dim" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        {open ? "Hide the conversation" : `Read the conversation (${ticket.messages.length})`}
      </button>
      {open ? (
        <>
          <div className="ops-thread">
            {ticket.messages.map((message) => (
              <div key={message.id} className={`ops-bubble${message.author === "customer" ? "" : " out"}`}>
                <small>
                  {message.author === "customer" ? "Customer" : message.author === "agent" ? "Support agent" : "Staff"} · {dayTime(message.createdAt)}
                </small>
                {message.body}
              </div>
            ))}
          </div>
          <form
            className="ops-form"
            style={{ marginTop: 8 }}
            onSubmit={async (event) => {
              event.preventDefault();
              if (await act({ action: "reply_ticket", ticketId: ticket.id, body: reply })) setReply("");
            }}
          >
            <textarea className="ops-textarea" aria-label="Your answer" value={reply} onChange={(event) => setReply(event.target.value)} placeholder={ticket.email ? `Your answer is emailed to ${ticket.email}` : "No email on this ticket. Your answer shows in their chat window."} />
            <button type="submit" className="ops-btn small" disabled={busy || !reply.trim()} style={{ justifySelf: "start" }}>
              Send answer
            </button>
          </form>
        </>
      ) : null}
    </li>
  );
}

export function SupportSection() {
  const { state } = useDesk();
  const tickets = [...state.tickets].sort((a, b) => Number(b.status === "escalated") - Number(a.status === "escalated") || b.updatedAt.localeCompare(a.updatedAt));
  return (
    <Page section="support" needsTables="Support chat">
      <Metrics
        items={[
          { label: "solved by the agent", value: tickets.filter((ticket) => ticket.resolvedBy === "agent").length },
          { label: "answered by a person", value: tickets.filter((ticket) => ticket.resolvedBy === "person").length },
          { label: "waiting for a person", value: tickets.filter((ticket) => ticket.status === "escalated").length },
        ]}
      />
      <Card kicker="Tickets">
        {tickets.length === 0 ? (
          <Empty>No one has used the chat on credpronto.com yet.</Empty>
        ) : (
          <ul className="ops-list">
            {tickets.map((ticket) => (
              <TicketCard key={ticket.id} ticket={ticket} />
            ))}
          </ul>
        )}
      </Card>
    </Page>
  );
}

// ---------------------------------------------------------------------------
// Learning
// ---------------------------------------------------------------------------

function stat(stats: Record<string, unknown>, key: string): string {
  const value = stats[key];
  return typeof value === "number" ? String(value) : "—";
}

function sources(value: unknown): string {
  if (!value || typeof value !== "object") return "—";
  const entries = Object.entries(value as Record<string, unknown>).filter(([, count]) => typeof count === "number");
  if (entries.length === 0) return "—";
  return entries
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .map(([name, count]) => `${name} ${count}`)
    .join(", ");
}

export function LearningSection() {
  const { state, act, busy } = useDesk();
  const runs = state.learning;
  return (
    <Page section="learning" needsTables="Weekly learning">
      <Metrics
        items={[
          { label: "weeks recorded", value: runs.length },
          { label: "approvals last week", value: runs[0] ? stat(runs[0].stats, "approvals") : "—" },
          { label: "corrections last week", value: runs[0] ? stat(runs[0].stats, "corrections") : "—" },
        ]}
      />
      <Card
        kicker="Weekly notes"
        right={
          <button type="button" className="ops-btn small ghost" disabled={busy} onClick={() => act({ action: "run_learning" })}>
            Record the last 7 days now
          </button>
        }
      >
        {runs.length === 0 ? (
          <Empty>No week has been recorded yet. The agent runs every Sunday night.</Empty>
        ) : (
          <div className="ops-table-wrap">
            <table className="ops-table">
              <thead>
                <tr>
                  <th>Week of</th>
                  <th className="ops-num">Approvals</th>
                  <th className="ops-num">Corrections</th>
                  <th className="ops-num">Staff edits per page</th>
                  <th className="ops-num">Turnaround</th>
                  <th className="ops-num">Paid orders</th>
                  <th>Paid orders came from</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => (
                  <tr key={run.id}>
                    <td>{run.weekStart}</td>
                    <td className="ops-num">{stat(run.stats, "approvals")}</td>
                    <td className="ops-num">{stat(run.stats, "corrections")}</td>
                    <td className="ops-num">{stat(run.stats, "staffEditsPerPage")}</td>
                    <td className="ops-num">
                      {stat(run.stats, "turnaroundHours")}
                      {typeof run.stats.turnaroundHours === "number" ? " h" : ""}
                    </td>
                    <td className="ops-num">{stat(run.stats, "paidOrders")}</td>
                    <td>{sources(run.stats.paidOrdersBySource)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="ops-dim" style={{ marginTop: 8 }}>
          Model in use: <code>{state.setup.model}</code>. The weekly run stores counts only, with no names or document text. It does not
          build a training set or switch the model. A person changes the model in the deployment settings.
        </p>
      </Card>
    </Page>
  );
}
