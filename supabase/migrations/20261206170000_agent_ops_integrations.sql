-- Agent Ops integrations: stored keys, Shippo labels, Google Ads daily numbers, and cart leads.
-- Apply separately. This file is not run by the app. It adds tables and widens three check
-- constraints on the ops_ tables. It does not touch the order tables.

-- ---------------------------------------------------------------------------
-- Integration settings. secrets is AES-256-GCM ciphertext written by the server.
-- No policy for anon or authenticated: only the service role reads this table, so a staff
-- session cannot read a stored key back through the Data API.
-- ---------------------------------------------------------------------------

create table public.ops_integrations (
  id text primary key,
  config jsonb not null default '{}'::jsonb,
  secrets text,
  tested_at timestamptz,
  test_ok boolean,
  test_message text,
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  constraint ops_integrations_id_chk check (id ~ '^[a-z_]{2,40}$')
);

comment on table public.ops_integrations is
  'One row per connected service. secrets is encrypted. Service role only.';

alter table public.ops_integrations enable row level security;
revoke all on table public.ops_integrations from public, anon, authenticated;
grant select, insert, update, delete on table public.ops_integrations to service_role;

-- ---------------------------------------------------------------------------
-- Labels bought through Shippo.
-- ---------------------------------------------------------------------------

create table public.ops_shipments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id) on delete cascade,
  provider text not null default 'shippo',
  transaction_id text not null,
  carrier text not null,
  service text,
  amount_cents integer,
  tracking_number text,
  tracking_url text,
  label_url text,
  tracking_status text,
  tracking_detail text,
  tracking_checked_at timestamptz,
  delivered_at timestamptz,
  bought_by uuid references auth.users (id) on delete set null,
  bought_by_name text,
  created_at timestamptz not null default now(),
  constraint ops_shipments_transaction_key unique (transaction_id),
  constraint ops_shipments_amount_chk check (amount_cents is null or amount_cents >= 0)
);

comment on table public.ops_shipments is
  'One purchased label. bought_by_name and created_at record who bought it and when.';

create index ops_shipments_order_idx on public.ops_shipments (order_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Google Ads daily numbers.
-- ---------------------------------------------------------------------------

create table public.ops_ad_days (
  day date not null,
  source text not null,
  impressions bigint not null default 0,
  clicks bigint not null default 0,
  cost_cents bigint not null default 0,
  fetched_at timestamptz not null default now(),
  constraint ops_ad_days_pkey primary key (day, source),
  constraint ops_ad_days_source_chk check (source in ('google_ads'))
);

do $$
declare
  t text;
begin
  foreach t in array array['ops_shipments', 'ops_ad_days']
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

-- ---------------------------------------------------------------------------
-- Cart leads: a card appears when someone starts an order and has not paid.
-- ---------------------------------------------------------------------------

alter table public.ops_leads drop constraint ops_leads_source_chk;
alter table public.ops_leads
  add constraint ops_leads_source_chk check (source in ('form', 'chat', 'outbound', 'manual', 'cart'));

-- One card per started order.
create unique index ops_leads_cart_order_idx on public.ops_leads (order_id) where source = 'cart';

alter table public.ops_messages drop constraint ops_messages_purpose_chk;
alter table public.ops_messages
  add constraint ops_messages_purpose_chk check (purpose in ('outreach', 'quote', 'sequence', 'reply', 'cart_reminder'));

alter table public.ops_approvals drop constraint ops_approvals_kind_chk;
alter table public.ops_approvals
  add constraint ops_approvals_kind_chk check (
    kind in ('outreach_message', 'quote', 'sequence', 'target_list', 'marketing_piece', 'cart_reminder')
  );

-- A Google Business post that went out through the API.
alter table public.ops_marketing_pieces drop constraint ops_marketing_pieces_status_chk;
alter table public.ops_marketing_pieces
  add constraint ops_marketing_pieces_status_chk check (
    status in ('pending_approval', 'approved', 'sent_back', 'ready', 'published', 'posted')
  );
