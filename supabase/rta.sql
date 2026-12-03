-- RTA group and RTA Schedule. Run after rls-policies.sql (and the other files): Supabase Dashboard >
-- SQL Editor > New query > paste > Run. Safe to re-run. Runs as one transaction: if anything errors,
-- nothing is changed. Then: npm run check:rta
--
-- The RTA team is its own bid group, "RTA", which works like any LOB (people, shift shells, manual
-- assignment, auto assign, results, later a bid window). Only admins with the new "rta" permission can
-- change anything in it; everyone else can view. "rta" is needed on top of the usual permission
-- (e.g. "shells" and "rta" to change an RTA shell), so nothing changes for the other LOBs.
-- The lock is a set of triggers, so it also holds inside the save functions. The server (service
-- key) and the SQL Editor pass it; the server's own endpoints check "rta" themselves.
--
-- The RTA Schedule page keeps each person's role, row order and the shell it shows (rta_people), and
-- the one-day changes and notes on top of it (rta_day_changes).
begin;

-- ---- the "rta" permission, for the owner only --------------------------------------------------------
alter table public.admins drop constraint if exists admins_known_permissions;
alter table public.admins add constraint admins_known_permissions
  check (permissions <@ array['roster', 'shells', 'windows', 'assign', 'swaps', 'push', 'manual', 'admins', 'rta']::text[]);
update public.admins set permissions = permissions || array['rta']
 where email = 'owner@example.com' and not ('rta' = any (permissions));

-- True when this change may touch the RTA group: not the RTA group, the server or SQL Editor, or an
-- admin with "rta".
create or replace function public.rta_write_ok(p_lob text) returns boolean
language sql stable security definer set search_path = public as $$
  select p_lob is distinct from 'RTA'
      or coalesce(auth.jwt() ->> 'role', '') = 'service_role'
      or nullif(current_setting('request.jwt.claims', true), '') is null
      or has_perm('rta');
$$;

-- Only "rta" holders can give "rta", take it away or rename a row that has it, and nobody can take
-- away their own.
create or replace function public.rta_admin_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_me text := lower(auth.jwt() ->> 'email');
  v_had boolean := false;
  v_has boolean := false;
begin
  if tg_op in ('UPDATE', 'DELETE') then v_had := coalesce('rta' = any (old.permissions), false); end if;
  if tg_op in ('INSERT', 'UPDATE') then v_has := coalesce('rta' = any (new.permissions), false); end if;
  if v_had <> v_has and not rta_write_ok('RTA') then
    raise exception 'Only admins with the RTA permission can give or take it.' using errcode = '42501';
  end if;
  -- Renaming a row that has "rta" would hand it to another login.
  if tg_op = 'UPDATE' and v_had and old.email is distinct from new.email and not rta_write_ok('RTA') then
    raise exception 'Only admins with the RTA permission can give or take it.' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and v_me is not null and old.email = v_me and v_had and not v_has then
    raise exception 'You cannot take away your own RTA permission.';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
drop trigger if exists rta_admin_guard on public.admins;
create trigger rta_admin_guard before insert or update or delete on public.admins
  for each row execute function public.rta_admin_guard();

-- ---- the lock on the RTA group ---------------------------------------------------------------------
-- tg_argv[0] says how to find the row's LOB: 'lob' (its own lob column), 'agent' (its agent's LOB) or
-- 'agent_shell' (its agent's or its shell's LOB). Checked before and after the change, so nobody
-- without "rta" can move a row into or out of the RTA group either. An agent may still save their own
-- bids: their own bids2 rows, and bid_submitted_at on their own agents row (replace_my_bids).
create or replace function public.rta_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_me text := lower(auth.jwt() ->> 'email');
  v_mode text := tg_argv[0];
  v_old jsonb := null;
  v_new jsonb := null;
  v_rows jsonb[];
  v_touch boolean := false;
  x jsonb;
