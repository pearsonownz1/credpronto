import { describe, expect, it } from "vitest";
import { fixtureRaw, NOW } from "./__fixtures__/raw";
import { AGENTS, agentsInStep, agentsOnline, RECIPE_STEPS } from "./agents";
import { EVENT_FILTERS, eventMatchesFilter, SECTION_IDS, SECTIONS } from "./sections";
import { buildOpsState, emptyRaw, orderEventLine, startOfBusinessDay } from "./state";

const state = buildOpsState(fixtureRaw(), NOW);
const kpi = (key: string) => state.kpis.find((item) => item.key === key)!;

describe("ops state", () => {
  it("starts the business day at midnight Pacific", () => {
    expect(startOfBusinessDay(NOW).toISOString()).toBe("2026-12-06T08:00:00.000Z");
  });

  it("counts today's orders and revenue from paid orders, with the change since 8:00", () => {
    expect(kpi("orders").value).toBe(3);
    expect(kpi("orders").delta).toBe(2);
    expect(kpi("rev").value).toBeCloseTo(92.65, 2);
    expect(kpi("orders").series.at(-1)).toBe(3);
    expect(kpi("orders").series[0]).toBe(0);
  });

  it("counts leads and open opportunities from the lead cards", () => {
    expect(kpi("leads").value).toBe(2);
    expect(kpi("opps").value).toBe(1);
  });

  it("averages paid-to-delivered hours and never invents a customer rating", () => {
    expect(kpi("tat").value).toBe(3.3);
    expect(kpi("tat").betterWhen).toBe("down");
    expect(kpi("csat").value).toBeNull();
    expect(kpi("csat").note).toBe("Ratings are not collected yet");
  });

  it("gives each section its live count", () => {
    expect(state.sections.marketing.count).toBe(1);
    expect(state.sections.sales_in.count).toBe(3);
    expect(state.sections.sales_out.count).toBe(1);
    expect(state.sections.orders.count).toBe(3);
    expect(state.sections.production.count).toBe(1);
    expect(state.sections.qa.count).toBe(3);
    expect(state.sections.shipping.count).toBe(1);
    expect(state.sections.support.count).toBe(1);
    expect(state.sections.corrections.count).toBe(1);
    expect(state.sections.learning.count).toBe(1);
  });

  it("marks a section running while one of its agents is working", () => {
    expect(state.sections.marketing.status).toBe("running");
    expect(state.sections.marketing.current).toBe("Blog agent: Topic: apostille vs certified translation");
    expect(state.sections.orders.status).toBe("done");
    expect(state.sections.learning.status).toBe("idle");
  });

  it("adds up what needs a person across the desk", () => {
    expect(state.sections.sales_in.needsPerson).toBe(2);
    expect(state.sections.support.needsPerson).toBe(1);
    const total = SECTION_IDS.filter((id) => id !== "overview").reduce((sum, id) => sum + state.sections[id].needsPerson, 0);
    expect(state.sections.overview.needsPerson).toBe(total);
  });

  it("merges agent events with order events, newest first, and drops unknown rows", () => {
    expect(state.events[0].text).toContain("How much is a birth certificate translation?");
    expect(state.events.map((event) => event.text)).not.toContain("dropped");
    expect(state.events.some((event) => event.id === "oe_e3")).toBe(false);
    const times = state.events.map((event) => event.t);
    expect([...times].sort().reverse()).toEqual(times);
    expect(state.events.find((event) => event.id === "oe_e1")).toMatchObject({
      sec: "orders",
      kind: "customer",
      who: "Test Customer 1",
      text: "Placed an order for a certified translation · $29.85",
    });
  });

  it("keeps a pending approval, and an approved one that did not finish, in front of a person", () => {
    expect(state.approvals.map((item) => item.title)).toEqual(["Quote for Test Lead Three", "First message to Test Lead One"]);
    expect(state.approvals[0].executionError).toBe("Email is not configured, so nothing was sent.");
    expect(state.audit.map((item) => item.decidedByName)).toEqual(["reviewer@example.test", "reviewer@example.test"]);
  });

  it("reports each agent's real status", () => {
    expect(state.agents.outreach.status).toBe("waiting");
    expect(state.agents.blog.status).toBe("running");
    expect(state.agents.translation.status).toBe("running");
    expect(state.agents.paid_ads.status).toBe("off");
    expect(state.agents.intake.lastAction).toBe("Picked up 1 paid order");
  });

  it("uses the latest QA attempt and the intake lane on an order", () => {
    const first = state.orders.find((order) => order.customer === "Test Customer 1")!;
    expect(first.qaStatus).toBe("pass");
    expect(first.qaScore).toBe(96);
    expect(first.lane).toBe("translation");
    expect(first.ref).toBe("#00000000");
  });

  it("shows no lead or support numbers until the Agent Ops tables exist", () => {
    const bare = buildOpsState(emptyRaw({ tables: false, ai: false, email: false, model: "m", integrationTables: false, connected: [] }), NOW);
    expect(bare.kpis.find((item) => item.key === "leads")).toMatchObject({ value: null, note: "Needs the Agent Ops tables" });
    expect(bare.sections.sales_in.count).toBeNull();
    expect(bare.sections.orders.count).toBe(0);
    expect(bare.events).toEqual([]);
    expect(bare.status.agentsOnline).toBeLessThan(bare.status.agentsTotal);
  });

  it("leaves an order event out when the order row is missing", () => {
    expect(orderEventLine({ id: "x", order_id: null, type: "paid", created_at: NOW.toISOString() })).toBeNull();
  });
});

