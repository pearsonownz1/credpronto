/** Names and small rules the desk UI and the server both use. Nothing here touches the server. */
import type { OpsOrder } from "./types";

export const LEAD_SERVICES = [
  "certified_translation",
  "credential_evaluation",
  "course_by_course",
  "expert_opinion_letter",
  "other",
] as const;

export type LeadService = (typeof LEAD_SERVICES)[number];

export const LEAD_SERVICE_LABELS: Record<LeadService, string> = {
  certified_translation: "Certified translation",
  credential_evaluation: "Credential evaluation",
  course_by_course: "Course-by-course evaluation",
  expert_opinion_letter: "Expert opinion letter",
  other: "Something else",
};

export function isLeadService(value: unknown): value is LeadService {
  return typeof value === "string" && (LEAD_SERVICES as readonly string[]).includes(value);
}

export type QuoteService = "translation" | "diploma" | "course_by_course";

export const QUOTE_SERVICES: readonly { id: QuoteService; label: string; unit: string; path: string }[] = [
  { id: "translation", label: "Certified translation", unit: "page", path: "/translate" },
  { id: "diploma", label: "Diploma evaluation", unit: "degree", path: "/evaluations" },
  { id: "course_by_course", label: "Course-by-course evaluation", unit: "degree", path: "/evaluations" },
];

export const OPEN_LEAD_STAGES = ["new", "contacted", "opportunity"];

export function isTranslating(order: Pick<OpsOrder, "status" | "progressStep">): boolean {
  return order.status === "processing" || order.progressStep === "translating";
}

/** Paid and waiting for a person to certify, or held for a person to look at. */
export function waitsForReview(order: Pick<OpsOrder, "status">): boolean {
  return order.status === "paid" || order.status === "needs_review";
}

export function waitsForMail(order: Pick<OpsOrder, "status" | "mail">): boolean {
  return order.mail?.status === "pending" && ["paid", "approved", "delivered"].includes(order.status);
}
