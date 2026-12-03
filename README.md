# Shift Manager

A web app that runs a contact center's shift bids and the scheduling around them. Agents rank the shifts they want, the app hands out seats by rank, and the final schedules go straight onto the workforce management timeline in [Assembled](https://www.assembled.com/) and into Zoho. After the bid, agents trade shifts and swap rest days with each other, with admin approval. Coaches get their own bid, each LOB's agents are shared out between its coaches by schedule overlap, and team leads see every coach's team. Around the bid sit the day-to-day reports: PTO capacity with the pending requests, shrinkage, an overtime contest, and the real-time analysts' own weekly schedule.

(The app used to be called Shift Bidding; this repo keeps that name.)

**[Try the live demo →](https://spacecarl9001.github.io/shift-bidding-demo/)**

The demo is the real app (`public/app.js`, with example names swapped for made-up ones) and the real server code (`api/` and `lib/`) running in your browser on made-up people. A stand-in for Supabase, Assembled and Zoho in your browser replaces the network, so you can click everything, including approving swaps, "pushing" schedules and sending them to Zoho, and nothing leaves the page. Use the **Demo** button (bottom right) to sign in as:

- an **owner** admin with every permission (the RTA group included),
- a **supervisor**, an admin who can only approve swaps and set windows,
- **Maria**, a Support agent ranking shells in a new bid while she keeps working her current shift,
- **Jordan**, a Sales agent with an assigned shift, a coach, and a rest-day swap request to answer,
- **Nora**, a Sales coach, who switches between her team, her team's overtime and her own coach bid,
- **Victor**, the team lead for Service Recovery and Escalations,
- **Iris**, a real-time analyst who views the admin screens and asks for changes to her own days.

**Reset the demo data** puts it back the way it started.

## What it does

**Home**: admins land on today's picture across every bid group: swaps and trades waiting, bid windows open now, results not published, published shifts not in Assembled yet, each group's progress, the RTAs working today, and shortcuts to the reports.

**For admins** (nine steps, one LOB at a time)
1. **Agents**: sync the roster from Assembled (people Assembled deleted are marked as not bidding), import scorecard ranks from a CSV, approve schedule accommodations in tiers, clear one agent's picks, and reset logins.
2. **Shift shells**: the shifts agents can bid on, with seats per shell. Import them from a CSV, group them into sets, and see the demand for each.
3. **Bid window**: when each LOB can bid, optionally requiring a full ranking. **Start a new bid** clears the last bid for the next one while everyone keeps working, and swapping rest days on, their current shift until the new schedule is pushed.
4. **Auto assign**: hands out seats in rank order. Manual assignments go first, then accommodation tiers, then ranks. Ties go to whoever bid first, and anyone whose picks are all taken gets a random open seat.
5. **Results**: review and export the results, then publish them. Agents see nothing until a LOB is published. After the bid, give a late joiner an open seat, move someone, or unassign them.
6. **Swaps**: approve shift trades (for good; after the push they start on a Monday and rewrite both schedules in Assembled) and rest-day swaps. A swap is previewed against what is really in Assembled before it is approved, and Zoho gets the change too.
7. **Coaches**: Smart Scheduling picks coach schedules from the LOB's own shells to maximise the hours agents share with their coach. The coaches bid on those shifts in their own coach bid, and agents are shared out evenly by schedule overlap. Coach groups are then updated in Assembled. A LOB can have a team lead, and small LOBs can share another LOB's coaches.
8. **Apply to Assembled**: puts the final schedules on the staffing timeline, with a preview first. It skips days where someone already has PTO or training, leaves out people Assembled no longer treats as active, and has an optional transition week so nobody works too many days in a row when their schedule changes. **Breaks** adds Break, Lunch, Break to each day, or moves them to where net staffing is best (Erlang C on the Assembled forecast).
9. **Apply to Zoho**: sends each agent's schedule to the time tracker in Zoho (paid hours, rest days, start and end), matching Zoho's employee names once.

**Reports** (account menu, bottom left)
- **PTO Capacity**: per LOB and day, how many agents may be on PTO (a threshold % of those scheduled), how many are, and the slots left, with PTO coverage shifts adding slots. Below it, the PTO requests still pending in Assembled for that week, with each agent's PTO credits from Zoho, a capacity check in the order they were filed, and a suggestion: approve, a warning, or check by hand.
- **Shrinkage**: unplanned absence each day as a share of scheduled hours, by LOB, and who was out; a day table for Absent, NCNS, Coverage Absence, OT Absence and Undertime with scheduled and actual headcount.
- **OT Contest**: each coach's team ranked by overtime hours per head within Sales, Support and Specialty, with participation and attendance; admins choose which coach sees their own team's numbers.
- **RTA Schedule**: the real-time analysts' week (below).

**RTA group & schedule**: the RTA team is its own locked bid group. Its weekly schedule shows each RTA's shift, rest days and one-day changes (RD, VL, HDVL, A, RDOT, HDRDOT or other hours) with notes; rows are dragged into order. An RTA clicks their own day to ask for a change, and an admin with the RTA permission approves or denies it.

**For agents**: rank shifts by moving them up and down, see the assigned shift and coach once results are published, and trade or swap rest days with a colleague. **For coaches**: their own team with each agent's shift, and their team's overtime. **For team leads**: every coach in their LOB with their agents, view only.

**Permissions**: every admin can view every tab, but each change needs one of nine permissions (roster, shells, windows, assign, swaps, push, manual, admins, rta). These are enforced by the database and the server, not just by greyed-out buttons. Only an admin with "rta" can change the RTA group or give "rta" to someone else.

## How it's built

- **Frontend**: plain JavaScript, HTML and CSS (`public/`), no framework or build step.
- **Backend**: [Supabase](https://supabase.com/) Postgres with row-level security on every table. Writes that must be all-or-nothing (bids, assignments, trades, swaps, open seats, a new bid, RTA requests) are `security definer` functions that do their own checks, and triggers lock the RTA group (`supabase/`).
- **Server functions**: Node.js serverless functions on Vercel (`api/`) for everything that needs the Assembled or Zoho keys: roster sync, schedule push, breaks, swap approval, coach group updates, Zoho records and the workforce reports. Assembled calls are paced to stay under its rate limit.
- **Scheduling logic** (`lib/`):
  - turning weekly shift shells into real times across time zones and daylight saving
  - planning rest-day swaps, permanent trades after the push, and transition weeks against what is already in Assembled
  - breaks and lunch: the break rules, and net staffing from an Erlang C forecast
  - an even split of agents between coaches using the Hungarian algorithm, and a local search for the best coach schedules
  - PTO capacity, pending PTO with credits, shrinkage and the OT contest from Assembled's activities
- **Tests**: `scripts/test-*.js` and `scripts/check-ot-contest.js`, `check-shrinkage-focus.js`, `check-team-lead.js`, `check-zoho-swap.js` and `check-assembled-active.js` run offline. The other `scripts/check-*.js` run against a live Supabase project: they create throwaway users and rows, check what visitors, agents and admins can and cannot do, and clean up afterwards.

```
public/     the browser app (index.html, app.js, rta-schedule.js, styles.css, brand/)
api/        serverless functions, one per file, served at /api/<name>
lib/        scheduling, coaching and report logic shared by the functions
supabase/   database schema, security rules and functions (SQL)
scripts/    offline tests and live database checks
demo/       the browser-only demo: sample data and the stand-in backend
index.html  the demo page (GitHub Pages)
```

## Running the real app

1. Install Node.js 20.12 or newer, then run `npm install`.
2. Create a Supabase project and run the SQL files in `supabase/` in the SQL Editor, in this order (each is safe to re-run):
   1. `schema.sql`
   2. `rls-policies.sql`
   3. `save-functions.sql`
   4. `swaps.sql`
   5. `shift-trades.sql`
   6. `manual-assignments.sql`
   7. `coaching.sql`
   8. `new-bid.sql` (then re-run `swaps.sql`, `coaching.sql`, `save-functions.sql`, `manual-assignments.sql` and `rls-policies.sql`, which use it)
   9. `breaks.sql`, `zoho.sql`, `coach-pools.sql` and `rta.sql`
3. Copy `.env.example` to `.env.local` and fill it in: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_KEY`, `ASSEMBLED_API_KEY`, `ADMIN_EMAILS`, and optionally the `ZOHO_` settings for Apply to Zoho and PTO credits (`npm run zoho:connect`, see `scripts/zoho-token.js`). The Zoho Creator owner and app names in `lib/zohoClient.js` are placeholders for your own.
4. Run `npm run dev` and open http://localhost:3000.
5. Run `npm run check:rls` (and the other `check:*` scripts) to verify the database rules, and `npm run test:pending-pto` and `npm run test:rta-schedule` for the offline tests.

Deploy with `npm run deploy` (Vercel). Never commit `.env.local` or any keys.

## Details

**Transition week.** When pushing a new schedule to Assembled, tick **Transition week** for the first push. From must be a Monday and the push must cover at least that whole week. For each agent it counts the days they are already working in Assembled right before From, then plans that first week so they keep every shift without working too many days in a row (at most 5 for 4-day schedules and 6 for 5-day schedules by default). A shift that would break the limit moves to one of the agent's days off in the same week, at the same hours. A PTO day counts as a working day. The preview lists every move, and flags anyone whose shift could not be placed.

**Starting a new bid** (`start_new_bid()` in `supabase/new-bid.sql`; needs the Shift shells, Bid & trade windows and Auto assign permissions). In one step it keeps each agent's shift that is already in Assembled as their current schedule (`previous_assignments`), sets the LOB's shells aside (`shift_shells.archived_at`), deletes the saved rankings, submit times, results, manual assignments and bid window, unpublishes the results, and removes the trade window and cancels trades still waiting. During the new bid, rest-day swaps keep working on each agent's current shift (`current_shift_id()`); permanent trades are on the new results. When Apply to Assembled pushes an agent's new shift, their kept shift is removed, so day swaps move over agent by agent.

**Publishing results.** Agents only see auto assign results once an admin publishes their LOB on the Results tab. Until then, agents see neither their own assigned shift nor anyone else's, and cannot ask for trades and day swaps (except rest-day swaps on their current shift during a new bid).

**Coach groups.** Admins set how many coaches a LOB has, and the app picks that many of the LOB's shift shells as coach schedules, the set where agents share the most hours with their own coach after the even split; the schedules can be edited by hand. Every coach gets about the same number of agents (within one), matched to their hours. **Update Assembled** moves each agent into their coach's group there, keeping every other team they are on. **Coach bids** turn the coach schedules into 1-seat shells in a "<LOB> Coaches" bid group. A LOB's **team lead** (saved in `app_settings`, `lib/teamLead.js`) signs in to a view-only page of every coach and agent; LOBs with no coaches of their own can share another LOB's coaches and lead (`supabase/coach-pools.sql`).

**Shift trades and day swaps.** Shift trades happen inside each LOB's trade window: two agents trade their assigned shifts for good, the partner accepts and an admin approves. Before the push, approving exchanges the two assignments. After the push (`lib/tradeAfterPush.js`), the admin picks the Monday the new shifts start and previews; approving rewrites both agents' days in Assembled from then to the end of their pushed schedule (training, meetings and time off kept), exchanges the assignments, and sends Zoho their new schedules. Day swaps swap rest days in one Monday-to-Sunday week: on the day each agent picks up, they start at the partner's usual start time and work their own length, breaks and lunch, as "Shift Swap". Approval waits until both schedules are in Assembled and puts the original days back if Assembled fails part way.

**Pending PTO** (`lib/pendingPto.js`, under PTO Capacity) lists the PTO requests still pending in Assembled that touch the week shown, by day and then oldest filed first. Approved PTO takes each day's slots first; pending requests then take what is left in filing order, so a request "fits" only if it still fits after everyone who filed before it. PTO credits are the agent's remaining VL hours in Zoho's Attendance app (report Leave Credits), matched by the Zoho name confirmed on Apply to Zoho, else by name; a request needs the agent's paid hours on each day it covers (their shift minus the 1 hour lunch), and an agent's earlier pending requests use their hours first. It is view only: Assembled's API cannot approve or deny time off, so requests are approved in Assembled, then Zoho.

**RTA group and RTA Schedule** (`supabase/rta.sql`, `public/rta-schedule.js`). The RTA group works like any LOB, but only admins with the `rta` permission can change anything in it; the lock is a set of triggers, so it also holds inside the save functions. The schedule's shells are set with **Use these results on the RTA Schedule** on the group's Results tab. Requests from RTAs wait in `rta_requests` until an `rta` admin approves (which writes the day change) or denies them.

**Sign-in and accounts.** People sign in with email first. If the email is on the roster (a synced agent who is not removed, an admin, a team lead or coach, or an OT contest coach) and has no login yet, they create a password on the spot; `api/setup-account.js` creates the login already confirmed, so no confirmation email is sent. Forgotten passwords: an admin clicks **Reset login** on the Agents roster. Admins and their permissions are managed on the **Admins** screen; nobody can remove themselves or their own Manage admins.

## The demo

`demo/mock.js` gives the app the same Supabase client it normally gets, with the same `from()`, `rpc()` and `auth` calls, backed by tables in `localStorage`. Its row-level security rules, triggers and database functions follow `supabase/*.sql`, the RTA lock included. For `/api/*`, the demo runs the real handlers from `api/*.js` and `lib/*.js`, packed for the browser into `demo/lib-bundle.js` by `node demo/build.js`. They get a `fetch` that answers Supabase's REST API (as the service role), Assembled's API and Zoho's API from the sample data, so PTO Capacity, Shrinkage, the OT Contest, the team lead page, breaks, Apply to Assembled and Apply to Zoho all run production code. Only `api/config.js`, `setup-account.js`, `accounts.js` and `keepalive.js`, which manage Supabase logins, are small stand-ins in `demo/mock.js`. In the bundle, the Assembled client skips its rate-limit pacing (nothing goes over a network), and the OT contest roster is made from the sample data. `demo/seed.js` makes all the sample data, with dates worked out from today, so the demo is always mid-cycle. All names, emails and teams in it are made up.

`public/app.js` is the real app with example names swapped for made-up ones. These lines differ from the production app (line numbers in this repo):

- 27 and 4804: the name of the time tracker in Zoho, in two descriptions
- 247, 249, 250 and 252: the colour switch's labels and theme name (the demo has one look, so the switch is hidden)
- 833, 1972, 3562, 3707, 4203 and 4355: example names in input placeholders and a comment
- 1316: the name of the attendance app in Zoho, in the PTO credits note
- 1560, 1632, 1689, 1696, 1712, 1714, 5042, 5064 and 5066: the name of one overtime activity type ("Extra Overtime")
- 1634: the name of a US team
- 1766 and 1817: the admin email domain (example.com)
- 3506: LOB names in a comment

The rest of the repo is the production code with the same kind of swaps: example names, emails, team and LOB names, and the Zoho account and app names in comments, tests and `lib/zohoClient.js`. `lib/bfcm-roster.json` is a made-up example roster.
