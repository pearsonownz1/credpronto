"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EVENT_FILTERS, eventMatchesFilter, isSectionId, SECTION_GROUPS, SECTIONS, sectionById, type EventFilterId, type SectionId } from "@/lib/ops/sections";
import type { OpsState } from "@/lib/ops/types";
import { Overview } from "./overview";
import { DeskContext, EventRow, Icon, sectionStyle, type Desk } from "./parts";
import { Recipe, Roster } from "./recipe";
import {
  CorrectionsSection,
  InboundSection,
  LearningSection,
  MarketingSection,
  OrdersSection,
  OutboundSection,
  QaSection,
  ShippingSection,
  SupportSection,
  TranslationSection,
} from "./sections";
import "./ops.css";

const POLL_MS = 8000;

type Tab = "live" | "agents" | "recipe";

function readHash(): { tab: Tab; section: SectionId } {
  if (typeof window === "undefined") return { tab: "live", section: "overview" };
  const [first, second] = window.location.hash.replace(/^#/, "").split("/");
  const tab: Tab = first === "agents" || first === "recipe" ? first : "live";
  return { tab, section: isSectionId(second) ? second : "overview" };
}

function SectionView({ section, onOpen }: { section: SectionId; onOpen: (section: SectionId) => void }) {
  switch (section) {
    case "marketing":
      return <MarketingSection />;
    case "sales_in":
      return <InboundSection />;
    case "sales_out":
      return <OutboundSection />;
    case "orders":
      return <OrdersSection />;
    case "production":
      return <TranslationSection />;
    case "qa":
      return <QaSection />;
    case "shipping":
      return <ShippingSection />;
    case "support":
      return <SupportSection />;
    case "corrections":
      return <CorrectionsSection />;
    case "learning":
      return <LearningSection />;
    default:
      return <Overview onOpen={onOpen} />;
  }
}

export function OpsDesk({ initial, operator }: { initial: OpsState; operator: string }) {
  const [state, setState] = useState(initial);
  const [tab, setTab] = useState<Tab>("live");
  const [section, setSection] = useState<SectionId>("overview");
  const [filter, setFilter] = useState<EventFilterId>("all");
  const [query, setQuery] = useState("");
  const [live, setLive] = useState(true);
  const [follow, setFollow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ text: string; bad: boolean } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [feedOpen, setFeedOpen] = useState(false);
  const [offline, setOffline] = useState(false);
  const [syncedAt, setSyncedAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  const [seenAt, setSeenAt] = useState(() => initial.events[0]?.t ?? "");
  const known = useRef(new Set(initial.events.map((event) => event.id)));
  const [freshIds, setFreshIds] = useState<ReadonlySet<string>>(() => new Set());
  const searchRef = useRef<HTMLInputElement>(null);
  const running = useRef<string>("");

  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/admin/ops/state", { cache: "no-store", headers: { accept: "application/json" } });
      if (!response.ok) throw new Error(String(response.status));
      const next = (await response.json()) as OpsState;
      setFreshIds(new Set(next.events.filter((event) => !known.current.has(event.id)).map((event) => event.id)));
      for (const event of next.events) known.current.add(event.id);
      setState(next);
      setOffline(false);
      setSyncedAt(Date.now());
    } catch {
      setOffline(true);
    }
  }, []);

  // The address remembers the tab and section, so a link opens the same view.
  useEffect(() => {
    const apply = () => {
      const next = readHash();
      setTab(next.tab);
      setSection(next.section);
    };
    apply();
    window.addEventListener("hashchange", apply);
    return () => window.removeEventListener("hashchange", apply);
  }, []);

  const open = useCallback((nextTab: Tab, nextSection: SectionId) => {
    setTab(nextTab);
    setSection(nextSection);
    setMenuOpen(false);
    const hash = nextTab === "live" ? (nextSection === "overview" ? "" : `#live/${nextSection}`) : `#${nextTab}`;
    window.history.replaceState(null, "", `${window.location.pathname}${hash}`);
  }, []);

  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [live, refresh]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 6000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // Follow the run: jump to the section where an agent has just started working.
  useEffect(() => {
    const active = SECTIONS.find((item) => item.id !== "overview" && state.sections[item.id].status === "running");
    const key = active?.id ?? "";
    if (follow && key && key !== running.current && tab === "live") open("live", active!.id);
    running.current = key;
  }, [state, follow, tab, open]);

  const run = useCallback(
    async (action: Record<string, unknown>) => {
      setBusy(true);
      try {
        const response = await fetch("/api/admin/ops/actions", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify(action),
        });
        const body = (await response.json().catch(() => null)) as { message?: string; error?: string; data?: unknown } | null;
        setToast({ text: body?.message ?? body?.error ?? (response.ok ? "Done." : "That did not work."), bad: !response.ok });
        await refresh();
        return { ok: response.ok, data: body?.data };
      } catch {
        setToast({ text: "Could not reach the server. Nothing was changed.", bad: true });
        return { ok: false, data: undefined };
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );
  const act = useCallback(async (action: Record<string, unknown>) => (await run(action)).ok, [run]);

  const desk = useMemo<Desk>(() => ({ state, act, run, busy, go: (id) => open("live", id) }), [state, act, run, busy, open]);

  const current = tab === "recipe" ? { ...sectionById("overview"), label: "Recipe", purpose: "The whole flow as a diagram" } : tab === "agents" ? { ...sectionById("overview"), label: "Agents", purpose: "Every agent, its status and its last action" } : sectionById(section);
  const events = state.events.filter((event) => eventMatchesFilter(event, filter));
  const unread = state.events.filter((event) => event.t > seenAt).length;
  const needsPerson = state.sections.overview.needsPerson;
  const visible = SECTIONS.filter((item) => item.label.toLowerCase().includes(query.trim().toLowerCase()));
  const health = offline
    ? { tone: "bad", text: "Can't reach the server" }
    : !state.setup.tables
      ? { tone: "warn", text: "Agent Ops tables missing" }
      : !state.setup.ai
        ? { tone: "warn", text: "AI model not configured" }
        : !state.setup.email
          ? { tone: "warn", text: "Email not configured" }
          : { tone: "ok", text: "All systems normal" };
  const synced = Math.max(0, Math.round((now - syncedAt) / 1000));
  const running0 = state.sections[section]?.status === "running" && tab === "live";

  function openFeed(nextFilter?: EventFilterId) {
    if (nextFilter) setFilter(nextFilter);
    setFeedOpen(true);
    setSeenAt(state.events[0]?.t ?? seenAt);
  }

  return (
    <DeskContext.Provider value={desk}>
      <div className="ops" style={sectionStyle(current.id)} data-testid="ops-desk">
        <nav className="ops-rail" aria-label="Desk shortcuts">
          <a className="ops-logo" href="/admin" title="Back to the admin pages" style={{ color: "#fff", textDecoration: "none" }}>
            C
          </a>
          <button type="button" className="ops-rail-btn" title="Overview" aria-label="Overview" aria-pressed={tab === "live" && section === "overview"} onClick={() => open("live", "overview")}>
            <Icon name="overview" size={17} />
          </button>
          <button type="button" className="ops-rail-btn" title="Search sections" aria-label="Search sections" onClick={() => searchRef.current?.focus()}>
            <Icon name="search" size={17} />
          </button>
          <button type="button" className="ops-rail-btn" title="Needs a person" aria-label={`Needs a person: ${needsPerson}`} aria-pressed={filter === "people"} onClick={() => openFeed("people")}>
            <Icon name="bell" size={17} />
            {needsPerson > 0 ? <span className="ops-badge">{needsPerson > 99 ? "99+" : needsPerson}</span> : null}
          </button>
          <button type="button" className="ops-rail-btn" title="Recipe" aria-label="Recipe" aria-pressed={tab === "recipe"} onClick={() => open("recipe", section)}>
            <Icon name="recipe" size={17} />
          </button>
          <button type="button" className="ops-rail-btn" title="Agents" aria-label="Agents" aria-pressed={tab === "agents"} onClick={() => open("agents", section)}>
            <Icon name="agent" size={17} />
          </button>
          <a className="ops-rail-btn" style={{ marginTop: "auto" }} href="/admin/settings" title="Settings and integrations" aria-label="Settings and integrations">
            <Icon name="settings" size={17} />
          </a>
          <span className="ops-avatar" style={{ marginTop: 6 }} title={operator}>
            {operator.slice(0, 2).toUpperCase()}
          </span>
        </nav>

        <aside className={`ops-side${menuOpen ? " open" : ""}`} aria-label="Sections">
          <div className="ops-side-head">
            <div className="ops-side-title">CredPronto Agent Ops</div>
            <div className="ops-side-sub">Live operations desk</div>
          </div>
          <label className="ops-search">
            <Icon name="search" size={13} />
            <input ref={searchRef} placeholder="Search sections" aria-label="Search sections" value={query} onChange={(event) => setQuery(event.target.value)} />
          </label>
          <div className="ops-nav">
            {[null, ...SECTION_GROUPS].map((group) => {
              const items = visible.filter((item) => item.group === group);
              if (items.length === 0) return null;
              return (
                <div key={group ?? "top"}>
                  {group ? <div className="ops-nav-group">{group}</div> : null}
                  {items.map((item) => {
                    const info = state.sections[item.id];
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className="ops-nav-item"
                        style={sectionStyle(item.id)}
                        aria-current={tab === "live" && section === item.id}
                        onClick={() => open("live", item.id)}
                        title={item.countLabel && info.count != null ? `${info.count} ${item.countLabel}` : item.purpose}
                      >
                        <Icon name={item.id} />
                        <span>{item.label}</span>
                        {item.id !== "overview" ? <span className="ops-nav-count">{info.count ?? "—"}</span> : <span className="ops-nav-count" />}
                        <span className={`ops-dot ${info.status === "running" ? "run" : info.needsPerson > 0 && item.id !== "overview" ? "wait" : ""}`} />
                      </button>
                    );
                  })}
                </div>
              );
            })}
            {"recipe".includes(query.trim().toLowerCase()) ? (
              <button type="button" className="ops-nav-item" aria-current={tab === "recipe"} onClick={() => open("recipe", section)}>
                <Icon name="recipe" />
                <span>Recipe</span>
                <span className="ops-nav-count" />
                <span className="ops-dot" />
              </button>
            ) : null}
          </div>
        </aside>

        <main className="ops-main">
          <header className="ops-top">
            <div className="ops-top-row">
              <button type="button" className="ops-icon-btn" aria-label="Open the section menu" data-testid="ops-menu" onClick={() => setMenuOpen(true)}>
                <Icon name="menu" size={17} />
              </button>
              <div className="ops-grow">
                <h1 className="ops-title">
                  <Icon name={tab === "recipe" ? "recipe" : tab === "agents" ? "agent" : current.id} size={17} />
                  {current.label}
                  {running0 ? <span className="ops-pill run">Running</span> : null}
                </h1>
                <p className="ops-desc">{current.purpose}</p>
              </div>
              <div className="ops-top-actions">
                <button type="button" className="ops-icon-btn" aria-label={`Open live events, ${unread} unread`} data-testid="ops-feed-button" onClick={() => openFeed()}>
                  <Icon name="activity" size={17} />
                  {unread > 0 ? <span className="ops-badge">{unread > 99 ? "99+" : unread}</span> : null}
                </button>
                <button type="button" className="ops-btn ghost ops-hide-phone" onClick={() => void refresh()}>
                  Refresh
                </button>
              </div>
            </div>
            <div className="ops-tabs" role="tablist">
              {(["live", "agents", "recipe"] as const).map((item) => (
                <button key={item} type="button" role="tab" className="ops-tab" aria-selected={tab === item} onClick={() => open(item, section)}>
                  {item === "live" ? "Live" : item === "agents" ? "Agents" : "Recipe"}
                </button>
              ))}
              <button type="button" className="ops-chip" aria-pressed={follow} onClick={() => setFollow((value) => !value)} title="Jump to the section where an agent has just started working">
                Follow the run
              </button>
            </div>
          </header>
          <button type="button" className="ops-ticker" onClick={() => openFeed()} aria-label="Open live events">
            <span className={`ops-live${live ? "" : " paused"}`}>{live ? "LIVE" : "PAUSED"}</span>
            <span>{state.events[0] ? `${state.events[0].who} · ${state.events[0].text}` : "No events yet"}</span>
          </button>
          <div className="ops-scroll">
            {tab === "recipe" ? <Recipe /> : tab === "agents" ? <Roster /> : <SectionView section={section} onOpen={(id) => open("live", id)} />}
          </div>
        </main>

        <aside className={`ops-events${feedOpen ? " open" : ""}`} aria-label="Live events">
          <div className="ops-events-head">
            <span className="ops-kicker">Live events</span>
            <span className={`ops-live ops-right${live ? "" : " paused"}`}>{live ? "LIVE" : "PAUSED"}</span>
            <button type="button" className="ops-icon-btn" style={{ width: 26, height: 26 }} aria-label="Close live events" onClick={() => setFeedOpen(false)}>
              <Icon name="close" size={13} />
            </button>
          </div>
          <div className="ops-events-filter">
            <select className="ops-select" aria-label="Filter events" value={filter} onChange={(event) => setFilter(event.target.value as EventFilterId)}>
              {EVENT_FILTERS.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </div>
          {events.length === 0 ? (
            <p className="ops-empty" style={{ margin: "0 14px" }}>
              {state.events.length === 0 ? "Nothing has happened in the last day. Events appear here as agents, staff and customers act." : "No events match this filter."}
            </p>
          ) : (
            <ul className="ops-feed" data-testid="ops-feed">
              {events.map((event) => (
                <EventRow key={event.id} event={event} fresh={freshIds.has(event.id)} />
              ))}
            </ul>
          )}
        </aside>

        <button type="button" className={`ops-scrim${menuOpen || feedOpen ? " open" : ""}`} aria-label="Close" onClick={() => { setMenuOpen(false); setFeedOpen(false); }} />

        <footer className="ops-status">
          <span className={health.tone}>
            ● <span className="ops-hide-phone">{health.text}</span>
          </span>
          <span>
            <b>{state.status.agentsOnline}</b> of {state.status.agentsTotal} agents online
          </span>
          <span>
            <b>{state.status.eventsPerMinute}</b> events/min
          </span>
          <span className="ops-hide-phone">
            Last sync <b>{synced < 5 ? "just now" : `${synced}s ago`}</b>
          </span>
          <span className="ops-hide-phone">Live data · {state.setup.ai ? `Model ${state.setup.model}` : "AI model not configured"}</span>
          <button type="button" role="switch" aria-checked={live} className="ops-switch" onClick={() => setLive((value) => !value)}>
            <i />
            Live feed
          </button>
        </footer>

        {toast ? (
          <div className={`ops-toast${toast.bad ? " bad" : ""}`} role="status">
            {toast.text}
          </div>
        ) : null}
      </div>
    </DeskContext.Provider>
  );
}
