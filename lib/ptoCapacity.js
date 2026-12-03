// PTO Capacity (served by api/workforce.js with report "pto"): per LOB, per day of one Monday-to-Sunday week (ET), how many agents may be on PTO
// (the LOB's threshold % of the agents scheduled that day, rounded up), how many already have PTO
// in Assembled, and how many slots are left. Admins can change each LOB's threshold.
// Required env vars: ASSEMBLED_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_KEY (admins: the admins table and/or ADMIN_EMAILS)
//
// Body: { action: "week", weekStart: "2026-11-09" }   (a Monday)
//         -> { weekStart, canEdit, lobs: [{ lob, weekScheduled, percent,
//                 days: [{ date, scheduled, exact, baseAllowed, allowed, onPto: ["Name", ...],
//                          coverage: [{ by, note, covers }], covered: { "<name on PTO>": "<covered by>" } }] }] }
//       { action: "threshold", lob: "Sales", percent: 5 }   (needs the "admins" permission)
//         -> { ok: true }
//
// Agents: everyone in the LOB on the roster, including agents removed from the shift bid: being
// left out of the bid does not stop them working the LOB's shifts or taking PTO.
// Scheduled on a day: agents of the LOB with a regular productive (work) activity starting that ET
// day (overtime does not count), or with time off that day. Assembled replaces a shift with the PTO (or Sick Time, Absent...), so
// those agents were scheduled too; leaving them out would shrink the limit as PTO is booked.
// An agent counts as on PTO on the
// ET date their PTO activity starts (Assembled holds PTO as one event per day); several PTO
// events on one day count once. Only activity types named in PTO_TYPES count: Assembled also
// flags Sick Time, Absent, NCNS, Tardy and others as time off, and those are not planned PTO.
// PTO Coverage: an agent of the LOB working a "PTO Coverage" shift covers someone's PTO, so each
// one adds a slot to that LOB and day (allowed = baseAllowed + coverage). Coverage is an extra shift,
// so it does not make the agent scheduled. Assembled splits a coverage shift around breaks (and it can
// run past midnight), so segments of one agent less than 4 hours apart are one coverage, dated by its
// start. Who was covered is only written in the note, so it is matched against that day's PTO in the
// same LOB: the full name, or the first name (with a last initial when two share it); a coverage
// that matches no one still adds its slot and is listed with its note.
// Thresholds are stored in app_settings as pto_threshold:<LOB>.

const { isAdminEmail, hasPermission } = require("./admins");
const { assembledClient } = require("./assembled");
const { localDate, eachDate, localToUnix } = require("./schedule");

