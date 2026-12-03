// Pending PTO (served by api/workforce.js with report "pending"): every PTO request still pending in
// Assembled for the next 45 days (ET), oldest filed first, with
//   - headcount: whether it fits the LOB's PTO limit on each day (PTO Capacity's numbers, lib/ptoCapacity.js).
//     Approved PTO takes the slots first; pending requests then take what is left in filing order
//     (first filed, first served), so a request is "within" only if it still fits after everyone who
//     filed before it.
//   - VL credits: the agent's Remaining VL hours in Zoho (Attendance app > Leave Credits) against the
//     hours this request needs. An agent's earlier pending requests use their hours first.
// View only: requests are approved in Assembled (its API cannot approve or deny), then in Zoho.
// Required env vars: ASSEMBLED_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_KEY; for VL credits the ZOHO_ keys,
// with the ZohoCreator.report.READ scope (scripts/zoho-token.js).
//
// Body: { report: "pending", weekStart?: "2026-12-14" }   (PTO Capacity's week, checked too: pendingDates)
//   -> { from, to, dates: [checked ET dates], rows: [row], zoho: { state: "ok" | "off" | "error", message } }
//   row: { id, name, email, lob, filedAt, reason, start, end, headcount, hoursNeeded, hoursAssumed, vl,
//          days: [{ date, hours, status, position?, allowed? }], suggestion: { action, reasons } (suggestion()) }
//   headcount: "within" | "over" | "unchecked" (no one in the LOB scheduled yet) | "none" (not a PTO LOB)
//   day status: "within" | "over" | "rest" (not scheduled that day, but scheduled that week: no slot, no hours)
//               | "already" (approved PTO that day already) | "noschedule" (no schedule in Assembled yet, for the
//               LOB that day or the agent that week: not checked, hours still counted) | "nolimit" (not a PTO LOB)
//   vl: { state: "ok" | "short" | "nomatch" | "off", left?, sl?, need, earlier? }   left = VL hours before this
//       request (below 0 when the agent's earlier pending requests already use more than they have), earlier = hours those used
//
// Hours a request needs, per day: the agent's paid hours that day, or the request's own length on that
// day if shorter. Paid hours are the agent's shift that day in Assembled (still there while the request is
// pending), else their current shift in the app; either way the shift's length minus the 1 hour lunch.
// With neither, 8 paid hours are assumed (hoursAssumed).

const { isAdminEmail } = require("./admins");
const { readRoster, readCapacity, assembledApi, TZ, addDays, dayStartIn } = require("./ptoCapacity");
const { localDate, eachDate } = require("./schedule");
const { paidHours: shellPaidHours, words, matchEmployee } = require("./zoho");
const { zohoClient } = require("./zohoClient");

const WINDOW_DAYS = 45;
const ASSUMED_PAID_HOURS = 8;
const PENDING_LOOKBACK_DAYS = 730;   // pending requests filed up to two years ago are still listed
const round2 = n => Math.round(n * 100) / 100;
// The seven dates of the Monday-to-Sunday week a date is in.
const weekOf = date => { const monday = addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7)); return [0, 1, 2, 3, 4, 5, 6].map(i => addDays(monday, i)); };

// The ET days of `dates` that [start, end) (UNIX seconds) overlaps, with the hours on each.
function requestDays(start, end, dates) {
  const out = [];
  for (const date of dates) {
    const from = Math.max(start, dayStartIn(date, TZ)), to = Math.min(end, dayStartIn(addDays(date, 1), TZ));
    if (to > from) out.push({ date, hours: round2((to - from) / 3600) });
  }
  return out;
}

// Each roster agent's Leave Credits record: { [agent id]: { vl, sl, name } | null }. An admin-confirmed
// Zoho name (Apply to Zoho's zoho_names) is used first; otherwise the one record whose name matches the
// app name (lib/zoho.js matchEmployee: same words, or same first and last word...). No guess when two match.
function matchCredits(roster, confirmed, records) {
  const key = n => words(n).join(" ");
  const byName = {};
  for (const r of records) (byName[key(r.Name)] ||= []).push(r);
  const names = records.map(r => r.Name);
  const num = v => { const n = Number(v); return v === "" || v == null || !Number.isFinite(n) ? 0 : n; };
  const out = {};
  for (const a of roster) {
    let rec = null;
    const sure = confirmed[a.id] && byName[key(confirmed[a.id])];
    if (sure && sure.length === 1) rec = sure[0];
    else {
      const { best } = matchEmployee(a.name, names);
      const hits = best ? byName[key(best)] : null;
      if (hits && hits.length === 1) rec = hits[0];
    }
    out[a.id] = rec ? { vl: num(rec.Remaining_VL_Hrs), sl: num(rec.Remaining_SL_Hrs), name: rec.Name } : null;
  }
  return out;
}

