"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { CONTACT_TO } from "@/lib/contact/validate";

type Line = { author: "customer" | "agent" | "staff"; body: string };

const SESSION_KEY = "cp-support-session";
const UNAVAILABLE = `Chat is not available right now. Email ${CONTACT_TO}.`;

function readSession(): string {
  try {
    const stored = window.sessionStorage.getItem(SESSION_KEY);
    if (stored) return stored;
    const created = window.crypto.randomUUID();
    window.sessionStorage.setItem(SESSION_KEY, created);
    return created;
  } catch {
    return window.crypto.randomUUID();
  }
}

/** The token in /order/:token, so the agent can answer from that order. Null everywhere else. */
function orderTokenFrom(pathname: string): string | null {
  const match = /^\/order\/([A-Za-z0-9_-]{43,128})\/?$/.exec(pathname);
  return match?.[1] ?? null;
}

/**
 * Support chat on the public site. Price questions are answered from the price list and order
 * questions from the live order. Anything else goes to a person, who answers by email.
 */
export function SupportChat() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  const [draft, setDraft] = useState("");
  const [email, setEmail] = useState("");
  const [needsEmail, setNeedsEmail] = useState(false);
  const [escalated, setEscalated] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const session = useRef<string | null>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [lines, open]);

  // After a hand-off, check for the person's answer while the window is open.
  useEffect(() => {
    if (!open || !escalated) return;
    const timer = window.setInterval(async () => {
      if (!session.current || document.visibilityState !== "visible") return;
      try {
        const response = await fetch(`/api/support/chat?session=${session.current}`, { cache: "no-store" });
        const body = (await response.json()) as { ok?: boolean; messages?: Line[]; escalated?: boolean };
        if (body.ok && body.messages && body.messages.length > 0) {
          setLines(body.messages.map((line) => ({ author: line.author, body: line.body })));
          setEscalated(body.escalated === true);
        }
      } catch {
        // The next check tries again.
      }
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [open, escalated]);

  async function send(event: FormEvent) {
    event.preventDefault();
    const message = draft.trim();
    if (!message || pending) return;
    session.current ??= readSession();
    setError(null);
    setPending(true);
    setDraft("");
    setLines((current) => [...current, { author: "customer", body: message }]);
    try {
      const response = await fetch("/api/support/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sessionId: session.current,
          message,
          ...(email.trim() ? { email: email.trim() } : {}),
          ...(orderTokenFrom(pathname) ? { orderToken: orderTokenFrom(pathname) } : {}),
        }),
      });
      const body = (await response.json().catch(() => null)) as {
        ok?: boolean;
        reply?: string;
        escalated?: boolean;
        needsEmail?: boolean;
        error?: string;
      } | null;
      if (!response.ok || !body?.ok) {
        setError(body?.error ?? UNAVAILABLE);
        return;
      }
      if (body.reply) setLines((current) => [...current, { author: "agent", body: body.reply as string }]);
      setEscalated(body.escalated === true);
      setNeedsEmail(body.needsEmail === true);
    } catch {
      setError(UNAVAILABLE);
    } finally {
      setPending(false);
    }
  }

  // The white-label flow has its own brand and support address. globals.css hides the chat there too.
  if (pathname.startsWith("/gcs")) return null;

  if (!open) {
    return (
      <button
        type="button"
        data-support-chat
        data-testid="support-chat-open"
        onClick={() => setOpen(true)}
        className="fixed bottom-4 right-4 z-40 inline-flex h-11 items-center gap-2 rounded-full border border-transparent bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-hover print:hidden"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.5A8 8 0 1 1 21 12z" />
        </svg>
        Ask a question
      </button>
    );
  }

  return (
    <section
      aria-label="Support chat"
      data-support-chat
      data-testid="support-chat"
      className="fixed bottom-4 right-4 z-40 flex max-h-[min(560px,calc(100dvh-2rem))] w-[min(360px,calc(100vw-2rem))] flex-col overflow-hidden rounded-[var(--cp-radius)] border border-line bg-bg text-ink print:hidden"
    >
      <header className="flex items-center justify-between border-b border-line px-4 py-3">
        <div>
          <p className="text-sm font-semibold">CredPronto support</p>
          <p className="text-xs text-ink-muted">Prices and order status. A person steps in when needed.</p>
        </div>
        <button type="button" aria-label="Close chat" onClick={() => setOpen(false)} className="px-1 text-lg leading-none text-ink-muted">
          ×
        </button>
      </header>
      <div className="flex-1 space-y-2 overflow-y-auto px-4 py-3 text-sm" aria-live="polite">
        {lines.length === 0 ? (
          <p className="text-ink-muted">
            Ask about prices, what you need for your case, or your order.
            {orderTokenFrom(pathname) ? " I can see the order on this page." : ""}
          </p>
        ) : null}
        {lines.map((line, index) => (
          <p
            key={index}
            className={`max-w-[88%] whitespace-pre-wrap rounded-[var(--cp-radius)] px-3 py-2 ${line.author === "customer" ? "ml-auto bg-primary text-white" : "bg-bg-muted"}`}
          >
            {line.author === "staff" ? <span className="block text-xs font-semibold">CredPronto team</span> : null}
            {line.body}
          </p>
        ))}
        {pending ? <p className="text-xs text-ink-muted">Checking…</p> : null}
        {error ? (
          <p role="alert" className="text-sm text-[#b42318]">
            {error}
          </p>
        ) : null}
        <div ref={end} />
      </div>
      <form onSubmit={send} className="grid gap-2 border-t border-line p-3">
        {needsEmail ? (
          <input
            type="email"
            aria-label="Your email address"
            placeholder="Your email, so a person can reply"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="h-10 w-full rounded-[var(--cp-radius)] border border-line bg-bg px-3 text-sm outline-none focus:border-primary"
          />
        ) : null}
        <div className="flex gap-2">
          <input
            aria-label="Your question"
            data-testid="support-chat-input"
            placeholder={needsEmail ? "Add your email above, then send" : "Type your question"}
            value={draft}
            maxLength={2000}
            onChange={(event) => setDraft(event.target.value)}
            className="h-10 min-w-0 flex-1 rounded-[var(--cp-radius)] border border-line bg-bg px-3 text-sm outline-none focus:border-primary"
          />
          <button
            type="submit"
            disabled={pending || !draft.trim()}
            className="h-10 rounded-[var(--cp-radius)] border border-transparent bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-hover disabled:opacity-60"
          >
            Send
          </button>
        </div>
      </form>
    </section>
  );
}
