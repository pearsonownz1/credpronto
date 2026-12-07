import { HttpError } from "@/lib/orders/errors";
import type { Db } from "@/lib/orders/storage";
import { testGoogleAds, testGoogleBusiness } from "./google";
import { DEFAULT_CLAUDE_MODEL, integrationById, type IntegrationId } from "./integration-catalog";
import { recordTest, requireIntegration, type Stored } from "./integrations";
import { testShippo } from "./shippo";

/** Checks the key against the list of models. It costs nothing and sends no prompt. */
async function testClaude(stored: Stored): Promise<{ ok: boolean; message: string }> {
  let response: Response;
  try {
    response = await fetch("https://api.anthropic.com/v1/models?limit=100", {
      headers: { "x-api-key": stored.secrets.apiKey, "anthropic-version": "2023-06-01" },
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new HttpError("The Claude API could not be reached.", 502);
  }
  const body = (await response.json().catch(() => null)) as { data?: { id?: string }[]; error?: { message?: string } } | null;
  if (!response.ok) return { ok: false, message: `The Claude API answered ${response.status}: ${body?.error?.message ?? "the key was not accepted"}` };
  const model = stored.config.model?.trim() || DEFAULT_CLAUDE_MODEL;
  const ids = (body?.data ?? []).map((item) => item.id);
  if (ids.length > 0 && !ids.includes(model)) {
    return { ok: false, message: `The key works, but this key cannot use the model ${model}. Models it can use include ${ids.slice(0, 4).join(", ")}.` };
  }
  return { ok: true, message: `Connected. The agents will use ${model}.` };
}

/** Runs the real check for one service and stores the answer next to it. */
export async function testIntegration(db: Db, id: IntegrationId): Promise<{ ok: boolean; message: string }> {
  const definition = integrationById(id);
  if (!definition.testable) throw new HttpError(`${definition.name} has nothing to test.`, 400);
  const stored = await requireIntegration(db, id);
  let result: { ok: boolean; message: string };
  try {
    if (id === "anthropic") result = await testClaude(stored);
    else if (id === "shippo") result = await testShippo(stored);
    else if (id === "google_ads") result = await testGoogleAds(stored);
    else if (id === "google_business") result = await testGoogleBusiness(stored);
    else throw new HttpError(`${definition.name} has nothing to test.`, 400);
  } catch (error) {
    result = { ok: false, message: error instanceof Error ? error.message : "The check failed." };
  }
  await recordTest(db, id, result);
  return result;
}
