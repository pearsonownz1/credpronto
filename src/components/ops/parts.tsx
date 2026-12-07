"use client";

import { createContext, useContext, useState, type CSSProperties, type ReactNode } from "react";
import { agentsInSection, type Agent } from "@/lib/ops/agents";
import { sectionById, type SectionId } from "@/lib/ops/sections";
import type { OpsApproval, OpsEvent, OpsKpi, OpsState } from "@/lib/ops/types";

export type Desk = {
  state: OpsState;
  /** Sends one staff action. Resolves true when it worked. The desk reloads either way. */
  act: (action: Record<string, unknown>) => Promise<boolean>;
  /** Like act, and also returns what the server sent back. */
  run: (action: Record<string, unknown>) => Promise<{ ok: boolean; data: unknown }>;
  busy: boolean;
  go: (section: SectionId) => void;
};

export const DeskContext = createContext<Desk | null>(null);

export function useDesk(): Desk {
  const desk = useContext(DeskContext);
  if (!desk) throw new Error("useDesk needs the desk");
  return desk;
}

export function sectionStyle(id: string): CSSProperties {
  const section = sectionById(id);
  return { "--c": section.color, "--w": section.wash } as CSSProperties;
}

const PATHS: Record<string, string> = {
  overview: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  marketing: "M3 11v2a1 1 0 0 0 1 1h3l8 5V5L7 10H4a1 1 0 0 0-1 1zM18 9a4 4 0 0 1 0 6",
  sales_in: "M8 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2 20a6 6 0 0 1 12 0M17 11a3 3 0 1 0 0-6M22 20a5 5 0 0 0-4-4.9",
  sales_out: "M21 3 10 14M21 3l-7 18-4-7-7-4z",
  orders: "M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10",
  production: "M6 2h9l5 5v15H6zM14 2v6h6M9 13h8M9 17h8",
  qa: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM8 12l3 3 5-6",
  shipping: "M1 6h13v10H1zM14 9h4l4 4v3h-8zM6 19.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18 19.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
  support: "M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.5A8 8 0 1 1 21 12z",
  corrections: "M3 12a9 9 0 0 1 15-6.7L21 8M21 3v5h-5M21 12a9 9 0 0 1-15 6.7L3 16M3 21v-5h5",
  learning: "M12 22V11M12 11c0-4 3-7 8-7 0 5-3 8-8 7zM12 14c0-3-2.5-5-7-5 0 4 2.5 6 7 5z",
  recipe: "M4 4h6a2 2 0 0 1 2 2v14a2 2 0 0 0-2-2H4zM20 4h-6a2 2 0 0 0-2 2v14a2 2 0 0 1 2-2h6z",
  search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3",
  bell: "M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8zM10 21a2 2 0 0 0 4 0",
  play: "M6 4l14 8-14 8z",
  menu: "M3 6h18M3 12h18M3 18h18",
  close: "M5 5l14 14M19 5 5 19",
  activity: "M3 12h4l3-8 4 16 3-8h4",
  agent: "M12 2v3M5 8h14v11H5zM9 13h.01M15 13h.01M9 17h6",
  person: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0",
  settings: "M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M16 4v4M10 10v4M18 16v4",
};

export function Icon({ name, size = 15 }: { name: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name] ?? PATHS.overview} />
    </svg>
  );
}

