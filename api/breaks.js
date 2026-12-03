// Admin only: breaks and lunch for a LOB's schedules in Assembled (Apply to Assembled tab).
// Required env vars: ASSEMBLED_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_KEY (admins: the admins table and/or ADMIN_EMAILS)
//
// Body: { action, lob, ... }
//   queues:   Assembled's queues, for the net staffing settings.
//   preview:  { startDate, endDate, mode: "add" | "optimize", agentIds? } -> the planned days. Saves nothing.
//             add:      days with no Break or Lunch yet get Break, Lunch, Break, spread out by headcount.
//             optimize: every day's breaks and lunch go where net staffing is best (lib/breaks.js), with
//                       required staff worked out from Assembled's forecast (Erlang C, break_settings).
//   apply:    { items } (from preview, at most 40) -> makes those changes in Assembled (needs "push").
// Assembled keeps a day in layers: the shift is one event, and breaks, lunch, training and meetings
// sit on top of it (the API returns the shift cut into pieces around them, every piece with the
// shift's id). So:
//   add:      Break, Lunch and Break are created on top of the shift. Nothing is deleted.
//   optimize: Assembled can only delete by agent and time range, so the day is deleted and created
//             again exactly as it was (the same shift event, training and meetings with their
//             descriptions), except that the breaks and lunch are at their new times.
// A day that changed in Assembled since the preview is left alone. If creating fails, the day's
// original events are put back.

const { isAdminEmail, hasPermission } = require("../lib/admins");
const { assembledClient } = require("../lib/assembled");
const { buildLobResolver } = require("./sync-assembled");
const B = require("../lib/breaks");

