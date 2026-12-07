import { z } from "zod";
import { AiUnavailableError, HttpError } from "@/lib/orders/errors";
import type { Db } from "@/lib/orders/storage";
import { createApproval, type Staff } from "./approvals";
import { DATA_RULE, draft, fenced, type Drafted } from "./model";
import { priceListFacts } from "./pricing";
import { check, finishRun, recordEvent, startRun, str, type Row, type RunHandle } from "./store";

const FACTS_RULE =
  "CredPronto sells certified translations and credential evaluations online. State a price only if it is in the price list. Do not invent statistics, customer stories, guarantees or delivery times.";

const blogSchema = z.object({
  title: z.string().min(8).max(120),
  body: z.string().min(400).max(9000),
});

const threadSchema = z.object({ posts: z.array(z.string().min(10).max(270)).length(4) });

const socialSchema = z.object({
  linkedin: z.string().min(40).max(1300),
  facebook: z.string().min(40).max(800),
  instagram: z.string().min(40).max(800),
});

const channelsSchema = z.object({
  keywords: z.array(z.string().min(2).max(80)).min(5).max(12),
  newsletter: z.string().min(80).max(1500),
  video: z.string().min(80).max(1200),
  google_business: z.string().min(40).max(700),
});

async function insertPiece(
  db: Db,
  piece: { channel: string; title: string; body: string; status: "pending_approval" | "ready"; parentId?: string | null },
): Promise<string> {
  const { data, error } = await db
    .from("ops_marketing_pieces")
    .insert({
      channel: piece.channel,
      title: piece.title.slice(0, 200),
      body: piece.body,
      status: piece.status,
      parent_id: piece.parentId ?? null,
    })
    .select("id")
    .single();
  check(error);
  return String((data as Row).id);
}

async function closeRun<T>(db: Db, run: RunHandle, drafted: Drafted<T>, waiting: boolean, summary: string) {
  await finishRun(db, run, {
    status: waiting ? "waiting" : "done",
    summary,
    model: drafted.model,
    inputTokens: drafted.inputTokens,
    outputTokens: drafted.outputTokens,
  });
}

async function failRun(db: Db, run: RunHandle, error: unknown): Promise<string> {
  const reason =
    error instanceof AiUnavailableError
      ? "The AI model did not answer. Nothing was drafted."
      : error instanceof Error
        ? error.message
        : "The step failed.";
  await finishRun(db, run, { status: "failed", error: reason });
  return reason;
}

/** Blog agent. Drafts a post on the topic staff give it and holds it for staff to read. */
export async function draftBlog(db: Db, topic: string): Promise<void> {
  const subject = topic.trim().slice(0, 300);
  if (!subject) throw new HttpError("Give the blog agent a topic or a customer question.", 400);
  const run = await startRun(db, { agentId: "blog", section: "marketing", trigger: `Topic: ${subject}` });
  try {
    const drafted = await draft(
      blogSchema,
      [
        "You write a helpful blog post for credpronto.com in plain English.",
        "600 to 900 words in Markdown, with short sections and a short FAQ of three questions at the end.",
        FACTS_RULE,
        DATA_RULE,
        `Price list:\n${priceListFacts()}`,
      ].join("\n"),
      fenced("topic", subject),
    );
    const pieceId = await insertPiece(db, {
      channel: "blog",
      title: drafted.output.title,
      body: drafted.output.body,
      status: "pending_approval",
    });
    await createApproval(db, {
      kind: "marketing_piece",
      section: "marketing",
      agentId: "blog",
      title: `Blog post: ${drafted.output.title}`,
      summary: drafted.output.body,
      payload: {},
      runId: run.id,
      pieceId,
    });
    await closeRun(db, run, drafted, true, `Drafted “${drafted.output.title}”`);
    await recordEvent(db, {
      section: "marketing",
      actor: "Blog agent",
      kind: "agent",
      text: `Drafted the post “${drafted.output.title}”. Waiting for staff to read it`,
      action: "piece.drafted",
    });
  } catch (error) {
    const reason = await failRun(db, run, error);
    throw new HttpError(reason, error instanceof AiUnavailableError ? 503 : 500);
  }
}

/**
 * Staff publish the approved post on the site themselves, then record its address here.
 * That starts the X, social and content channel agents.
 */