// The page's rows (see the top of this file), oldest filed first.
//   requests: pending PTO requests from Assembled ({ id, agent_id, created_at, start_time, end_time, description }).
//     Assembled files a request under the person's id (agents.assembled_id), while schedules and PTO
//     activities use their agent id (agents.assembled_agent_id).
//   roster: agents of the PTO LOBs ({ id, name, lob, assembled_id, assembled_agent_id })
//   people: everyone else, by person id: { [assembled_id]: { id, name, lob, email, assembled_agent_id } }
//     (their PTO credits and paid hours are looked up by id too; their LOB has no PTO limit here)
//   capacity: readCapacity()'s result for `dates`; paidHours: { [agent id]: paid hours a day }
//   credits: null or { connected: false } when Zoho can't be read, else { connected: true, byAgentId } (matchCredits)
function planPending({ requests, roster, capacity, dates, paidHours, credits, people = {} }) {
  const byPerson = new Map(roster.filter(a => a.assembled_id).map(a => [a.assembled_id, a]));
  const slots = {};                                    // "LOB|date" -> { allowed, used, scheduled }
  for (const l of capacity.lobs) for (const d of l.days) slots[`${l.lob}|${d.date}`] = { allowed: d.allowed, used: d.onPto.length, scheduled: d.scheduled };
  const vlUsed = {};
  const rows = [];
  const sorted = [...requests].sort((a, b) => a.created_at - b.created_at || String(a.id).localeCompare(String(b.id)));
  for (const r of sorted) {
    const span = requestDays(r.start_time, r.end_time, dates);
    if (!span.length) continue;
    const agent = byPerson.get(r.agent_id), other = people[r.agent_id];
    const who = agent || (other && other.id != null ? other : null);   // whose credits and paid hours
    const paid = who && paidHours[who.id] != null ? paidHours[who.id] : null;
    const perDay = paid ?? ASSUMED_PAID_HOURS;
    const agentId = agent ? agent.assembled_agent_id : other && other.assembled_agent_id;
    const sched = agentId && capacity.schedByAgent[agentId], onPto = agentId && capacity.ptoByAgent[agentId];
    let assumed = false;
    // A slot on `date`, in filing order, unless the agent already has approved PTO that day.
    const take = (date, hours, s) => {
      if (onPto && onPto.has(date)) return { date, hours: 0, status: "already" };
      if (s && s.scheduled === 0) return { date, hours, status: "noschedule" };
      if (!s) return { date, hours, status: "nolimit" };
      const position = ++s.used;
      return { date, hours, status: position <= s.allowed ? "within" : "over", position, allowed: s.allowed };
    };
    // The shifts the request covers. Assembled makes the approved PTO one event per shift piece, starting
    // where the request or the shift starts, and PTO Capacity counts it on that ET date; so an overnight
    // shift is one day, and two pieces starting the same date are one day (at most a shift's paid hours).
    const pieces = {};                                 // date -> { hours, cap, from, to }
    for (const run of (agentId && capacity.runsByAgent && capacity.runsByAgent[agentId]) || []) {
      const from = Math.max(run.start, r.start_time), to = Math.min(run.end, r.end_time);
      if (to <= from) continue;
      const date = localDate(from, TZ), len = (run.end - run.start) / 3600, runPaid = len > 5 ? len - 1 : len;
      const p = pieces[date] ||= { hours: 0, cap: 0, from, to };
      p.hours += Math.min((to - from) / 3600, runPaid); p.cap = Math.max(p.cap, runPaid);
      p.from = Math.min(p.from, from); p.to = Math.max(p.to, to);
    }
    const covered = date => Object.values(pieces).some(p => p.from < dayStartIn(addDays(date, 1), TZ) && p.to > dayStartIn(date, TZ));
    const days = [];
    for (const date of dates) {
      const s = agent ? slots[`${agent.lob}|${date}`] : null;
      const p = pieces[date];
      if (p) { days.push(take(date, round2(Math.min(p.hours, p.cap)), s)); continue; }
      const day = span.find(x => x.date === date);
      if (!day || covered(date)) continue;               // not in the request, or part of a shift dated earlier
      // No shift of the agent in this part of the request: by ET day, as before.
      const shiftThatDay = agentId && capacity.paidByAgentDay && capacity.paidByAgentDay[agentId] && capacity.paidByAgentDay[agentId][date];
      const dayPaid = shiftThatDay || perDay, need = Math.min(day.hours, dayPaid);
      const assume = () => { if (!shiftThatDay && paid == null && day.hours >= dayPaid) assumed = true; };
      // Nothing at all in Assembled that Monday-to-Sunday week: the agent's schedule isn't there yet,
      // which is not the same as a rest day.
      if (s && s.scheduled === 0 || !sched || !weekOf(date).some(d => sched.has(d))) {
        if (!(onPto && onPto.has(date))) assume();
        days.push(onPto && onPto.has(date) ? { date, hours: 0, status: "already" } : { date, hours: need, status: "noschedule" });
        continue;
      }
      if (!sched.has(date)) { days.push({ date, hours: 0, status: "rest" }); continue; }
      const d = take(date, need, s);
      if (d.status !== "already") assume();
      days.push(d);
    }
    if (!days.length) continue;
    const has = st => days.some(d => d.status === st);
    const headcount = !agent ? "none" : has("over") ? "over" : has("noschedule") ? "unchecked" : "within";
    const hoursNeeded = round2(days.reduce((n, d) => n + d.hours, 0));
    let vl = { state: "off", need: hoursNeeded };
    if (credits && credits.connected) {
      const c = who ? credits.byAgentId[who.id] : null;
      if (!c) vl = { state: "nomatch", need: hoursNeeded };
      else {
        const earlier = round2(vlUsed[who.id] || 0), left = round2(c.vl - earlier);
        vlUsed[who.id] = earlier + hoursNeeded;
        vl = { state: left >= hoursNeeded ? "ok" : "short", left, sl: c.sl, need: hoursNeeded, earlier };
      }
    }
    rows.push({
      id: r.id, name: (agent && agent.name) || (other && other.name) || "Unknown agent", lob: agent ? agent.lob : (other && other.lob) || "",
      email: (agent && agent.email) || (other && other.email) || "",
      filedAt: r.created_at, reason: String(r.description || "").trim(), start: r.start_time, end: r.end_time,
      days, headcount, hoursNeeded, hoursAssumed: assumed, vl,
    });
  }
  return rows;
}

