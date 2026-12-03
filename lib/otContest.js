// BFCM Team OT contest (served by api/workforce.js with report "otcontest"): each coach's team ranked
// by OT hours per head within its category (Sales, Support, Specialty), over the contest dates.
// Guidelines: "BFCM Overtime Contest: Guidelines" (Ops). Roster: lib/bfcm-roster.json (scripts/bfcm-roster.js).
//
// Admins (every admin reads; Manage admins changes):
//   { report: "otcontest" }
//     -> { contest, canEdit, rosterTakenAt, excluded, through, dates, types, coachAccess, categories: [{ category, prize, teams }] }
//        a team: { teamId, name, lob, headcount, byType, otHours, perHead, participants, participation,
//                  scheduledHours, unplannedHours, attendance, qualifies, rank, leader, days, agents }
//        days: [{ date, otHours, runningHours }], the team's OT each contest day and the running total
//   { report: "otcontest", action: "dates", start, end }   -> saves new contest dates (the contest may be extended)
//   { report: "otcontest", action: "coaches", teams: { teamId: email } }   -> saves who coaches each team
// A team's coach (anyone signed in; only a saved coach email gets a team):
//   { report: "otcontest", action: "mine" } -> { coach: false } or { coach: true, contest, through, dates, types, team }
//      team is coachView(): their own team's OT only, never other teams, a rank, the leader, OT per
//      head, participation rate or attendance.
//
// Settings (app_settings): "ot_contest_dates" { start, end, by, at } once an admin changes them, else the
// guidelines' dates in lib/bfcm-roster.json (at most MAX_DAYS days); "ot_contest_coaches"
// { teams: { teamId: email }, by, at }, one coach per team. A saved coach email may create a login
// (api/setup-account.js) even if it isn't on the agent roster.
//
// Rules:
// - Teams and headcount: the roster saved at the contest start, locked for the contest. OT counts for
//   the team an agent was on then, even if they move; agents added later are not in the contest.
//   US specialists (Assembled site "US") are left out of the roster, so of the headcount, OT and attendance.
// - OT: the merged time of Overtime, Extra Overtime and PTO Coverage segments in Assembled. Other OT
//   types (Unplanned, Mock, Unauthorized, the Overtime Absence types) do not count. The guidelines'
//   other checks (client-mandated, actually productive) are Ops and RTA validation, not in the data.
// - Days counted: the contest start through today (ET) or the contest end, whichever is first. Today's
//   numbers are what is scheduled so far and can still change.
// - Shifts: each agent's activities, in time order, with gaps under SHIFT_GAP joined into one shift;
//   a shift counts on the ET date it starts (as on the Shrinkage page).
// - Attendance (the 93% qualifier): the Shrinkage page's formula over the contest days,
//   100% - unplanned hours / scheduled hours, the team's hours added up. Scheduled hours are whole
//   shifts (breaks, lunch and OT included); unplanned is shrinkage.UNPLANNED.
// - Ranking within a category: OT per head, then participation (share of the team with any OT), then
//   attendance. The leader is the top team that qualifies (attendance 93% or more).

const { isAdminEmail, hasPermission } = require("./admins");
const { assembledClient } = require("./assembled");
const { localDate, eachDate, localToUnix } = require("./schedule");
const { UNPLANNED } = require("./shrinkage");
const ROSTER = require("./bfcm-roster.json");

