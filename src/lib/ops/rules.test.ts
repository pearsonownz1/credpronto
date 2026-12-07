import { describe, expect, it } from "vitest";
import { parseAction } from "./actions";
import { allowChat, resetChatRateLimit } from "./chat-rate-limit";
import { laneFor, weekStart } from "./jobs";
import { buildQuote, priceListFacts } from "./pricing";
import { isMissingTable, orderRef } from "./store";
import { sessionHash, validEmail } from "./support";

describe("quotes come from the live price constants", () => {
  it("prices a translation with a mailed copy", () => {
    const quote = buildQuote({ service: "translation", quantity: 1, mail: true, notarization: false });
    expect(quote.lines.map((line) => line.cents)).toEqual([995, 1295]);
    expect(quote.totalCents).toBe(2290);
    expect(quote.path).toBe("/translate");
  });

  it("prices evaluations per degree and clamps the quantity", () => {
    expect(buildQuote({ service: "course_by_course", quantity: 2, mail: false, notarization: true }).totalCents).toBe(2 * 3995 + 1795);
    expect(buildQuote({ service: "diploma", quantity: 0, mail: false, notarization: false }).totalCents).toBe(1995);
  });

  it("gives the support agent the same prices", () => {
    const facts = priceListFacts();
    expect(facts).toContain("$9.95 per page");
    expect(facts).toContain("$19.95 per degree");
    expect(facts).toContain("$39.95 per degree");
    expect(facts).toContain("$12.95 per order");
  });
});

describe("jobs", () => {
  it("picks the lane from the order type", () => {
    expect(laneFor({ order_type: "translation", service_type: "translation" })).toBe("translation");
    expect(laneFor({ order_type: "evaluation", service_type: "evaluation" })).toBe("evaluation");
    expect(laneFor({ service_type: "expert_letter" })).toBe("letter");
  });

  it("starts the week on Monday in Pacific time", () => {
    expect(weekStart(new Date("2026-12-06T22:45:00Z"))).toBe("2026-11-30");
    // Monday 05:00 UTC is still Sunday evening in Pacific time.
    expect(weekStart(new Date("2026-12-07T05:00:00Z"))).toBe("2026-11-30");
    expect(weekStart(new Date("2026-12-07T09:00:00Z"))).toBe("2026-12-07");
  });
});

describe("small rules", () => {
  it("recognises a missing Agent Ops table and nothing else", () => {
    expect(isMissingTable({ message: "x", code: "42P01" })).toBe(true);
    expect(isMissingTable({ message: "Could not find the table 'public.ops_events' in the schema cache", code: "PGRST205" })).toBe(true);
    expect(isMissingTable({ message: "permission denied for table orders", code: "42501" })).toBe(false);
    expect(isMissingTable(null)).toBe(false);
  });

  it("shows a short order number and hashes the chat session", () => {
    expect(orderRef("abcdef12-0000-4000-8000-000000000000")).toBe("#ABCDEF12");
    expect(sessionHash("a")).toMatch(/^[0-9a-f]{64}$/);
    expect(sessionHash("a")).not.toBe(sessionHash("b"));
  });

  it("accepts only a well-formed email", () => {
    expect(validEmail(" ada@example.com ")).toBe("ada@example.com");
    expect(validEmail("not-an-email")).toBeNull();
    expect(validEmail(42)).toBeNull();
  });

  it("limits chat to twenty messages per address in ten minutes", () => {
    resetChatRateLimit();
    for (let index = 0; index < 20; index += 1) expect(allowChat("1.2.3.4", 1000)).toBe(true);
    expect(allowChat("1.2.3.4", 1000)).toBe(false);
    expect(allowChat("5.6.7.8", 1000)).toBe(true);
    expect(allowChat("1.2.3.4", 1000 + 11 * 60 * 1000)).toBe(true);
  });

  it("rejects an action with a bad id, an unknown name or an oversized value", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    expect(parseAction({ action: "decide", id, decision: "approve" })).toMatchObject({ action: "decide", decision: "approve" });
    expect(() => parseAction({ action: "decide", id: "1", decision: "approve" })).toThrow();
    expect(() => parseAction({ action: "decide", id, decision: "yes" })).toThrow();
    expect(() => parseAction({ action: "move_lead", id })).toThrow();
    expect(() => parseAction({ action: "draft_blog", topic: "x".repeat(301) })).toThrow();
    expect(() => parseAction(null)).toThrow();
  });
});
