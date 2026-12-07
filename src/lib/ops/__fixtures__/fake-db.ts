import type { Db } from "@/lib/orders/storage";

type Row = Record<string, unknown>;
type Filter = (row: Row) => boolean;

/** Column defaults the real tables set. Only what the tests rely on. */
const DEFAULTS: Record<string, Row> = {
  ops_leads: { stage: "new", score: null, order_id: null, quote_cents: null, contact_id: null },
  ops_approvals: { status: "pending", decided_at: null, decided_by: null, executed_at: null, execution_error: null },
  ops_organizations: { status: "found", do_not_contact: false, score: null },
  ops_contacts: { do_not_contact: false },
  ops_tickets: { stage: "pre_sale", status: "open", resolved_by: null, order_id: null },
  ops_messages: { send_after: null, sent_at: null, error: null, sequence_step: null },
  ops_agent_runs: { status: "running", finished_at: null },
  ops_marketing_pieces: { status: "pending_approval", published_url: null },
};

const CLOCK_COLUMNS: Record<string, string[]> = {
  ops_leads: ["created_at", "updated_at", "stage_changed_at"],
  ops_approvals: ["requested_at"],
  ops_agent_runs: ["started_at"],
  ops_tickets: ["created_at", "updated_at"],
};

const UNIQUE: Record<string, string> = { ops_pipeline_records: "order_id", ops_learning_runs: "week_start", ops_integrations: "id" };

/** contact -> organization is the only embedded read the tested code makes. */
const PARENTS: Record<string, { table: string; key: string }> = {
  ops_organizations: { table: "ops_organizations", key: "organization_id" },
};

class Query implements PromiseLike<{ data: unknown; error: { message: string; code?: string } | null; count?: number }> {
  private filters: Filter[] = [];
  private mode: "select" | "insert" | "update" | "upsert" | "delete" = "select";
  private payload: Row[] = [];
  private patch: Row = {};
  private returning = false;
  private one: "single" | "maybe" | null = null;
  private max: number | null = null;
  private sort: { column: string; ascending: boolean } | null = null;
  private embeds: string[] = [];
  private head = false;

  constructor(
    private readonly store: FakeStore,
    private readonly table: string,
  ) {}

  private use(column: string) {
    this.store.touch(this.table, column);
  }

