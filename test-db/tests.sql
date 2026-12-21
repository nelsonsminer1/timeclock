-- SQL tests for the Time Clock database functions. Run with: npm run test:db
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create schema test;
grant usage on schema test to anon, authenticated;

-- Run a statement and require it to fail with an error containing `pattern`.
create function test.raises(sql text, pattern text) returns void language plpgsql as $$
begin
  begin
    execute sql;
  exception when others then
    if sqlerrm not like '%' || pattern || '%' then
      raise exception 'expected error "%" from [%], got "%"', pattern, sql, sqlerrm;
    end if;
    return;
  end;
  raise exception 'expected error "%" from [%], but it succeeded', pattern, sql;
end $$;
grant execute on function test.raises(text, text) to anon, authenticated;

create table test.vars (k text primary key, v text);
grant all on test.vars to authenticated;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000000a', 'kiosk@office.test'),
  ('00000000-0000-0000-0000-00000000000b', 'stranger@office.test');
-- README step: register the tablet's sign-in as a kiosk
insert into public.kiosk_users (user_id) select id from auth.users where email = 'kiosk@office.test';

-- ------------------------------------------------------------ outsiders
set role anon;
do $do$ begin perform test.raises('select * from public.employees', 'permission denied'); end $do$;
do $do$ begin perform test.raises('select public.kiosk_snapshot()', 'permission denied'); end $do$;
reset role;

set role authenticated;
do $do$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000000b","role":"authenticated"}', false); end $do$;
do $do$ begin perform test.raises('select public.kiosk_snapshot()', 'not_kiosk'); end $do$;
do $do$ begin perform test.raises('select public.admin_bootstrap(''Mallory'', ''123456'')', 'not_kiosk'); end $do$;
do $do$ begin perform test.raises('select * from public.punches', 'permission denied'); end $do$;
do $$ begin assert public.is_kiosk() = false; end $$;

-- ------------------------------------------------------------ the kiosk
do $do$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}', false); end $do$;
do $$ begin assert public.is_kiosk(); end $$;
-- Even the kiosk can't touch tables directly.
do $do$ begin perform test.raises('select * from public.employees', 'permission denied'); end $do$;
do $do$ begin perform test.raises('insert into public.punches (id, employee_id, kind, at) values (gen_random_uuid(), gen_random_uuid(), ''in'', now())', 'permission denied'); end $do$;

do $$ declare s jsonb := public.kiosk_snapshot();
begin
  assert (s->>'has_admin')::boolean = false, 'no admin yet';
  assert s->'settings'->>'time_zone' = 'America/New_York';
  assert jsonb_array_length(s->'employees') = 0;
end $$;

-- First admin
do $do$ begin perform test.raises('select public.admin_bootstrap(''Maria'', ''12'')', 'admin_pin_format'); end $do$;
insert into test.vars select 'token', public.admin_bootstrap('Maria', '246810')->>'token';
do $do$ begin perform test.raises('select public.admin_bootstrap(''Mallory'', ''111111'')', 'admin_exists'); end $do$;
do $$ begin assert (public.kiosk_snapshot()->>'has_admin')::boolean; end $$;

-- Admin login: wrong PINs count, 5 lock it, the right PIN works again after.
do $$ declare r jsonb;
begin
  r := public.admin_login('000000');
  assert (r->>'ok')::boolean = false and r->>'error' = 'wrong_pin' and (r->>'tries_left')::int = 4, r::text;
  r := public.admin_login('246810');
  assert (r->>'ok')::boolean and length(r->>'token') = 64 and r->'admin'->>'name' = 'Maria', r::text;
end $$;
do $$ begin perform public.admin_login('999999') from generate_series(1, 5); end $$;
do $$ declare r jsonb := public.admin_login('246810');
begin
  assert r->>'error' = 'locked', 'locked after 5 wrong PINs: ' || r::text;
end $$;
reset role;
update public.admin_login_failures set at = now() - interval '11 minutes';
set role authenticated;
do $$ begin assert (public.admin_login('246810')->>'ok')::boolean, 'unlocks after 10 minutes'; end $$;

-- Sessions
do $do$ begin perform test.raises('select public.admin_overview(''not-a-token'')', 'admin_session_expired'); end $do$;
do $$ declare t text := (select v from test.vars where k = 'token'); o jsonb;
begin
  o := public.admin_overview(t);
  assert o->'admin'->>'name' = 'Maria';
  assert o->'settings'->>'period_anchor' is null;
