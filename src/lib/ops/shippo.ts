import { sendPlainEmail } from "@/lib/orders/email";
import { HttpError } from "@/lib/orders/errors";
import type { Db } from "@/lib/orders/storage";
import type { Staff } from "./approvals";
import { loadIntegration, requireIntegration, type Stored } from "./integrations";
import { check, isMissingTable, money, orderRef, recordEvent, str, type Row } from "./store";

const API = "https://api.goshippo.com";

export type ShippoRate = { rateId: string; service: string; token: string; amountCents: number; days: number | null };

async function shippo(token: string, path: string, init?: { method?: string; body?: unknown }): Promise<Row> {
  let response: Response;
  try {
    response = await fetch(`${API}${path}`, {
      method: init?.method ?? "GET",
      headers: { Authorization: `ShippoToken ${token}`, "Content-Type": "application/json" },
      body: init?.body ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new HttpError("Shippo could not be reached.", 502);
  }
  const body = (await response.json().catch(() => null)) as Row | null;
  if (!response.ok) {
    const detail = body ? JSON.stringify(body).slice(0, 300) : response.statusText;
    throw new HttpError(`Shippo answered ${response.status}: ${detail}`, response.status === 401 ? 401 : 502);
  }
  return body ?? {};
}

export async function testShippo(stored: Stored): Promise<{ ok: boolean; message: string }> {
  const accounts = await shippo(stored.secrets.apiToken, "/carrier_accounts/?results=50");
  const list = Array.isArray(accounts.results) ? (accounts.results as Row[]) : [];
  const usps = list.some((account) => String(account.carrier).toLowerCase() === "usps" && account.active !== false);
  const mode = stored.secrets.apiToken.startsWith("shippo_test_") ? "Test key: labels are samples and cost nothing." : "Live key: labels are real and are charged.";
  if (!usps) return { ok: false, message: `The key works, but no active USPS carrier account was found in Shippo. ${mode}` };
  return { ok: true, message: `Connected. USPS is active. ${mode}` };
}

function cents(amount: unknown): number {
  return Math.round(Number(amount) * 100);
}

async function mailOrder(db: Db, orderId: string): Promise<Row> {
  const { data, error } = await db
    .from("orders")
    .select("id, mail_status, shipping_name, shipping_line1, shipping_line2, shipping_city, shipping_state, shipping_postal_code, shipping_country, customers(name, email)")
    .eq("id", orderId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new HttpError("Order not found", 404);
  const order = data as Row;
  if (!order.mail_status) throw new HttpError("This order has no mailed copy.", 409);
  if (!str(order.shipping_line1) || !str(order.shipping_city) || !str(order.shipping_postal_code)) {
    throw new HttpError("This order has no complete mailing address. Add it on the order page first.", 409);
  }
  return order;
}

function customerOf(order: Row): { name: string | null; email: string | null } {
  const customer = (Array.isArray(order.customers) ? order.customers[0] : order.customers) as Row | null;
  return { name: str(customer?.name), email: str(customer?.email) };
}

/** USPS rates for the order's envelope. Nothing is bought here. */
export async function ratesForOrder(db: Db, orderId: string): Promise<ShippoRate[]> {
  const stored = await requireIntegration(db, "shippo");
  const order = await mailOrder(db, orderId);
  const { config } = stored;
  const weight = Number(config.weightOz) > 0 ? Number(config.weightOz) : 4;
  const shipment = await shippo(stored.secrets.apiToken, "/shipments/", {
    method: "POST",
    body: {
      address_from: {
        name: config.fromName,
        street1: config.fromStreet1,
        street2: config.fromStreet2 ?? "",
        city: config.fromCity,
        state: config.fromState,
        zip: config.fromZip,
        country: "US",
        phone: config.fromPhone,
        email: config.fromEmail,
      },
      address_to: {
        name: str(order.shipping_name) ?? customerOf(order).name ?? "Customer",
        street1: order.shipping_line1,
        street2: str(order.shipping_line2) ?? "",
        city: order.shipping_city,
        state: str(order.shipping_state) ?? "",
        zip: order.shipping_postal_code,
        country: str(order.shipping_country) ?? "US",
        email: customerOf(order).email ?? "",
      },
      parcels: [{ length: "12.5", width: "9.5", height: "0.5", distance_unit: "in", weight: String(weight), mass_unit: "oz" }],
      metadata: `CredPronto order ${orderRef(orderId)}`,
      async: false,
    },
  });
  const rates = (Array.isArray(shipment.rates) ? (shipment.rates as Row[]) : [])
    .filter((rate) => String(rate.provider).toUpperCase() === "USPS")
    .map((rate): ShippoRate => {
      const level = (rate.servicelevel ?? {}) as Row;
      return {
        rateId: String(rate.object_id),
        service: str(level.name) ?? "USPS",
        token: str(level.token) ?? "",
        amountCents: cents(rate.amount),
        days: typeof rate.estimated_days === "number" ? rate.estimated_days : null,
      };
    })
    // Priority Mail first, because that is what the customer paid for. Then by price.
    .sort((a, b) => Number(b.token === "usps_priority") - Number(a.token === "usps_priority") || a.amountCents - b.amountCents);
  if (rates.length === 0) {
    const messages = Array.isArray(shipment.messages) ? (shipment.messages as Row[]).map((message) => str(message.text)).filter(Boolean).join(" ") : "";
    throw new HttpError(`Shippo returned no USPS rate for this address. ${messages}`.trim(), 409);
  }
  return rates;
}

/**
 * Buys the label a staff member chose. This is the step that costs money, and it runs only
 * from the Buy label button. The order is marked shipped and the customer gets the tracking number.
 */
export async function buyLabel(
  db: Db,
  input: { orderId: string; rateId: string; staff: Staff },
): Promise<{ trackingNumber: string | null; labelUrl: string | null; amountCents: number | null; emailed: boolean }> {
  const stored = await requireIntegration(db, "shippo");
  const order = await mailOrder(db, input.orderId);
  if (order.mail_status === "shipped") throw new HttpError("This order is already marked shipped. A second label was not bought.", 409);

  const transaction = await shippo(stored.secrets.apiToken, "/transactions/", {
    method: "POST",
    body: { rate: input.rateId, label_file_type: "PDF", async: false, metadata: `CredPronto order ${orderRef(input.orderId)}` },
  });
  if (String(transaction.status).toUpperCase() !== "SUCCESS") {
    const messages = Array.isArray(transaction.messages) ? (transaction.messages as Row[]).map((message) => str(message.text)).filter(Boolean).join(" ") : "";
    throw new HttpError(`Shippo did not create the label. ${messages || "No reason was given."}`, 502);
  }
  const rate = (typeof transaction.rate === "object" && transaction.rate ? transaction.rate : {}) as Row;
  const trackingNumber = str(transaction.tracking_number);
  const trackingUrl = str(transaction.tracking_url_provider);
  const labelUrl = str(transaction.label_url);
  const amountCents = rate.amount != null ? cents(rate.amount) : null;

  const saved = await db.from("ops_shipments").insert({
    order_id: input.orderId,
    transaction_id: String(transaction.object_id),
    carrier: "USPS",
    service: str((rate.servicelevel as Row | undefined)?.name) ?? str(rate.servicelevel_name),
    amount_cents: amountCents,
    tracking_number: trackingNumber,
    tracking_url: trackingUrl,
    label_url: labelUrl,
    tracking_status: "PRE_TRANSIT",
    bought_by: input.staff.userId,
    bought_by_name: input.staff.name,
  });
  check(saved.error);
  const marked = await db
    .from("orders")
    .update({ mail_status: "shipped", mail_carrier: "USPS", mail_tracking: trackingNumber, mail_shipped_at: new Date().toISOString() })
    .eq("id", input.orderId);
  if (marked.error) throw new Error(marked.error.message);

  await recordEvent(db, {
    section: "shipping",
    actor: input.staff.name,
    kind: "human",
    text: `Bought a USPS label for ${orderRef(input.orderId)}${amountCents != null ? ` · ${money(amountCents)}` : ""}`,
    action: "label.bought",
    actorId: input.staff.userId,
    orderId: input.orderId,
  });

  let emailed = false;
  const customer = customerOf(order);
  if (customer.email && trackingNumber) {
    const sent = await sendPlainEmail({
      to: customer.email,
      subject: "Your CredPronto documents are on the way",
      text: [
        `Hi${customer.name ? ` ${customer.name.split(/\s+/)[0]}` : ""},`,
        "",
        "The printed copy of your order has a USPS label and is being mailed.",
        "",
        `Tracking number: ${trackingNumber}`,
        trackingUrl ? `Track it here: ${trackingUrl}` : null,
        "",
        "Tracking can take a day to show its first scan.",
        "",
        "CredPronto",
      ]
        .filter((line) => line != null)
        .join("\n"),
    });
    emailed = sent.sent;
    if (emailed) {
      await recordEvent(db, {
        section: "shipping",
        actor: "Shipping agent",
        kind: "agent",
        text: `Emailed the tracking number for ${orderRef(input.orderId)} to the customer`,
        action: "label.tracking_emailed",
        orderId: input.orderId,
      });
    }
  }
  return { trackingNumber, labelUrl, amountCents, emailed };
}

const TRACK_WORDS: Record<string, string> = {
  PRE_TRANSIT: "Label created",
  TRANSIT: "In transit",
  DELIVERED: "Delivered",
  RETURNED: "Returned",
  FAILURE: "Delivery problem",
  UNKNOWN: "No scan yet",
};

export function trackingWords(status: string | null): string {
  return TRACK_WORDS[status ?? "UNKNOWN"] ?? "No scan yet";
}

/** Asks Shippo where each undelivered label is. A changed status writes one line to the feed. */
export async function refreshTracking(db: Db, now = new Date()): Promise<number> {
  const stale = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
  const { data, error } = await db
    .from("ops_shipments")
    .select("id, order_id, tracking_number, tracking_status, tracking_checked_at")
    .is("delivered_at", null)
    .not("tracking_number", "is", null)
    .or(`tracking_checked_at.is.null,tracking_checked_at.lt."${stale}"`)
    .limit(25);
  if (isMissingTable(error)) return 0;
  check(error);
  const shipments = (data as Row[] | null) ?? [];
  if (shipments.length === 0) return 0;
  const stored = await loadIntegration(db, "shippo");
  if (!stored?.secrets.apiToken) return 0;
  let changed = 0;
  for (const shipment of shipments) {
    let track: Row;
    try {
      track = await shippo(stored.secrets.apiToken, `/tracks/usps/${encodeURIComponent(String(shipment.tracking_number))}`);
    } catch {
      continue;
    }
    const current = (track.tracking_status ?? {}) as Row;
    const status = str(current.status) ?? "UNKNOWN";
    const patch: Row = { tracking_status: status, tracking_detail: str(current.status_details), tracking_checked_at: now.toISOString() };
    if (status === "DELIVERED") patch.delivered_at = str(current.status_date) ?? now.toISOString();
    const updated = await db.from("ops_shipments").update(patch).eq("id", String(shipment.id));
    check(updated.error);
    if (status !== shipment.tracking_status) {
      changed += 1;
      await recordEvent(db, {
        section: "shipping",
        actor: "Shipping agent",
        kind: "agent",
        text: `${orderRef(String(shipment.order_id))}: ${trackingWords(status)}`,
        action: "label.tracking",
        orderId: String(shipment.order_id),
      });
    }
  }
  return changed;
}