  select(columns = "*", options?: { head?: boolean }) {
    if (this.mode !== "select") this.returning = true;
    this.head = options?.head === true;
    for (const part of columns.split(/,(?![^(]*\))/)) {
      const name = part.trim();
      const embed = /^(\w+)\(/.exec(name);
      if (embed) this.embeds.push(embed[1]);
      else if (name !== "*") this.use(name);
    }
    return this;
  }
  insert(rows: Row | Row[]) {
    this.mode = "insert";
    this.payload = Array.isArray(rows) ? rows : [rows];
    return this;
  }
  upsert(rows: Row | Row[]) {
    this.mode = "upsert";
    this.payload = Array.isArray(rows) ? rows : [rows];
    return this;
  }
  delete() {
    this.mode = "delete";
    return this;
  }
  is(column: string, value: null) {
    return this.where(column, (found) => found == value);
  }
  /** Compound filters are not modelled. The tests that reach one do not depend on it. */
  or() {
    return this;
  }
  update(patch: Row) {
    this.mode = "update";
    this.patch = patch;
    return this;
  }
  private where(column: string, test: (value: unknown) => boolean) {
    this.use(column);
    this.filters.push((row) => test(row[column]));
    return this;
  }
  eq(column: string, value: unknown) {
    return this.where(column, (found) => String(found).toLowerCase() === String(value).toLowerCase());
  }
  neq(column: string, value: unknown) {
    return this.where(column, (found) => found !== value);
  }
  in(column: string, values: unknown[]) {
    const wanted = values.map((value) => String(value).toLowerCase());
    return this.where(column, (found) => wanted.includes(String(found).toLowerCase()));
  }
  gte(column: string, value: string) {
    return this.where(column, (found) => found != null && String(found) >= value);
  }
  lte(column: string, value: string) {
    return this.where(column, (found) => found != null && String(found) <= value);
  }
  lt(column: string, value: string) {
    return this.where(column, (found) => found != null && String(found) < value);
  }
  not(column: string, operator: string, value: unknown) {
    if (operator !== "is" || value !== null) throw new Error("fake db: only not(col, is, null)");
    return this.where(column, (found) => found != null);
  }
  order(column: string, options?: { ascending?: boolean }) {
    this.sort = { column, ascending: options?.ascending !== false };
    return this;
  }
  limit(count: number) {
    this.max = count;
    return this;
  }
  single() {
    this.one = "single";
    return this;
  }
  maybeSingle() {
    this.one = "maybe";
    return this;
  }

  private run(): { data: unknown; error: { message: string; code?: string } | null; count?: number } {
    const rows = this.store.rows(this.table);
    let result: Row[];
    if (this.mode === "insert" || this.mode === "upsert") {
      result = [];
      for (const input of this.payload) {
        for (const column of Object.keys(input)) this.use(column);
        const unique = UNIQUE[this.table];
        const clash = unique ? rows.find((row) => row[unique] === input[unique]) : undefined;
        if (clash && this.mode === "insert") return { data: null, error: { message: "duplicate key", code: "23505" } };
        if (clash) {
          Object.assign(clash, input);
          result.push(clash);
          continue;
        }
        const now = this.store.now();
        const row: Row = { ...(input.id === undefined ? { id: this.store.nextId() } : {}), created_at: now, ...DEFAULTS[this.table] };
        for (const column of CLOCK_COLUMNS[this.table] ?? []) row[column] = now;
        Object.assign(row, input);
        rows.push(row);
        result.push(row);
      }
    } else {
      result = rows.filter((row) => this.filters.every((filter) => filter(row)));
      if (this.mode === "delete") {
        for (const row of result) rows.splice(rows.indexOf(row), 1);
      }
      if (this.mode === "update") {
        for (const column of Object.keys(this.patch)) this.use(column);
        for (const row of result) Object.assign(row, this.patch);
      }
    }
    if (this.sort) {
      const { column, ascending } = this.sort;
      result = [...result].sort((a, b) => String(a[column]).localeCompare(String(b[column])) * (ascending ? 1 : -1));
    }
    if (this.max != null) result = result.slice(0, this.max);
    const out = result.map((row) => {
      const copy: Row = { ...row };
      for (const embed of this.embeds) {
        const parent = PARENTS[embed];
        // An embed with no mapping keeps whatever the seeded row already nests.
        if (parent) copy[embed] = this.store.rows(parent.table).find((item) => item.id === row[parent.key]) ?? null;
        else if (!(embed in copy)) copy[embed] = null;
      }
      return copy;
    });
    if (this.head) return { data: null, error: null, count: out.length };
    if (this.mode !== "select" && !this.returning) return { data: null, error: null };
    if (this.one === "single") {
      return out.length === 1 ? { data: out[0], error: null } : { data: null, error: { message: "expected one row" } };
    }
    if (this.one === "maybe") return { data: out[0] ?? null, error: null };
    return { data: out, error: null };
  }

  then<A, B>(resolve?: ((value: ReturnType<Query["run"]>) => A | PromiseLike<A>) | null, reject?: ((reason: unknown) => B | PromiseLike<B>) | null) {
    return Promise.resolve().then(() => this.run()).then(resolve, reject);
  }
}

export class FakeStore {
  private tables = new Map<string, Row[]>();
  private counter = 0;
  private clock = new Date("2026-12-06T22:45:00.000Z").getTime();
  /** Every table and column the code under test touched. */
  readonly used = new Map<string, Set<string>>();

  touch(table: string, column: string) {
    const set = this.used.get(table) ?? new Set<string>();
    set.add(column);
    this.used.set(table, set);
  }
  rows(table: string): Row[] {
    const found = this.tables.get(table);
    if (found) return found;
    const created: Row[] = [];
    this.tables.set(table, created);
    return created;
  }
  seed(table: string, rows: Row[]) {
    this.rows(table).push(...rows);
  }
  /** Each write lands one second after the last, so ordering by time is stable. */
  now(): string {
    this.clock += 1000;
    return new Date(this.clock).toISOString();
  }
  nextId(): string {
    this.counter += 1;
    return `00000000-0000-4000-8000-${String(this.counter).padStart(12, "0")}`;
  }
  get db(): Db {
    return { from: (table: string) => new Query(this, table) } as unknown as Db;
  }
}
