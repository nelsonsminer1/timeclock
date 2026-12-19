-- Work notes on punches: employees can say what they worked on when they
-- clock in or out. Run after 20261218000000_timeclock.sql. Safe to run again.

alter table public.punches add column if not exists note text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'punches_note_length') then
    alter table public.punches add constraint punches_note_length check (length(note) <= 500);
  end if;
end $$;

create or replace function private.punch_json(p public.punches) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', p.id, 'employee_id', p.employee_id, 'kind', p.kind, 'at', p.at,
    'source', p.source, 'device_id', p.device_id, 'received_at', p.received_at, 'note', p.note);
$$;

-- kiosk_punch gains p_note. Drop the old version first so there is only one.
drop function if exists public.kiosk_punch(uuid, uuid, text, timestamptz, text);

-- Record one punch. Safe to call again with the same id (offline retries).
create or replace function public.kiosk_punch(
  p_id uuid, p_employee uuid, p_kind text, p_at timestamptz, p_device text default null, p_note text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_kiosk();
  if p_kind not in ('in', 'out') then
    raise exception 'bad_kind' using errcode = 'P0001';
  end if;
  if p_at > now() + interval '10 minutes' then
    raise exception 'punch_in_future' using errcode = 'P0001', hint = 'The tablet clock is ahead. Check its date and time.';
  end if;
  if p_at < now() - interval '60 days' then
    raise exception 'punch_too_old' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.employees where id = p_employee) then
    raise exception 'unknown_employee' using errcode = 'P0001';
  end if;
  insert into public.punches (id, employee_id, kind, at, source, device_id, note)
  values (p_id, p_employee, p_kind, p_at, 'kiosk', left(p_device, 80), nullif(left(btrim(p_note), 500), ''))
  on conflict (id) do nothing;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.kiosk_punch(uuid, uuid, text, timestamptz, text, text) from public, anon, authenticated;
grant execute on function public.kiosk_punch(uuid, uuid, text, timestamptz, text, text) to authenticated;

-- Tell kiosks this database takes notes, so the "Add a note" button shows.
create or replace function public.kiosk_snapshot() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_kiosk();
  return jsonb_build_object(
    'server_time', now(),
    'has_admin', exists (select 1 from public.admins where active),
    'settings', (select jsonb_build_object(
        'company_name', s.company_name, 'time_zone', s.time_zone,
        'max_shift_hours', s.max_shift_hours, 'notes', true)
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

-- Ask the API to see the new function signature right away.
notify pgrst, 'reload schema';
