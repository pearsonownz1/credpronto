import { runWeeklyLearning } from "@/lib/ops/jobs";
import { json, run } from "@/lib/orders/http";
import { serviceDb } from "@/lib/orders/storage";
import { cronAuthorized } from "@/lib/orders/translation-watch";

export const maxDuration = 300;

/** Sunday night in Pacific time (Monday 06:00 UTC): the weekly learning counts. */
export async function GET(request: Request) {
  if (!cronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return json({ error: "Unauthorized" }, 401);
  }
  return run(async () => json(await runWeeklyLearning(serviceDb())));
}
