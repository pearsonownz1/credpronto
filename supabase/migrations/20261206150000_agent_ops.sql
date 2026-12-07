-- Agent Ops: the operations desk at /admin/ops.
-- Apply separately. This file is not run by the app. It does not modify existing tables or rows.
--
-- Every table here is staff-only. The desk reads and writes through the service role after the
-- staff check, the same as the other /api/admin routes. Public routes (the contact form and the
-- support chat) write through the service role and never read these tables back to a visitor.
--
-- Until this file is applied the desk still loads. It shows the order sections from the existing
-- tables and reports that the Agent Ops tables are missing.

-- ---------------------------------------------------------------------------
-- Leads: the CRM board (New lead, Contacted, Opportunity, Won).
-- ---------------------------------------------------------------------------

create table public.ops_organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  kind text not null default 'other',
  website text,
  score integer,
  score_reason text,
  status text not null default 'found',
  do_not_contact boolean not null default false,
  created_at timestamptz not null default now(),
  constraint ops_organizations_name_chk check (char_length(btrim(name)) between 1 and 200),
  constraint ops_organizations_kind_chk check (kind in ('law_firm', 'university', 'attorney', 'other')),
  constraint ops_organizations_status_chk check (status in ('found', 'scored', 'kept', 'dropped')),
  constraint ops_organizations_score_chk check (score is null or score between 0 and 100)
);

comment on table public.ops_organizations is
  'Outbound prospects. kept means staff approved the organization for outreach.';

create table public.ops_contacts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.ops_organizations (id) on delete cascade,
  name text not null,
  role text,
  email citext,
  phone text,
  do_not_contact boolean not null default false,
  created_at timestamptz not null default now(),
  constraint ops_contacts_name_chk check (char_length(btrim(name)) between 1 and 200)
);

create index ops_contacts_organization_idx on public.ops_contacts (organization_id);

create table public.ops_leads (
  id uuid primary key default gen_random_uuid(),
  source text not null,
  stage text not null default 'new',
  name text not null,
  email citext,
  phone text,
  company text,
  need text,
  service text,
  score integer,
  score_reason text,
  came_from text,
  contact_id uuid references public.ops_contacts (id) on delete set null,
  order_id uuid references public.orders (id) on delete set null,
  quote_cents integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  stage_changed_at timestamptz not null default now(),
  constraint ops_leads_source_chk check (source in ('form', 'chat', 'outbound', 'manual')),
  constraint ops_leads_stage_chk check (stage in ('new', 'contacted', 'opportunity', 'won', 'lost')),
  constraint ops_leads_name_chk check (char_length(btrim(name)) between 1 and 200),
  constraint ops_leads_score_chk check (score is null or score between 0 and 100),
  constraint ops_leads_quote_chk check (quote_cents is null or quote_cents >= 0)
);

comment on table public.ops_leads is
  'CRM cards. A card moves only when the matching agent step has finished and, where required, staff approved it.';

create index ops_leads_stage_idx on public.ops_leads (stage, created_at desc);
create index ops_leads_email_idx on public.ops_leads (email);

-- ---------------------------------------------------------------------------
-- Support tickets.
-- ---------------------------------------------------------------------------

create table public.ops_tickets (
  id uuid primary key default gen_random_uuid(),
  stage text not null default 'pre_sale',
  status text not null default 'open',
  resolved_by text,
  name text,
  email citext,
  order_id uuid references public.orders (id) on delete set null,
  subject text not null,
  escalation_reason text,
  confidence numeric(4, 3),
  -- SHA-256 of the browser chat session id. The raw id stays in the visitor's browser.
  session_hash text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ops_tickets_stage_chk check (stage in ('pre_sale', 'in_progress', 'after_delivery')),
  constraint ops_tickets_status_chk check (status in ('open', 'escalated', 'solved')),
  constraint ops_tickets_resolved_by_chk check (resolved_by is null or resolved_by in ('agent', 'person')),
  constraint ops_tickets_confidence_chk check (confidence is null or (confidence >= 0 and confidence <= 1)),
  constraint ops_tickets_session_hash_chk check (session_hash is null or session_hash ~ '^[0-9a-f]{64}$')
);

create index ops_tickets_status_idx on public.ops_tickets (status, updated_at desc);
create unique index ops_tickets_session_idx on public.ops_tickets (session_hash) where session_hash is not null;

