// Unplanned shrinkage (served by api/workforce.js with report "shrinkage"): per LOB, per day of one
// Monday-to-Sunday week (ET), the hours of unplanned absence as a percentage of scheduled hours.
//
// Body: { report: "shrinkage", weekStart: "2026-11-09" }   (a Monday)
//   -> { weekStart, types, focusTypes, rows: [{ lob, days: [{ date, scheduledHours, outHours, out: [{ name, hours, types }],
//          headcount, focus: { outHours, agentsOut, types: [{ type, agents, hours }] } }] }] }
//      rows are Support, Sales, Service Recovery, Specialty Teams, then Overall (all four added up).
//
// Rules:
// - LOB: the agent's team membership in Assembled, resolved the same way as the roster sync
//   (buildLobResolver: sub-teams roll up, coach teams count toward their LOB). Sales, Support and
//   Service Recovery are their own rows; every other team (Social, Billing, Retention, agents
//   on several LOB teams) is Specialty Teams. People on no LOB team are left out.
// - Shifts: each agent's activities, in time order, with gaps under SHIFT_GAP joined into one shift.
//   A shift belongs to the ET date it starts, all of it, even past midnight (a shift starting
//   23:00 on Nov 10 is Nov 10's).
// - Scheduled hours: the shift's activity segments merged (overlaps count once), breaks and lunch
//   included. An agent absent for the whole shift still has that shift's hours here.
// - Unplanned hours: the merged time of the UNPLANNED activity types within the shift.
// - Head count: the agents with a shift that day. focus.agentsOut: those with any focus event (each once).
// - Focus events (the page's day table): only Absent, NCNS, Coverage Absence, Overtime Absence (Assembled's
//   "Overtime Absence" and "Extra Overtime Absence") and Undertime, each column on its own; their total counts overlaps once.
// - Activity ids are not unique in Assembled (split segments share one), so segments are
//   de-duplicated by agent, type and times instead.

const { isAdminEmail } = require("./admins");
const { assembledClient } = require("./assembled");
const { localDate, eachDate, localToUnix } = require("./schedule");
const { buildLobResolver } = require("../api/sync-assembled");