// The dates to check: the next WINDOW_DAYS days from today, plus the Monday-to-Sunday week PTO Capacity
// shows when it falls outside them (its days before today come first). Checking the 45 days even when
// only one week is shown keeps "first filed, first served" and each agent's earlier requests using
// their VL hours first.
function pendingDates(today, weekStart = null) {
  const window = eachDate(today, addDays(today, WINDOW_DAYS - 1));
  if (!weekStart) return window;
  const week = eachDate(weekStart, addDays(weekStart, 6));
  return [...new Set([...week.filter(d => d < today), ...window, ...week.filter(d => d >= today)])];
}

// What PTO Capacity's pending table suggests for a row: approve when the agent has the PTO credits
// (Remaining VL hours in Zoho) for the request and it fits the LOB's PTO limit; a warning when the
// credits are short or a day is over the limit; check by hand when either can't be told.
// -> { action: "approve" | "warn" | "check", reasons: [text] }
const hrs = n => `${round2(n)} h`;
const shortDay = date => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
function suggestion(row) {
  const warn = [], check = [];
  const overDays = (row.days || []).filter(d => d.status === "over").map(d => shortDay(d.date));
  if (row.headcount === "over") warn.push(`Over the PTO limit on ${overDays.join(", ") || "a day"}`);
  if (row.headcount === "unchecked") check.push("No schedule in Assembled yet, so the limit is not checked");
  const vl = row.vl || {};
  if (vl.state === "short") {
    const left = Math.max(0, vl.left);
    warn.push(`Not enough PTO credits: ${hrs(left)} left${vl.left <= 0 && vl.earlier ? " after their earlier pending requests" : ""}, needs ${hrs(vl.need)} (${hrs(vl.need - left)} short)`);
  }
  if (vl.state === "nomatch") check.push("No match in Zoho Leave Credits");
  if (vl.state === "off" || !vl.state) check.push("PTO credits not available from Zoho");
  if (warn.length) return { action: "warn", reasons: [...warn, ...check] };
  if (check.length) return { action: "check", reasons: check };
  return { action: "approve", reasons: [] };
}