create table public.ops_ticket_messages (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.ops_tickets (id) on delete cascade,
  author text not null,
  body text not null,
  created_at timestamptz not null default now(),
  constraint ops_ticket_messages_author_chk check (author in ('customer', 'agent', 'staff')),
  constraint ops_ticket_messages_body_chk check (char_length(btrim(body)) between 1 and 5000)
);

create index ops_ticket_messages_ticket_idx on public.ops_ticket_messages (ticket_id, created_at);

-- ---------------------------------------------------------------------------
-- Marketing pieces.
-- ---------------------------------------------------------------------------

create table public.ops_marketing_pieces (
  id uuid primary key default gen_random_uuid(),
  channel text not null,
  title text not null,
  body text not null,
  status text not null default 'pending_approval',
  parent_id uuid references public.ops_marketing_pieces (id) on delete set null,
  published_url text,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  constraint ops_marketing_pieces_channel_chk check (
    channel in ('blog', 'x', 'linkedin', 'facebook', 'instagram', 'newsletter', 'video', 'google_business', 'keywords')
  ),
  constraint ops_marketing_pieces_status_chk check (
    status in ('pending_approval', 'approved', 'sent_back', 'ready', 'published')
  ),
  constraint ops_marketing_pieces_published_chk check (status <> 'published' or published_at is not null)
);

create index ops_marketing_pieces_created_idx on public.ops_marketing_pieces (created_at desc);

-- ---------------------------------------------------------------------------
-- Agent runs.
-- ---------------------------------------------------------------------------

create table public.ops_agent_runs (
  id uuid primary key default gen_random_uuid(),
  agent_id text not null,
  section text not null,
  trigger text not null,
  status text not null default 'running',
  progress integer not null default 0,
  summary text,
  error text,
  model text,
  input_tokens integer,
  output_tokens integer,
  lead_id uuid references public.ops_leads (id) on delete set null,
  order_id uuid references public.orders (id) on delete set null,
  ticket_id uuid references public.ops_tickets (id) on delete set null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  constraint ops_agent_runs_status_chk check (status in ('running', 'waiting', 'done', 'failed')),
  constraint ops_agent_runs_progress_chk check (progress between 0 and 100),
  constraint ops_agent_runs_finished_chk check (status in ('running', 'waiting') or finished_at is not null)
);

comment on table public.ops_agent_runs is
  'One row per agent execution. waiting means the output is held for a staff approval.';

create index ops_agent_runs_started_idx on public.ops_agent_runs (started_at desc);
create index ops_agent_runs_agent_idx on public.ops_agent_runs (agent_id, started_at desc);

-- ---------------------------------------------------------------------------
-- Messages: outreach, quotes, sequences.
-- ---------------------------------------------------------------------------

create table public.ops_messages (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid references public.ops_leads (id) on delete cascade,
  contact_id uuid references public.ops_contacts (id) on delete set null,
  channel text not null,
  direction text not null,
  purpose text not null default 'outreach',
  subject text,
  body text not null,
  status text not null,
  sequence_step integer,
  send_after timestamptz,
  sent_at timestamptz,
  error text,
  created_at timestamptz not null default now(),
  constraint ops_messages_channel_chk check (channel in ('email', 'sms', 'linkedin')),
  constraint ops_messages_direction_chk check (direction in ('out', 'in')),
  constraint ops_messages_purpose_chk check (purpose in ('outreach', 'quote', 'sequence', 'reply')),
  constraint ops_messages_status_chk check (
    status in ('pending_approval', 'approved', 'sent', 'failed', 'sent_back', 'by_hand', 'cancelled', 'received')
  ),
  constraint ops_messages_step_chk check (sequence_step is null or sequence_step between 1 and 3),
  constraint ops_messages_sent_chk check (status <> 'sent' or sent_at is not null)
);

comment on column public.ops_messages.status is
  'Nothing leaves while pending_approval. by_hand is a step staff do themselves (a LinkedIn note).';

create index ops_messages_lead_idx on public.ops_messages (lead_id, created_at);
create index ops_messages_due_idx on public.ops_messages (send_after) where status = 'approved';

