import { after } from "next/server";
import { getAccount, isMockMode } from "@/lib/account/session";
import { parseAction, performAction } from "@/lib/ops/actions";
import { OpsTablesMissingError } from "@/lib/ops/store";
import { HttpError } from "@/lib/orders/errors";
import { json, run } from "@/lib/orders/http";
import { requireStaff } from "@/lib/orders/staff";

export const maxDuration = 300;

export async function POST(request: Request) {
  return run(async () => {
    if (isMockMode()) {
      const account = await getAccount();
      if (!account) return json({ error: "Sign in required" }, 401);
      if (!account.isAdmin) return json({ error: "Staff access required" }, 403);
      return json({ error: "Mock mode has no database, so nothing can be changed." }, 503);
    }
    const staff = await requireStaff();
    const action = parseAction(await request.json().catch(() => null));
    try {
      const result = await performAction(staff.db, action, {
        userId: staff.userId,
        name: staff.email?.trim() || "Staff",
      });
      const later = result.later;
      if (later) {
        after(async () => {
          try {
            await later();
          } catch (error) {
            console.error(`ops follow-on failed: ${error instanceof Error ? error.message : "unknown"}`);
          }
        });
      }
      return json({ ok: true, message: result.message, ...(result.data !== undefined ? { data: result.data } : {}) });
    } catch (error) {
      if (error instanceof OpsTablesMissingError) throw new HttpError(error.message, 503);
      throw error;
    }
  });
}