const UNPLANNED = ["absent", "ncns", "tardy", "mia", "undertime", "coverage absence", "sick time", "loa"];
const OWN_ROWS = ["Support", "Sales", "Service Recovery"];
const SPECIALTY = "Specialty Teams";
const SHIFT_GAP = 4 * 3600;
const TZ = "America/New_York";
const dayStartIn = (date, timeZone) => localToUnix(...date.split("-").map(Number), 0, 0, timeZone);
const addDays = (date, n) => { const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const asList = (o, key) => { const inner = (o && o[key]) || []; return Array.isArray(inner) ? inner : Object.values(inner); };
// Total length (seconds) of intervals [[start, end], ...], overlaps counted once.
function mergedLength(intervals) {
  let total = 0, cs = null, ce = null;
  for (const [s, e] of [...intervals].sort((a, b) => a[0] - b[0])) {
    if (cs === null || s > ce) { if (cs !== null) total += ce - cs; cs = s; ce = e; }
    else ce = Math.max(ce, e);
  }
  return cs === null ? total : total + ce - cs;
}
const hours = sec => Math.round(sec / 36) / 100;

const FOCUS = [
  { label: "Absent", names: ["absent"] },
  { label: "NCNS", names: ["ncns"] },
  { label: "Coverage Absence", names: ["coverage absence"] },
  { label: "Overtime Absence", names: ["overtime absence", "extra overtime absence"] },
  { label: "Undertime", names: ["undertime"] },
];
// One shift's focus-event time (seconds): { total, byType: { label: seconds } } (labels with time only).
function focusOfShift(segs, typeName) {
  const labelOf = id => { const n = String(typeName[id] || "").trim().toLowerCase(); const f = FOCUS.find(x => x.names.includes(n)); return f && f.label; };
  const all = [], byLabel = {};
  for (const a of segs) {
    const label = labelOf(a.type_id);
    if (!label) continue;
    all.push([a.start_time, a.end_time]);
    (byLabel[label] ||= []).push([a.start_time, a.end_time]);
  }
  const byType = {};
  for (const f of FOCUS) if (byLabel[f.label]) byType[f.label] = mergedLength(byLabel[f.label]);
  return { total: mergedLength(all), byType };
}

async function shrinkage(req, res) {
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
  if (!(await isAdminEmail(user.email))) return res.status(403).json({ error: "Admins only" });

  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = {}; } }
  const weekStart = String((body && body.weekStart) || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(weekStart) || new Date(`${weekStart}T00:00:00Z`).getUTCDay() !== 1) {
    return res.status(400).json({ error: "weekStart must be a Monday (YYYY-MM-DD)." });
  }
  const dates = eachDate(weekStart, addDays(weekStart, 6));

  // ---- Assembled: teams, people, activity types, and activities --------------------------
  const { call } = assembledClient(ASSEMBLED_API_KEY);
  const get = async path => {
    const r = await call(`https://api.assembledhq.com${path}`);
    if (!r.ok) throw new Error(`${path.split("?")[0]} (${r.status}): ${(await r.text()).slice(0, 200)}`);
    return r.json();
  };
  const segments = new Map();          // "agent|type|start|end" -> activity
  let group = {}, nameOf = {}, typeName = {};
  try {
    const [teamsRaw, typesRaw] = await Promise.all([get("/v0/teams"), get("/v0/activity_types")]);
    const lobFor = buildLobResolver(asList(teamsRaw, "teams"));
    for (const t of asList(typesRaw, "activity_types")) typeName[t.id] = String(t.name || "").trim();
    let people = [];
    for (let offset = 0, page = 0; page < 20; page++, offset += 500) {
      const raw = await get(`/v0/people?limit=500&offset=${offset}`);
      const batch = asList(raw, "people");
      people = people.concat(batch);
      if (!batch.length || people.length >= (raw.total || 0)) break;
    }
    for (const p of people) {
      if (p.deleted || !p.agent_id) continue;
      const lob = lobFor(p.teams);
      if (lob === "Unassigned") continue;
      group[p.agent_id] = OWN_ROWS.includes(lob) ? lob : SPECIALTY;
      nameOf[p.agent_id] = [p.first_name, p.last_name].filter(Boolean).join(" ") || p.email || p.agent_id;
    }
    // The day before (a shift starting then and running past midnight is not this Monday's) and
    // the day after (Sunday's overnight shifts end then).
    await Promise.all([addDays(weekStart, -1), ...dates, addDays(weekStart, 7)].map(async date => {
      const found = asList(await get(`/v0/activities?start_time=${dayStartIn(date, TZ)}&end_time=${dayStartIn(addDays(date, 1), TZ)}`), "activities");
      for (const a of found) {
        if (!group[a.agent_id] || !(a.end_time > a.start_time)) continue;
        segments.set(`${a.agent_id}|${a.type_id}|${a.start_time}|${a.end_time}`, a);
      }
    }));
  } catch (err) {
    return res.status(502).json({ error: `Could not read Assembled: ${err.message}` });
  }

  // ---- shifts -----------------------------------------------------------------------------
  const unplannedType = id => UNPLANNED.includes((typeName[id] || "").toLowerCase());
  const byAgent = {};
  for (const a of segments.values()) (byAgent[a.agent_id] ||= []).push(a);
  const cells = {};                    // "lob|date" -> { sched, out, people: { agent: { sec, types } } }
  const cell = (lob, date) => (cells[`${lob}|${date}`] ||= { sched: 0, out: 0, people: {}, heads: new Set(), focusOut: 0, focus: {}, focusAgents: new Set() });
  for (const [agent, list] of Object.entries(byAgent)) {
    list.sort((x, y) => x.start_time - y.start_time);
    const shifts = [];
    for (const a of list) {
      const last = shifts[shifts.length - 1];
      if (last && a.start_time - last.end < SHIFT_GAP) { last.segs.push(a); last.end = Math.max(last.end, a.end_time); }
      else shifts.push({ start: a.start_time, end: a.end_time, segs: [a] });
    }
    for (const sh of shifts) {
      const date = localDate(sh.start, TZ);
      if (!dates.includes(date)) continue;
      const c = cell(group[agent], date);
      c.sched += mergedLength(sh.segs.map(a => [a.start_time, a.end_time]));
      c.heads.add(agent);
      const f = focusOfShift(sh.segs, typeName);
      c.focusOut += f.total;
      if (f.total > 0) c.focusAgents.add(agent);
      for (const [label, sec] of Object.entries(f.byType)) {
        const slot = (c.focus[label] ||= { sec: 0, agents: new Set() });
        slot.sec += sec; slot.agents.add(agent);
      }
      const unplanned = sh.segs.filter(a => unplannedType(a.type_id));
      if (!unplanned.length) continue;
      const sec = mergedLength(unplanned.map(a => [a.start_time, a.end_time]));
      c.out += sec;
      const who = (c.people[agent] ||= { sec: 0, types: {} });
      who.sec += sec;
      for (const a of unplanned) { const n = typeName[a.type_id]; who.types[n] = (who.types[n] || 0) + (a.end_time - a.start_time); }
    }
  }

  const rowFor = lob => ({
    lob,
    days: dates.map(date => {
      const c = cells[`${lob}|${date}`] || { sched: 0, out: 0, people: {}, heads: new Set(), focusOut: 0, focus: {}, focusAgents: new Set() };
      return {
        date, scheduledHours: hours(c.sched), outHours: hours(c.out),
        out: Object.entries(c.people).map(([agent, p]) => ({
          name: nameOf[agent], hours: hours(p.sec),
          types: Object.entries(p.types).map(([type, sec]) => ({ type, hours: hours(sec) })),
        })).sort((a, b) => b.hours - a.hours || a.name.localeCompare(b.name)),
        headcount: c.heads.size,
        focus: {
          outHours: hours(c.focusOut),
          agentsOut: c.focusAgents.size,
          types: FOCUS.map(f => ({ type: f.label, agents: c.focus[f.label] ? c.focus[f.label].agents.size : 0, hours: hours(c.focus[f.label] ? c.focus[f.label].sec : 0) })),
        },
      };
    }),
  });
  const rows = [...OWN_ROWS, SPECIALTY].map(rowFor);
  // Overall: raw hours added up across every row, then divided (each LOB weighted by its size).
  rows.push({
    lob: "Overall",
    days: dates.map((date, i) => ({
      date,
      scheduledHours: hours(rows.reduce((n, r) => n + Math.round(r.days[i].scheduledHours * 3600), 0)),
      outHours: hours(rows.reduce((n, r) => n + Math.round(r.days[i].outHours * 3600), 0)),
      out: rows.flatMap(r => r.days[i].out.map(o => ({ ...o, lob: r.lob }))),
      headcount: rows.reduce((n, r) => n + r.days[i].headcount, 0),
      focus: {
        outHours: hours(rows.reduce((n, r) => n + Math.round(r.days[i].focus.outHours * 3600), 0)),
        agentsOut: rows.reduce((n, r) => n + r.days[i].focus.agentsOut, 0),
        types: FOCUS.map((f, k) => ({ type: f.label,
          agents: rows.reduce((n, r) => n + r.days[i].focus.types[k].agents, 0),
          hours: hours(rows.reduce((n, r) => n + Math.round(r.days[i].focus.types[k].hours * 3600), 0)) })),
      },
    })),
  });
  return res.status(200).json({ weekStart, types: ["Absent", "NCNS", "Tardy", "MIA", "Undertime", "Coverage Absence", "Sick Time", "LOA"], focusTypes: FOCUS.map(f => f.label), rows });
}

module.exports = shrinkage;
module.exports.UNPLANNED = UNPLANNED;
module.exports.FOCUS = FOCUS;
module.exports.focusOfShift = focusOfShift;     // the OT contest's attendance uses the same unplanned types
