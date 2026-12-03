-- Starting a new shift bid for a LOB while its current schedule stays in use.
-- Run once after swaps.sql, shift-trades.sql and manual-assignments.sql: Supabase Dashboard >
-- SQL Editor > New query > paste this whole file > Run. Safe to re-run. Runs as one transaction.
-- Then re-run swaps.sql, coaching.sql, save-functions.sql, manual-assignments.sql and
-- rls-policies.sql, which use what this file adds.
--
-- The app holds one bid per LOB: its shift shells, rankings, auto assign results (assignments)
-- and a published flag. The assignments are also the record of each agent's current schedule,
-- which day swaps, the coach page and the agent page work from. start_new_bid(lob) clears the old
-- bid for the next one without losing that record:
--   - each agent's pushed shift is kept in previous_assignments as their current schedule;
--   - the LOB's shells are set aside (shift_shells.archived_at): hidden from the shells list,
--     the agents' bid page, auto assign and manual seats, but kept, because the current schedule
--     and past swaps and trades point at them;
--   - rankings, submit times, the bid window, auto assign results and manual assignments are
--     cleared, the results are unpublished, pending trades are cancelled and the trade window
--     is removed (trades in the new bid are on the new results);
--   - day swaps keep going on the current schedule.
-- Apply to Assembled then removes an agent's previous_assignments row once their new shift is in
-- Assembled, so day swaps move over to the new schedule agent by agent.

begin;

alter table public.shift_shells add column if not exists archived_at timestamptz;

create table if not exists public.previous_assignments (
  agent_id bigint primary key references public.agents (id) on delete cascade,
  lob text not null,                 -- the LOB of the bid this shift came from (its shell's LOB)
  shift_id bigint not null references public.shift_shells (id),
  pushed_at timestamptz,             -- when it was put in Assembled
  archived_at timestamptz not null default now()
);

alter table public.previous_assignments enable row level security;

do $$
declare p record;
begin
  for p in select policyname from pg_policies where schemaname = 'public' and tablename = 'previous_assignments'
  loop
    execute format('drop policy %I on public.previous_assignments', p.policyname);
  end loop;
end $$;

-- Admins read it; only start_new_bid() and the server (Apply to Assembled) write it.
create policy "admins read previous assignments" on public.previous_assignments
  for select to authenticated using (is_admin());

-- The shell an agent works now: their assigned shift once it is in Assembled, otherwise the shift
-- kept from before a new bid, otherwise their assigned shift (results not pushed yet, no new bid).
-- Without a new bid this is simply their assigned shift, as before.
create or replace function public.current_shift_id(p_agent_id bigint) returns bigint
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select x.shift_id from assignments x where x.agent_id = p_agent_id and x.pushed_at is not null
      order by x.pushed_at desc limit 1),
    (select p.shift_id from previous_assignments p where p.agent_id = p_agent_id),
    (select x.shift_id from assignments x where x.agent_id = p_agent_id order by x.id limit 1));
$$;

-- True when the agent's current shift is in Assembled (day swaps can be approved).
create or replace function public.current_shift_pushed(p_agent_id bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from assignments where agent_id = p_agent_id and pushed_at is not null)
      or exists (select 1 from previous_assignments where agent_id = p_agent_id);
$$;

-- True while a new bid is running for the LOB: some of its agents still work a shift kept from
-- before it.
create or replace function public.lob_in_new_bid(p_lob text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from previous_assignments p join agents a on a.id = p.agent_id where a.lob = p_lob);
$$;

-- Day swaps work on the current schedule: open once the LOB's results are published, and all
-- through a new bid (its new results stay unpublished until the admin is ready).
create or replace function public.day_swaps_live(p_lob text) returns boolean
language sql stable security definer set search_path = public as $$
  select lob_published(p_lob) or lob_in_new_bid(p_lob);
$$;

-- Clears the LOB's bid for the next one (see the top of this file). Returns what it did.
create or replace function public.start_new_bid(p_lob text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_shells bigint[];
  v_kept int; v_rankings int; v_results int; v_manual int; v_trades int; v_submitted int;
begin
  -- Runs as the owner (it changes several tables), so it checks the permissions itself.
  if not (has_perm('shells') and has_perm('windows') and has_perm('assign')) then
    raise exception 'Starting a new bid needs the Shift shells, Bid & trade windows and Auto assign permissions.'
      using errcode = '42501';
  end if;
  if p_lob like '% Coaches' then
    raise exception 'Coach bids start over with Reset on the Coaches tab.';
  end if;
  select array_agg(id) into v_shells from shift_shells where lob = p_lob and archived_at is null;
  if v_shells is null then
    raise exception '% has no shift shells to set aside. Add the new shells and open a bid window instead.', p_lob;
  end if;
  -- One new bid at a time per LOB: the shells table is locked so two admins cannot run it together.
  perform 1 from shift_shells where id = any (v_shells) for update;

  -- 1. Shifts already in Assembled stay as each agent's current schedule. An agent who still has
  --    one from an earlier new bid keeps it unless this bid's shift was pushed after it.
  insert into previous_assignments (agent_id, lob, shift_id, pushed_at)
  select distinct on (x.agent_id) x.agent_id, p_lob, x.shift_id, x.pushed_at
    from assignments x
   where x.shift_id = any (v_shells) and x.pushed_at is not null
   order by x.agent_id, x.pushed_at desc
  on conflict (agent_id) do update
    set lob = excluded.lob, shift_id = excluded.shift_id, pushed_at = excluded.pushed_at, archived_at = now();
  get diagnostics v_kept = row_count;

  -- 2. Trades waiting on the old results can no longer go through; the new bid has its own window.
  update shift_trades
     set status = 'cancelled', decided_at = now(),
         admin_note = concat_ws(' ', nullif(admin_note, ''), format('Cancelled: a new %s bid started.', p_lob))
   where lob = p_lob and status in ('pending_partner', 'pending_admin');
  get diagnostics v_trades = row_count;
  delete from swap_windows where lob = p_lob and kind = 'trade';

  -- 3. The old bid: rankings and submit times, results, manual seats, window and publishing.
  delete from bids2 where shift_id = any (v_shells);
  get diagnostics v_rankings = row_count;
  update agents set bid_submitted_at = null where lob = p_lob and bid_submitted_at is not null;
  get diagnostics v_submitted = row_count;
  delete from manual_assignments where shift_id = any (v_shells);
  get diagnostics v_manual = row_count;
  delete from assignments where shift_id = any (v_shells);
  get diagnostics v_results = row_count;
  delete from bid_windows where lob = p_lob;
  delete from published_results where lob = p_lob;

  -- 4. Set the old shells aside.
  update shift_shells set archived_at = now() where id = any (v_shells);

  insert into app_settings (key, value) values ('new_bid_started:' || p_lob, now()::text)
  on conflict (key) do update set value = excluded.value;

  return jsonb_build_object('lob', p_lob, 'shells', array_length(v_shells, 1), 'kept', v_kept,
    'rankings', v_rankings, 'submitted', v_submitted, 'results', v_results, 'manual', v_manual, 'trades', v_trades);
end $$;

revoke execute on function
  public.current_shift_id(bigint), public.current_shift_pushed(bigint), public.lob_in_new_bid(text),
  public.day_swaps_live(text), public.start_new_bid(text)
from anon, public;
grant execute on function
  public.current_shift_id(bigint), public.current_shift_pushed(bigint), public.lob_in_new_bid(text),
  public.day_swaps_live(text), public.start_new_bid(text)
to authenticated;

commit;
