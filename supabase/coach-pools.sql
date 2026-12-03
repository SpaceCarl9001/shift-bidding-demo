-- Shared coaching: LOBs that coach together (Escalations and Escalations US with Service Recovery).
-- APPLY AT PUSH TIME, together with the app code that ships the Team Lead page. Locally the app
-- works without it; this only lets coaches and agents of the other LOBs in a pool see their groups.
--
-- The pools come from app_settings "lob_coaching" (lib/teamLead.js), a JSON text value:
--   { "Service Recovery": { "lead": "…", "with": ["Escalations", "Escalations US"], "by": "…", "at": "…" } }
-- With no such setting every LOB is a pool of one, so everything works exactly as before.
-- Safe to run more than once.

begin;

-- The LOB whose coaches cover p_lob: the LOB that lists it in "with", else p_lob itself.
create or replace function public.coach_host(p_lob text) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((
    select k.key
    from app_settings s, jsonb_each(case when s.value ~ '^\s*\{' then s.value::jsonb else '{}'::jsonb end) k
    where s.key = 'lob_coaching'
      and jsonb_typeof(k.value -> 'with') = 'array'
      and (k.value -> 'with') ? p_lob
    limit 1), p_lob);
$$;

-- The host first, then every LOB it coaches with.
create or replace function public.coach_pool(p_lob text) returns text[]
language sql stable security definer set search_path = public as $$
  select array[coach_host(p_lob)] || coalesce((
    select array_agg(w)
    from app_settings s,
         jsonb_array_elements_text(case when s.value ~ '^\s*\{' and jsonb_typeof(s.value::jsonb -> coach_host(p_lob) -> 'with') = 'array'
                                        then s.value::jsonb -> coach_host(p_lob) -> 'with' else '[]'::jsonb end) w
    where s.key = 'lob_coaching' and w <> coach_host(p_lob)), '{}'::text[]);
$$;

-- Saving a LOB's coach groups: every agent in the LOB's pool, every coach in its host.
-- Pool agents not in p_rows lose their coach; agents outside the pool are untouched.
create or replace function public.replace_coach_assignments(p_lob text, p_rows jsonb)
returns void
language plpgsql security invoker set search_path = public as $$
declare
  v_pool text[] := coach_pool(p_lob);
  v_host text := coach_host(p_lob);
begin
  if not has_perm('roster') then
    raise exception 'You do not have permission to change coach groups.' using errcode = '42501';
  end if;
  if exists (
    select 1 from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb)) as r(agent_id bigint, coach_id bigint)
    left join agents a on a.id = r.agent_id
    left join coaches c on c.id = r.coach_id
    where a.id is null or c.id is null or not (a.lob = any(v_pool)) or c.lob is distinct from v_host
  ) then
    raise exception 'Every agent must be in % and every coach in %.', array_to_string(v_pool, ', '), v_host;
  end if;

  delete from coach_assignments where agent_id in (select id from agents where lob = any(v_pool));
  insert into coach_assignments (agent_id, coach_id, overlap_minutes)
  select r.agent_id, r.coach_id, r.overlap_minutes
  from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb)) as r(agent_id bigint, coach_id bigint, overlap_minutes integer);
end $$;

-- The signed-in agent's coach: their own LOB's results must be published, and the coach groups
-- published on the host LOB (where they are made).
create or replace function public.my_coach() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_me agents%rowtype;
  v_host text;
  v_name text;
begin
  select * into v_me from agents where email = lower(auth.jwt() ->> 'email') limit 1;
  if v_me.id is null or v_me.excluded then return null; end if;
  if not lob_published(v_me.lob) then return null; end if;
  v_host := coach_host(v_me.lob);
  if not exists (select 1 from coach_lob_settings where lob = v_host and coaches_published_at is not null) then return null; end if;
  select c.name into v_name from coach_assignments x join coaches c on c.id = x.coach_id
   where x.agent_id = v_me.id and c.lob = v_host;
  if v_name is null then return null; end if;
  return jsonb_build_object('name', v_name);
end $$;

-- A signed-in coach's agents, from every LOB in their LOB's pool.
create or replace function public.my_coach_agents() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_me agents%rowtype;
  v_coach coaches%rowtype;
begin
  select * into v_me from agents where email = lower(auth.jwt() ->> 'email') limit 1;
  if v_me.id is null or v_me.excluded then return null; end if;
  select * into v_coach from coaches where agent_id = v_me.id limit 1;
  if v_coach.id is null then return null; end if;
  if not exists (select 1 from coach_lob_settings where lob = v_coach.lob and coaches_published_at is not null) then
    return jsonb_build_object('lob', v_coach.lob, 'published', false, 'agents', '[]'::jsonb);
  end if;
  return jsonb_build_object('lob', v_coach.lob, 'published', true, 'agents', coalesce((
    select jsonb_agg(jsonb_build_object('name', a.name, 'lob', a.lob, 'shift', (to_jsonb(s) - 'set_name' - 'seats' - 'id' - 'lob')) order by a.name)
    from coach_assignments x
    join agents a on a.id = x.agent_id and not a.excluded and a.lob = any(coach_pool(v_coach.lob))
    left join shift_shells s on s.id = current_shift_id(a.id)
    where x.coach_id = v_coach.id), '[]'::jsonb));
end $$;

revoke execute on function public.coach_host(text) from anon, public;
revoke execute on function public.coach_pool(text) from anon, public;
grant execute on function public.coach_host(text) to authenticated;
grant execute on function public.coach_pool(text) to authenticated;
revoke execute on function public.replace_coach_assignments(text, jsonb) from anon, public;
grant execute on function public.replace_coach_assignments(text, jsonb) to authenticated;
revoke execute on function public.my_coach() from anon, public;
grant execute on function public.my_coach() to authenticated;
revoke execute on function public.my_coach_agents() from anon, public;
grant execute on function public.my_coach_agents() to authenticated;

commit;