end $$;

-- ------------------------------------------------------------ employees
do $$ declare t text := (select v from test.vars where k = 'token'); e jsonb;
begin
  perform test.raises(format('select public.admin_save_employee(%L, null, %L, null)', t, 'Sam'), 'pin_required');
  perform test.raises(format('select public.admin_save_employee(%L, null, %L, %L)', t, 'Sam', '12345'), 'pin_format');
  e := public.admin_save_employee(t, null, '  Sam Rivera ', '1111');
  assert e->>'name' = 'Sam Rivera';
  insert into test.vars values ('sam', e->>'id');
  insert into test.vars values ('ana', public.admin_save_employee(t, null, 'Ana Lee', '2222')->>'id');
  perform test.raises(format('select public.admin_save_employee(%L, null, %L, %L)', t, 'Copycat', '2222'), 'pin_in_use');
  -- Renaming without a PIN keeps the PIN
  perform public.admin_save_employee(t, (e->>'id')::uuid, 'Sam R.', null);
end $$;

-- The snapshot carries PIN hashes the tablet can check offline: sha256(salt || ':' || pin)
do $$ declare s jsonb := public.kiosk_snapshot(); sam jsonb;
begin
  assert jsonb_array_length(s->'employees') = 2;
  select x into sam from jsonb_array_elements(s->'employees') x where x->>'name' = 'Sam R.';
  assert sam->>'pin_hash' = encode(extensions.digest((sam->>'pin_salt') || ':1111', 'sha256'), 'hex');
  assert sam->'last' = 'null'::jsonb;
end $$;

-- ------------------------------------------------------------ punches from the kiosk
do $$ declare sam uuid := (select v::uuid from test.vars where k = 'sam'); s jsonb; last jsonb;
begin
  perform public.kiosk_punch('10000000-0000-0000-0000-000000000001', sam, 'in', now() - interval '8 hours', 'tablet-1');
  perform public.kiosk_punch('10000000-0000-0000-0000-000000000001', sam, 'in', now() - interval '8 hours', 'tablet-1'); -- retry: no duplicate
  perform public.kiosk_punch('10000000-0000-0000-0000-000000000002', sam, 'out', now() - interval '1 minute', 'tablet-1', '  Fixed the front door lock  ');
  perform test.raises(format('select public.kiosk_punch(gen_random_uuid(), %L, %L, now() + interval ''1 hour'')', sam, 'in'), 'punch_in_future');
  perform test.raises(format('select public.kiosk_punch(gen_random_uuid(), %L, %L, now())', sam, 'lunch'), 'bad_kind');
  perform test.raises('select public.kiosk_punch(gen_random_uuid(), gen_random_uuid(), ''in'', now())', 'unknown_employee');
  select x->'last' into last from jsonb_array_elements(public.kiosk_snapshot()->'employees') x where x->>'id' = sam::text;
  assert last->>'kind' = 'out', 'latest punch is the clock-out: ' || last::text;
  assert (public.kiosk_snapshot()->'settings'->>'notes')::boolean, 'kiosk is told notes work';
end $$;

-- Work notes: trimmed, blank means none (checked as the table owner).
reset role;
do $$ begin
  assert (select note from public.punches where id = '10000000-0000-0000-0000-000000000002') = 'Fixed the front door lock';
  assert (select note from public.punches where id = '10000000-0000-0000-0000-000000000001') is null;
  assert (select count(*) from pg_proc where proname = 'kiosk_punch') = 1, 'only one kiosk_punch';
end $$;
set role authenticated;

-- ------------------------------------------------------------ fixing punches, with the edit log
do $$
declare
  t text := (select v from test.vars where k = 'token');
  ana uuid := (select v::uuid from test.vars where k = 'ana');
  p jsonb; list jsonb; log jsonb;
