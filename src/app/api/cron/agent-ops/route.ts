import { runIntakeTick } from "@/lib/ops/jobs";
import { json, run } from "@/lib/orders/http";
import { serviceDb } from "@/lib/orders/storage";
import { cronAuthorized } from "@/lib/orders/translation-watch";

export const maxDuration = 300;

/** Every five minutes: intake for new paid orders, paid leads move to Won, due follow-ups go out. */
export async function GET(request: Request) {
  if (!cronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return json({ error: "Unauthorized" }, 401);
  }
  return run(async () => json(await runIntakeTick(serviceDb())));
}
