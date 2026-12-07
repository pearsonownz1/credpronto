import { clientIp } from "@/lib/contact/rate-limit";
import { CONTACT_TO } from "@/lib/contact/validate";
import { isMockMode } from "@/lib/account/session";
import { allowChat } from "@/lib/ops/chat-rate-limit";
import { OpsTablesMissingError } from "@/lib/ops/store";
import { answerChat, chatThread } from "@/lib/ops/support";
import { json } from "@/lib/orders/http";
import { serviceDb } from "@/lib/orders/storage";

export const maxDuration = 120;

const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UNAVAILABLE = { ok: false, unavailable: true, error: `Chat is not available right now. Email ${CONTACT_TO}.` };

function failure(error: unknown): Response {
  if (!(error instanceof OpsTablesMissingError)) {
    console.error(`support chat failed: ${error instanceof Error ? error.message : "unknown"}`);
  }
  return json(UNAVAILABLE, 503);
}

/** The visitor's own thread, so an answer from a person shows up in the chat window. */
export async function GET(request: Request) {
  const session = new URL(request.url).searchParams.get("session") ?? "";
  if (!SESSION.test(session)) return json({ ok: false, error: "Bad session" }, 400);
  if (isMockMode()) return json({ ok: true, messages: [], escalated: false });
  try {
    return json({ ok: true, ...(await chatThread(serviceDb(), session)) });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ ok: false, error: "Bad request" }, 400);
  }
  // Bots fill every field. People never see this one.
  if (typeof body.website === "string" && body.website.trim()) return json({ ok: true, reply: "", escalated: false, needsEmail: false });
  const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!SESSION.test(sessionId) || !message || message.length > 2000) {
    return json({ ok: false, error: "Write a message of up to 2,000 characters." }, 400);
  }
  if (!allowChat(clientIp(request))) {
    return json({ ok: false, error: "Please wait a few minutes and try again." }, 429);
  }
  if (isMockMode()) return json(UNAVAILABLE, 503);
  try {
    const reply = await answerChat(serviceDb(), {
      sessionId,
      message,
      name: body.name,
      email: body.email,
      orderToken: body.orderToken,
    });
    return json({ ok: true, ...reply });
  } catch (error) {
    return failure(error);
  }
}