const OT_TYPES = ["Overtime", "Extra Overtime", "PTO Coverage"];
const CATEGORIES = ["Sales", "Support", "Specialty"];
const PRIZES = { Sales: 5000, Support: 5000, Specialty: 3000 };
const QUALIFY = 93;
const MAX_DAYS = 62;                  // one Assembled call per day, paced at 4 a second: stays well inside 60 s
const DATES_KEY = "ot_contest_dates";
const COACHES_KEY = "ot_contest_coaches";   // { teams: { teamId: coach email }, by, at }
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SHIFT_GAP = 4 * 3600;
const TZ = "America/New_York";
const dayStartIn = (date, timeZone) => localToUnix(...date.split("-").map(Number), 0, 0, timeZone);
const addDays = (date, n) => { const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const asList = (o, key) => { const inner = (o && o[key]) || []; return Array.isArray(inner) ? inner : Object.values(inner); };
function mergedLength(intervals) {
  let total = 0, cs = null, ce = null;
  for (const [s, e] of [...intervals].sort((a, b) => a[0] - b[0])) {
    if (cs === null || s > ce) { if (cs !== null) total += ce - cs; cs = s; ce = e; }
    else ce = Math.max(ce, e);
  }
  return cs === null ? total : total + ce - cs;
}
const hours = sec => Math.round(sec / 36) / 100;
const pct = (n, d) => (d ? Math.round(n / d * 10000) / 100 : null);
const zeroTypes = () => Object.fromEntries(OT_TYPES.map(t => [t, 0]));

// Why new contest dates can't be saved, or null when they can.
function checkDates(start, end) {
  const real = d => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d))) return false;
    const t = new Date(`${d}T00:00:00Z`);
    return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;   // rejects Feb 30 and the like
  };
  if (!real(start) || !real(end)) return "Pick a start and an end date.";
  if (end < start) return "The end date is before the start date.";
  if (eachDate(start, end).length > MAX_DAYS) return `The contest can be at most ${MAX_DAYS} days long.`;
  return null;
}

// The days the contest has run: its start through `today` or its end, whichever is first ([] before it starts).
function contestDates(contest, today) {
  const last = today < contest.end ? today : contest.end;
  return last < contest.start ? [] : eachDate(contest.start, last);
}