// ---- the request handler ----------------------------------------------------------------------------
async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  const { ASSEMBLED_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!ASSEMBLED_API_KEY || !SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
    return res.status(500).json({ error: "Server is missing environment variables. Check Vercel settings." });
  }
  const sbHeaders = { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}` };

  const token = (req.headers.authorization || "").replace("Bearer ", "");
  if (!token) return res.status(401).json({ error: "Not signed in" });
  const userResp = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${token}` } });
  if (!userResp.ok) return res.status(401).json({ error: "Invalid session" });
  const user = await userResp.json();
  if (!(await isAdminEmail(user.email))) return res.status(403).json({ error: "Admins only" });

  const today = localDate(Math.floor(Date.now() / 1000), TZ);
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = {}; } }
  const asked = String((body && body.weekStart) || "");
  const weekStart = /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : null;
  const dates = pendingDates(today, weekStart);

  // ---- Supabase: roster, thresholds, current shifts, confirmed Zoho names, everyone's names ----------
  const sb = path => fetch(`${SUPABASE_URL}/rest/v1/${path}`, { headers: sbHeaders }).then(r => (r.ok ? r.json() : null));
  let roster, pushed, previous, zohoNames, everyone;
  try {
    [roster, pushed, previous, zohoNames, everyone] = await Promise.all([
      readRoster(SUPABASE_URL, sbHeaders),
      sb("assignments?select=agent_id,pushed_at,shift_shells(start_local,end_local)&pushed_at=not.is.null"),
      // Kept shifts while a new bid runs (supabase/new-bid.sql); absent on projects without it.
      sb("previous_assignments?select=agent_id,shift_shells(start_local,end_local)"),
      sb("zoho_names?select=agent_id,zoho_name"),
      sb("agents?select=id,name,email,lob,assembled_id,assembled_agent_id&assembled_id=not.is.null"),
    ]);
  } catch { roster = null; }                     // a network error reaching Supabase
  if (!roster || !pushed) return res.status(502).json({ error: "Could not read the roster. Try again in a minute." });
  const paidHours = {};
  for (const row of [...(previous || []), ...pushed]) {     // a pushed assignment wins over a kept one
    const shell = row.shift_shells;
    if (shell && shell.start_local && shell.end_local) paidHours[row.agent_id] = shellPaidHours(shell);
  }
  const people = Object.fromEntries((everyone || []).map(a => [a.assembled_id, { id: a.id, name: a.name, lob: a.lob, email: a.email, assembled_agent_id: a.assembled_agent_id }]));

  // ---- Assembled: capacity per day, and the pending requests ------------------------------------------
  const asm = assembledApi(ASSEMBLED_API_KEY);
  let capacity, pending;
  try {
    [capacity, pending] = await Promise.all([
      readCapacity({ asm, agents: roster.agents, settings: roster.settings, dates }),
      readPending(asm),
    ]);
  } catch (err) {
    return res.status(502).json({ error: `Could not read PTO from Assembled ${err.message}` });
  }
  const requests = pending.filter(r => r.status === "pending" && capacity.ptoTypeIds.has(r.activity_type_id));

  // ---- Zoho: VL credits ------------------------------------------------------------------------------
  let credits = null, zoho;
  const zc = zohoClient();
  if (!zc.creditsConnected) zoho = { state: "off", message: "Zoho is not connected." };
  else {
    try {
      const records = await zc.leaveCredits();
      const confirmed = Object.fromEntries((zohoNames || []).map(z => [z.agent_id, z.zoho_name]));
      credits = { connected: true, byAgentId: matchCredits(everyone || roster.agents, confirmed, records) };
      zoho = { state: "ok", message: `${records.length} Leave Credits records read.` };
    } catch (err) {
      zoho = { state: "error", message: String(err.message || err).slice(0, 300) };
    }
  }

  const rows = planPending({ requests, roster: roster.agents, capacity, dates, paidHours, credits, people })
    .map(r => ({ ...r, suggestion: suggestion(r) }));
  return res.status(200).json({ from: dates[0], to: dates[dates.length - 1], dates, rows, zoho });
}

// Every pending time-off request in Assembled (all activity types), 500 a page.
async function readPending(asm) {
  const since = Math.floor(Date.now() / 1000) - PENDING_LOOKBACK_DAYS * 86400;
  const out = [];
  for (let offset = 0; ; offset += 500) {
    const r = await asm(`/v0/time_off/requests?updated_since=${since}&type=pending&limit=500&offset=${offset}`);
    if (!r.ok) throw new Error(`time off requests (${r.status}): ${(await r.text()).slice(0, 200)}`);
    const j = await r.json();
    const page = Object.values(j.time_off_requests || {});
    out.push(...page);
    if (page.length < 500 || (j.total != null && out.length >= j.total)) return out;
  }
}

module.exports = handler;
Object.assign(module.exports, { requestDays, matchCredits, planPending, pendingDates, suggestion, WINDOW_DAYS });
