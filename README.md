# Time Clock

An employee time clock for a wall-mounted tablet. Employees clock in and out with a 4-digit PIN. You see everyone's clock-ins, clock-outs and hours (regular and overtime) on the same tablet, behind your admin PIN.

- **Kiosk:** a big live clock and date. Employees type their PIN, or tap their name and then type it. One big **Clock In** / **Clock Out** button, then a confirmation with their name and the time for 3 seconds.
- **Work notes:** employees can add a note about what they worked on when they clock in or out, typed on a keyboard built into the screen (no keyboard needed). Notes show in the timesheets, PDF and CSV.
- **Keeps working when the Wi-Fi drops.** Punches are saved on the tablet and sent when the connection is back. Nothing is lost or counted twice.
- **Admin** sits behind a separate admin PIN:
  - add, edit and deactivate employees and their PINs
  - see who's clocked in right now
  - fix missed punches, with an **edit log** of who changed what and why
  - set the biweekly pay period and the time zone
  - **Timesheets** for any pay period: everyone's clock-ins and clock-outs with their work notes, plus hours per employee for week 1, week 2, regular, overtime (over 40 per workweek) and total
  - **Share PDF** or **Share CSV** from the tablet to save to Files, AirDrop, print or send to your payroll person
- **Optional Google Sheet:** each pay period copied to its own tab automatically, the morning after it ends.
- **Overnight shifts** are counted correctly. **Forgotten clock-outs** are flagged for you to fix; the app never guesses them.

It runs on free tiers: Supabase (the database) and GitHub Pages or Netlify (the app). Google Sheets is optional.

![Kiosk home screen](docs/kiosk-home.png)

| Clock in | Admin › Timesheets |
|---|---|
| ![Clock in](docs/kiosk-clock-in.png) | ![Timesheets](docs/admin-timesheets.png) |

---

## How it fits together

```
 Wall tablet (this app, installed as a PWA)
   │  sign-in once as the "kiosk" user; PINs checked on the tablet
   │  punches queued on the tablet, sent when online
   ▼
 Supabase
   ├─ Postgres: employees, punches (UTC), edit log, settings
   │   └─ every read/write goes through database functions that check
   │      the kiosk sign-in, and the admin PIN for admin actions
   └─ optional: Edge Function "pay-report", called every morning by pg_cron
        └─ when a pay period has just ended: copies it to a Google Sheet tab
```

Timesheets are worked out on the tablet from the punches in the database, so they're always up to date, including any punch you just fixed.

## Setup, step by step

Plan on about 30 minutes. You'll need a computer for setup, and the tablet (or a Raspberry Pi) at the end. Steps 1–6 are all you need; the Google Sheet steps after them are optional.

### 1. Create the Supabase project

