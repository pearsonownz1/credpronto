import { ADDON_CATALOG } from "@/lib/orders/addons";
import { UNIT_PRICE_CENTS, WORDS_PER_BILLABLE_PAGE } from "@/lib/orders/constants";
import { COURSE_BY_COURSE_UNIT_CENTS, DIPLOMA_UNIT_CENTS } from "@/lib/orders/evaluation-price";
import { QUOTE_SERVICES, type QuoteService } from "./catalog";
import { money } from "./store";

export { QUOTE_SERVICES, type QuoteService };

function addonCents(id: "notarization" | "mail"): number {
  return ADDON_CATALOG.find((item) => item.id === id)?.unitCents ?? 0;
}

export function unitCents(service: QuoteService): number {
  if (service === "diploma") return DIPLOMA_UNIT_CENTS;
  if (service === "course_by_course") return COURSE_BY_COURSE_UNIT_CENTS;
  return UNIT_PRICE_CENTS;
}

export type QuoteLine = { label: string; cents: number };

export type Quote = { service: QuoteService; quantity: number; lines: QuoteLine[]; totalCents: number; path: string };

/** A quote from the same price constants checkout charges. */
export function buildQuote(input: {
  service: QuoteService;
  quantity: number;
  mail: boolean;
  notarization: boolean;
}): Quote {
  const service = QUOTE_SERVICES.find((item) => item.id === input.service) ?? QUOTE_SERVICES[0];
  const quantity = Math.min(500, Math.max(1, Math.floor(input.quantity)));
  const unit = unitCents(service.id);
  const lines: QuoteLine[] = [
    {
      label: `${service.label}, ${quantity} ${service.unit}${quantity === 1 ? "" : "s"} at ${money(unit)}`,
      cents: unit * quantity,
    },
  ];
  if (input.notarization) lines.push({ label: "Notarization", cents: addonCents("notarization") });
  if (input.mail) lines.push({ label: "Mailed hard copy (USPS Priority)", cents: addonCents("mail") });
  return {
    service: service.id,
    quantity,
    lines,
    totalCents: lines.reduce((sum, line) => sum + line.cents, 0),
    path: service.path,
  };
}

/** The only facts the support agent may answer a price question from. */
export function priceListFacts(): string {
  return [
    `Certified translation: ${money(UNIT_PRICE_CENTS)} per page. A page is up to ${WORDS_PER_BILLABLE_PAGE} words on one side.`,
    "The customer uploads the document, sees the exact price and a preview of the translation, and only then pays.",
    `Diploma evaluation: ${money(DIPLOMA_UNIT_CENTS)} per degree. It names the U.S. equivalent of the degree.`,
    `Course-by-course evaluation: ${money(COURSE_BY_COURSE_UNIT_CENTS)} per degree. It lists each course with U.S. semester hours, grades and a GPA.`,
    `Notarization: ${money(addonCents("notarization"))} per order.`,
    `Mailed hard copy by USPS Priority: ${money(addonCents("mail"))} per order.`,
    "Turnaround: the site says a translation preview is ready in 1 to 3 minutes after upload. Each order shows its own time estimate with the quote. Times shown are estimates.",
    "Start a translation at /translate. Start an evaluation at /evaluations.",
  ].join("\n");
}