begin
  perform test.raises(format('select public.admin_add_punch(%L, %L, %L, now() - interval ''3 hours'', %L)', t, ana, 'in', ''), 'reason_required');
  perform test.raises(format('select public.admin_add_punch(%L, %L, %L, now() + interval ''3 hours'', %L)', t, ana, 'in', 'oops'), 'punch_in_future');
  p := public.admin_add_punch(t, ana, 'in', now() - interval '3 hours', 'Forgot to clock in');
  assert p->>'source' = 'admin';
  p := public.admin_edit_punch(t, (p->>'id')::uuid, 'in', now() - interval '4 hours', 'Actually started at 9');
  perform public.admin_add_punch(t, ana, 'out', now() - interval '2 hours', 'Clocked out by admin');

  list := public.admin_punches(t, ana, now() - interval '1 day', now());
  assert jsonb_array_length(list) = 2, list::text;
  assert jsonb_array_length(public.admin_punches(t, null, now() - interval '1 day', now())) = 4;
  assert exists (select 1 from jsonb_array_elements(public.admin_punches(t, null, now() - interval '1 day', now())) x
                  where x->>'note' = 'Fixed the front door lock'), 'admin sees work notes';

  perform public.admin_delete_punch(t, (list->1->>'id')::uuid, 'Duplicate');
  assert jsonb_array_length(public.admin_punches(t, ana, now() - interval '1 day', now())) = 1;
  perform test.raises(format('select public.admin_delete_punch(%L, %L, %L)', t, list->1->>'id', 'again'), 'not_found');

  log := public.admin_audit(t, 50);
  assert log->0->>'action' = 'punch_deleted' and log->0->>'reason' = 'Duplicate' and log->0->>'employee_name' = 'Ana Lee', log->0::text;
  assert log->2->>'action' = 'punch_edited' and log->2->>'admin_name' = 'Maria';
  assert (log->2->'details'->'before'->>'at')::timestamptz > (log->2->'details'->'after'->>'at')::timestamptz, 'before/after recorded';
  assert exists (select 1 from jsonb_array_elements(log) x where x->>'action' = 'employee_updated' and x->'details'->'before'->>'name' = 'Sam Rivera');
end $$;

-- Deleted punches drop out of the kiosk's status too
do $$ declare ana uuid := (select v::uuid from test.vars where k = 'ana'); last jsonb;
begin
  select x->'last' into last from jsonb_array_elements(public.kiosk_snapshot()->'employees') x where x->>'id' = ana::text;
  assert last->>'kind' = 'in', 'Ana''s clock-out was deleted, so she shows as in: ' || last::text;
end $$;

-- ------------------------------------------------------------ settings, admins, deactivation
do $$
declare
  t text := (select v from test.vars where k = 'token');
  sam uuid := (select v::uuid from test.vars where k = 'sam');
  s jsonb; second jsonb; maria uuid; t2 text;
begin
  perform test.raises(format('select public.admin_save_settings(%L, %L)', t, '{"time_zone":"Mars/Olympus"}'), 'bad_time_zone');
  s := public.admin_save_settings(t, '{"period_anchor":"2026-11-30","max_shift_hours":14,"company_name":"Acme"}');
  assert s->>'period_anchor' = '2026-11-30' and (s->>'max_shift_hours')::int = 14 and s->>'time_zone' = 'America/New_York', s::text;
  assert (public.kiosk_snapshot()->'settings'->>'max_shift_hours')::int = 14;

  perform public.admin_save_employee(t, sam, 'Sam R.', null, false);
  assert jsonb_array_length(public.kiosk_snapshot()->'employees') = 1, 'deactivated employees leave the kiosk';
  assert public.admin_audit(t, 1)->0->>'action' = 'employee_deactivated';
  -- A deactivated employee's PIN can be reused
  perform public.admin_save_employee(t, null, 'New Hire', '1111');

  maria := (public.admin_overview(t)->'admin'->>'id')::uuid;
  perform test.raises(format('select public.admin_save_admin(%L, %L, %L, null, false)', t, maria, 'Maria'), 'last_admin');
  perform test.raises(format('select public.admin_save_admin(%L, null, %L, %L)', t, 'Copy', '246810'), 'pin_in_use');
  second := public.admin_save_admin(t, null, 'Owner', '13579');
  t2 := public.admin_login('13579')->>'token';
  perform public.admin_save_admin(t2, maria, 'Maria', null, false);
  perform test.raises(format('select public.admin_overview(%L)', t), 'admin_session_expired'); -- her sessions ended
  assert (public.admin_login('246810')->>'ok')::boolean = false, 'deactivated admin cannot log in';
  insert into test.vars values ('token2', t2);
