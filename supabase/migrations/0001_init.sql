-- Basil & Brass RSVP Agent: initial schema (PRD s7).
-- RLS is enabled with NO policies: only the service-role key (server-side) can access.

create table if not exists events (
  id uuid primary key default gen_random_uuid(),
  event_id text not null,
  event_name text not null,
  venue_capacity int not null check (venue_capacity > 0),
  host_email text not null,
  reminder_gap_minutes int not null check (reminder_gap_minutes > 0),
  rsvp_window_minutes int not null check (rsvp_window_minutes > 0),
  status text not null default 'active' check (status in ('active','closing','closed','superseded')),
  uploaded_at timestamptz not null default now(),
  t0 timestamptz,
  closes_at timestamptz,
  closed_at timestamptz,
  lock_owner text,
  lock_until timestamptz,
  last_tick_at timestamptz,
  inbound_cursor text,
  warnings jsonb not null default '[]'::jsonb,
  replaces uuid references events(id),
  replaced_by uuid references events(id)
);
-- FR-9: at most one open run per event_id
create unique index if not exists events_one_open_per_event_id
  on events (event_id) where status in ('active','closing');
create index if not exists events_status_idx on events (status);
create index if not exists events_event_uploaded_idx on events (event_id, uploaded_at desc);

create table if not exists guests (
  id uuid primary key default gen_random_uuid(),
  event_run_id uuid not null references events(id) on delete cascade,
  guest_id text not null,
  sheet_order int not null,
  name text not null default '',
  email text not null,
  vip boolean not null default false,
  rsvp_state text not null default 'NOT_INVITED'
    check (rsvp_state in ('NOT_INVITED','INVITED','CLARIFYING','ATTENDING','DECLINED','OPTED_OUT','UNCLEAR_FINAL')),
  party_size int,
  dietary jsonb not null default '[]'::jsonb,
  reminder_count int not null default 0 check (reminder_count between 0 and 2),
  clarification_sent boolean not null default false,
  decline_ack_sent boolean not null default false,
  reply_count int not null default 0,
  reply_mail_count int not null default 0,
  invited_at timestamptz,
  first_reply_at timestamptz,
  last_reply_at timestamptz,
  seat_rank_ts timestamptz,
  reason text not null default '',
  final_status text check (final_status in ('ATTENDING','DECLINED','WAITLISTED','NO_REPLY')),
  final_seats int,
  email_bounced boolean not null default false,
  closed_notice_sent boolean not null default false,
  version int not null default 0
);
create unique index if not exists guests_run_guest_uq on guests (event_run_id, guest_id);
create unique index if not exists guests_run_email_uq on guests (event_run_id, lower(email));
create index if not exists guests_email_idx on guests (lower(email));

create table if not exists inbound_messages (
  id uuid primary key default gen_random_uuid(),
  provider_message_id text not null unique,
  webhook_event_id text unique,
  thread_id text,
  event_run_id uuid references events(id) on delete set null,
  guest_row_id uuid references guests(id) on delete set null,
  from_email text,
  subject text,
  raw_text text,
  clean_text text,
  headers jsonb,
  received_at timestamptz not null default now(),
  processing_status text not null default 'pending' check (processing_status in ('pending','processed','ignored','error')),
  ignore_reason text,
  parse_source text,
  parse_result jsonb,
  created_at timestamptz not null default now()
);
create index if not exists inbound_status_idx on inbound_messages (processing_status, received_at);
create index if not exists inbound_run_idx on inbound_messages (event_run_id, received_at);
create index if not exists inbound_from_idx on inbound_messages (from_email);

create table if not exists email_log (
  id uuid primary key default gen_random_uuid(),
  event_run_id uuid references events(id) on delete cascade, -- null for pre-event mail (upload_error)
  guest_row_id uuid references guests(id) on delete set null,
  recipient text not null,
  kind text not null,
  seq int not null default 1,
  idem_key text not null,
  subject text not null,
  body text not null,
  status text not null default 'queued' check (status in ('queued','sending','sent','failed','suppressed')),
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  lease_until timestamptz,
  provider_message_id text,
  provider_thread_id text,
  error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
-- The core "never send twice" guarantee.
create unique index if not exists email_log_idem_uq on email_log (idem_key);
create index if not exists email_log_run_idx on email_log (event_run_id, created_at);
create index if not exists email_log_due_idx on email_log (status, next_attempt_at);
create index if not exists email_log_sent_idx on email_log (sent_at);
create index if not exists email_log_thread_idx on email_log (provider_thread_id);

create table if not exists system_log (
  id bigserial primary key,
  ts timestamptz not null default now(),
  level text not null default 'info',
  source text not null,
  event_run_id uuid,
  message text not null,
  detail jsonb
);
create index if not exists system_log_ts_idx on system_log (ts desc);

alter table events enable row level security;
alter table guests enable row level security;
alter table inbound_messages enable row level security;
alter table email_log enable row level security;
alter table system_log enable row level security;

-- Atomic create (+ optional guarded replace, FR-9a G6). A unique_violation (23505)
-- from the open-run index surfaces to the caller as 'event_active'.
create or replace function create_event_with_guests(p_event jsonb, p_guests jsonb, p_replace_of uuid default null)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  new_id uuid;
begin
  if p_replace_of is not null then
    update events set status = 'superseded' where id = p_replace_of and status = 'active';
    if not found then
      raise exception 'replace_target_not_active';
    end if;
    update email_log set status = 'suppressed'
      where event_run_id = p_replace_of and status in ('queued','failed');
  end if;

  insert into events (event_id, event_name, venue_capacity, host_email,
                      reminder_gap_minutes, rsvp_window_minutes, warnings, replaces)
  values (p_event->>'event_id', p_event->>'event_name', (p_event->>'venue_capacity')::int,
          p_event->>'host_email', (p_event->>'reminder_gap_minutes')::int,
          (p_event->>'rsvp_window_minutes')::int,
          coalesce(p_event->'warnings', '[]'::jsonb), p_replace_of)
  returning id into new_id;

  insert into guests (event_run_id, guest_id, sheet_order, name, email, vip)
  select new_id, g->>'guest_id', (g->>'sheet_order')::int, coalesce(g->>'name',''),
         lower(g->>'email'), coalesce((g->>'vip')::boolean, false)
  from jsonb_array_elements(p_guests) g;

  if p_replace_of is not null then
    update events set replaced_by = new_id where id = p_replace_of;
  end if;
  return new_id;
end;
$$;

revoke all on function create_event_with_guests(jsonb, jsonb, uuid) from public, anon, authenticated;

-- Newer Supabase projects do not auto-grant new tables to the API roles. The app only uses the
-- service_role (secret) key server-side; anon/authenticated intentionally get nothing.
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;
