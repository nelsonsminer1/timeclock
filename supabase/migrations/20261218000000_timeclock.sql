-- Time Clock database. Paste this whole file into the Supabase SQL Editor and
-- click Run (it is safe to run again).
--
-- Design
-- * Every table has row level security on and no policies, so nothing can be
--   read or written through the API directly. The app only calls the
--   functions below, which check who's asking.
-- * The wall tablet signs in as a "kiosk" user (listed in kiosk_users).
--   A kiosk can read the employee list, send punches and upload photos.
-- * Admin actions need a valid admin session, which only admin_login (admin
--   PIN, checked here on the server with bcrypt) hands out. Sessions last 15
--   minutes from the last action. 5 wrong PINs in 10 minutes locks admin
--   login for 10 minutes.
-- * Every admin change is written to audit_log by the same function that
--   makes it.
-- * All times are timestamptz (stored as UTC).

create extension if not exists pgcrypto with schema extensions;

create schema if not exists private;
revoke all on schema private from public;

-- ---------------------------------------------------------------- tables

create table if not exists public.settings (
  id int primary key default 1 check (id = 1),
  company_name text not null default 'Our office',
  time_zone text not null default 'America/New_York',
  period_anchor date, -- first day of any one biweekly pay period
  max_shift_hours int not null default 16 check (max_shift_hours between 4 and 24),
  overtime_after_hours numeric(5,2) not null default 40,
  photos_enabled boolean not null default false,
  report_email text,
  sheet_id text,
  updated_at timestamptz not null default now()
);
insert into public.settings (id) values (1) on conflict (id) do nothing;

create table if not exists public.employees (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 80),
  pin_hash text not null, -- hex sha256(pin_salt || ':' || pin); checked on the tablet so it works offline
  pin_salt text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.admins (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 80),
  pin_hash text not null, -- bcrypt; never leaves the database
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.admin_sessions (
  token_hash text primary key, -- hex sha256 of the token the tablet holds
  admin_id uuid not null references public.admins(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists public.admin_login_failures (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  user_id uuid
);

create table if not exists public.kiosk_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  label text,
  created_at timestamptz not null default now()
);

create table if not exists public.punches (
  id uuid primary key, -- made on the tablet, so re-sending an offline punch never duplicates it
  employee_id uuid not null references public.employees(id),
  kind text not null check (kind in ('in', 'out')),
  at timestamptz not null,
  source text not null default 'kiosk' check (source in ('kiosk', 'admin')),
  device_id text,
  photo_path text,
  received_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists punches_employee_at on public.punches (employee_id, at) where deleted_at is null;
create index if not exists punches_at on public.punches (at);

create table if not exists public.audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  admin_id uuid references public.admins(id) on delete set null,
  admin_name text not null,
  action text not null,
  employee_id uuid references public.employees(id) on delete set null,
  punch_id uuid,
  details jsonb not null default '{}'::jsonb,
  reason text
);
create index if not exists audit_log_at on public.audit_log (at desc);

create table if not exists public.report_runs (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  trigger text not null check (trigger in ('schedule', 'manual')),
  period_start date not null,
  period_end date not null,
  sheet_status text not null,
  email_status text not null,
  admin_name text,
  summary jsonb
);
create index if not exists report_runs_period on public.report_runs (period_start, trigger);

do $$
declare t text;
begin
  foreach t in array array['settings','employees','admins','admin_sessions','admin_login_failures','kiosk_users','punches','audit_log','report_runs'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- helpers

create or replace function public.is_kiosk() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.kiosk_users where user_id = auth.uid());
$$;

create or replace function private.require_kiosk() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_kiosk() then
    raise exception 'not_kiosk' using errcode = '42501',
      hint = 'This sign-in is not registered as a kiosk. See README step 2.';
  end if;
end $$;

create or replace function private.sha256_hex(t text) returns text
language sql immutable set search_path = '' as $$
  select encode(extensions.digest(t, 'sha256'), 'hex');
$$;

create or replace function private.employee_pin_hash(salt text, pin text) returns text
language sql immutable set search_path = '' as $$
  select private.sha256_hex(salt || ':' || pin);
$$;

-- Returns the admin for a live session token and slides its expiry forward.
create or replace function private.admin_from_token(p_token text) returns public.admins
language plpgsql security definer set search_path = '' as $$
declare
  a public.admins;
  h text := private.sha256_hex(coalesce(p_token, ''));
begin
  perform private.require_kiosk();
  select ad.* into a
    from public.admin_sessions s join public.admins ad on ad.id = s.admin_id
   where s.token_hash = h and s.expires_at > now() and ad.active;
  if not found then
    raise exception 'admin_session_expired' using errcode = '28000';
  end if;
  update public.admin_sessions set expires_at = now() + interval '15 minutes' where token_hash = h;
  return a;
end $$;

create or replace function private.new_admin_session(p_admin public.admins) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_token text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  delete from public.admin_sessions where expires_at < now() - interval '1 day';
  insert into public.admin_sessions (token_hash, admin_id, expires_at)
  values (private.sha256_hex(v_token), p_admin.id, now() + interval '15 minutes');
  return jsonb_build_object('ok', true, 'token', v_token, 'admin', jsonb_build_object('id', p_admin.id, 'name', p_admin.name));
end $$;

create or replace function private.log(
  p_admin public.admins, p_action text, p_employee uuid, p_punch uuid, p_details jsonb, p_reason text
) returns void
language sql security definer set search_path = '' as $$
  insert into public.audit_log (admin_id, admin_name, action, employee_id, punch_id, details, reason)
  values (p_admin.id, p_admin.name, p_action, p_employee, p_punch, coalesce(p_details, '{}'::jsonb), nullif(btrim(p_reason), ''));
$$;

create or replace function private.check_admin_pin(p_pin text) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if p_pin is null or p_pin !~ '^\d{4,8}$' then
    raise exception 'admin_pin_format' using errcode = 'P0001', hint = 'Admin PIN must be 4 to 8 digits.';
  end if;
end $$;

create or replace function private.punch_json(p public.punches) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', p.id, 'employee_id', p.employee_id, 'kind', p.kind, 'at', p.at,
    'source', p.source, 'photo_path', p.photo_path, 'device_id', p.device_id, 'received_at', p.received_at);
