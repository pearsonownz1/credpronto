import { getAccount, isMockMode } from "@/lib/account/session";
import { emptyOpsState, loadOpsState } from "@/lib/ops/load";
import { json, run } from "@/lib/orders/http";
import { requireStaff } from "@/lib/orders/staff";

export async function GET() {
  return run(async () => {
    if (isMockMode()) {
      const account = await getAccount();
      if (!account) return json({ error: "Sign in required" }, 401);
      if (!account.isAdmin) return json({ error: "Staff access required" }, 403);
      return json(emptyOpsState());
    }
    const staff = await requireStaff();
    return json(await loadOpsState(staff.db));
  });
}