const LOBS = ["Sales", "Support", "Service Recovery"];
const PTO_TYPES = ["pto"];          // activity type names (lower case) that count as PTO
// Overtime is not a regular shift, so it does not make an agent scheduled (nor does "Overtime Absence").
const NOT_REGULAR = /overtime/i;
const COVERAGE = /^pto coverage$/i;
const COVERAGE_GAP = 4 * 3600;       // segments of one agent closer than this are one coverage shift
const DEFAULT_PERCENT = 5;
const TZ = "America/New_York";
const settingKey = lob => `pto_threshold:${lob}`;
const dayStartIn = (date, timeZone) => localToUnix(...date.split("-").map(Number), 0, 0, timeZone);
const norm = s => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z]+/g, " ").trim();
// The one person on PTO (not already covered) that a coverage note names, or null.
function whoIsCovered(note, candidates) {
  const text = ` ${norm(note)} `;
  const full = candidates.filter(c => text.includes(` ${norm(c)} `));
  if (full.length) return full.length === 1 ? full[0] : null;
  const parts = c => { const w = norm(c).split(" "); return { first: w[0] || "", last: w.length > 1 ? w[w.length - 1] : "" }; };
  const byFirst = candidates.filter(c => { const { first } = parts(c); return first.length >= 3 && text.includes(` ${first} `); });
  if (byFirst.length <= 1) return byFirst[0] || null;
  const byInitial = byFirst.filter(c => { const { first, last } = parts(c); return last && text.includes(` ${first} ${last[0]} `); });
  return byInitial.length === 1 ? byInitial[0] : null;
}
const addDays = (date, n) => { const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });

  const { ASSEMBLED_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!ASSEMBLED_API_KEY || !SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
    return res.status(500).json({ error: "Server is missing environment variables. Check Vercel settings." });
  }
  const sbHeaders = { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`, "Content-Type": "application/json" };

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
  body = body || {};

  // ---- change a threshold ----------------------------------------------
  if (body.action === "threshold") {
    if (!(await hasPermission(user.email, "admins"))) {
      return res.status(403).json({ error: "Changing PTO thresholds needs the Manage admins permission." });
    }
    if (!LOBS.includes(body.lob)) return res.status(400).json({ error: "Unknown LOB." });
    const percent = Number(body.percent);
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
      return res.status(400).json({ error: "The threshold must be a number from 0 to 100." });
    }
    const r = await fetch(`${SUPABASE_URL}/rest/v1/app_settings?on_conflict=key`, {
      method: "POST", headers: { ...sbHeaders, Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ key: settingKey(body.lob), value: String(percent) }),
    });
    if (!r.ok) return res.status(502).json({ error: `Could not save the threshold (${r.status}).` });
    return res.status(200).json({ ok: true });
  }

  if (body.action !== "week") return res.status(400).json({ error: "Unknown action." });
  const weekStart = String(body.weekStart || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(weekStart) || new Date(`${weekStart}T00:00:00Z`).getUTCDay() !== 1) {
    return res.status(400).json({ error: "weekStart must be a Monday (YYYY-MM-DD)." });
  }
  const dates = eachDate(weekStart, addDays(weekStart, 6));

  const roster = await readRoster(SUPABASE_URL, sbHeaders);
  if (!roster) return res.status(502).json({ error: "Could not read the roster. Try again in a minute." });
  const { agents, settings } = roster;

  let cap;
  try {
    cap = await readCapacity({ asm: assembledApi(ASSEMBLED_API_KEY), agents, settings, dates });
  } catch (err) {
    return res.status(502).json({ error: `Could not read PTO from Assembled ${err.message}` });
  }
  const lobs = cap.lobs.map(({ lob, percent, days }) => {
    const mine = agents.filter(a => a.lob === lob);
    const weekScheduled = mine.filter(a => a.assembled_agent_id && dates.some(d => cap.schedByAgent[a.assembled_agent_id]?.has(d))).length;
    return { lob, weekScheduled, percent, days };
  });
  return res.status(200).json({ weekStart, lobs, canEdit: await hasPermission(user.email, "admins") });
}

// The roster of the PTO LOBs (agents: { id, name, lob, assembled_id, assembled_agent_id }) and the saved thresholds
// (settings: { "pto_threshold:<LOB>": "5" }), or null if Supabase could not be read.
async function readRoster(SUPABASE_URL, sbHeaders) {
  const lobList = LOBS.map(l => `"${l}"`).join(",");
  const [agentsResp, settingsResp] = await Promise.all([
    fetch(`${SUPABASE_URL}/rest/v1/agents?select=id,name,email,lob,assembled_id,assembled_agent_id&lob=in.(${encodeURIComponent(lobList)})`, { headers: sbHeaders }),
    fetch(`${SUPABASE_URL}/rest/v1/app_settings?select=key,value&key=like.pto_threshold:*`, { headers: sbHeaders }),
  ]);
  if (!agentsResp.ok || !settingsResp.ok) return null;
  return { agents: await agentsResp.json(), settings: Object.fromEntries((await settingsResp.json()).map(s => [s.key, s.value])) };
}

// GET on the Assembled API, paced (lib/assembled.js).
function assembledApi(apiKey) {
  const { call } = assembledClient(apiKey);
  return path => call(`https://api.assembledhq.com${path}`);
}

