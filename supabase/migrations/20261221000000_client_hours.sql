-- Hours by client: employees type the client and their hours in the work
-- note ("Smith 3 hrs, Jones 7-11"), and the timesheets add them up per client.
-- A setting turns it on per company (off by default). Admins can fix a note,
-- and each fix is written to the edit log. Run after the earlier files. Safe to run again.

alter table public.settings add column if not exists client_hours boolean not null default false;

create or replace function public.admin_save_settings(p_token text, p_settings jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a public.admins := private.admin_from_token(p_token);
  old public.settings;
  s public.settings;
  v_tz text;
begin
  select * into old from public.settings where id = 1 for update;
  v_tz := coalesce(nullif(btrim(p_settings->>'time_zone'), ''), old.time_zone);
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = v_tz) then
    raise exception 'bad_time_zone' using errcode = 'P0001', hint = 'Use a name like America/New_York.';
  end if;
  update public.settings set
    company_name = coalesce(nullif(btrim(p_settings->>'company_name'), ''), old.company_name),
    time_zone = v_tz,
    period_anchor = case when p_settings ? 'period_anchor' then (p_settings->>'period_anchor')::date else old.period_anchor end,
    max_shift_hours = coalesce((p_settings->>'max_shift_hours')::int, old.max_shift_hours),
    sheet_id = case when p_settings ? 'sheet_id' then nullif(btrim(p_settings->>'sheet_id'), '') else old.sheet_id end,
    client_hours = coalesce((p_settings->>'client_hours')::boolean, old.client_hours),
    updated_at = now()
  where id = 1 returning * into s;
  perform private.log(a, 'settings_changed', null, null,
    jsonb_build_object('before', to_jsonb(old) - 'id' - 'updated_at', 'after', to_jsonb(s) - 'id' - 'updated_at'), null);
  return to_jsonb(s) - 'id';
end $$;

-- Kiosks learn whether to ask for the client and hours.
create or replace function public.kiosk_snapshot() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_kiosk();
  return jsonb_build_object(
    'server_time', now(),
    'has_admin', exists (select 1 from public.admins where active),
    'settings', (select jsonb_build_object(
        'company_name', s.company_name, 'time_zone', s.time_zone,
        'max_shift_hours', s.max_shift_hours, 'notes', true, 'client_hours', s.client_hours)
      from public.settings s where s.id = 1),
    'employees', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', e.id, 'name', e.name, 'pin_hash', e.pin_hash, 'pin_salt', e.pin_salt,
          'last', (select jsonb_build_object('id', p.id, 'kind', p.kind, 'at', p.at)
                     from public.punches p
                    where p.employee_id = e.id and p.deleted_at is null
                    order by p.at desc, p.received_at desc limit 1))
        order by e.name)
      from public.employees e where e.active), '[]'::jsonb)
  );
end $$;

-- Fix an employee's work note (a misspelled client, hours that don't add up).
create or replace function public.admin_edit_note(p_token text, p_id uuid, p_note text, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a public.admins := private.admin_from_token(p_token);
  old public.punches;
  p public.punches;
begin
  perform private.require_reason(p_reason);
  select * into old from public.punches where id = p_id and deleted_at is null for update;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  update public.punches set note = nullif(left(btrim(p_note), 500), ''), updated_at = now()
   where id = p_id returning * into p;
  perform private.log(a, 'note_edited', p.employee_id, p.id,
    jsonb_build_object('before', jsonb_build_object('kind', old.kind, 'at', old.at, 'note', old.note),
                       'after', jsonb_build_object('kind', p.kind, 'at', p.at, 'note', p.note)), p_reason);
  return private.punch_json(p);
end $$;

revoke all on function public.admin_edit_note(text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.admin_edit_note(text, uuid, text, text) to authenticated;

notify pgrst, 'reload schema';
