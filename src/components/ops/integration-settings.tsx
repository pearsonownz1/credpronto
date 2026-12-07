"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { INTEGRATIONS, type Integration, type IntegrationView } from "@/lib/ops/integration-catalog";
import "./ops.css";

type Notice = { text: string; bad: boolean } | null;

function Card({ item, view, disabled }: { item: Integration; view: IntegrationView | undefined; disabled: boolean }) {
  const router = useRouter();
  const [values, setValues] = useState<Record<string, string>>(() => ({ ...(view?.config ?? {}) }));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);

  async function send(action: Record<string, unknown>) {
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch("/api/admin/ops/actions", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(action),
      });
      const body = (await response.json().catch(() => null)) as { message?: string; error?: string } | null;
      const text = body?.message ?? body?.error ?? (response.ok ? "Done." : "That did not work.");
      setNotice({ text, bad: !response.ok || /check failed/i.test(text) });
      if (response.ok) {
        // Typed keys are cleared from the page once they are stored.
        setValues((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !item.fields.find((field) => field.key === key)?.secret)));
        router.refresh();
      }
    } catch {
      setNotice({ text: "Could not reach the server. Nothing was saved.", bad: true });
    } finally {
      setBusy(false);
    }
  }

  const status = !item.available
    ? { text: "Not built yet", tone: "off" }
    : !view?.configured
      ? { text: "Not set up", tone: "" }
      : view.testOk === false
        ? { text: "Check failed", tone: "bad" }
        : { text: item.testable && view.testOk ? "Connected" : "Saved", tone: "free" };

  return (
    <section className="ops-card" data-testid={`integration-${item.id}`}>
      <div className="ops-card-head" style={{ flexWrap: "wrap" }}>
        <h3 className="ops-h">{item.name}</h3>
        <span className={`ops-pill ${status.tone}`}>{status.text}</span>
        <span className="ops-pill ops-right">{item.group}</span>
      </div>
      <p className="ops-mute">{item.enables}</p>
      {item.where ? <p className="ops-dim" style={{ marginTop: 4 }}>{item.where}</p> : null}
      {view?.testMessage ? (
        <p className={view.testOk === false ? "ops-notice" : "ops-dim"} style={{ marginTop: 8 }}>
          Last check: {view.testMessage}
        </p>
      ) : null}
      {item.available ? (
        <form
          className="ops-form"
          style={{ marginTop: 10 }}
          autoComplete="off"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            void send({ action: "save_integration", id: item.id, values });
          }}
        >
          <div className="ops-form-row" style={{ alignItems: "start" }}>
            {item.fields.map((field) => (
              <label className="ops-field" key={field.key}>
                <span>
                  {field.label}
                  {field.required ? " *" : ""}
                </span>
                {field.options ? (
                  <select className="ops-select" value={values[field.key] ?? ""} onChange={(event) => setValues({ ...values, [field.key]: event.target.value })}>
                    <option value="">Choose one</option>
                    {field.options.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    className="ops-input"
                    type={field.secret ? "password" : "text"}
                    autoComplete={field.secret ? "new-password" : "off"}
                    value={values[field.key] ?? ""}
                    placeholder={field.secret && view?.keys[field.key] ? `Stored (${view.keys[field.key]}). Leave blank to keep it.` : field.placeholder}
                    onChange={(event) => setValues({ ...values, [field.key]: event.target.value })}
                  />
                )}
                {field.help ? <small className="ops-dim">{field.help}</small> : null}
              </label>
            ))}
          </div>
          <div className="ops-approval-actions">
            <button type="submit" className="ops-btn small" disabled={busy || disabled}>
              {item.testable ? "Save and check" : "Save"}
            </button>
            {item.testable && view?.configured ? (
              <button type="button" className="ops-btn small ghost" disabled={busy || disabled} onClick={() => send({ action: "test_integration", id: item.id })}>
                Check again
              </button>
            ) : null}
            {view?.configured || Object.keys(view?.keys ?? {}).length > 0 ? (
              <button type="button" className="ops-btn small ghost" disabled={busy || disabled} onClick={() => send({ action: "remove_integration", id: item.id })}>
                Remove
              </button>
            ) : null}
          </div>
        </form>
      ) : null}
      {notice ? (
        <p role="status" className={notice.bad ? "ops-notice" : "ops-dim"} style={{ marginTop: 8 }}>
          {notice.text}
        </p>
      ) : null}
    </section>
  );
}

export function IntegrationSettings({ views, tables }: { views: IntegrationView[]; tables: boolean }) {
  return (
    <div className="ops-page ops-stack" data-testid="integration-settings">
      <div>
        <h1 className="ops-title" style={{ fontSize: 22 }}>
          Settings
        </h1>
        <p className="ops-mute">
          Connect the services the Agent Ops desk uses. Keys are encrypted before they are stored and are never shown again. Only staff can
          open this page.
        </p>
      </div>
      {!tables ? (
        <p className="ops-notice" data-testid="integration-tables-missing">
          <strong>Settings cannot be saved yet.</strong> The database needs the migration <code>20261206170000_agent_ops_integrations.sql</code>.
        </p>
      ) : null}
      {INTEGRATIONS.map((item) => (
        <Card key={item.id} item={item} view={views.find((view) => view.id === item.id)} disabled={!tables} />
      ))}
    </div>
  );
}
