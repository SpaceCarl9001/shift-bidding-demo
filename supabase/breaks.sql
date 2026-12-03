-- Net staffing settings for Optimize breaks (Apply to Assembled tab, api/breaks.js): per LOB, which
-- Assembled forecasts make up its workload and how fast they must be answered. Required staff per
-- 15 minutes is worked out from these with Erlang C (lib/breaks.js).
-- Run after rls-policies.sql: Supabase Dashboard > SQL Editor > New query > paste > Run.
-- Safe to re-run. Runs as one transaction: if anything errors, nothing is changed.
--
-- channels: [{ "channel": "phone" | "chat" | "email" | "sms" | "social", "queue_id": "<Assembled queue>",
--              "aht_seconds": 360, "concurrency": 1 }, ...]; each row's required staff is added up.
-- All admins can read these; changing them needs the "push" permission (Push to Assembled).

begin;

create table if not exists public.break_settings (
  lob text primary key,
  channels jsonb not null default '[]'::jsonb,
  sl_target numeric not null default 0.8 check (sl_target > 0 and sl_target < 1),
  sl_seconds integer not null default 60 check (sl_seconds between 1 and 3600),
  updated_at timestamptz not null default now(),
  updated_by text default lower(auth.jwt() ->> 'email')
);

alter table public.break_settings enable row level security;

do $$
declare p record;
begin
  for p in select policyname from pg_policies where schemaname = 'public' and tablename = 'break_settings'
  loop
    execute format('drop policy %I on public.break_settings', p.policyname);
  end loop;
end $$;

create policy "admins read break settings" on public.break_settings
  for select to authenticated using (is_admin());
create policy "pushers manage break settings" on public.break_settings
  for all to authenticated using (has_perm('push')) with check (has_perm('push'));

commit;
