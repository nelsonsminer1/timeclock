-- Fix: signing in to Admin failed with "DELETE requires a WHERE clause".
-- Supabase refuses a DELETE or UPDATE without a WHERE clause, and admin_login
-- cleared the wrong-PIN list with one. Run after the earlier files. Safe to run again.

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
  delete from public.admin_login_failures where id is not null; -- Supabase refuses a DELETE without WHERE
  return private.new_admin_session(a);
end $$;

notify pgrst, 'reload schema';