// The ranking from Assembled data, without any I/O (scripts/check-ot-contest.js tests it).
// roster: lib/bfcm-roster.json's shape; types and activities: as Assembled returns them.
function summarize({ roster, dates, types, activities }) {
  const typeName = {};
  for (const t of types) typeName[t.id] = String(t.name || "").trim();
  const isUnplanned = id => UNPLANNED.includes((typeName[id] || "").toLowerCase());
  const inRoster = new Set(roster.teams.flatMap(t => t.agents.map(a => a.agentId)));

  const seen = new Map();             // activity ids repeat across split segments: key on agent, type and times
  for (const a of activities) {
    if (!inRoster.has(a.agent_id) || !(a.end_time > a.start_time)) continue;
    seen.set(`${a.agent_id}|${a.type_id}|${a.start_time}|${a.end_time}`, a);
  }
  const byAgent = {};
  for (const a of seen.values()) (byAgent[a.agent_id] ||= []).push(a);
  const stats = {};                   // agentId -> { ot: { type: sec }, sched, unplanned, otDays }
  for (const [agent, list] of Object.entries(byAgent)) {
    list.sort((x, y) => x.start_time - y.start_time);
    const shifts = [];
    for (const a of list) {
      const last = shifts[shifts.length - 1];
      if (last && a.start_time - last.end < SHIFT_GAP) { last.segs.push(a); last.end = Math.max(last.end, a.end_time); }
      else shifts.push({ start: a.start_time, end: a.end_time, segs: [a] });
    }
    const s = (stats[agent] = { ot: zeroTypes(), sched: 0, unplanned: 0, otDays: 0, byDate: {} });
    for (const sh of shifts) {
      const date = localDate(sh.start, TZ);
      if (!dates.includes(date)) continue;
      s.sched += mergedLength(sh.segs.map(a => [a.start_time, a.end_time]));
      s.unplanned += mergedLength(sh.segs.filter(a => isUnplanned(a.type_id)).map(a => [a.start_time, a.end_time]));
      let any = false;
      for (const type of OT_TYPES) {
        const sec = mergedLength(sh.segs.filter(a => typeName[a.type_id] === type).map(a => [a.start_time, a.end_time]));
        if (sec) { s.ot[type] += sec; s.byDate[date] = (s.byDate[date] || 0) + sec; any = true; }
      }
      if (any) s.otDays++;
    }
  }

  const teams = roster.teams.map(t => {
    const ot = zeroTypes();
    let sched = 0, unplanned = 0, participants = 0;
    const agents = t.agents.map(a => {
      const s = stats[a.agentId] || { ot: zeroTypes(), sched: 0, unplanned: 0, otDays: 0 };
      const total = OT_TYPES.reduce((n, type) => n + s.ot[type], 0);
      for (const type of OT_TYPES) ot[type] += s.ot[type];
      sched += s.sched; unplanned += s.unplanned;
      if (total > 0) participants++;
      return {
        name: a.name, byType: Object.fromEntries(OT_TYPES.map(type => [type, hours(s.ot[type])])), otHours: hours(total), otDays: s.otDays,
        scheduledHours: hours(s.sched), unplannedHours: hours(s.unplanned), attendance: s.sched ? Math.round((100 - s.unplanned / s.sched * 100) * 100) / 100 : null,
      };
    }).sort((x, y) => y.otHours - x.otHours || x.name.localeCompare(y.name));
    // Each contest day's OT for the team, and the running total up to that day.
    let running = 0;
    const days = dates.map(date => {
      const sec = t.agents.reduce((n, a) => n + ((stats[a.agentId] && stats[a.agentId].byDate[date]) || 0), 0);
      running += sec;
      return { date, otHours: hours(sec), runningHours: hours(running) };
    });
    const otSec = OT_TYPES.reduce((n, type) => n + ot[type], 0), headcount = t.agents.length;
    const attendance = sched ? Math.round((100 - unplanned / sched * 100) * 100) / 100 : null;
    return {
      teamId: t.teamId, name: t.name, lob: t.lob, category: t.category, headcount,
      byType: Object.fromEntries(OT_TYPES.map(type => [type, hours(ot[type])])), otHours: hours(otSec),
      perHead: headcount ? Math.round(otSec / 3600 / headcount * 100) / 100 : 0,
      participants, participation: pct(participants, headcount),
      scheduledHours: hours(sched), unplannedHours: hours(unplanned), attendance,
      qualifies: attendance === null || attendance >= QUALIFY, days, agents,
    };
  });

  return CATEGORIES.map(category => {
    const list = teams.filter(t => t.category === category)
      .sort((a, b) => b.perHead - a.perHead || (b.participation || 0) - (a.participation || 0) || (b.attendance ?? 0) - (a.attendance ?? 0) || a.name.localeCompare(b.name));
    list.forEach((t, i) => { t.rank = i + 1; });
    const leader = list.find(t => t.qualifies && t.otHours > 0);
    for (const t of list) t.leader = t === leader;
    return { category, prize: PRIZES[category], teams: list };
  });
}

// What a team's coach is shown: their own team's OT only, with nothing that compares it with other
// teams (no rank, leader, OT per head, participation rate or attendance).
function coachView(team) {
  return {
    name: team.name, lob: team.lob, headcount: team.headcount, byType: team.byType, otHours: team.otHours,
    participants: team.participants, days: team.days,
    agents: team.agents.map(a => ({ name: a.name, byType: a.byType, otHours: a.otHours, otDays: a.otDays })),
  };
}

// New coach access from the admin page: { teamId: email } -> { teams } or { error }. One coach per
// team; an empty email removes the team's coach; an email can be the coach of one team only.
function checkCoaches(input, roster) {
  const names = Object.fromEntries(roster.teams.map(t => [t.teamId, t.name]));
  const teams = {}, owner = {};
  for (const [teamId, raw] of Object.entries(input || {})) {
    if (!names[teamId]) return { error: "That team isn't in the contest." };
    const email = String(raw || "").trim().toLowerCase();
    if (!email) continue;
    if (!EMAIL_RE.test(email)) return { error: `"${raw}" for ${names[teamId]} isn't an email address.` };
    if (owner[email]) return { error: `${email} is entered for both ${names[owner[email]]} and ${names[teamId]}. Each coach sees one team.` };
    owner[email] = teamId;
    teams[teamId] = email;
  }
  return { teams };
}