1. Go to [supabase.com](https://supabase.com), sign up (free) and click **New project**. Pick a name like `timeclock` and a region near your office. Save the database password somewhere safe.
2. When it's ready, open **Project Settings → Data API** (or **API**) and copy the **Project URL**, which looks like `https://abcd1234.supabase.co`.
3. Open **Project Settings → API Keys** and copy the **publishable** key (`sb_publishable_…`). The **anon** key under "Legacy API keys" also works.
   Both values are meant to be public: on their own they can't read or change anything. **Never** copy the `secret` or `service_role` key into the app.
4. Turn off public sign-ups: **Authentication → Sign In / Providers → Allow new users to sign up → off**. Only you create accounts.

### 2. Create the database

1. Open **SQL Editor → New query**.
2. Open [`supabase/migrations/20261218000000_timeclock.sql`](supabase/migrations/20261218000000_timeclock.sql) from this repository, copy **all** of it, paste it into the editor and click **Run**. You should see "Success. No rows returned."
3. Click **New query** again and do the same with each of the other files in [`supabase/migrations`](supabase/migrations), in order: [`20261219000000_punch_notes.sql`](supabase/migrations/20261219000000_punch_notes.sql) (work notes), then [`20261219120000_admin_login_fix.sql`](supabase/migrations/20261219120000_admin_login_fix.sql) (admin sign-in fix), then [`20261221000000_client_hours.sql`](supabase/migrations/20261221000000_client_hours.sql) (hours by client).

This creates the tables and the functions the app uses. Run the files in order (oldest date first). Each is safe to run again.

> **Updating?** When a new file appears in `supabase/migrations`, run just that file the same way. The app keeps working before you do; the new feature appears after.

### 3. Create the tablet's sign-in

The tablet signs in once with its own account, so nobody else can use your database.

1. Go to **Authentication → Users → Add user → Create new user**.
   - Email: something like `kiosk@yourcompany.com`. It doesn't have to be a real mailbox.
   - Password: a long random one. Write it down; you type it once on the tablet.
   - Tick **Auto Confirm User**.
2. In **SQL Editor**, run this with your kiosk email:

   ```sql
   insert into public.kiosk_users (user_id)
   select id from auth.users where email = 'kiosk@yourcompany.com'
   on conflict do nothing;
   ```

More tablets can share the same kiosk account.

### 4. Put the app online for free (GitHub Pages)

1. Put this code in a GitHub repository (public repositories get free Pages).
2. In the repository, open **Settings → Secrets and variables → Actions → Variables** and add two **repository variables**:
   - `VITE_SUPABASE_URL`: your Project URL from step 1
   - `VITE_SUPABASE_ANON_KEY`: your publishable (or anon) key from step 1
3. Open **Settings → Pages** and set **Source** to **GitHub Actions**.
4. Open **Actions → Test and deploy to GitHub Pages → Run workflow** (it also runs on every push to `main`). After a couple of minutes your app is at `https://<your-username>.github.io/<repository-name>/`.

<details>
<summary>Netlify instead</summary>

Netlify → **Add new site → Import an existing project**, pick the repository, and add the two variables under **Site configuration → Environment variables**. Build settings come from `netlify.toml`. Deploy.
</details>

### 5. Set up the tablet

1. On the tablet, open your app address from step 4: **Safari** on iPad, **Chrome** on Android.
2. Install it as an app:
   - **iPad:** Share button → **Add to Home Screen** → Add.
   - **Android:** ⋮ menu → **Install app** (or **Add to Home screen**).
3. Open **Time Clock** from the home screen and sign in with the kiosk email and password from step 3. It stays signed in.
4. Tap **Admin** (top right) and create your admin PIN. Use 6–8 digits, not the same as any employee PIN.
5. **Admin → Settings:**
   - **Time zone:** America/New_York.
   - **Pay period start date:** the first day of your current pay period, e.g. the Monday it began. Every period is 14 days from there. The screen shows the current period.
   - Save.
6. **Admin → Employees → Add employee** for each person, with a 4-digit PIN. Tell each person their PIN in person.
7. Tap **Lock**. The clock is ready.

### 6. Lock the tablet into the app (kiosk mode)

**iPad (Guided Access)**

1. **Settings → Display & Brightness → Auto-Lock → Never**, so the screen stays on.
2. **Settings → Accessibility → Guided Access →** turn it on.
   - **Passcode Settings → Set Guided Access Passcode.** Pick one only managers know.
   - **Display Auto-Lock → Never.**
3. Open Time Clock, then **triple-click the side button** (or the Home button on older iPads) → **Start**.
4. To leave: triple-click and enter the Guided Access passcode.

**Android (app pinning)**

1. **Settings → Security** (on some phones **Security & privacy → More security settings**) → **App pinning** (or "Screen pinning") → on, and turn on **Ask for PIN before unpinning**.
2. Keep the screen on: **Settings → Display → Screen timeout** to the longest. Or turn on **Developer options → Stay awake** (screen stays on while charging); open Developer options by tapping **Settings → About tablet → Build number** seven times.
3. Open Time Clock → open **Recent apps** → tap the app's icon at the top of its card → **Pin**.
4. To leave: hold **Back** and **Overview** together (or swipe up and hold), then enter the device PIN.

Mount the tablet near the door at chest height, keep it plugged in, and make sure it's on the office Wi-Fi.

### Raspberry Pi instead of a tablet

A Raspberry Pi 3 or newer works as the wall clock: on power-up it opens the time clock full screen, with no desktop to escape to.

**You need:** the Pi and its power supply, a microSD card (16 GB or more), a screen, and a USB keyboard for setup. The time clock fits the 7" Raspberry Pi touch displays: on the original 800×480 one, the clock and PIN pad sit side by side.

- **Screen:** a touchscreen is best, for example the official Raspberry Pi Touch Display or any HDMI touch monitor.
- **No touchscreen?** A normal monitor plus a USB number pad works for clocking in: type the PIN, then press **Enter** for Clock In/Out. Admin then needs a mouse.

1. **Prepare the card on a computer.** Install [Raspberry Pi Imager](https://www.raspberrypi.com/software/) and choose:
   - **Device:** your Pi model.
   - **OS:** Raspberry Pi OS (other) → **Raspberry Pi OS Lite (64-bit)**.
   - **Storage:** your microSD card. Writing **erases** it.

   When it offers **OS customisation**, choose **Edit settings** and set:
   - **hostname:** `timeclock`
   - a **username and password**
   - your office **Wi-Fi**
   - time zone **America/New_York**
   - under **Services**, **Enable SSH** (password authentication)

   Then write the card.
2. **Start the Pi.** Put the card in, connect the screen and keyboard, and plug in the power. The first start takes a few minutes. Sign in at the text prompt with the username and password from step 1.
3. **Run the setup** by typing this, with your own address in both places (all on one line):

   ```bash
   curl -fsSL https://raw.githubusercontent.com/<your-username>/<repository-name>/main/scripts/raspberry-pi-kiosk.sh | bash -s -- https://<your-username>.github.io/<repository-name>/
   ```

   It installs Chromium and a small kiosk program, sets the Pi to sign in by itself and keep the screen on, and opens the time clock on power-up. When it says **Done**, type `sudo reboot`.
4. **Set it up like a tablet.** The Pi restarts into the time clock. With the keyboard, sign in with the kiosk email and password, then follow step 5 from **Tap Admin** onwards.
5. **Unplug the keyboard** (keep the number pad, if you use one). Mount the screen and keep the Pi on power and Wi-Fi.

**Admin from your phone or computer.** The Pi's touchscreen has no keyboard for typing names, and **Share PDF** / **Share CSV** on the Pi would only save the file on the Pi itself. So for admin work (adding employees, timesheets, PDFs), open your time clock address on your phone or computer, sign in with the same kiosk email and password, and tap **Admin**. On a phone, Share PDF opens the share sheet; on a computer, it downloads the file. Fixing a punch or checking who's in works fine on the Pi's screen.

To change something later, sign in from a computer with `ssh <username>@timeclock.local`. The kiosk only runs on the Pi's own screen. `sudo reboot` restarts it, and running the setup command again changes the address.

> **About the Pi's clock:** a Raspberry Pi has no battery-backed clock (except a Pi 5 with its clock battery). It sets its time from the internet. If it restarts while the internet is down, for example after a power cut, its clock can come back wrong. When the time clock notices this, it shows **Waiting for the correct time** and doesn't take punches until it's back online, so no punch gets a wrong time. To avoid even that short wait, add a real-time clock board (for example one with a DS3231 chip) or use a Pi 5 with its clock battery.

---

## More than one company

One time clock website can serve several companies, each with its **own Supabase project**, so their employees, PINs and hours never mix. App updates reach every company at once.

1. **Create the company's Supabase project** and do steps 1–3 in it: the project, every file in `supabase/migrations`, the kiosk user and its registration, and sign-ups off. Skip step 4: the website already exists. If it's a client's company, create the project in **their** Supabase account and have them invite you, so the data belongs to them. (Supabase's free plan allows 2 projects per account.)
2. **Make the company's setup link.** On any device that's set up, go to **Admin → Settings → Switch to a different company…**. A device that isn't signed in has **Set up a different company** on its sign-in screen instead. Enter the new project's **Project URL** (Project Settings → Data API) and **publishable key** (Project Settings → API Keys), then tap **Check**. Copy the **setup link** it shows and keep it somewhere safe. Tap **Back** if this device should stay with your company.
3. **On each of that company's devices,** open the setup link once, then sign in with that company's kiosk email and password. On a Raspberry Pi, use the setup link as the address in the setup command (step 3), inside single quotes: `... | bash -s -- 'https://<you>.github.io/<repo>/#setup=...'`.

Each company's devices show that company's setup link in **Admin → Settings → Set up another tablet**.

- **Switching a device in use to another company** needs the current company's admin PIN. It's refused while punches are still waiting to be sent, so none are lost.
- **Database updates:** when a new file appears in `supabase/migrations`, run it in **every** company's Supabase project.
- **Google Sheet (optional):** deploy the function separately in each company's project (G1–G3).

## Optional: copy timesheets to a Google Sheet

Skip this if the tablet is enough. If you set it up, a small Supabase function copies each pay period to its own tab in a Google Sheet the morning after the period ends.

### G1. Deploy the function

The build in step 4 also makes `pay-report.js`: the whole function in one file, ready to paste.

**Option A: in the dashboard (nothing to install)**

1. Open `https://<your-username>.github.io/<repository-name>/pay-report.js` in your browser, select all and copy.
2. In Supabase, go to **Edge Functions → Deploy a new function → Via Editor**. Name it exactly `pay-report`, replace the sample code with what you copied, and click **Deploy**.
3. Open the function's **Details** (or settings) and turn **off** "Verify JWT" / "Enforce JWT verification". The function checks its own secret instead.

**Option B: with the Supabase CLI** (needs Node.js on your computer)

```bash
npx supabase login
npx supabase link --project-ref <your-project-ref>
npx supabase functions deploy pay-report --no-verify-jwt --use-api
```

### G2. Connect Google Sheets

The function writes to a sheet through a Google *service account*: a robot user that only sees the sheets you share with it.

1. Go to [console.cloud.google.com](https://console.cloud.google.com) and create a project (top bar → project picker → **New project**), e.g. `timeclock`.
2. **APIs & Services → Library**, search for **Google Sheets API**, and click **Enable**.
3. **IAM & Admin → Service Accounts → Create service account**. Name it `timeclock` and click **Done**. You don't need to give it roles.
4. Click the new service account → **Keys → Add key → Create new key → JSON**. A `.json` file downloads. Keep it private.
5. Create a Google Sheet (e.g. "Payroll hours"). Click **Share**, paste the service account's email (`timeclock@<project>.iam.gserviceaccount.com`, also in the JSON as `client_email`), choose **Editor**, untick "Notify", and share.
6. In Supabase, go to **Edge Functions → Secrets** and add:
   - Name `GOOGLE_SERVICE_ACCOUNT`; value: open the JSON file in a text editor and paste **the whole thing**.
7. On the tablet, **Admin → Settings → Google Sheet (optional)**: paste the sheet's link and save.
8. **Admin → Timesheets → Send this pay period to the sheet** to check that the tab appears.

Each pay period gets its own tab, named like `2026-12-14 to 2026-12-27`, with the totals, anything that needs review and every clock-in and clock-out. Sending a period again replaces its tab.

> If Google says "Service account key creation is disabled", your Google Workspace has a policy against keys. A personal Gmail account doesn't, or ask your Workspace admin.

### G3. Run it automatically every other week

1. Open [`supabase/schedule.sql`](supabase/schedule.sql), change the line marked `EDIT` to your Project URL, paste the whole file into **SQL Editor** and **Run**.
2. It prints a random value under **copy this into CRON_SECRET**. In **Edge Functions → Secrets**, add `CRON_SECRET` with that value.

The function is now called every morning at 11:15 UTC (6:15 AM Eastern in winter, 7:15 AM in summer). On the morning after a pay period ends, it writes that period's tab. On other days it does nothing. If writing fails, it tries again the next morning. Running it the morning after (not at midnight) lets overnight shifts finish first.

Your Edge Function secrets should now be `GOOGLE_SERVICE_ACCOUNT` and `CRON_SECRET`. `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided automatically.

---

## Using it

**Employees:** type your 4-digit PIN, or tap **Tap your name instead**, pick your name and type your PIN. Tap the big button. The screen confirms with your name and the time, then goes back after 3 seconds.

**Work notes:** before tapping the big button, tap **Add a note**, type what you worked on (or plan to) with the keys on the screen, then tap **Clock In** / **Clock Out** right there. Notes are up to 500 characters. **Back** keeps the note so you can check it first. A keyboard plugged into the Raspberry Pi works too.

**When the Wi-Fi is down,** the top bar shows **Offline** and how many punches are saved on the tablet. Clocking in and out works as usual. The tablet sends the punches as soon as it's back online. Admin needs a connection.

**Forgot to clock out?** If a clock-in has been open longer than 16 hours (adjustable), the kiosk treats it as forgotten. The person sees **Clock In** again with a note that their manager will fix the missing clock-out. That shift is flagged in **Admin → Now** and **Admin → Timesheets**, and counts **0 hours until you fix it**.

**Fixing punches:** **Admin → Punches**, pick the person and the pay period. Flagged shifts have an **Add clock-out** / **Add clock-in** button. Tap any time to edit or delete it. **Add missed punch** adds one anywhere. Every change needs a short reason and is written to the **Edit log** with your name. The log can't be edited.

**Timesheets:** tap **Admin** and enter your admin PIN, then **Timesheets**. It opens on the current pay period; use **‹ ›** to go back to earlier ones. You'll see:
- everyone's hours: week 1, week 2, regular, overtime and total
- **Needs review:** missed punches to fix
- **Clock-ins and clock-outs:** every shift for each person, with the date, times, hours and what they worked on (their clock-in and clock-out notes, under each shift). Pick one person from the menu to see only theirs. **Fix punches** (or **Edit punches**) opens that person's punches for the same pay period.

**Share PDF** makes a printable timesheet (totals, items to review and every clock-in and clock-out with its work notes). **Share CSV** gives two spreadsheet files: the totals, and every clock-in and clock-out with a **Work notes** column. Both open the tablet's share sheet, so you can **Save to Files**, AirDrop, print or send them to whoever runs payroll. If you fix a punch, the timesheet updates right away.

**Hours by client (optional):** turn on **Admin → Settings → Hours by client**. Employees then tap **Add clients & hours** and write each client with their time:

- hours: `Smith 3 hrs, Jones 5 hrs` (also `2.5h`, `2h 30m`, `1:30 hrs`, `45 min`)
- start and finish: `Smith 7-11, Jones 11:30-4` (am/pm optional)
- one client all day: just `Smith`
- a description can follow the time: `Smith 3h brakes, Jones 5h oil change`

**Admin → Timesheets → Hours by client** shows each client's hours for the pay period; tap a client to see who worked on it. Capital letters, punctuation and a trailing "s" don't matter ("Smith", "smith", "Smiths" are one client). A few minutes' difference from the shift (lunch, rounding) is spread between that shift's clients, so the client totals plus **Not given to a client** always equal the payroll total. **Notes to check** lists shifts with no client, hours that don't add up, notes it couldn't read, and names that look like a typo of another client ("Smtih" next to "Smith"). Tap **Edit note** to fix one; every fix goes in the **Edit log**. **Share PDF** adds an hours-by-client page, and **Share CSV** adds a third file, `…-hours-by-client.csv`.

**Changing a PIN or deactivating someone:** **Admin → Employees → Edit**. Deactivated people can't clock in; their past hours stay in the timesheets.

**More admins:** **Admin → Settings → Admins → Add admin**. Each admin has their own PIN, so the edit log shows who did what.

Admin locks itself after 3 minutes without a touch, or when the app is closed.

## How hours are calculated

- Punches are stored in UTC. Days, weeks and pay periods use the office time zone (America/New_York), including daylight-saving changes. A shift across the fall-back night is 9 real hours, not 8.
- A pay period is 14 days from the start date you set: two 7-day workweeks that begin on the same weekday as the period.
- **Overtime** is time over **40 hours in each workweek**, not over 80 for the period. 45 + 32 hours is 5 overtime and 72 regular.
- **Overnight shifts** count as one shift. A shift that runs past a week boundary (or the end of the pay period) is split there, so each part counts in the week (and period) it was worked.
- **Missed punches are never guessed.** These are flagged in **Needs review** in the timesheets, the PDF and the admin screens:
  - A clock-in followed by another clock-in, or left open past the limit, is a **missing clock-out**. It counts 0 hours until fixed.
  - A clock-out with no clock-in before it is a **missing clock-in**. It counts 0.
  - A complete shift over the limit is a **very long shift**. It is counted, but flagged so you can check it.
  - Someone still clocked in (e.g. right now, or working overnight at the end of the period) is counted up to now or the end of the period, whichever is first, and flagged.
- Hours are rounded to hundredths once per workweek, so week 1 + week 2 = regular + overtime = total, exactly.

These rules are tested in [`supabase/functions/_shared/hours.test.ts`](supabase/functions/_shared/hours.test.ts).

## Security notes

- The database is closed. Tables can't be read or written through the API, even by the tablet. The app can only call specific database functions. Each one checks that the caller is a registered kiosk account, and admin functions also need a live admin session.
- **Admin PINs** are checked on the server (bcrypt) and never leave the database. Five wrong admin PINs in 10 minutes lock admin login for 10 minutes. Admin sessions expire after 15 idle minutes.
- **Employee PINs** are checked on the tablet so clocking in works offline. The tablet keeps salted hashes, never the PINs. A 4-digit PIN deters casual cheating, which is what a time clock needs. Five wrong PINs in a row pause the keypad for 30 seconds.
- The `service_role`/secret key is only used inside the optional Edge Function. It never goes in the app.
- Supabase pauses free projects after about a week with no activity. A tablet that's on keeps it active. If the office is closed longer and the project pauses, restore it from the dashboard. The tablet keeps punches until it can send them.

## Troubleshooting

| What you see | What to do |
|---|---|
| "Almost there… doesn't know which Supabase project" | The two variables from step 4 are missing or misspelled. Fix them and re-run the workflow. |
| "That email and password didn't work" | Use the kiosk user from step 3, and make sure **Auto Confirm User** was ticked. |
| "Register this kiosk account" | Run the SQL it shows (step 3.2), then tap **Check again**. |
| **Share PDF** downloads instead of opening the share sheet | That browser can't share files. Open the downloaded file and share or print it from there. |
| Sheet: `Google sign-in failed` | The `GOOGLE_SERVICE_ACCOUNT` secret isn't the complete JSON file. Paste it again. |
| Sheet: `…shared with the service account as Editor` | Share the sheet with the `client_email` from the JSON, as Editor, and check the link in Admin → Settings. |
| Sheet: `not set up: …` | The message says what's missing: the sheet link in Admin → Settings, or the function secret. |
| "Could not reach the pay-report function" | Deploy the function (step G1) with the exact name `pay-report`. |
| `Wrong or missing CRON_SECRET` in the function logs | The `CRON_SECRET` secret must match what `schedule.sql` printed. Re-run its last line to see it again. |
| `No service key` | Add an Edge Function secret `SERVICE_ROLE_KEY` with your secret (service_role) key. |
| No new tab in the sheet | **Admin → Timesheets → Google Sheet** lists each run. Supabase → **Integrations → Cron** shows the daily job and its runs. Make sure the pay period start date is set. |
| **Waiting for the correct time** on the screen | The device restarted without the internet and its clock may be wrong. It clears by itself once it's back online. Check the Wi-Fi. |
| Raspberry Pi shows a text prompt instead of the time clock | Sign in over SSH and run the setup command again (Raspberry Pi section, step 3), then `sudo reboot`. |
| Admin PIN gives "DELETE requires a WHERE clause" | Run `supabase/migrations/20261219120000_admin_login_fix.sql` in the Supabase SQL Editor (step 2.3), then try the PIN again. |
| "Switch to a different company?" | A setup link for another company was opened. Tap **Cancel and keep …** unless you meant to move this device. |
| "That setup link didn't work" | Part of the link is missing. Copy the whole link again from **Admin → Settings**. |
| No **Hours by client** switch in Settings | Run `supabase/migrations/20261221000000_client_hours.sql` in that company's Supabase SQL Editor (step 2.3). |
| No **Add a note** button | Run `supabase/migrations/20261219000000_punch_notes.sql` in the Supabase SQL Editor (step 2.3). The button appears within a minute. |
| A punch "needs admin" | The server refused it (e.g. the tablet's clock was far off). **Admin → Now → This tablet** shows it, with Retry and Discard. |

## For developers

```bash
npm install
cp .env.example .env.local   # fill in your Supabase URL and key
npm run dev                  # http://localhost:5173
npm test                     # hours/overtime math, timesheets, PDF, Sheets client, offline queue
npm run test:db              # migrations + database functions on a local Postgres (needs psql as superuser)
npm run build                # app in dist/, plus dist/pay-report.js (the function bundled into one file)
```

| Path | What |
|---|---|
| `supabase/migrations/…_timeclock.sql` | Tables, access rules, kiosk and admin functions |
| `supabase/migrations/…_punch_notes.sql` | Work notes on punches |
| `supabase/migrations/…_client_hours.sql` | Hours-by-client setting, fixing notes |
| `supabase/functions/_shared/clients.ts` | Reads clients and hours from notes |
| `supabase/schedule.sql` | Optional daily pg_cron job that calls the function |
| `supabase/functions/_shared/` | Hours engine, pay periods, time zones, timesheet (CSV/Sheet/PDF), Google client. Shared by the app and the function. |
| `supabase/functions/pay-report/index.ts` | The optional Edge Function (Google Sheet) |
| `src/lib/` | Supabase calls, offline storage and sync queue, PIN checks, status |
| `src/lib/project.ts`, `src/screens/Company.tsx` | Which company's project a device uses; setup links |
| `src/screens/Kiosk.tsx` | Clock, PIN pad, names, Clock In/Out, work notes, confirmation |
| `src/components/TouchKeyboard.tsx` | The on-screen keyboard for notes |
| `src/admin/` | Now, Timesheets, Punches, Employees, Edit log, Settings |
| `scripts/raspberry-pi-kiosk.sh` | Sets up a Raspberry Pi as the wall clock |
| `test-db/` | SQL tests and a minimal stand-in for Supabase's built-in schemas |
