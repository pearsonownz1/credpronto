import { Suspense } from "react";
import { connection } from "next/server";
import { IntegrationSettings } from "@/components/ops/integration-settings";
import { isMockMode } from "@/lib/account/session";
import type { IntegrationView } from "@/lib/ops/integration-catalog";
import { integrationViews } from "@/lib/ops/integrations";
import { reportedError } from "@/lib/orders/http";
import { requireStaff } from "@/lib/orders/staff";

export const instant = false;

export default function AdminSettingsPage() {
  return (
    <Suspense fallback={<p className="text-sm text-ink-muted">Loading settings…</p>}>
      <Settings />
    </Suspense>
  );
}

async function Settings() {
  let views: { tables: boolean; items: IntegrationView[] };
  try {
    if (isMockMode()) {
      await connection();
      views = { tables: false, items: [] };
    } else {
      const staff = await requireStaff();
      views = await integrationViews(staff.db);
    }
  } catch (error) {
    return (
      <p role="alert" className="text-sm text-[#b45309]">
        Settings could not load: {reportedError(error)}
      </p>
    );
  }
  return <IntegrationSettings views={views.items} tables={views.tables} />;
}