// The team a signed-in email coaches, or null. coaches: the saved { teams: { teamId: email } }.
function coachTeamFor(email, coaches, roster) {
  const e = String(email || "").trim().toLowerCase(), teams = (coaches && coaches.teams) || {};
  return roster.teams.find(t => e && teams[t.teamId] === e) || null;
}

const sbHeaders = () => ({ apikey: process.env.SUPABASE_SERVICE_KEY, Authorization: `Bearer ${process.env.SUPABASE_SERVICE_KEY}`, "Content-Type": "application/json" });
// A JSON app_settings value (null when not saved). Throws when Supabase can't be read.
async function readSetting(key) {
  const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/app_settings?select=value&key=eq.${key}`, { headers: sbHeaders() });
  if (!r.ok) throw new Error(`app_settings (${r.status})`);
  try { return JSON.parse(((await r.json())[0] || {}).value || "null"); } catch { return null; }
}
async function writeSetting(key, value) {
  const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/app_settings?on_conflict=key`, {
    method: "POST", headers: { ...sbHeaders(), Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ key, value: JSON.stringify(value) }),
  });
  return r.ok;
}
// Is this email a contest team's coach? (api/setup-account.js lets them create a login.)
async function isContestCoachEmail(email) {
  return !!coachTeamFor(email, await readSetting(COACHES_KEY), ROSTER);
}

// The contest's days so far, and the summary for `roster` (the whole contest or one team).
async function loadSummary(roster, dates) {
  if (!dates.length) return summarize({ roster, dates, types: [], activities: [] });
  const { call } = assembledClient(process.env.ASSEMBLED_API_KEY);
  const get = async path => {
    const r = await call(`https://api.assembledhq.com${path}`);
    if (!r.ok) throw new Error(`${path.split("?")[0]} (${r.status}): ${(await r.text()).slice(0, 200)}`);
    return r.json();
  };
  const typesRaw = await get("/v0/activity_types");
  // The day before (a shift starting then and running past midnight is not the first day's) and the
  // day after (the last day's overnight shifts end then).
  const days = [addDays(dates[0], -1), ...dates, addDays(dates[dates.length - 1], 1)];
  const activities = (await Promise.all(days.map(async date =>
    asList(await get(`/v0/activities?start_time=${dayStartIn(date, TZ)}&end_time=${dayStartIn(addDays(date, 1), TZ)}`), "activities")))).flat();
  return summarize({ roster, dates, types: asList(typesRaw, "activity_types"), activities });
}

