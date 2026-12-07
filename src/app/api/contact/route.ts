import { after } from "next/server";
import { clientIp, allowContact } from "@/lib/contact/rate-limit";
import { validateContact } from "@/lib/contact/validate";
import { sendContactMessage } from "@/lib/orders/email";
import { json } from "@/lib/orders/http";
import { isMockMode } from "@/lib/account/session";
import { captureLead, draftOutreach, isLeadService } from "@/lib/ops/leads";
import { OpsTablesMissingError } from "@/lib/ops/store";
import { HttpError } from "@/lib/orders/errors";
import { serviceDb } from "@/lib/orders/storage";

const FAILED = "We couldn't send your message.";

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: FAILED }, 400);
  }

  const parsed = validateContact(body);
  if (parsed.ok && parsed.honeypot) return json({ ok: true });
  if (!parsed.ok) return json({ ok: false, errors: parsed.errors }, 400);
  if (!allowContact(clientIp(request))) {
    return json({ ok: false, error: "Please wait a few minutes and try again." }, 429);
  }

  const value = parsed.value;
  const service = (body as { service?: unknown } | null)?.service;
  // A message about an existing order is support, not a new lead.
  if (!value.orderNumber && !isMockMode()) {
    const capture = async () => {
      try {
        const db = serviceDb();
        const lead = await captureLead(db, {
          source: "form",
          name: value.name,
          email: value.email,
          company: value.company || null,
          need: value.message,
          service: isLeadService(service) ? service : null,
          cameFrom: "Contact form on credpronto.com",
        });
        if (!lead.duplicate) await draftOutreach(db, lead.leadId);
      } catch (error) {
        // The contact email below is the record that always works. The lead card is extra,
        // so a missing table or an unconfigured database is not reported.
        if (!(error instanceof OpsTablesMissingError) && !(error instanceof HttpError)) {
          console.error(`lead capture failed: ${error instanceof Error ? error.message : "unknown"}`);
        }
      }
    };
    try {
      after(capture);
    } catch {
      // Outside a request scope there is nothing to wait for.
      void capture();
    }
  }

  const result = await sendContactMessage(value);
  if (result.sent) return json({ ok: true });
  return json(
    { ok: false, error: FAILED, detail: result.detail ?? FAILED },
    result.skipped ? 503 : 502,
  );
}
