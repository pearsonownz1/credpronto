import { HttpError } from "@/lib/orders/errors";
import type { Db } from "@/lib/orders/storage";
import type { Staff } from "./approvals";
import { DEFAULT_GOOGLE_ADS_VERSION } from "./integration-catalog";
import { loadIntegration, isComplete, requireIntegration, type Stored } from "./integrations";
import { check, isMissingTable, recordEvent, str, type Row } from "./store";

async function accessToken(stored: Stored): Promise<string> {
  let response: Response;
  try {
    response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: stored.config.clientId,
        client_secret: stored.secrets.clientSecret,
        refresh_token: stored.secrets.refreshToken,
      }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new HttpError("Google could not be reached.", 502);
  }
  const body = (await response.json().catch(() => null)) as Row | null;
  const token = str(body?.access_token);
  if (!response.ok || !token) {
    throw new HttpError(`Google did not accept the OAuth client or refresh token: ${str(body?.error_description) ?? str(body?.error) ?? response.status}`, 401);
  }
  return token;
}

async function google(url: string, token: string, init?: { method?: string; body?: unknown; headers?: Record<string, string> }): Promise<Row> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: init?.method ?? "GET",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...init?.headers },
      body: init?.body ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new HttpError("Google could not be reached.", 502);
  }
  const body = (await response.json().catch(() => null)) as Row | null;
  if (!response.ok) {
    const error = (body?.error ?? {}) as Row;
    throw new HttpError(`Google answered ${response.status}: ${str(error.message)?.slice(0, 300) ?? "no detail"}`, 502);
  }
  return body ?? {};
}

function digits(value: string | undefined): string {
  return (value ?? "").replace(/\D/g, "");
}

async function adsSearch(stored: Stored, query: string): Promise<Row[]> {
  const token = await accessToken(stored);
  const version = stored.config.apiVersion?.trim() || DEFAULT_GOOGLE_ADS_VERSION;
  const headers: Record<string, string> = { "developer-token": stored.secrets.developerToken };
  if (digits(stored.config.loginCustomerId)) headers["login-customer-id"] = digits(stored.config.loginCustomerId);
  const body = await google(`https://googleads.googleapis.com/${version}/customers/${digits(stored.config.customerId)}/googleAds:search`, token, {
    method: "POST",
    headers,
    body: { query },
  });
  return Array.isArray(body.results) ? (body.results as Row[]) : [];
}

export async function testGoogleAds(stored: Stored): Promise<{ ok: boolean; message: string }> {
  const rows = await adsSearch(stored, "SELECT customer.id, customer.descriptive_name FROM customer LIMIT 1");
  const customer = (rows[0]?.customer ?? {}) as Row;
  return { ok: true, message: `Connected to ${str(customer.descriptiveName) ?? `account ${digits(stored.config.customerId)}`}. Reports only: nothing in the account is changed.` };
}

/** Reads the last seven days of account totals. It changes nothing in Google Ads. */
export async function fetchAdDays(db: Db): Promise<number> {
  const stored = await requireIntegration(db, "google_ads");
  const rows = await adsSearch(
    stored,
    "SELECT segments.date, metrics.impressions, metrics.clicks, metrics.cost_micros FROM customer WHERE segments.date DURING LAST_7_DAYS",
  );
  const days = rows
    .map((row) => {
      const metrics = (row.metrics ?? {}) as Row;
      return {
        day: str((row.segments as Row | undefined)?.date),
        source: "google_ads",
        impressions: Number(metrics.impressions ?? 0),
        clicks: Number(metrics.clicks ?? 0),
        cost_cents: Math.round(Number(metrics.costMicros ?? 0) / 10_000),
        fetched_at: new Date().toISOString(),
      };
    })
    .filter((row) => row.day);
  if (days.length > 0) {
    const { error } = await db.from("ops_ad_days").upsert(days, { onConflict: "day,source" });
    check(error);
  }
  return days.length;
}

/** The scheduled read. It runs at most every six hours and never fails the rest of the tick. */
export async function refreshAdDaysIfDue(db: Db, now = new Date()): Promise<void> {
  try {
    const stored = await loadIntegration(db, "google_ads");
    if (!isComplete("google_ads", stored)) return;
    const latest = await db.from("ops_ad_days").select("fetched_at").order("fetched_at", { ascending: false }).limit(1);
    if (isMissingTable(latest.error)) return;
    const last = str(((latest.data as Row[] | null) ?? [])[0]?.fetched_at);
    if (last && now.getTime() - new Date(last).getTime() < 6 * 3_600_000) return;
    await fetchAdDays(db);
  } catch (error) {
    console.error(`google ads refresh failed: ${error instanceof Error ? error.message : "unknown"}`);
  }
}

export async function testGoogleBusiness(stored: Stored): Promise<{ ok: boolean; message: string }> {
  const token = await accessToken(stored);
  const location = await google(
    `https://mybusinessbusinessinformation.googleapis.com/v1/locations/${digits(stored.config.locationId)}?readMask=title`,
    token,
  );
  return { ok: true, message: `Connected to ${str(location.title) ?? "the location"}.` };
}

/** Posts one ready Google Business piece. Staff press the button, so their name is on the event. */
export async function postGoogleBusiness(db: Db, input: { pieceId: string; staff: Staff }): Promise<void> {
  const stored = await requireIntegration(db, "google_business");
  const { data, error } = await db.from("ops_marketing_pieces").select("*").eq("id", input.pieceId).maybeSingle();
  check(error);
  const piece = data as Row | null;
  if (!piece || piece.channel !== "google_business") throw new HttpError("That is not a Google Business post.", 400);
  if (piece.status !== "ready") throw new HttpError("That post was already sent or is not ready.", 409);
  const token = await accessToken(stored);
  const post = await google(
    `https://mybusiness.googleapis.com/v4/accounts/${digits(stored.config.accountId)}/locations/${digits(stored.config.locationId)}/localPosts`,
    token,
    { method: "POST", body: { languageCode: "en-US", summary: String(piece.body).slice(0, 1500), topicType: "STANDARD" } },
  );
  const updated = await db
    .from("ops_marketing_pieces")
    .update({ status: "posted", published_url: str(post.searchUrl), published_at: new Date().toISOString() })
    .eq("id", input.pieceId)
    .eq("status", "ready");
  check(updated.error);
  await recordEvent(db, {
    section: "marketing",
    actor: input.staff.name,
    kind: "human",
    text: `Posted to Google Business: ${String(piece.title)}`,
    action: "piece.posted",
    actorId: input.staff.userId,
  });
}