async function otContest(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  const { ASSEMBLED_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!ASSEMBLED_API_KEY || !SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
    return res.status(500).json({ error: "Server is missing environment variables. Check Vercel settings." });
  }

  // ---- auth ----------------------------------------------------------
  const token = (req.headers.authorization || "").replace("Bearer ", "");
  if (!token) return res.status(401).json({ error: "Not signed in" });
  const userResp = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${token}` },
  });
  if (!userResp.ok) return res.status(401).json({ error: "Invalid session" });
  const user = await userResp.json();
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = {}; } }
  body = body || {};

  let contest, coaches;
  try {
    const [savedDates, savedCoaches] = await Promise.all([readSetting(DATES_KEY), readSetting(COACHES_KEY)]);
    contest = savedDates && !checkDates(savedDates.start, savedDates.end) ? { ...ROSTER.contest, ...savedDates } : { ...ROSTER.contest };
    coaches = savedCoaches || { teams: {} };
  } catch {
    return res.status(502).json({ error: "Could not read the contest settings. Try again in a minute." });
  }
  const dates = contestDates(contest, localDate(Math.floor(Date.now() / 1000), TZ));
  const through = dates[dates.length - 1] || null;

  // ---- a coach: their own team only (anyone signed in may ask; only a saved coach gets a team) ----
  if (body.action === "mine") {
    const team = coachTeamFor(user.email, coaches, ROSTER);
    if (!team) return res.status(200).json({ coach: false });
    try {
      const mine = (await loadSummary({ teams: [team] }, dates)).flatMap(c => c.teams)[0];
      return res.status(200).json({
        coach: true, contest: { name: contest.name, start: contest.start, end: contest.end },
        through, dates, types: OT_TYPES, team: coachView(mine),
      });
    } catch (err) {
      return res.status(502).json({ error: `Could not read Assembled: ${err.message}` });
    }
  }

  // ---- everything else is for admins ---------------------------------------
  if (!(await isAdminEmail(user.email))) return res.status(403).json({ error: "Admins only" });
  const canEdit = await hasPermission(user.email, "admins");

  if (body.action === "dates" || body.action === "coaches") {
    if (!canEdit) return res.status(403).json({ error: `Changing the contest ${body.action === "dates" ? "dates" : "coach access"} needs the Manage admins permission.` });
    const stamp = { by: user.email, at: new Date().toISOString() };
    if (body.action === "dates") {
      const start = String(body.start || ""), end = String(body.end || ""), problem = checkDates(start, end);
      if (problem) return res.status(400).json({ error: problem });
      if (!(await writeSetting(DATES_KEY, { start, end, ...stamp }))) return res.status(502).json({ error: "Could not save the dates." });
      return res.status(200).json({ ok: true, contest: { ...ROSTER.contest, start, end, ...stamp } });
    }
    const checked = checkCoaches(body.teams, ROSTER);
    if (checked.error) return res.status(400).json({ error: checked.error });
    if (!(await writeSetting(COACHES_KEY, { teams: checked.teams, ...stamp }))) return res.status(502).json({ error: "Could not save coach access." });
    return res.status(200).json({ ok: true, coaches: { teams: checked.teams, ...stamp } });
  }

  // ---- the leaderboard, with coach access for the admin page ----------------
  // Suggested coaches: the coach linked to the team's Assembled group on the Coaches tab (not saved
  // until an admin saves the list).
  const suggested = {};
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/coaches?select=assembled_team_id,agent:agents(email)`, { headers: sbHeaders() });
    if (r.ok) for (const c of await r.json()) if (c.assembled_team_id && c.agent && c.agent.email && !suggested[c.assembled_team_id]) suggested[c.assembled_team_id] = c.agent.email.toLowerCase();
  } catch { /* suggestions are a convenience */ }
  const coachAccess = {
    by: coaches.by || null, at: coaches.at || null,
    teams: ROSTER.teams.map(t => ({ teamId: t.teamId, name: t.name, category: t.category, email: coaches.teams[t.teamId] || "", suggested: suggested[t.teamId] || "" })),
  };
  try {
    return res.status(200).json({
      contest, canEdit, maxDays: MAX_DAYS, qualify: QUALIFY, rosterTakenAt: ROSTER.takenAt,
      excluded: (ROSTER.excluded || []).map(x => x.name), through, dates, types: OT_TYPES,
      coachAccess, categories: await loadSummary(ROSTER, dates),
    });
  } catch (err) {
    return res.status(502).json({ error: `Could not read Assembled: ${err.message}` });
  }
}

module.exports = otContest;
module.exports.summarize = summarize;
module.exports.contestDates = contestDates;
module.exports.checkDates = checkDates;
module.exports.checkCoaches = checkCoaches;
module.exports.coachTeamFor = coachTeamFor;
module.exports.coachView = coachView;
module.exports.isContestCoachEmail = isContestCoachEmail;
module.exports.readSetting = readSetting;
module.exports.writeSetting = writeSetting;
module.exports.OT_TYPES = OT_TYPES;
module.exports.QUALIFY = QUALIFY;
