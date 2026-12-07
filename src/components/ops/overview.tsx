"use client";

import { useState } from "react";
import { isTranslating, waitsForMail } from "@/lib/ops/catalog";
import { SECTIONS, type SectionId } from "@/lib/ops/sections";
import type { OpsLead, OpsOrder, OpsState } from "@/lib/ops/types";
import { OrdersTable } from "./sections";
import { ago, Approvals, Card, dayTime, Empty, Icon, kpiDelta, kpiValue, sectionStyle, Sparkline, useDesk } from "./parts";

type Step = { label: string; state: "done" | "now" | "todo" };

type Journey = { title: string; detail: string; steps: Step[]; current: string; entries: number };

function mark(done: boolean[], labels: string[]): Step[] {
  const firstOpen = done.indexOf(false);
  return labels.map((label, index) => ({ label, state: done[index] ? "done" : index === firstOpen ? "now" : "todo" }));
}

/** Where one real order is, from the order record. A step shows done only when the record says so. */
function orderSteps(order: OpsOrder): { done: boolean[]; labels: string[] } {
  const translated = ["preview_ready", "paid", "approved", "delivered"].includes(order.status) && !isTranslating(order);
  const paid = order.paidAt != null;
  const reviewed = order.approvedAt != null || order.status === "approved" || order.status === "delivered";
  const shipped = order.mail ? order.mail.status === "shipped" : order.status === "delivered";
  return {
    labels: ["Order", "Translation", "Review", "Shipping", "After-sale"],
    done: [paid, translated, reviewed, reviewed && shipped && !waitsForMail(order), false],
  };
}

function journeyFor(state: OpsState, key: string, now: number): Journey | null {
  const [kind, id] = key.split(":");
  if (kind === "order") {
    const order = state.orders.find((item) => item.id === id);
    if (!order) return null;
    const lead = state.leads.find((item) => item.orderId === order.id);
    const tail = orderSteps(order);
    const steps = lead ? mark([true, true, ...tail.done], ["Lead", "Sales", ...tail.labels]) : mark(tail.done, tail.labels);
    const current = steps.find((step) => step.state === "now")?.label ?? "After-sale";
    return {
      title: `Following ${order.customer} · ${order.ref}`,
      detail: `${order.service}. First seen ${ago(lead?.createdAt ?? order.createdAt, now)}.`,
      steps,
      current,
      entries: state.events.filter((event) => event.orderId === order.id || (lead && event.leadId === lead.id)).length,
    };
  }
  const lead = state.leads.find((item) => item.id === id);
  if (!lead) return null;
  const outbound = lead.source === "outbound";
  const head = outbound ? ["Prospects", "Outreach", "Meeting"] : ["Lead", "Sales"];
  const order = lead.orderId ? state.orders.find((item) => item.id === lead.orderId) : null;
  const tail = order ? orderSteps(order) : { labels: ["Order", "Translation", "Review", "Shipping", "After-sale"], done: [lead.stage === "won", false, false, false, false] };
  const reached = (stage: OpsLead["stage"][]) => stage.includes(lead.stage);
  const headDone = outbound
    ? [true, reached(["contacted", "opportunity", "won"]), reached(["opportunity", "won"])]
    : [reached(["contacted", "opportunity", "won"]), reached(["won"])];
  const steps = mark([...headDone, ...tail.done], [...head, ...tail.labels]);
  return {
    title: `Following ${lead.name}`,
    detail: `${outbound ? "Outbound" : "Inbound"} lead. First contact ${ago(lead.createdAt, now)}.`,
    steps,
    current: steps.find((step) => step.state === "now")?.label ?? "After-sale",
    entries: state.events.filter((event) => event.leadId === lead.id || (lead.orderId && event.orderId === lead.orderId)).length,
  };
}

