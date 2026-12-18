-- Optional: copies each pay period to your Google Sheet automatically and
-- deletes old punch photos, by running the pay-report Edge Function every
-- morning (README, optional step G3).
-- Edit the one line marked EDIT, then paste the whole file into the Supabase
-- SQL Editor and click Run. Safe to run again.
--
-- The function itself decides whether a pay period has just ended, so each
-- period is written once, the morning after it ends; if writing fails, it is
-- tried again the next morning.

create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$
declare
  v_url text := 'https://YOUR-PROJECT-REF.supabase.co';  -- EDIT: Project URL from Project Settings > Data API
  v_id uuid;
begin
  if v_url like '%YOUR-PROJECT-REF%' then
    raise exception 'Edit the project URL at the top of this script first.';
  end if;
  select id into v_id from vault.secrets where name = 'pay_report_url';
  if v_id is null then perform vault.create_secret(v_url, 'pay_report_url', 'Project URL for the pay-report cron job');
  else perform vault.update_secret(v_id, v_url); end if;

  -- A random shared secret the cron job sends; the function checks it.
  if not exists (select 1 from vault.secrets where name = 'pay_report_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(24), 'hex'), 'pay_report_secret', 'x-cron-secret for pay-report');
  end if;
end $$;

-- Every day at 11:15 UTC = 6:15 AM Eastern in winter, 7:15 AM in summer.
select cron.schedule('pay-report-daily', '15 11 * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'pay_report_url') || '/functions/v1/pay-report',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'pay_report_secret')),
    body := '{"trigger":"schedule"}'::jsonb,
    timeout_milliseconds := 60000
  );
$job$);

-- Copy this value into the Edge Function secret CRON_SECRET.
select decrypted_secret as "copy this into CRON_SECRET"
  from vault.decrypted_secrets where name = 'pay_report_secret';