// The PTO numbers of each LOB on each of `dates` (ET "YYYY-MM-DD"), from Assembled: one activities
// query per day. Returns
//   { lobs: [{ lob, percent, days: [{ date, scheduled, exact, baseAllowed, allowed, onPto, coverage, covered }] }],
//     schedByAgent, ptoByAgent, ptoTypeIds, paidByAgentDay, runsByAgent }
// where schedByAgent / ptoByAgent map an Assembled agent id to the Set of ET dates they are scheduled /
// on PTO, ptoTypeIds is the Set of activity type ids that count as PTO, and paidByAgentDay maps an agent
// id to { date: paid hours of their regular shift starting that day }, and runsByAgent to the agent's
// regular shifts ([{ start, end }], UNIX seconds, time off inside them included). Throws if Assembled fails.
async function readCapacity({ asm, agents, settings, dates }) {
  const ptoByAgent = {};               // assembled agent id -> Set of ET dates with PTO
  const schedByAgent = {};             // assembled agent id -> Set of ET dates with work or time off
  const covSegments = new Map();       // "agent|start|end" -> { agent, start, end, note }
  const tr = await asm("/v0/activity_types");
  if (!tr.ok) throw new Error(`activity types (${tr.status})`);
  const inner = (await tr.json()).activity_types || {};
  const typeList = Array.isArray(inner) ? inner : Object.values(inner);
  const ptoTypes = new Set(typeList.filter(t => PTO_TYPES.includes(String(t.name || "").trim().toLowerCase())).map(t => t.id));
  const coverageTypes = new Set(typeList.filter(t => COVERAGE.test(String(t.name || "").trim())).map(t => t.id));
  const scheduledTypes = new Set(typeList.filter(t => (t.productive || t.timeoff || ptoTypes.has(t.id))
    && !NOT_REGULAR.test(t.name || "") && !coverageTypes.has(t.id)).map(t => t.id));
  // A regular shift's segments: work, breaks, lunch, meetings, and time off that replaced part of it
  // (VTO, a half day...), so a shortened day still spans the whole shift. Not overtime or coverage.
  const shiftTypes = new Set(typeList.filter(t => !NOT_REGULAR.test(t.name || "") && !coverageTypes.has(t.id)).map(t => t.id));
  const shiftSegments = new Map();     // "agent|start|end" -> { agent, start, end }
  // The day before too, so a coverage shift that starts then and runs past midnight is not
  // counted as the first day's.
  await Promise.all([addDays(dates[0], -1), ...dates].map(async date => {
    const from = dayStartIn(date, TZ), to = dayStartIn(addDays(date, 1), TZ);
    const r = await asm(`/v0/activities?start_time=${from}&end_time=${to}`);
    if (!r.ok) throw new Error(`activities (${r.status}): ${(await r.text()).slice(0, 200)}`);
    const found = (await r.json()).activities || {};
    for (const a of Array.isArray(found) ? found : Object.values(found)) {
      // Activity ids are not unique in Assembled (split segments share one), so nothing is
      // de-duplicated by id: the sets below count each agent once per day anyway.
      if (coverageTypes.has(a.type_id)) {
        covSegments.set(`${a.agent_id}|${a.start_time}|${a.end_time}`, { agent: a.agent_id, start: a.start_time, end: a.end_time, note: String(a.description || "").trim() });
        continue;
      }
      if (shiftTypes.has(a.type_id)) shiftSegments.set(`${a.agent_id}|${a.start_time}|${a.end_time}`, { agent: a.agent_id, start: a.start_time, end: a.end_time });
      if (!scheduledTypes.has(a.type_id)) continue;
      const day = localDate(a.start_time, TZ);
      (schedByAgent[a.agent_id] ||= new Set()).add(day);
      if (ptoTypes.has(a.type_id)) (ptoByAgent[a.agent_id] ||= new Set()).add(day);
    }
  }));

  // One coverage per agent per run of segments: dated by its first segment, with the first note found.
  const coverages = [];                // { agent, date, note }
  const byAgent = {};
  for (const seg of [...covSegments.values()].sort((a, b) => a.start - b.start)) {
    const last = byAgent[seg.agent];
    if (last && seg.start - last.end <= COVERAGE_GAP) { last.end = Math.max(last.end, seg.end); if (!last.note) last.note = seg.note; continue; }
    byAgent[seg.agent] = { agent: seg.agent, start: seg.start, end: seg.end, note: seg.note };
    coverages.push(byAgent[seg.agent]);
  }
  for (const c of coverages) c.date = localDate(c.start, TZ);

  // Each agent's paid hours per day (lib/pendingPto.js): a shift is a run of segments less than 4 hours
  // apart (it can run past midnight), dated by its start; paid hours are its length minus the 1 hour lunch.
  // A run longer than 13 hours is a whole-day time off event (Assembled holds some as 24 hours), not a shift;
  // under 7 paid hours it is a cut day or a lone meeting (checked against the app's shells: full shifts are
  // 7.5, 8 or 10), so neither is kept and the caller falls back to the agent's usual shift.
  const paidByAgentDay = {};           // assembled agent id -> { date: paid hours }
  const shiftRun = {};
  const runs = [];
  for (const seg of [...shiftSegments.values()].sort((a, b) => a.start - b.start)) {
    const last = shiftRun[seg.agent];
    if (last && seg.start - last.end < COVERAGE_GAP) { last.end = Math.max(last.end, seg.end); continue; }
    runs.push(shiftRun[seg.agent] = { agent: seg.agent, start: seg.start, end: seg.end });
  }
  const runsByAgent = {};              // assembled agent id -> [{ start, end }] regular shifts (13 hours or less)
  for (const r of runs) {
    const hours = (r.end - r.start) / 3600;
    if (hours <= 13) (runsByAgent[r.agent] ||= []).push({ start: r.start, end: r.end });
    if (hours > 13 || hours - 1 < 7) continue;
    (paidByAgentDay[r.agent] ||= {})[localDate(r.start, TZ)] = Math.round((hours - 1) * 100) / 100;
  }

  const lobs = LOBS.map(lob => {
    const mine = agents.filter(a => a.lob === lob);
    const saved = Number(settings[settingKey(lob)]);
    const percent = settings[settingKey(lob)] != null && Number.isFinite(saved) ? saved : DEFAULT_PERCENT;
    const days = dates.map(date => {
      const scheduled = mine.filter(a => a.assembled_agent_id && schedByAgent[a.assembled_agent_id]?.has(date)).length;
      const exact = scheduled * percent / 100, baseAllowed = Math.ceil(exact - 1e-9);
      const onPto = mine.filter(a => a.assembled_agent_id && ptoByAgent[a.assembled_agent_id]?.has(date)).map(a => a.name || "(no name)").sort();
      const covered = {}, coverage = [];
      for (const c of coverages) {
        if (c.date !== date) continue;
        const by = mine.find(a => a.assembled_agent_id === c.agent);
        if (!by) continue;                 // covering for another LOB
        const covers = whoIsCovered(c.note, onPto.filter(n => !covered[n] && n !== by.name));
        if (covers) covered[covers] = by.name;
        coverage.push({ by: by.name || "(no name)", note: c.note, covers });
      }
      return { date, scheduled, exact, baseAllowed, allowed: baseAllowed + coverage.length, onPto, coverage, covered };
    });
    return { lob, percent, days };
  });
  return { lobs, schedByAgent, ptoByAgent, ptoTypeIds: ptoTypes, paidByAgentDay, runsByAgent };
}

module.exports = handler;
Object.assign(module.exports, { readRoster, readCapacity, assembledApi, LOBS, TZ, addDays, dayStartIn });