$$;

create or replace function private.require_reason(p_reason text) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if p_reason is null or length(btrim(p_reason)) < 3 then
    raise exception 'reason_required' using errcode = 'P0001', hint = 'Say why the punch is being changed.';
  end if;
end $$;

-- ---------------------------------------------------------------- kiosk API

-- Everything the tablet needs to run offline: settings, active employees
-- (with PIN hashes so PINs can be checked without the network) and each
-- employee's latest punch.
create or replace function public.kiosk_snapshot() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_kiosk();
  return jsonb_build_object(
    'server_time', now(),
    'has_admin', exists (select 1 from public.admins where active),
    'settings', (select jsonb_build_object(
        'company_name', s.company_name, 'time_zone', s.time_zone,
        'max_shift_hours', s.max_shift_hours, 'photos_enabled', s.photos_enabled)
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

-- Record one punch. Safe to call again with the same id (offline retries).
create or replace function public.kiosk_punch(
  p_id uuid, p_employee uuid, p_kind text, p_at timestamptz, p_device text default null, p_photo_path text default null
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
  insert into public.punches (id, employee_id, kind, at, source, device_id, photo_path)
  values (p_id, p_employee, p_kind, p_at, 'kiosk', left(p_device, 80), left(p_photo_path, 200))
  on conflict (id) do nothing;
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------- admin sign-in

-- First run only: create the first admin when there are none.
create or replace function public.admin_bootstrap(p_name text, p_pin text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare a public.admins;
begin
  perform private.require_kiosk();
  perform private.check_admin_pin(p_pin);
  lock table public.admins in exclusive mode;
  if exists (select 1 from public.admins) then
    raise exception 'admin_exists' using errcode = 'P0001';
  end if;
  insert into public.admins (name, pin_hash)
  values (btrim(p_name), extensions.crypt(p_pin, extensions.gen_salt('bf', 8)))
  returning * into a;
  perform private.log(a, 'admin_added', null, null, jsonb_build_object('after', jsonb_build_object('name', a.name)), 'First admin');
  return private.new_admin_session(a);
end $$;

-- Returns {ok:true, token, admin} or {ok:false, error}. Wrong PINs are
-- recorded (that's why this returns instead of raising).
create or replace function public.admin_login(p_pin text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a public.admins;
  v_fails int;
begin
  perform private.require_kiosk();
  select count(*) into v_fails from public.admin_login_failures where at > now() - interval '10 minutes';
  if v_fails >= 5 then
    return jsonb_build_object('ok', false, 'error', 'locked',
      'retry_at', (select max(at) + interval '10 minutes' from public.admin_login_failures));
  end if;
  select * into a from public.admins
   where active and p_pin ~ '^\d{4,8}$' and pin_hash = extensions.crypt(p_pin, pin_hash)
   limit 1;
  if not found then
    insert into public.admin_login_failures (user_id) values (auth.uid());
    return jsonb_build_object('ok', false, 'error', 'wrong_pin', 'tries_left', greatest(0, 4 - v_fails));
  end if;
  delete from public.admin_login_failures;
  return private.new_admin_session(a);
end $$;

create or replace function public.admin_logout(p_token text) returns void
language sql security definer set search_path = '' as $$
  delete from public.admin_sessions where token_hash = private.sha256_hex(coalesce(p_token, ''));
$$;

-- ---------------------------------------------------------------- admin API

create or replace function public.admin_overview(p_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare a public.admins := private.admin_from_token(p_token);
begin
  return jsonb_build_object(
    'admin', jsonb_build_object('id', a.id, 'name', a.name),
    'settings', (select to_jsonb(s) - 'id' from public.settings s where s.id = 1),
    'employees', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', e.id, 'name', e.name, 'active', e.active, 'created_at', e.created_at,
          'last', (select private.punch_json(p) from public.punches p
                    where p.employee_id = e.id and p.deleted_at is null
                    order by p.at desc, p.received_at desc limit 1))
        order by e.active desc, e.name)
      from public.employees e), '[]'::jsonb),
    'admins', coalesce((
      select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'active', x.active) order by x.name)
      from public.admins x), '[]'::jsonb)
  );
end $$;

-- Create (p_id null) or update an employee. p_pin: 4 digits, required when
-- creating, null to keep the current PIN.
create or replace function public.admin_save_employee(
  p_token text, p_id uuid, p_name text, p_pin text, p_active boolean default true
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a public.admins := private.admin_from_token(p_token);
  old public.employees;
  e public.employees;
  v_salt text;
begin
  if p_name is null or length(btrim(p_name)) = 0 then
    raise exception 'name_required' using errcode = 'P0001';
  end if;
  if p_pin is not null and p_pin !~ '^\d{4}$' then
    raise exception 'pin_format' using errcode = 'P0001', hint = 'Employee PINs are exactly 4 digits.';
  end if;
  if p_id is null and p_pin is null then
    raise exception 'pin_required' using errcode = 'P0001';
  end if;
  -- PINs must be unique among active employees so "type your PIN" knows who you are.
  if p_pin is not null and exists (
      select 1 from public.employees x
       where x.active and x.id is distinct from p_id
         and x.pin_hash = private.employee_pin_hash(x.pin_salt, p_pin)) then
    raise exception 'pin_in_use' using errcode = 'P0001', hint = 'Another employee already uses that PIN.';
  end if;

  if p_id is null then
    v_salt := encode(extensions.gen_random_bytes(8), 'hex');
    insert into public.employees (name, pin_hash, pin_salt, active)
    values (btrim(p_name), private.employee_pin_hash(v_salt, p_pin), v_salt, coalesce(p_active, true))
    returning * into e;
    perform private.log(a, 'employee_added', e.id, null,
      jsonb_build_object('after', jsonb_build_object('name', e.name, 'active', e.active)), null);
  else
    select * into old from public.employees where id = p_id for update;
    if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
    if p_pin is not null then
      v_salt := encode(extensions.gen_random_bytes(8), 'hex');
    end if;
    update public.employees set
      name = btrim(p_name),
      active = coalesce(p_active, old.active),
      pin_salt = coalesce(v_salt, old.pin_salt),
      pin_hash = case when v_salt is null then old.pin_hash else private.employee_pin_hash(v_salt, p_pin) end,
      updated_at = now()
    where id = p_id returning * into e;
    perform private.log(a,
      case when old.active and not e.active then 'employee_deactivated'
           when not old.active and e.active then 'employee_reactivated'
           else 'employee_updated' end,
      e.id, null,
      jsonb_build_object(
        'before', jsonb_build_object('name', old.name, 'active', old.active),
        'after', jsonb_build_object('name', e.name, 'active', e.active),
        'pin_changed', p_pin is not null), null);
  end if;
  return jsonb_build_object('id', e.id, 'name', e.name, 'active', e.active);
end $$;

-- Punches for one employee (or everyone when p_employee is null) in a time range.
create or replace function public.admin_punches(
  p_token text, p_employee uuid, p_from timestamptz, p_to timestamptz
) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.admin_from_token(p_token);
  return coalesce((
    select jsonb_agg(private.punch_json(p) order by p.at, p.id)
      from public.punches p
     where p.deleted_at is null
       and (p_employee is null or p.employee_id = p_employee)
       and p.at >= p_from and p.at < p_to), '[]'::jsonb);
end $$;

create or replace function public.admin_add_punch(
  p_token text, p_employee uuid, p_kind text, p_at timestamptz, p_reason text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a public.admins := private.admin_from_token(p_token);
  p public.punches;
begin
  perform private.require_reason(p_reason);
  if p_kind not in ('in', 'out') then raise exception 'bad_kind' using errcode = 'P0001'; end if;
  if p_at > now() + interval '1 minute' then
    raise exception 'punch_in_future' using errcode = 'P0001', hint = 'Punches can''t be in the future.';
  end if;
  if not exists (select 1 from public.employees where id = p_employee) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  insert into public.punches (id, employee_id, kind, at, source)
  values (gen_random_uuid(), p_employee, p_kind, p_at, 'admin')
  returning * into p;
  perform private.log(a, 'punch_added', p.employee_id, p.id,
    jsonb_build_object('after', jsonb_build_object('kind', p.kind, 'at', p.at)), p_reason);
  return private.punch_json(p);
end $$;

create or replace function public.admin_edit_punch(
  p_token text, p_id uuid, p_kind text, p_at timestamptz, p_reason text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a public.admins := private.admin_from_token(p_token);
  old public.punches;
  p public.punches;
begin
  perform private.require_reason(p_reason);
  if p_kind not in ('in', 'out') then raise exception 'bad_kind' using errcode = 'P0001'; end if;
  if p_at > now() + interval '1 minute' then
    raise exception 'punch_in_future' using errcode = 'P0001', hint = 'Punches can''t be in the future.';
  end if;
  select * into old from public.punches where id = p_id and deleted_at is null for update;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  update public.punches set kind = p_kind, at = p_at, updated_at = now() where id = p_id returning * into p;
  perform private.log(a, 'punch_edited', p.employee_id, p.id,
    jsonb_build_object('before', jsonb_build_object('kind', old.kind, 'at', old.at),
                       'after', jsonb_build_object('kind', p.kind, 'at', p.at)), p_reason);
  return private.punch_json(p);
end $$;

create or replace function public.admin_delete_punch(p_token text, p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  a public.admins := private.admin_from_token(p_token);
  old public.punches;
begin
  perform private.require_reason(p_reason);
  select * into old from public.punches where id = p_id and deleted_at is null for update;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  update public.punches set deleted_at = now(), updated_at = now() where id = p_id;
  perform private.log(a, 'punch_deleted', old.employee_id, old.id,
    jsonb_build_object('before', jsonb_build_object('kind', old.kind, 'at', old.at)), p_reason);
end $$;

create or replace function public.admin_audit(p_token text, p_limit int default 200) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.admin_from_token(p_token);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'id', l.id, 'at', l.at, 'admin_name', l.admin_name, 'action', l.action,
        'employee_id', l.employee_id, 'employee_name', e.name, 'punch_id', l.punch_id,
        'details', l.details, 'reason', l.reason) order by l.at desc, l.id desc)
      from (select * from public.audit_log order by at desc, id desc limit least(greatest(p_limit, 1), 1000)) l
      left join public.employees e on e.id = l.employee_id), '[]'::jsonb);
end $$;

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
    photos_enabled = coalesce((p_settings->>'photos_enabled')::boolean, old.photos_enabled),
    report_email = case when p_settings ? 'report_email' then nullif(btrim(p_settings->>'report_email'), '') else old.report_email end,
    sheet_id = case when p_settings ? 'sheet_id' then nullif(btrim(p_settings->>'sheet_id'), '') else old.sheet_id end,
    updated_at = now()
  where id = 1 returning * into s;
  perform private.log(a, 'settings_changed', null, null,
    jsonb_build_object('before', to_jsonb(old) - 'id' - 'updated_at', 'after', to_jsonb(s) - 'id' - 'updated_at'), null);
  return to_jsonb(s) - 'id';
end $$;

-- Create (p_id null) or update an admin. p_pin null keeps the current PIN.
create or replace function public.admin_save_admin(
  p_token text, p_id uuid, p_name text, p_pin text, p_active boolean default true
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a public.admins := private.admin_from_token(p_token);
  old public.admins;
  x public.admins;
begin
  if p_name is null or length(btrim(p_name)) = 0 then raise exception 'name_required' using errcode = 'P0001'; end if;
  if p_pin is not null then perform private.check_admin_pin(p_pin); end if;
  if p_id is null and p_pin is null then raise exception 'pin_required' using errcode = 'P0001'; end if;
  if p_pin is not null and exists (
      select 1 from public.admins y
       where y.active and y.id is distinct from p_id and y.pin_hash = extensions.crypt(p_pin, y.pin_hash)) then
    raise exception 'pin_in_use' using errcode = 'P0001', hint = 'Another admin already uses that PIN.';
  end if;
  if p_id is null then
    insert into public.admins (name, pin_hash, active)
    values (btrim(p_name), extensions.crypt(p_pin, extensions.gen_salt('bf', 8)), coalesce(p_active, true))
    returning * into x;
    perform private.log(a, 'admin_added', null, null, jsonb_build_object('after', jsonb_build_object('name', x.name)), null);
  else
    select * into old from public.admins where id = p_id for update;
    if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
    if old.active and p_active is false and
       (select count(*) from public.admins where active and id <> p_id) = 0 then
      raise exception 'last_admin' using errcode = 'P0001', hint = 'Keep at least one active admin.';
    end if;
    update public.admins set
      name = btrim(p_name),
      active = coalesce(p_active, old.active),
      pin_hash = case when p_pin is null then old.pin_hash else extensions.crypt(p_pin, extensions.gen_salt('bf', 8)) end
    where id = p_id returning * into x;
    if not x.active then delete from public.admin_sessions where admin_id = x.id; end if;
    perform private.log(a, 'admin_updated', null, null, jsonb_build_object(
      'before', jsonb_build_object('name', old.name, 'active', old.active),
      'after', jsonb_build_object('name', x.name, 'active', x.active),
      'pin_changed', p_pin is not null), null);
  end if;
  return jsonb_build_object('id', x.id, 'name', x.name, 'active', x.active);
end $$;

create or replace function public.admin_report_runs(p_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.admin_from_token(p_token);
  return coalesce((
    select jsonb_agg(to_jsonb(r) order by r.created_at desc)
      from (select * from public.report_runs order by created_at desc limit 30) r), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------- permissions

revoke all on all functions in schema public from public, anon, authenticated;
revoke all on all functions in schema private from public, anon, authenticated;
grant execute on function
  public.is_kiosk(),
  public.kiosk_snapshot(),
  public.kiosk_punch(uuid, uuid, text, timestamptz, text, text),
  public.admin_bootstrap(text, text),
  public.admin_login(text),
  public.admin_logout(text),
  public.admin_overview(text),
  public.admin_save_employee(text, uuid, text, text, boolean),
  public.admin_punches(text, uuid, timestamptz, timestamptz),
  public.admin_add_punch(text, uuid, text, timestamptz, text),
  public.admin_edit_punch(text, uuid, text, timestamptz, text),
  public.admin_delete_punch(text, uuid, text),
  public.admin_audit(text, int),
  public.admin_save_settings(text, jsonb),
  public.admin_save_admin(text, uuid, text, text, boolean),
  public.admin_report_runs(text)
to authenticated;

-- ---------------------------------------------------------------- photo storage

insert into storage.buckets (id, name, public)
values ('punch-photos', 'punch-photos', false)
on conflict (id) do nothing;

drop policy if exists "kiosk uploads punch photos" on storage.objects;
create policy "kiosk uploads punch photos" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'punch-photos' and public.is_kiosk());

drop policy if exists "kiosk views punch photos" on storage.objects;
create policy "kiosk views punch photos" on storage.objects
  for select to authenticated
  using (bucket_id = 'punch-photos' and public.is_kiosk());
