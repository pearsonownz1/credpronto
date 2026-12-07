/** Section ids are also the `section` value on every event. */
export const SECTION_IDS = [
  "overview",
  "marketing",
  "sales_in",
  "sales_out",
  "orders",
  "production",
  "qa",
  "shipping",
  "support",
  "corrections",
  "learning",
] as const;

export type SectionId = (typeof SECTION_IDS)[number];

export type SectionGroup = "Growth" | "Sales" | "Operations" | "Customers" | "Improve";

export type Section = {
  id: SectionId;
  label: string;
  group: SectionGroup | null;
  /** Strong accent for icons, tags and progress bars. */
  color: string;
  /** Light wash of the accent for cards, the selected nav row and kanban columns. */
  wash: string;
  purpose: string;
  countLabel: string | null;
};

export const SECTIONS: readonly Section[] = [
  {
    id: "overview",
    label: "Overview",
    group: null,
    color: "#4f6bed",
    wash: "#eef2ff",
    purpose: "Every agent across CredPronto, live",
    countLabel: null,
  },
  {
    id: "marketing",
    label: "Marketing",
    group: "Growth",
    color: "#db2777",
    wash: "#fdf2f8",
    purpose: "Blog, social, paid ads and content channel agents",
    countLabel: "pieces this week",
  },
  {
    id: "sales_in",
    label: "Inbound",
    group: "Sales",
    color: "#2563eb",
    wash: "#eff6ff",
    purpose: "Website leads, first outreach, quotes and payment links",
    countLabel: "open leads",
  },
  {
    id: "sales_out",
    label: "Outbound",
    group: "Sales",
    color: "#0ea5e9",
    wash: "#f0f9ff",
    purpose: "Prospect lists, personal sequences, replies and meetings",
    countLabel: "live conversations",
  },
  {
    id: "orders",
    label: "Orders",
    group: "Operations",
    color: "#7c3aed",
    wash: "#f5f3ff",
    purpose: "Paid orders and the 5-minute intake check",
    countLabel: "orders today",
  },
  {
    id: "production",
    label: "Translation",
    group: "Operations",
    color: "#0d9488",
    wash: "#f0fdfa",
    purpose: "Text recognition, translation and certified layout",
    countLabel: "in progress",
  },
  {
    id: "qa",
    label: "QA & Review",
    group: "Operations",
    color: "#d97706",
    wash: "#fffbeb",
    purpose: "Review checklist and staff approval",
    countLabel: "waiting for a person",
  },
  {
    id: "shipping",
    label: "Shipping",
    group: "Operations",
    color: "#16a34a",
    wash: "#f0fdf4",
    purpose: "Printed copies, USPS labels and tracking",
    countLabel: "to mail",
  },
  {
    id: "support",
    label: "Support",
    group: "Customers",
    color: "#0284c7",
    wash: "#f0f9ff",
    purpose: "Questions before, during and after an order",
    countLabel: "open tickets",
  },
  {
    id: "corrections",
    label: "Corrections",
    group: "Customers",
    color: "#ea580c",
    wash: "#fff7ed",
    purpose: "Customer change requests, revisions and reissues",
    countLabel: "open",
  },
  {
    id: "learning",
    label: "Learning",
    group: "Improve",
    color: "#65a30d",
    wash: "#f7fee7",
    purpose: "Weekly learning from approvals, corrections and wins",
    countLabel: "weeks recorded",
  },
];

export const SECTION_GROUPS: readonly SectionGroup[] = ["Growth", "Sales", "Operations", "Customers", "Improve"];

const BY_ID = new Map<string, Section>(SECTIONS.map((section) => [section.id, section]));

export function sectionById(id: string): Section {
  return BY_ID.get(id) ?? SECTIONS[0];
}

export function isSectionId(value: unknown): value is SectionId {
  return typeof value === "string" && BY_ID.has(value);
}

/** The events filter. "people" is every event that is not from an agent. "sales" is both sales lanes. */
export const EVENT_FILTERS = [
  { id: "all", label: "All sections" },
  { id: "people", label: "People and customers" },
  { id: "marketing", label: "Marketing" },
  { id: "sales", label: "Sales (inbound + outbound)" },
  { id: "orders", label: "Orders" },
  { id: "production", label: "Translation" },
  { id: "qa", label: "QA & Review" },
  { id: "shipping", label: "Shipping" },
  { id: "support", label: "Support" },
  { id: "corrections", label: "Corrections" },
  { id: "learning", label: "Learning" },
] as const;

export type EventFilterId = (typeof EVENT_FILTERS)[number]["id"];

export function eventMatchesFilter(event: { sec: string; kind: string }, filter: EventFilterId): boolean {
  if (filter === "all") return true;
  if (filter === "people") return event.kind !== "agent";
  if (filter === "sales") return event.sec.startsWith("sales");
  return event.sec === filter;
}