export function timeOf(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

export function dayTime(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function ago(iso: string | null, now: number): string {
  if (!iso) return "—";
  const seconds = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86_400)} d ago`;
}

export function dollars(cents: number | null): string {
  if (cents == null) return "—";
  return `$${(cents / 100).toFixed(2)}`;
}

export function kpiValue(kpi: OpsKpi): string {
  if (kpi.value == null) return "—";
  if (kpi.format === "money") return `$${Math.round(kpi.value).toLocaleString("en-US")}`;
  if (kpi.format === "hours") return `${kpi.value.toFixed(1)} h`;
  if (kpi.format === "rating") return `${kpi.value.toFixed(2)} / 5`;
  return String(Math.round(kpi.value));
}

export function kpiDelta(kpi: OpsKpi): { text: string; tone: "up" | "down" | "" } {
  if (kpi.delta == null) return { text: kpi.note ?? "", tone: "" };
  if (kpi.delta === 0) return { text: "No change since this morning", tone: "" };
  const size = Math.abs(kpi.delta);
  const shown =
    kpi.format === "money" ? `$${Math.round(size).toLocaleString("en-US")}` : kpi.format === "hours" ? `${size.toFixed(1)} h` : String(size);
  const rose = kpi.delta > 0;
  const good = kpi.betterWhen === "up" ? rose : !rose;
  return { text: `${rose ? "▲" : "▼"} ${shown} vs this morning`, tone: good ? "up" : "down" };
}

export function Sparkline({ series, color }: { series: number[]; color: string }) {
  if (series.length < 2) return <svg className="ops-spark" aria-hidden="true" />;
  const min = Math.min(...series);
  const max = Math.max(...series);
  const span = max - min || 1;
  const points = series
    .map((value, index) => `${((index / (series.length - 1)) * 100).toFixed(2)},${(26 - ((value - min) / span) * 22).toFixed(2)}`)
    .join(" ");
  return (
    <svg className="ops-spark" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={points} fill="none" stroke={color} strokeWidth="1.6" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

export function Card({ title, kicker, right, children, wash }: { title?: string; kicker?: string; right?: ReactNode; children: ReactNode; wash?: boolean }) {
  return (
    <section className={`ops-card${wash ? " wash" : ""}`}>
      {title || kicker || right ? (
        <div className="ops-card-head">
          {kicker ? <span className="ops-kicker">{kicker}</span> : null}
          {title ? <h3 className="ops-h">{title}</h3> : null}
          {right ? <span className="ops-right">{right}</span> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="ops-empty">{children}</p>;
}

export function Metrics({ items }: { items: { label: string; value: string | number }[] }) {
  return (
    <div className="ops-chips">
      {items.map((item) => (
        <div className="ops-metric" key={item.label}>
          <b>{item.value}</b>
          <span>{item.label}</span>
        </div>
      ))}
    </div>
  );
}

/** Shown in place of a section's work when the Agent Ops tables are not in the database. */
export function NeedsTables({ what }: { what: string }) {
  return (
    <p className="ops-notice">
      <strong>{what} is not switched on yet.</strong> It needs the Agent Ops tables. Ask Backend to apply the migration{" "}
      <code>20261206150000_agent_ops.sql</code>. Nothing is shown here until then, because the desk only shows real records.
    </p>
  );
}

/** One human gate. The work behind it does not run until Approve is pressed. */
export function ApprovalCard({ approval }: { approval: OpsApproval }) {
  const { act, busy } = useDesk();
  const [note, setNote] = useState("");
  const [open, setOpen] = useState(false);
  const stuck = approval.status === "approved" && !approval.executedAt;
  return (
    <div className="ops-approval" style={sectionStyle(approval.section)} data-testid="ops-approval">
      <div className="ops-card-head" style={{ marginBottom: 4 }}>
        <span className="ops-pill person">A person approves</span>
        <span className="ops-pill tag">{sectionById(approval.section).label}</span>
        <span className="ops-dim ops-right">{dayTime(approval.requestedAt)}</span>
      </div>
      <p className="ops-h">{approval.title}</p>
      {approval.summary ? (
        <>
          <button type="button" className="ops-dim" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
            {open ? "Hide what will go out" : "Read what will go out"}
          </button>
          {open ? <pre className="ops-pre">{approval.summary}</pre> : null}
        </>
      ) : null}
      {stuck ? (
        <>
          <p className="ops-notice" style={{ marginTop: 8 }}>
            Approved by {approval.decidedByName}, but it did not finish: {approval.executionError ?? "unknown reason"}
          </p>
          <div className="ops-approval-actions">
            <button type="button" className="ops-btn small" disabled={busy} onClick={() => act({ action: "retry", id: approval.id })}>
              Try again
            </button>
          </div>
        </>
      ) : (
        <div className="ops-approval-actions">
          <button
            type="button"
            className="ops-btn small"
            disabled={busy}
            data-testid="ops-approve"
            onClick={() => act({ action: "decide", id: approval.id, decision: "approve", note })}
          >
            Approve
          </button>
          <button
            type="button"
            className="ops-btn small ghost"
            disabled={busy}
            onClick={() => act({ action: "decide", id: approval.id, decision: "send_back", note })}
          >
            Send back
          </button>
          <input
            className="ops-input"
            placeholder="Note for the audit log (optional)"
            aria-label="Note for the audit log"
            value={note}
            maxLength={2000}
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
      )}
    </div>
  );
}

export function Approvals({ section }: { section?: SectionId }) {
  const { state } = useDesk();
  const list = state.approvals.filter((approval) => !section || approval.section === section);
  if (list.length === 0) return null;
  return (
    <Card kicker="Needs a person" right={<span className="ops-pill person">{list.length} waiting</span>}>
      <div className="ops-stack" style={{ gap: 8 }}>
        {list.map((approval) => (
          <ApprovalCard key={approval.id} approval={approval} />
        ))}
      </div>
    </Card>
  );
}

export function EventRow({ event, fresh }: { event: OpsEvent; fresh?: boolean }) {
  const section = sectionById(event.sec);
  return (
    <li className={`ops-event${fresh ? " new" : ""}`} style={sectionStyle(event.sec)}>
      <span className="ops-event-icon">
        <Icon name={event.kind === "agent" ? section.id : "person"} size={12} />
      </span>
      <div className="ops-grow">
        <div className="ops-event-meta">
          <span className="ops-event-who">{event.who}</span>
          {event.kind !== "agent" ? <span className="ops-pill person">{event.kind === "human" ? "person" : "customer"}</span> : null}
          <span className="ops-pill tag">{section.label}</span>
          <time className="ops-event-time" dateTime={event.t}>
            {timeOf(event.t)}
          </time>
        </div>
        <p className="ops-event-text">{event.text}</p>
      </div>
    </li>
  );
}

export function Activity({ section }: { section: SectionId }) {
  const { state } = useDesk();
  const events = state.events.filter((event) => event.sec === section).slice(0, 12);
  return (
    <Card kicker="Recent activity">
      {events.length === 0 ? (
        <Empty>Nothing has happened here in the last day.</Empty>
      ) : (
        <ul className="ops-list">
          {events.map((event) => (
            <EventRow key={event.id} event={event} />
          ))}
        </ul>
      )}
    </Card>
  );
}

const MODE_WORDS: Record<Agent["mode"], string> = {
  live: "Runs here",
  pipeline: "Order pipeline",
  person: "A person does this",
  not_connected: "Not connected",
};

export function AgentCard({ agent, full }: { agent: Agent; full?: boolean }) {
  const { state } = useDesk();
  const live = state.agents[agent.id];
  const status = live?.status ?? "idle";
  const dot = status === "running" ? "run" : status === "waiting" ? "wait" : status === "failed" ? "fail" : status === "done" ? "done" : "";
  const words: Record<string, string> = {
    idle: "Idle",
    running: "Running",
    waiting: "Waiting for a person",
    done: "Done",
    failed: "Did not finish",
    off: "Not connected",
  };
  return (
    <div className="ops-agent" style={sectionStyle(agent.section)}>
      <div className="ops-card-head" style={{ marginBottom: 4, flexWrap: "wrap" }}>
        <span className={`ops-dot ${dot}`} />
        <span className="ops-h">{agent.name}</span>
        <span className={`ops-pill ${agent.actor === "claude" ? "claude" : "person"}`}>
          {agent.actor === "claude" ? (agent.usesModel === false ? "Automatic step" : "AI agent") : agent.actor === "staff" ? "CredPronto staff" : "Customer"}
        </span>
      </div>
      <div className="ops-chips" style={{ gap: 5 }}>
        <span className={`ops-pill ${status === "off" ? "off" : status === "failed" ? "bad" : status === "running" ? "run" : ""}`}>{words[status]}</span>
        <span className={`ops-pill ${agent.approval ? "person" : "free"}`}>{agent.approval ? "A person approves" : "No approval needed"}</span>
        <span className={`ops-pill ${agent.mode === "not_connected" ? "off" : ""}`}>{MODE_WORDS[agent.mode]}</span>
      </div>
      <dl>
        <dt>Starts when</dt>
        <dd>{agent.startsWhen}</dd>
        <dt>Produces</dt>
        <dd>{agent.produces}</dd>
        <dt>People</dt>
        <dd>{agent.people}</dd>
        {agent.note ? (
          <>
            <dt>In this build</dt>
            <dd>{agent.note}</dd>
          </>
        ) : null}
        {live?.lastAction ? (
          <>
            <dt>Last</dt>
            <dd>
              {live.lastAction} <span className="ops-dim">· {dayTime(live.lastAt)}</span>
            </dd>
          </>
        ) : null}
      </dl>
      {full && live && live.log.length > 0 ? (
        <ul className="ops-list" style={{ marginTop: 8 }}>
          {live.log.map((line) => (
            <li key={`${line.at}${line.text}`} style={{ padding: "5px 0" }}>
              <span className="ops-dim" style={{ flex: "none" }}>
                {dayTime(line.at)}
              </span>
              <span className="ops-grow" style={{ fontSize: 12 }}>
                {line.text}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function SectionAgents({ section }: { section: SectionId }) {
  const agents = agentsInSection(section);
  if (agents.length === 0) return null;
  return (
    <Card kicker="Agents in this section">
      <div className="ops-agent-grid">
        {agents.map((agent) => (
          <AgentCard key={agent.id} agent={agent} />
        ))}
      </div>
    </Card>
  );
}
