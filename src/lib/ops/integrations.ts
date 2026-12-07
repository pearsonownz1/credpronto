import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { HttpError } from "@/lib/orders/errors";
import type { Db } from "@/lib/orders/storage";
import type { Staff } from "./approvals";
import { INTEGRATIONS, integrationById, type IntegrationId, type IntegrationView } from "./integration-catalog";
import { check, isMissingTable, str, type Row } from "./store";

export type Stored = { config: Record<string, string>; secrets: Record<string, string> };

/**
 * Keys are encrypted with AES-256-GCM before they are stored. The key comes from
 * OPS_SECRETS_KEY when set, otherwise from the Supabase service key, which only the server has.
 * Changing that value makes stored keys unreadable, and they must be entered again.
 */
function cipherKey(): Buffer {
  const source = process.env.OPS_SECRETS_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
  if (!source) throw new HttpError("The server has no key to encrypt settings with.", 503);
  return createHash("sha256").update(`ops-integrations:${source}`, "utf8").digest();
}

export function encryptSecrets(secrets: Record<string, string>): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", cipherKey(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(secrets), "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
}

export function decryptSecrets(payload: string | null): Record<string, string> {
  if (!payload) return {};
  const [version, iv, tag, body] = payload.split(".");
  if (version !== "v1" || !iv || !tag || !body) throw new Error("Stored keys could not be read. Enter them again.");
  try {
    const decipher = createDecipheriv("aes-256-gcm", cipherKey(), Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    const plain = Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
    const parsed = JSON.parse(plain) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch {
    throw new Error("Stored keys could not be read. Enter them again.");
  }
}

function plain(config: unknown): Record<string, string> {
  if (!config || typeof config !== "object") return {};
  return Object.fromEntries(Object.entries(config as Row).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

/** The stored values for one service, with keys decrypted. Null when nothing is stored or the table is missing. */
export async function loadIntegration(db: Db, id: IntegrationId): Promise<Stored | null> {
  const { data, error } = await db.from("ops_integrations").select("config, secrets").eq("id", id).maybeSingle();
  if (isMissingTable(error)) return null;
  check(error);
  if (!data) return null;
  return { config: plain((data as Row).config), secrets: decryptSecrets(str((data as Row).secrets)) };
}

/** True when every required field of the service has a value. */
export function isComplete(id: IntegrationId, stored: Stored | null): boolean {
  if (!stored) return false;
  return integrationById(id).fields.every((field) => !field.required || Boolean((field.secret ? stored.secrets : stored.config)[field.key]?.trim()));
}

/** A required value, or a clear error naming the Settings page. */
export async function requireIntegration(db: Db, id: IntegrationId): Promise<Stored> {
  const stored = await loadIntegration(db, id);
  if (!isComplete(id, stored)) throw new HttpError(`${integrationById(id).name} is not set up. Add it under Settings.`, 409);
  return stored as Stored;
}

/**
 * Saves the values staff typed. A key field left blank keeps the key already stored, so the
 * page never has to show a key back.
 */
export async function saveIntegration(db: Db, id: IntegrationId, values: Record<string, unknown>, staff: Staff): Promise<void> {
  const definition = integrationById(id);
  if (!definition.available) throw new HttpError(`${definition.name} is not built yet.`, 400);
  const existing = (await loadIntegration(db, id)) ?? { config: {}, secrets: {} };
  const config: Record<string, string> = {};
  const secrets: Record<string, string> = { ...existing.secrets };
  for (const field of definition.fields) {
    const raw = values[field.key];
    const value = typeof raw === "string" ? raw.trim().slice(0, 2000) : "";
    if (field.secret) {
      if (value) secrets[field.key] = value;
    } else if (value) {
      config[field.key] = value;
    }
    const final = field.secret ? secrets[field.key] : config[field.key];
    if (field.required && !final) throw new HttpError(`${field.label} is required.`, 400);
    if (field.options && final && !field.options.some((option) => option.value === final)) {
      throw new HttpError(`${field.label} has a value that is not allowed.`, 400);
    }
  }
  const { error } = await db.from("ops_integrations").upsert(
    {
      id,
      config,
      secrets: Object.keys(secrets).length > 0 ? encryptSecrets(secrets) : null,
      tested_at: null,
      test_ok: null,
      test_message: null,
      updated_by: staff.userId,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "id" },
  );
  check(error);
}

export async function removeIntegration(db: Db, id: IntegrationId): Promise<void> {
  const { error } = await db.from("ops_integrations").delete().eq("id", id);
  check(error);
}

export async function recordTest(db: Db, id: IntegrationId, result: { ok: boolean; message: string }): Promise<void> {
  const { error } = await db
    .from("ops_integrations")
    .update({ tested_at: new Date().toISOString(), test_ok: result.ok, test_message: result.message.slice(0, 500) })
    .eq("id", id);
  check(error);
}

/** What the Settings page may show: plain values, and for a key only whether it is set and its last four characters. */
export async function integrationViews(db: Db): Promise<{ tables: boolean; items: IntegrationView[] }> {
  const { data, error } = await db.from("ops_integrations").select("*");
  if (isMissingTable(error)) {
    return { tables: false, items: INTEGRATIONS.map((item) => ({ id: item.id, configured: false, config: {}, keys: {}, testedAt: null, testOk: null, testMessage: null })) };
  }
  check(error);
  const rows = new Map(((data as Row[] | null) ?? []).map((row) => [String(row.id), row]));
  return {
    tables: true,
    items: INTEGRATIONS.map((item) => {
      const row = rows.get(item.id);
      let stored: Stored | null = null;
      let unreadable: string | null = null;
      if (row) {
        try {
          stored = { config: plain(row.config), secrets: decryptSecrets(str(row.secrets)) };
        } catch (failure) {
          unreadable = failure instanceof Error ? failure.message : "Stored keys could not be read.";
        }
      }
      return {
        id: item.id,
        configured: isComplete(item.id, stored),
        config: stored?.config ?? {},
        keys: Object.fromEntries(
          item.fields.filter((field) => field.secret && stored?.secrets[field.key]).map((field) => [field.key, `ends in ${(stored as Stored).secrets[field.key].slice(-4)}`]),
        ),
        testedAt: str(row?.tested_at),
        testOk: unreadable ? false : typeof row?.test_ok === "boolean" ? row.test_ok : null,
        testMessage: unreadable ?? str(row?.test_message),
      };
    }),
  };
}

/** Which services are ready, for the desk's status and the agent list. */
export async function configuredIds(db: Db): Promise<Set<IntegrationId>> {
  try {
    const views = await integrationViews(db);
    return new Set(views.items.filter((item) => item.configured).map((item) => item.id));
  } catch {
    return new Set();
  }
}
