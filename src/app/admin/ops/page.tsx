import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { OpsDesk } from "@/components/ops/desk";
import { getAccount, isMockMode } from "@/lib/account/session";
import { emptyOpsState, loadOpsState } from "@/lib/ops/load";
import type { OpsState } from "@/lib/ops/types";
import { reportedError } from "@/lib/orders/http";
import { requireStaff } from "@/lib/orders/staff";

export const metadata: Metadata = { title: "Agent Ops · CredPronto" };

export const instant = false;

export default function AgentOpsPage() {
  return (
    <Suspense fallback={<p className="text-sm text-ink-muted">Loading the operations desk…</p>}>
      <Desk />
    </Suspense>
  );
}

async function Desk() {
  const account = await getAccount();
  let state: OpsState;
  try {
    if (isMockMode()) {
      await connection();
      state = emptyOpsState();
    } else {
      const staff = await requireStaff();
      state = await loadOpsState(staff.db);
    }
  } catch (error) {
    return (
      <p role="alert" className="text-sm text-[#b45309]">
        The operations desk could not load: {reportedError(error)}
      </p>
    );
  }
  return <OpsDesk initial={state} operator={account?.name ?? "Staff"} />;
}
