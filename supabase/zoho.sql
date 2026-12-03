-- Apply to Zoho (api/zoho.js, lib/zoho.js): which Zoho employee each agent is. Zoho's Employee list
-- (form Employee_Schedule_Update in time-tracker) only has names, usually with middle names, so
-- the app suggests a match and an admin confirms it once; the confirmed name is kept here.
-- Run after rls-policies.sql: Supabase Dashboard > SQL Editor > New query > paste > Run.
-- Safe to re-run. Runs as one transaction: if anything errors, nothing is changed.
-- All admins can read these; changing them needs the "push" permission.

begin;

create table if not exists public.zoho_names (
  agent_id bigint primary key references public.agents (id) on delete cascade,
  zoho_name text not null,
  saved_at timestamptz not null default now(),
  saved_by text default lower(auth.jwt() ->> 'email')
);

alter table public.zoho_names enable row level security;

do $$
declare p record;
begin
  for p in select policyname from pg_policies where schemaname = 'public' and tablename = 'zoho_names'
  loop
    execute format('drop policy %I on public.zoho_names', p.policyname);
  end loop;
end $$;

create policy "admins read zoho names" on public.zoho_names
  for select to authenticated using (is_admin());
create policy "pushers manage zoho names" on public.zoho_names
  for all to authenticated using (has_perm('push')) with check (has_perm('push'));

commit;