describe("ops catalog", () => {
  it("has the eleven sections in the spec order with a wash for each", () => {
    expect(SECTIONS.map((section) => section.id)).toEqual([...SECTION_IDS]);
    expect(SECTIONS.find((section) => section.id === "qa")).toMatchObject({ color: "#d97706", wash: "#fffbeb", label: "QA & Review" });
  });

  it("filters events by people and by both sales lanes", () => {
    expect(EVENT_FILTERS).toHaveLength(11);
    expect(eventMatchesFilter({ sec: "orders", kind: "customer" }, "people")).toBe(true);
    expect(eventMatchesFilter({ sec: "orders", kind: "agent" }, "people")).toBe(false);
    expect(eventMatchesFilter({ sec: "sales_out", kind: "agent" }, "sales")).toBe(true);
    expect(eventMatchesFilter({ sec: "support", kind: "agent" }, "sales")).toBe(false);
  });

  it("places every agent in a recipe step and gives each a unique id", () => {
    expect(new Set(AGENTS.map((agent) => agent.id)).size).toBe(AGENTS.length);
    const placed = RECIPE_STEPS.flatMap((step) => agentsInStep(step.step));
    expect(placed).toHaveLength(AGENTS.length);
    expect(RECIPE_STEPS).toHaveLength(10);
  });

  it("explains every agent that is not connected", () => {
    for (const agent of AGENTS.filter((item) => item.mode === "not_connected")) {
      expect(agent.note, agent.id).toBeTruthy();
    }
  });

  it("counts an AI agent as online only when the model and the tables are there", () => {
    const connected = ["shippo", "google_ads", "google_business"];
    const all = agentsOnline({ tables: true, ai: true, connected });
    const noAi = agentsOnline({ tables: true, ai: false, connected });
    const noTables = agentsOnline({ tables: false, ai: true, connected });
    expect(all).toBe(AGENTS.filter((agent) => agent.mode !== "not_connected").length);
    // The shipping and ads steps need their service connected under Settings.
    expect(agentsOnline({ tables: true, ai: true })).toBe(all - 2);
    expect(noAi).toBeLessThan(all);
    expect(noTables).toBeLessThan(noAi);
  });
});