const MAX_DAYS = 14, MAX_APPLY = 40, TZ = "America/New_York";
const DEFAULT_SETTINGS = { sl_target: 0.8, sl_seconds: 60, aht_seconds: 360 };

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  const { ASSEMBLED_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!ASSEMBLED_API_KEY || !SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
    return res.status(500).json({ error: "Server is missing environment variables. Check Vercel settings." });
  }
  const token = (req.headers.authorization || "").replace("Bearer ", "");
  if (!token) return res.status(401).json({ error: "Not signed in" });
  const userResp = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${token}` } });
  if (!userResp.ok) return res.status(401).json({ error: "Invalid session" });
  const me = await userResp.json();
  if (!(await isAdminEmail(me.email))) return res.status(403).json({ error: "Admins only" });

  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = {}; } }
  const { action, lob } = body || {};
  if (!["queues", "preview", "apply"].includes(action) || !lob) return res.status(400).json({ error: "Need an action (queues, preview or apply) and a LOB." });
  if (action === "apply" && !(await hasPermission(me.email, "push"))) {
    return res.status(403).json({ error: "You do not have permission to change Assembled. You can still preview." });
  }

  const sbHeaders = { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}` };
  const sbGet = async path => {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { headers: sbHeaders });
    if (!r.ok) throw new Error(`Supabase ${path.split("?")[0]} ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return r.json();
  };
  const { call } = assembledClient(ASSEMBLED_API_KEY);
  const asm = async (path, options) => {
    const r = await call(`https://api.assembledhq.com${path}`, options);
    if (!r.ok) throw new Error(`Assembled ${path.split("?")[0]} failed (${r.status}): ${(await r.text()).slice(0, 200)}`);
    return r.status === 204 ? {} : r.json();
  };
  const asList = (c, key) => !c || !c[key] ? [] : Array.isArray(c[key]) ? c[key] : Object.values(c[key]);

  try {
    if (action === "queues") {
      const queues = asList(await asm("/v0/queues"), "queues"), byId = Object.fromEntries(queues.map(q => [q.id, q]));
      return res.status(200).json({ queues: queues.map(q => ({ id: q.id, name: q.parent_id && byId[q.parent_id] ? `${byId[q.parent_id].name} > ${q.name}` : q.name }))
        .sort((a, b) => a.name.localeCompare(b.name)) });
    }
    if (action === "apply") return res.status(200).json(await apply(body.items));
    return res.status(200).json(await preview(body));
  } catch (err) {
    return res.status(502).json({ error: String(err.message || err) });
  }

  // ---- preview ---------------------------------------------------------------------------------
  async function preview({ startDate, endDate, mode, agentIds }) {
    const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
    if (!isDate(startDate) || !isDate(endDate) || startDate > endDate) return { error: "Pick a From and To date." };
    const days = Math.round((Date.parse(endDate) - Date.parse(startDate)) / 86400000) + 1;
    if (days > MAX_DAYS) return { error: `Pick at most ${MAX_DAYS} days at a time.` };
    if (!["add", "optimize"].includes(mode)) return { error: "Unknown mode." };
    const only = Array.isArray(agentIds) && agentIds.length ? new Set(agentIds.map(Number)) : null;

    const [agents, types, teams, people] = await Promise.all([
      sbGet(`agents?select=id,name,assembled_agent_id&lob=eq.${encodeURIComponent(lob)}&excluded=eq.false&limit=5000`),
      asm("/v0/activity_types").then(r => asList(r, "activity_types")),
      asm("/v0/teams").then(r => asList(r, "teams")),
      allPeople(),
    ]);
    const breakType = types.find(t => !t.deleted && t.name === "Break"), lunchType = types.find(t => !t.deleted && t.name === "Lunch");
    if (!breakType || !lunchType) return { error: 'Assembled needs activity types named exactly "Break" and "Lunch".' };
    const typeOf = Object.fromEntries(types.map(t => [t.id, t]));
    const kind = id => id === breakType.id ? "break" : id === lunchType.id ? "lunch" : !typeOf[id] ? "other"
      : typeOf[id].timeoff ? "timeoff" : typeOf[id].productive ? "work" : "other";

    // Everyone Assembled files under this LOB counts toward its headcount.
    const lobFor = buildLobResolver(teams);
    const members = new Set(people.filter(p => !p.deleted && p.agent_id && lobFor(p.teams) === lob).map(p => String(p.agent_id)));
    const targets = agents.filter(a => a.assembled_agent_id && (!only || only.has(a.id)));
    for (const a of targets) members.add(String(a.assembled_agent_id));
    const nameOf = Object.fromEntries(targets.map(a => [String(a.assembled_agent_id), a.name]));
    const appIdOf = Object.fromEntries(targets.map(a => [String(a.assembled_agent_id), a.id]));
    const noAsm = agents.filter(a => !a.assembled_agent_id && (!only || only.has(a.id))).map(a => a.name);

    // Schedules: from the day before From (overnight shifts) to two days after To, a week per request.
    const from = dayStart(startDate) - 86400, to = dayStart(endDate) + 3 * 86400;
    const events = [];
    for (let t = from; t < to; t += 7 * 86400) events.push(...asList(await asm(`/v0/activities?start_time=${t}&end_time=${Math.min(t + 7 * 86400, to)}`), "activities"));
    const seen = new Set(), byAgent = {};
    for (const e of events) {
      const piece = e.id_with_timestamps || `${e.id}_${e.start_time}_${e.end_time}`;   // a shift comes back in pieces with one id
      if (seen.has(piece) || !members.has(String(e.agent_id))) continue;
      seen.add(piece);
      (byAgent[e.agent_id] ||= []).push({ id: e.id, type_id: e.type_id, start_time: e.start_time, end_time: e.end_time });
    }

    // Headcount on productive time, per 15 minutes, as scheduled now.
    const scheduled = new Map();
    const addTo = (map, a, b, sign) => { for (const [t, f] of B.slotParts(a, b)) map.set(t, (map.get(t) || 0) + sign * f); };
    for (const list of Object.values(byAgent)) for (const e of list) if (kind(e.type_id) === "work") addTo(scheduled, e.start_time, e.end_time, 1);

    // Required staff from the forecast (optimize only).
    let required = new Map(), settings = null, defaulted = false;
    if (mode === "optimize") {
      ({ settings, defaulted } = await loadSettings());
      if (!settings.channels.length) return { error: `Set up the ${lob} net staffing settings first: at least one queue and channel.` };
      for (const ch of settings.channels) {
        const rows = asList(await asm(`/v0/forecasts?channel=${encodeURIComponent(ch.channel)}&queue=${encodeURIComponent(ch.queue_id)}&start_time=${from}&end_time=${to}`), "forecasts");
        for (const [t, contacts] of B.contactsBySlot(rows)) {
          const need = B.requiredAgents({ contacts, ahtSec: ch.aht_seconds, slTarget: settings.sl_target, slSec: settings.sl_seconds, concurrency: ch.concurrency || 1 });
          required.set(t, (required.get(t) || 0) + need);
        }
      }
    }

    // The working days to plan.
    const now = Math.floor(Date.now() / 1000), planDays = [], skipped = [];
    let alreadyHave = 0;
    for (const [asmId, list] of Object.entries(byAgent)) {
      if (!nameOf[asmId]) continue;
      for (const block of B.dayBlocks(list)) {
        const day = B.prepareDay(block, kind);
        if (!day) continue;
        const date = localDate(day.S);
        if (date < startDate || date > endDate) continue;
        const who = { name: nameOf[asmId], date };
        if (day.S < now + 30 * 60) { skipped.push({ ...who, reason: "already started, or starts within 30 minutes" }); continue; }
        if ((day.E - day.S) / 3600 > 16) { skipped.push({ ...who, reason: "more than 16 hours without a gap; check it in Assembled" }); continue; }
        if (mode === "add" && day.hasBreaks) { alreadyHave++; continue; }
        planDays.push({ key: `${asmId}|${block.start}`, asmId, date, block, day });
      }
    }

    // Net staffing before these days' breaks: their current breaks count as working time again.
    const before = new Map(scheduled);
    for (const { day } of planDays) for (const e of day.original) if (["break", "lunch"].includes(kind(e.type_id))) addTo(before, e.start_time, e.end_time, 1);
    const slots = new Set([...scheduled.keys(), ...required.keys()]);
    const netStart = new Map([...slots].map(t => [t, (before.get(t) || 0) - (required.get(t) || 0)]));

    // Plan one date at a time, each against the net staffing the earlier dates left.
    let net = netStart;
    const plan = new Map();
    for (const date of [...new Set(planDays.map(d => d.date))].sort()) {
      const r = B.planBreaks(planDays.filter(d => d.date === date).map(d => ({ key: d.key, day: d.day })), net);
      net = r.net;
      for (const [k, v] of r.plan) plan.set(k, v);
    }

    // The changes, compactly: types once, events as [type index, start, end].
    const typeIndex = new Map(), typeList = [];
    const ti = id => { if (!typeIndex.has(id)) { typeIndex.set(id, typeList.length); typeList.push({ id, name: (typeOf[id] || {}).name || "Unknown type" }); } return typeIndex.get(id); };
    const pack = list => list.map(e => [ti(e.type_id), e.start_time, e.end_time]);
    const items = [];
    let unchanged = 0;
    for (const d of planDays) {
      const p = plan.get(d.key);
      if (!p || p.reason) { skipped.push({ name: nameOf[d.asmId], date: d.date, reason: p ? p.reason : "could not be planned" }); continue; }
      const after = B.buildDay(d.day, p, breakType.id, lunchType.id);
      if (B.sameEvents(after, d.day.original)) { unchanged++; continue; }
      const had = d.day.original.filter(e => ["break", "lunch"].includes(kind(e.type_id))).map(e => [ti(e.type_id), e.start_time, e.end_time]);
      items.push({ mode, name: nameOf[d.asmId], agentId: appIdOf[d.asmId], asm: d.asmId, date: d.date, start: d.block.start, end: d.block.end,
        shift: [d.day.S, d.day.E], placed: [p.first, p.lunch, p.second], had, before: pack(d.day.original), after: pack(after) });
    }
    items.sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start || a.name.localeCompare(b.name));
    skipped.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));

    // Net staffing per date, before and after: the current schedule (with breaks as they are now), and
    // with the planned breaks.
    const current = new Map([...slots].map(t => [t, (scheduled.get(t) || 0) - (required.get(t) || 0)]));
    const after = net;
    const summary = [];
    for (let d = startDate; d <= endDate; d = nextDate(d)) {
      const ts = [...slots].filter(t => localDate(t) === d && ((required.get(t) || 0) > 0 || (before.get(t) || 0) > 0)).sort((a, b) => a - b);
      if (!ts.length) continue;
      const stat = m => { const v = ts.map(t => m.get(t) || 0), neg = v.filter(x => x < -1e-9); const w = Math.min(...v);
        return { negative: neg.length, short: Math.round(-neg.reduce((a, b) => a + b, 0) * 100) / 100, worst: Math.round(w * 100) / 100, worstAt: ts[v.indexOf(w)] }; };
      summary.push({ date: d, before: stat(current), after: stat(after),
        curve: ts.map(t => [t, round2(required.get(t) || 0), round2(current.get(t) || 0), round2(after.get(t) || 0)]) });
    }
    return { mode, lob, startDate, endDate, types: typeList, items, skipped, unchanged, alreadyHave, noAsm,
      planned: items.length, settings, defaulted, summary };
  }

  async function loadSettings() {
    let row = null;
    try { row = (await sbGet(`break_settings?select=*&lob=eq.${encodeURIComponent(lob)}`))[0] || null; }
    catch { row = null; }                                           // table not created yet: defaults
    if (row && Array.isArray(row.channels) && row.channels.length) {
      return { settings: { channels: row.channels.filter(c => c && c.queue_id && c.channel && c.aht_seconds > 0), sl_target: Number(row.sl_target) || DEFAULT_SETTINGS.sl_target, sl_seconds: Number(row.sl_seconds) || DEFAULT_SETTINGS.sl_seconds }, defaulted: false };
    }
    const queues = asList(await asm("/v0/queues"), "queues"), q = queues.find(x => x.name === lob && !x.parent_id) || queues.find(x => x.name === lob);
    return { settings: { channels: q ? [{ channel: "phone", queue_id: q.id, aht_seconds: DEFAULT_SETTINGS.aht_seconds, concurrency: 1 }] : [],
      sl_target: DEFAULT_SETTINGS.sl_target, sl_seconds: DEFAULT_SETTINGS.sl_seconds }, defaulted: true };
  }

  async function allPeople() {
    let out = [];
    for (let offset = 0; offset < 10000; offset += 500) {
      const raw = await asm(`/v0/people?limit=500&offset=${offset}`);
      const batch = asList(raw, "people");
      out = out.concat(batch);
      if (!batch.length || out.length >= (raw.total || 0)) break;
    }
    return out;
  }

  // ---- apply -----------------------------------------------------------------------------------
  async function apply(items) {
    if (!Array.isArray(items) || !items.length) return { error: "Nothing to apply." };
    if (items.length > MAX_APPLY) return { error: `Send at most ${MAX_APPLY} days at a time.` };
    const types = asList(await asm("/v0/activity_types"), "activity_types");
    const breakType = types.find(t => !t.deleted && t.name === "Break"), lunchType = types.find(t => !t.deleted && t.name === "Lunch");
    if (!breakType || !lunchType) return { error: 'Assembled needs activity types named exactly "Break" and "Lunch".' };
    const isBreak = id => id === breakType.id || id === lunchType.id;
    const key = list => list.map(e => `${e.type_id}|${e.start_time}|${e.end_time}`).sort().join(",");
    const done = [], skipped = [], failed = [], ready = [];
    for (const it of items) {
      const who = { name: it && it.name, date: it && it.date };
      const p = it && Array.isArray(it.placed) ? it.placed.map(Number) : [];
      const ok = it && it.asm && ["add", "optimize"].includes(it.mode) && Number.isInteger(it.start) && Number.isInteger(it.end) && it.end > it.start
        && it.end - it.start <= 16 * 3600 && Array.isArray(it.before) && p.length === 3 && p.every(Number.isInteger);
      if (!ok) { skipped.push({ ...who, reason: "not a valid day" }); continue; }
      const breaks = [[p[0], p[0] + B.RULES.break, breakType.id], [p[1], p[1] + B.RULES.lunch, lunchType.id], [p[2], p[2] + B.RULES.break, breakType.id]]
        .map(([start_time, end_time, type_id]) => ({ type_id, start_time, end_time, description: null }));
      if (breaks.some(b => b.start_time < it.start || b.end_time > it.end)) { skipped.push({ ...who, reason: "the breaks fall outside the day" }); continue; }
      // What is there now must be exactly what the preview saw, and nothing may touch the day's edges.
      const around = asList(await asm(`/v0/activities?start_time=${it.start - 3600}&end_time=${it.end + 3600}&agents=${encodeURIComponent(it.asm)}`), "activities")
        .filter(e => String(e.agent_id) === String(it.asm));
      const inDay = around.filter(e => e.start_time < it.end && e.end_time > it.start);
      const before = it.before.map(([type_id, start_time, end_time]) => ({ type_id, start_time, end_time }));
      if (key(inDay) !== key(before) || inDay.some(e => e.start_time < it.start || e.end_time > it.end) || around.some(e => e.end_time === it.start || e.start_time === it.end)) {
        skipped.push({ ...who, reason: "changed in Assembled since the preview; preview again" }); continue;
      }
      // The day's real events: pieces with the same id are one event, from its first piece to its last.
      const byId = new Map();
      for (const e of inDay) {
        const x = byId.get(e.id);
        if (x) { x.start_time = Math.min(x.start_time, e.start_time); x.end_time = Math.max(x.end_time, e.end_time); }
        else byId.set(e.id, { type_id: e.type_id, start_time: e.start_time, end_time: e.end_time, description: e.description || null });
      }
      const originals = [...byId.values()];
      if (it.mode === "add") {
        if (originals.some(e => isBreak(e.type_id))) { skipped.push({ ...who, reason: "already has a break or lunch in Assembled" }); continue; }
        ready.push({ it, who, create: breaks, restore: null });
        continue;
      }
      await asm("/v0/activities", { method: "DELETE", body: JSON.stringify({ start_time: it.start, end_time: it.end, agent_ids: [it.asm] }) });
      ready.push({ it, who, create: [...originals.filter(e => !isBreak(e.type_id)), ...breaks], restore: originals });
    }
    // Create in batches of whole days, so a failed batch can put exactly those days back.
    const toBulk = (asmId, list) => list.map(e => ({ action: "create", activity: { agent_id: asmId, type_id: e.type_id, start_time: e.start_time, end_time: e.end_time,
      ...(e.description ? { description: e.description } : {}) } }));
    for (let i = 0; i < ready.length;) {
      const batch = [];
      let n = 0;
      while (i < ready.length && (!batch.length || n + ready[i].create.length <= 200)) { n += ready[i].create.length; batch.push(ready[i++]); }
      try {
        await asm("/v0/activities/bulk", { method: "POST", body: JSON.stringify({ activities: batch.flatMap(b => toBulk(b.it.asm, b.create)) }) });
        done.push(...batch.map(b => b.who));
      } catch (err) {
        const deleted = batch.filter(b => b.restore);
        let restored = true;
        try { if (deleted.length) await asm("/v0/activities/bulk", { method: "POST", body: JSON.stringify({ activities: deleted.flatMap(b => toBulk(b.it.asm, b.restore)) }) }); }
        catch { restored = false; }
        for (const b of batch) failed.push({ ...b.who, error: `${String(err.message || err).slice(0, 160)}. ${!b.restore ? "Nothing was changed." : restored ? "The day was put back as it was." : "Check this day in Assembled: it could not be put back."}` });
      }
    }
    return { done, skipped, failed };
  }
};

const dayStart = date => Math.floor(Date.parse(`${date}T00:00:00Z`) / 1000);
const localDate = unix => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(unix * 1000));
const nextDate = d => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); };
const round2 = x => Math.round(x * 100) / 100;