function JourneyBanner({ followed, onFollow }: { followed: string | null; onFollow: (key: string | null) => void }) {
  const { state } = useDesk();
  const now = new Date(state.generatedAt).getTime();
  const journey = followed ? journeyFor(state, followed, now) : null;
  const openLeads = state.leads.filter((lead) => lead.stage !== "won" && lead.stage !== "lost").slice(0, 20);
  const recentOrders = state.orders.slice(0, 20);
  const picker = (
    <select
      className="ops-select"
      style={{ width: "auto", maxWidth: 260 }}
      aria-label="Follow one customer"
      value={followed ?? ""}
      onChange={(event) => onFollow(event.target.value || null)}
    >
      <option value="">{followed ? "Stop following" : "Follow a customer…"}</option>
      {openLeads.length > 0 ? (
        <optgroup label="Leads">
          {openLeads.map((lead) => (
            <option key={lead.id} value={`lead:${lead.id}`}>
              {lead.name}
            </option>
          ))}
        </optgroup>
      ) : null}
      {recentOrders.length > 0 ? (
        <optgroup label="Orders">
          {recentOrders.map((order) => (
            <option key={order.id} value={`order:${order.id}`}>
              {order.ref} · {order.customer}
            </option>
          ))}
        </optgroup>
      ) : null}
    </select>
  );
  if (!journey) {
    return (
      <Card>
        <div className="ops-journey-row">
          <div className="ops-grow">
            <p className="ops-h">No customer is being followed</p>
            <p className="ops-mute">Pick a lead or an order to follow it from first contact to delivery.</p>
          </div>
          {openLeads.length + recentOrders.length > 0 ? picker : <span className="ops-dim">There are no leads or orders yet.</span>}
        </div>
      </Card>
    );
  }
  return (
    <Card>
      <div className="ops-journey-row">
        <div className="ops-grow">
          <p className="ops-h">{journey.title}</p>
          <p className="ops-mute">
            {journey.detail} {journey.entries} feed entr{journey.entries === 1 ? "y" : "ies"} in the last day. Now at: {journey.current}.
          </p>
        </div>
        {picker}
      </div>
      <div className="ops-steps">
        {journey.steps.map((step) => (
          <div key={step.label} className={`ops-step ${step.state === "todo" ? "" : step.state}`}>
            {step.label}
          </div>
        ))}
      </div>
    </Card>
  );
}

export function Overview({ onOpen }: { onOpen: (section: SectionId) => void }) {
  const { state } = useDesk();
  const [followed, setFollowed] = useState<string | null>(null);
  const paid = state.orders.filter((order) => order.paidAt).sort((a, b) => (b.paidAt ?? "").localeCompare(a.paidAt ?? ""));
  return (
    <div className="ops-stack">
      {!state.setup.tables ? (
        <p className="ops-notice" data-testid="ops-setup-notice">
          <strong>The Agent Ops tables are not in the database yet.</strong> Orders, Translation, QA &amp; Review, Shipping and Corrections
          already show live data. Leads, support chat, marketing, outbound, approvals and the agent feed switch on when Backend applies{" "}
          <code>20261206150000_agent_ops.sql</code>.
        </p>
      ) : null}
      <JourneyBanner followed={followed} onFollow={setFollowed} />
      <div className="ops-kpis" data-testid="ops-kpis">
        {state.kpis.map((kpi) => {
          const delta = kpiDelta(kpi);
          return (
            <div className="ops-kpi" key={kpi.key}>
              <div className="ops-kpi-label">{kpi.label}</div>
              <div className="ops-kpi-value">{kpiValue(kpi)}</div>
              <div className={`ops-kpi-delta ${delta.tone}`}>{delta.text}</div>
              <Sparkline series={kpi.series} color={kpi.color} />
            </div>
          );
        })}
      </div>
      <Approvals />
      <div>
        <div className="ops-card-head">
          <span className="ops-h">Functions</span>
          <span className="ops-dim ops-right">Click any card to open its dashboard</span>
        </div>
        <div className="ops-fns" data-testid="ops-functions">
          {SECTIONS.filter((section) => section.id !== "overview").map((section) => {
            const live = state.sections[section.id];
            return (
              <button type="button" key={section.id} className="ops-fn" style={sectionStyle(section.id)} onClick={() => onOpen(section.id)}>
                <div className="ops-fn-head">
                  <Icon name={section.id} />
                  <span>{section.label}</span>
                  <span className={`ops-pill ops-right ${live.status === "running" ? "run" : live.status === "done" ? "free" : ""}`}>
                    {live.status === "running" ? "Running" : live.status === "done" ? "Done" : "Idle"}
                  </span>
                </div>
                <div className="ops-fn-line">
                  {live.current ?? (live.count == null ? "Not switched on yet" : `${live.count} ${section.countLabel}`)}
                  {live.needsPerson > 0 ? ` · ${live.needsPerson} need a person` : ""}
                </div>
                <div className="ops-bar">
                  <i style={{ width: `${live.progress}%` }} />
                </div>
                <div className="ops-fn-line ops-dim">{live.lastEvent ?? "No events yet"}</div>
              </button>
            );
          })}
        </div>
      </div>
      <Card kicker="Recent paid orders" right={<a href="/admin">All orders</a>}>
        <OrdersTable orders={paid} limit={8} />
      </Card>
      <Card kicker="Audit log" right={<span className="ops-dim">Who approved what, and when</span>}>
        {state.audit.length === 0 ? (
          <Empty>No approvals have been decided on this desk yet. Translation approvals are logged on each order.</Empty>
        ) : (
          <ul className="ops-list">
            {state.audit.slice(0, 15).map((item) => (
              <li key={item.id}>
                <div className="ops-grow">
                  <b>{item.decidedByName}</b> {item.status === "approved" ? "approved" : "sent back"} “{item.title}”
                  {item.note ? <div className="ops-dim">Note: {item.note}</div> : null}
                  {item.executionError && !item.executedAt ? <div className="ops-dim">Did not finish: {item.executionError}</div> : null}
                </div>
                <span className="ops-dim">{dayTime(item.decidedAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