end $$;

-- Sessions expire, and logout ends them
reset role;
update public.admin_sessions set expires_at = now() - interval '1 second';
set role authenticated;
do $do$ begin perform test.raises(format('select public.admin_overview(%L)', (select v from test.vars where k = 'token2')), 'admin_session_expired'); end $do$;
do $$ declare t text := public.admin_login('13579')->>'token';
begin
  perform public.admin_overview(t);
  perform public.admin_logout(t);
  perform test.raises(format('select public.admin_overview(%L)', t), 'admin_session_expired');
end $$;
reset role;

-- The Edge Function (service role) can read what it needs.
set role service_role;
do $$ begin
  assert (select count(*) from public.punches where deleted_at is null) = 3;
  assert (select period_anchor from public.settings) = '2026-11-30';
  insert into public.report_runs (trigger, period_start, period_end, sheet_status) values ('schedule', '2026-11-30', '2026-12-13', 'ok');
end $$;
reset role;

-- No photo storage: nothing in storage is opened up.
do $$ begin
  assert (select count(*) from pg_policies where schemaname = 'storage') = 0;
  assert not exists (select 1 from storage.buckets);
  assert not exists (select 1 from information_schema.columns where table_schema = 'public' and column_name like 'photo%');
end $$;

-- Long and blank work notes (as the kiosk account)
set role authenticated;
do $do$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}', false); end $do$;
do $$ declare sam uuid := (select v::uuid from test.vars where k = 'sam'); begin
  perform public.kiosk_punch('10000000-0000-0000-0000-000000000003', sam, 'in', now() - interval '30 seconds', 'tablet-1', repeat('x', 600));
  perform public.kiosk_punch('10000000-0000-0000-0000-000000000004', sam, 'out', now() - interval '10 seconds', 'tablet-1', '   ');
end $$;
reset role;
do $$ begin
  assert (select length(note) from public.punches where id = '10000000-0000-0000-0000-000000000003') = 500;
  assert (select note from public.punches where id = '10000000-0000-0000-0000-000000000004') is null;
end $$;

-- Hours by client: the setting, and fixing a note with the edit log
set role authenticated;
do $do$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}', false); end $do$;
do $$
declare
  t text;
  p jsonb;
begin
  t := public.admin_login('13579')->>'token';
  assert t is not null, 'admin signs in';
  assert not (public.kiosk_snapshot()->'settings'->>'client_hours')::boolean, 'off by default';
  perform public.admin_save_settings(t, '{"client_hours": true}');
  assert (public.kiosk_snapshot()->'settings'->>'client_hours')::boolean, 'kiosk is told to ask for client hours';
  assert (public.admin_overview(t)->'settings'->>'client_hours')::boolean;
  perform public.admin_save_settings(t, '{"company_name": "Acme"}');
  assert (public.kiosk_snapshot()->'settings'->>'client_hours')::boolean, 'other saves keep it';

  perform test.raises(format('select public.admin_edit_note(%L, %L, %L, %L)', t, '10000000-0000-0000-0000-000000000002', 'Smith 8h', ''), 'reason_required');
  perform test.raises(format('select public.admin_edit_note(%L, %L, %L, %L)', t, gen_random_uuid(), 'x', 'typo'), 'not_found');
  p := public.admin_edit_note(t, '10000000-0000-0000-0000-000000000002', '  Smith 8 hrs  ', 'Client name was misspelled');
  assert p->>'note' = 'Smith 8 hrs', p::text;
  assert exists (select 1 from jsonb_array_elements(public.admin_audit(t, 10)) x
                  where x->>'action' = 'note_edited' and x->'details'->'before'->>'note' = 'Fixed the front door lock'
                    and x->'details'->'after'->>'note' = 'Smith 8 hrs' and x->>'reason' = 'Client name was misspelled'), 'note fix is logged';
  perform test.raises(format('select public.admin_edit_note(%L, %L, %L, %L)', 'not-a-token', '10000000-0000-0000-0000-000000000002', 'x', 'y'), 'admin_session_expired');
end $$;
reset role;
set role anon;
do $$ begin
  perform test.raises('select public.admin_edit_note(''x'', gen_random_uuid(), ''x'', ''y'')', 'permission denied');
end $$;
reset role;