-- ---------------------------------------------------------------------------
-- Approvals: every human gate, and the audit log of who decided what and when.
-- ---------------------------------------------------------------------------

create table public.ops_approvals (
  id uuid primary key default gen_random_uuid(),
  kind text not null,
  section text not null,
  agent_id text not null,
  title text not null,
  summary text,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending',
  requested_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references auth.users (id) on delete restrict,
  decided_by_name text,
  note text,
  executed_at timestamptz,
  execution_error text,
  run_id uuid references public.ops_agent_runs (id) on delete set null,
  lead_id uuid references public.ops_leads (id) on delete cascade,
  ticket_id uuid references public.ops_tickets (id) on delete cascade,
  piece_id uuid references public.ops_marketing_pieces (id) on delete cascade,
  organization_id uuid references public.ops_organizations (id) on delete cascade,
  constraint ops_approvals_kind_chk check (
    kind in ('outreach_message', 'quote', 'sequence', 'target_list', 'marketing_piece')
  ),
  constraint ops_approvals_status_chk check (status in ('pending', 'approved', 'sent_back')),
  -- A decision always names the person and the time. A pending row names neither.
  constraint ops_approvals_decision_chk check (
    (status = 'pending' and decided_at is null and decided_by is null)
    or (status <> 'pending' and decided_at is not null and decided_by is not null and decided_by_name is not null)
  )
);

comment on table public.ops_approvals is
  'Human gates. The gated work runs only after status is approved. Decided rows are the audit log and are not edited.';

create index ops_approvals_pending_idx on public.ops_approvals (requested_at) where status = 'pending';
create index ops_approvals_decided_idx on public.ops_approvals (decided_at desc) where status <> 'pending';

-- ---------------------------------------------------------------------------
-- Intake records and weekly learning runs.
-- ---------------------------------------------------------------------------

create table public.ops_pipeline_records (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id) on delete cascade,
  lane text not null,
  created_at timestamptz not null default now(),
  constraint ops_pipeline_records_order_key unique (order_id),
  constraint ops_pipeline_records_lane_chk check (lane in ('translation', 'evaluation', 'letter'))
);

create table public.ops_learning_runs (
  id uuid primary key default gen_random_uuid(),
  week_start date not null,
  stats jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint ops_learning_runs_week_key unique (week_start)
);

comment on table public.ops_learning_runs is
  'Weekly counts only: approvals, corrections, staff edits, turnaround, where paying customers came from. No personal details.';

-- ---------------------------------------------------------------------------
-- Events: the live feed.
-- ---------------------------------------------------------------------------

create table public.ops_events (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  section text not null,
  actor text not null,
  kind text not null,
  text text not null,
  action text,
  actor_id uuid references auth.users (id) on delete set null,
  order_id uuid references public.orders (id) on delete set null,
  lead_id uuid references public.ops_leads (id) on delete set null,
  ticket_id uuid references public.ops_tickets (id) on delete set null,
  constraint ops_events_section_chk check (
    section in (
      'overview', 'marketing', 'sales_in', 'sales_out', 'orders', 'production',
      'qa', 'shipping', 'support', 'corrections', 'learning'
    )
  ),
  constraint ops_events_kind_chk check (kind in ('agent', 'human', 'customer')),
  constraint ops_events_text_chk check (char_length(btrim(text)) between 1 and 500)
);

comment on table public.ops_events is
  'One readable line per thing that happened. Do not put order tokens, card data, or document text in text.';

create index ops_events_created_idx on public.ops_events (created_at desc);

-- ---------------------------------------------------------------------------
-- Access: staff only, like every other application table.
-- ---------------------------------------------------------------------------

do $$
declare
  t text;
begin
  foreach t in array array[
    'ops_organizations', 'ops_contacts', 'ops_leads', 'ops_tickets', 'ops_ticket_messages',
    'ops_marketing_pieces', 'ops_agent_runs', 'ops_messages', 'ops_approvals',
    'ops_pipeline_records', 'ops_learning_runs', 'ops_events'
  ]
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format(
      'create policy staff_all on public.%I for all to authenticated using ((select private.is_staff())) with check ((select private.is_staff()))',
      t
    );
    execute format('revoke all on table public.%I from public, anon', t);
    execute format('grant select, insert, update, delete on table public.%I to authenticated, service_role', t);
  end loop;
end
$$;