begin
  if tg_op in ('UPDATE', 'DELETE') then v_old := to_jsonb(old); end if;
  if tg_op in ('INSERT', 'UPDATE') then v_new := to_jsonb(new); end if;
  v_rows := array_remove(array[v_old, v_new], null);
  foreach x in array v_rows loop
    if v_mode = 'lob' then
      -- coalesce: an empty lob (e.g. the rank import's upsert) is not RTA; null here would lock it.
      v_touch := v_touch or coalesce((x ->> 'lob') = 'RTA', false);
    else
      v_touch := v_touch or exists (select 1 from agents a where a.id = (x ->> 'agent_id')::bigint and a.lob = 'RTA');
      if v_mode = 'agent_shell' then
        v_touch := v_touch or exists (select 1 from shift_shells s where s.id = (x ->> 'shift_id')::bigint and s.lob = 'RTA');
      end if;
    end if;
  end loop;
  if not v_touch or rta_write_ok('RTA') then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  -- An agent's own bids.
  if tg_table_name = 'bids2' and v_me is not null and not exists (
       select 1 from unnest(v_rows) r
        where not exists (select 1 from agents a where a.id = (r ->> 'agent_id')::bigint and a.email = v_me)) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  -- (v_old ->> 'email'), not old.email: the whole condition is prepared against this table's row type.
  if tg_table_name = 'agents' and tg_op = 'UPDATE' and v_me is not null and (v_old ->> 'email') = v_me
     and (v_new - 'bid_submitted_at') = (v_old - 'bid_submitted_at') then
    return new;
  end if;
  raise exception 'Only admins with the RTA permission can change the RTA group.' using errcode = '42501';
end $$;

do $$
declare t text; m text;
begin
  for t, m in select * from (values
      ('agents', 'lob'), ('shift_shells', 'lob'), ('bid_windows', 'lob'), ('published_results', 'lob'),
      ('swap_windows', 'lob'), ('break_settings', 'lob'), ('coaches', 'lob'), ('coach_lob_settings', 'lob'),
      ('shift_trades', 'lob'), ('swap_requests', 'lob'), ('previous_assignments', 'lob'),
      ('assignments', 'agent_shell'), ('manual_assignments', 'agent_shell'), ('bids2', 'agent_shell'),
      ('coach_assignments', 'agent')) v(t, m)
  loop
    if to_regclass('public.' || t) is not null then
      execute format('drop trigger if exists rta_guard on public.%I', t);
      execute format('create trigger rta_guard before insert or update or delete on public.%I for each row execute function public.rta_guard(%L)', t, m);
    end if;
  end loop;
end $$;

-- ---- the RTA Schedule page ---------------------------------------------------------------------------
create table if not exists public.rta_people (
  agent_id bigint primary key references public.agents (id) on delete cascade,
  role text,                                              -- "RTA Lead", "RTA"; empty shows "RTA"
  sort_order integer,                                     -- row order; empty sorts last, by name
  shift_id bigint references public.shift_shells (id),    -- the shell the schedule shows ("Use these results")
  updated_at timestamptz not null default now()
);
create table if not exists public.rta_day_changes (
  agent_id bigint not null references public.agents (id) on delete cascade,
  date date not null,                                     -- ET calendar day
  kind text,                                              -- RD, VL, HDVL, A, RDOT, HDRDOT, HOURS; empty = just a note
  start_local text,                                       -- "HH:MM" ET, for HOURS (optional for RDOT/HDRDOT)
  end_local text,
  note text,
  updated_by text default lower(auth.jwt() ->> 'email'),
  updated_at timestamptz not null default now(),
  primary key (agent_id, date)
);
-- Day kinds: A is absent or sick leave. A day can also carry just a note on the usual shift (kind empty).
alter table public.rta_day_changes alter column kind drop not null;
alter table public.rta_day_changes drop constraint if exists rta_day_changes_kind_check;
alter table public.rta_day_changes add constraint rta_day_changes_kind_check
  check (kind in ('RD', 'VL', 'HDVL', 'A', 'RDOT', 'HDRDOT', 'HOURS'));
alter table public.rta_day_changes drop constraint if exists rta_day_changes_kind_or_note;
alter table public.rta_day_changes add constraint rta_day_changes_kind_or_note
  check (kind is not null or nullif(trim(note), '') is not null);

alter table public.rta_people enable row level security;
alter table public.rta_day_changes enable row level security;

do $$
declare t text; p record;
begin
  foreach t in array array['rta_people', 'rta_day_changes'] loop
    for p in select policyname from pg_policies where schemaname = 'public' and tablename = t loop
      execute format('drop policy %I on public.%I', p.policyname, t);
    end loop;
    execute format('create policy "admins read %s" on public.%I for select to authenticated using (is_admin())', t, t);
    execute format('create policy "rta admins add %s" on public.%I for insert to authenticated with check (has_perm(''rta''))', t, t);
    execute format('create policy "rta admins change %s" on public.%I for update to authenticated using (has_perm(''rta'')) with check (has_perm(''rta''))', t, t);
    execute format('create policy "rta admins remove %s" on public.%I for delete to authenticated using (has_perm(''rta''))', t, t);
  end loop;
end $$;

-- ---- Requests from the RTAs themselves ----------------------------------------------------------------
-- Anyone in the RTA group can ask for a change on their own day (VL, A, RDOT...). It waits as a request
-- until an admin with "rta" approves it (which writes the day change) or denies it. Requests are only
-- written through the functions below; every admin can read them, and a requester their own.
create table if not exists public.rta_requests (
  id bigint generated by default as identity primary key,
  agent_id bigint not null references public.agents (id) on delete cascade,
  date date not null,                                     -- ET calendar day
  kind text not null check (kind in ('RD', 'VL', 'HDVL', 'A', 'RDOT', 'HDRDOT', 'HOURS')),
  start_local text,
  end_local text,
  note text,
  status text not null default 'pending' check (status in ('pending', 'approved', 'denied', 'cancelled')),
  requested_by text not null default lower(auth.jwt() ->> 'email'),
  requested_at timestamptz not null default now(),
  decided_by text,
  decided_at timestamptz,
  decision_note text
);
create unique index if not exists rta_requests_one_pending on public.rta_requests (agent_id, date) where status = 'pending';
alter table public.rta_requests enable row level security;
do $$
declare p record;
begin
  for p in select policyname from pg_policies where schemaname = 'public' and tablename = 'rta_requests' loop
    execute format('drop policy %I on public.rta_requests', p.policyname);
  end loop;
end $$;
create policy "admins and requesters read rta requests" on public.rta_requests
  for select to authenticated using (is_admin() or requested_by = lower(auth.jwt() ->> 'email'));

-- Asks for a change on the caller's own day. A newer request for the same day replaces their older one.
create or replace function public.request_rta_day(p_date date, p_kind text, p_start text default null, p_end text default null, p_note text default null)
returns bigint
language plpgsql security definer set search_path = public as $$
declare
  v_me text := lower(auth.jwt() ->> 'email');
  v_agent bigint;
  v_id bigint;
begin
  select id into v_agent from agents where lower(email) = v_me and lob = 'RTA' and not excluded limit 1;
  if v_agent is null then
    raise exception 'Only people in the RTA group can request a change on the RTA Schedule.' using errcode = '42501';
  end if;
  if p_date is null or p_kind is null or p_kind not in ('RD', 'VL', 'HDVL', 'A', 'RDOT', 'HDRDOT', 'HOURS') then
    raise exception 'Pick a day and what to request.';
  end if;
  if p_kind = 'HOURS' and (nullif(trim(coalesce(p_start, '')), '') is null or nullif(trim(coalesce(p_end, '')), '') is null) then
    raise exception 'Pick a start and an end time.';
  end if;
  update rta_requests set status = 'cancelled', decided_by = v_me, decided_at = now()
   where agent_id = v_agent and date = p_date and status = 'pending';
  insert into rta_requests (agent_id, date, kind, start_local, end_local, note, requested_by)
  values (v_agent, p_date, p_kind, nullif(trim(coalesce(p_start, '')), ''), nullif(trim(coalesce(p_end, '')), ''),
          nullif(trim(coalesce(p_note, '')), ''), v_me)
  returning id into v_id;
  return v_id;
end $$;

-- The requester takes back their own request while it is still waiting.
create or replace function public.cancel_rta_request(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  update rta_requests set status = 'cancelled', decided_by = lower(auth.jwt() ->> 'email'), decided_at = now()
   where id = p_id and status = 'pending' and requested_by = lower(auth.jwt() ->> 'email');
  if not found then raise exception 'That request is not waiting any more.'; end if;
end $$;

-- An "rta" admin approves (the day change is written; the request's note becomes the day's note) or denies.
create or replace function public.decide_rta_request(p_id bigint, p_approve boolean, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_me text := lower(auth.jwt() ->> 'email');
  r rta_requests%rowtype;
begin
  if not has_perm('rta') then
    raise exception 'Only admins with the RTA permission can approve or deny RTA requests.' using errcode = '42501';
  end if;
  select * into r from rta_requests where id = p_id for update;
  if r.id is null or r.status <> 'pending' then raise exception 'That request is not waiting any more.'; end if;
  if p_approve then
    insert into rta_day_changes (agent_id, date, kind, start_local, end_local, note, updated_by, updated_at)
    values (r.agent_id, r.date, r.kind, r.start_local, r.end_local, r.note, v_me, now())
    on conflict (agent_id, date) do update
      set kind = excluded.kind, start_local = excluded.start_local, end_local = excluded.end_local,
          note = coalesce(excluded.note, rta_day_changes.note), updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  end if;
  update rta_requests set status = case when p_approve then 'approved' else 'denied' end,
         decided_by = v_me, decided_at = now(), decision_note = nullif(trim(coalesce(p_note, '')), '')
   where id = p_id;
end $$;

revoke execute on function public.request_rta_day(date, text, text, text, text), public.cancel_rta_request(bigint),
  public.decide_rta_request(bigint, boolean, text) from anon, public;
grant execute on function public.request_rta_day(date, text, text, text, text), public.cancel_rta_request(bigint),
  public.decide_rta_request(bigint, boolean, text) to authenticated;

revoke execute on function public.rta_write_ok(text) from anon;

commit;
