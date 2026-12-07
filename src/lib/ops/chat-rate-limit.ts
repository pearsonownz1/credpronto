const WINDOW_MS = 10 * 60 * 1000;
const MAX_HITS = 20;

const hits = new Map<string, number[]>();

export function resetChatRateLimit(): void {
  hits.clear();
}

/** Twenty chat messages per IP in a ten-minute window. */
export function allowChat(ip: string, now = Date.now()): boolean {
  const key = ip.trim() || "unknown";
  const recent = (hits.get(key) ?? []).filter((at) => now - at < WINDOW_MS);
  if (recent.length >= MAX_HITS) {
    hits.set(key, recent);
    return false;
  }
  recent.push(now);
  hits.set(key, recent);
  return true;
}