export async function markPublished(
  db: Db,
  input: { pieceId: string; url: string; staff: Staff },
): Promise<{ pieceId: string }> {
  let url: URL;
  try {
    url = new URL(input.url.trim());
  } catch {
    throw new HttpError("Enter the full address of the published post.", 400);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new HttpError("Enter a web address.", 400);
  const { data, error } = await db
    .from("ops_marketing_pieces")
    .update({ status: "published", published_url: url.toString(), published_at: new Date().toISOString() })
    .eq("id", input.pieceId)
    .eq("channel", "blog")
    .eq("status", "approved")
    .select("title")
    .maybeSingle();
  check(error);
  if (!data) throw new HttpError("Only an approved blog post can be marked published.", 409);
  await recordEvent(db, {
    section: "marketing",
    actor: input.staff.name,
    kind: "human",
    text: `Published “${String((data as Row).title)}”`,
    action: "piece.published",
    actorId: input.staff.userId,
  });
  return { pieceId: input.pieceId };
}

/** X, social and content channel agents. Each one is separate, so one failing does not stop the others. */
export async function draftFollowOns(db: Db, pieceId: string): Promise<void> {
  const { data, error } = await db.from("ops_marketing_pieces").select("*").eq("id", pieceId).maybeSingle();
  check(error);
  const post = data as Row | null;
  if (!post || post.status !== "published") return;
  const title = String(post.title);
  const link = str(post.published_url) ?? "";
  const source = fenced("post", `${title}\n\n${String(post.body)}`);
  const base = ["You promote a blog post from credpronto.com.", FACTS_RULE, DATA_RULE, `The link to use is ${link}`].join("\n");

  const thread = await startRun(db, { agentId: "x_thread", section: "marketing", trigger: `Published: ${title}` });
  try {
    const drafted = await draft(
      threadSchema,
      `${base}\nWrite a thread of exactly 4 posts for X. Each under 270 characters. Put the link in the last post only.`,
      source,
    );
    const body = drafted.output.posts.map((text, index) => `${index + 1}/4  ${text}`).join("\n\n");
    const id = await insertPiece(db, { channel: "x", title: `X thread: ${title}`, body, status: "pending_approval", parentId: pieceId });
    await createApproval(db, {
      kind: "marketing_piece",
      section: "marketing",
      agentId: "x_thread",
      title: `X thread: ${title}`,
      summary: body,
      payload: {},
      runId: thread.id,
      pieceId: id,
    });
    await closeRun(db, thread, drafted, true, `Drafted a 4-post thread for “${title}”`);
    await recordEvent(db, {
      section: "marketing",
      actor: "X (Twitter) agent",
      kind: "agent",
      text: `Drafted a 4-post thread for “${title}”. Waiting for approval`,
      action: "piece.drafted",
    });
  } catch (failure) {
    await failRun(db, thread, failure);
  }

  const social = await startRun(db, { agentId: "social", section: "marketing", trigger: `Published: ${title}` });
  try {
    const drafted = await draft(
      socialSchema,
      `${base}\nWrite one post each for LinkedIn, Facebook and Instagram. Match each network's usual tone. Include the link.`,
      source,
    );
    for (const channel of ["linkedin", "facebook", "instagram"] as const) {
      const id = await insertPiece(db, {
        channel,
        title: `${channel[0].toUpperCase()}${channel.slice(1)} post: ${title}`,
        body: drafted.output[channel],
        status: "pending_approval",
        parentId: pieceId,
      });
      await createApproval(db, {
        kind: "marketing_piece",
        section: "marketing",
        agentId: "social",
        title: `${channel[0].toUpperCase()}${channel.slice(1)} post: ${title}`,
        summary: drafted.output[channel],
        payload: {},
        runId: social.id,
        pieceId: id,
      });
    }
    await closeRun(db, social, drafted, true, `Drafted LinkedIn, Facebook and Instagram posts for “${title}”`);
    await recordEvent(db, {
      section: "marketing",
      actor: "Social agent",
      kind: "agent",
      text: `Drafted LinkedIn, Facebook and Instagram posts for “${title}”. Waiting for approval`,
      action: "piece.drafted",
    });
  } catch (failure) {
    await failRun(db, social, failure);
  }

  const channels = await startRun(db, { agentId: "content_channels", section: "marketing", trigger: `Published: ${title}` });
  try {
    const drafted = await draft(
      channelsSchema,
      `${base}\nWrite: search keywords people would type to find this post, a short newsletter blurb, a 45-second video script, and a Google Business post.`,
      source,
    );
    await insertPiece(db, { channel: "keywords", title: `Search keywords: ${title}`, body: drafted.output.keywords.join("\n"), status: "ready", parentId: pieceId });
    await insertPiece(db, { channel: "newsletter", title: `Newsletter: ${title}`, body: drafted.output.newsletter, status: "ready", parentId: pieceId });
    await insertPiece(db, { channel: "video", title: `Video script: ${title}`, body: drafted.output.video, status: "ready", parentId: pieceId });
    await insertPiece(db, { channel: "google_business", title: `Google Business post: ${title}`, body: drafted.output.google_business, status: "ready", parentId: pieceId });
    await closeRun(db, channels, drafted, false, `Wrote keywords, a newsletter, a video script and a Google Business post`);
    await recordEvent(db, {
      section: "marketing",
      actor: "Content channels agent",
      kind: "agent",
      text: `Wrote keywords, a newsletter, a video script and a Google Business post for “${title}”`,
      action: "piece.ready",
    });
  } catch (failure) {
    await failRun(db, channels, failure);
  }
}
