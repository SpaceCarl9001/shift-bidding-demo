// Permanent shift trades after the push, from the Swaps tab (api/swaps.js with trade: true).
// Body: { trade: true, action: "preview" | "approve", id, startDate, note? }
//   preview: what approving changes in Assembled for both agents from startDate (a Monday), and in Zoho.
//   approve: makes those changes, then exchanges the two assignments (approve_trade_after_push in
//            supabase/shift-trades.sql), then sends Zoho each agent's new schedule.
// Each agent's days from startDate to the last day their schedule is pushed are planned by
// planShiftChange (lib/schedule.js): old shifts removed, new ones added with the push's transition
// rule, training, meetings and time off kept, breaks and lunch left for the Breaks tool.
// Zoho: one permanent record per agent (Only for this range unticked), From startDate.

const { assembledClient } = require("./assembled");
const { localDate, pushedThrough, planShiftChange, tzOffsetMs, chainAround, shellWindow, eachDate, niceDate } = require("./schedule");
const Z = require("./zoho");
const { zohoClient } = require("./zohoClient");

const LOOK_AHEAD_DAYS = 84;        // how far ahead pushed shifts are looked for: 12 weeks
const LOOK_BACK_DAYS = 15;         // days before startDate, for the transition week
const MAX_SPAN = 62 * 86400;       // Assembled returns at most 62 days per request
const TZ = "America/New_York";

const addDays = (date, n) => { const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));

async function tradeAfterPush({ body, me, res }) {
  const { ASSEMBLED_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  const sbHeaders = { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`, "Content-Type": "application/json" };
  async function sb(method, path, payload) {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
      method, headers: { ...sbHeaders, Prefer: "return=representation" }, body: payload ? JSON.stringify(payload) : undefined,
    });
    if (!r.ok) throw new Error(`Supabase ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const text = await r.text();
    return text ? JSON.parse(text) : null;
  }
  const { call } = assembledClient(ASSEMBLED_API_KEY);
  const asm = async (path, options) => {
    const r = await call(`https://api.assembledhq.com${path}`, options);
    if (!r.ok) throw new Error(`Assembled ${path.split("?")[0]} failed (${r.status}): ${(await r.text()).slice(0, 200)}`);
    return r.status === 204 ? {} : r.json().catch(() => ({}));
  };
  const asList = (c, key) => !c || !c[key] ? [] : Array.isArray(c[key]) ? c[key] : Object.values(c[key]);

  // ---- input -------------------------------------------------------------------------------------
  const { action, id, startDate, note } = body;
  if (!["preview", "approve"].includes(action) || !Number.isInteger(Number(id))) {
    return res.status(400).json({ error: "Need an action (preview or approve) and a trade id." });
  }
  const today = localDate(Math.floor(Date.now() / 1000), TZ);
  if (!isDate(startDate)) return res.status(400).json({ error: "Pick the date the new shifts start." });
  if (new Date(`${startDate}T00:00:00Z`).getUTCDay() !== 1) return res.status(400).json({ error: "The new shifts start on a Monday, the first day of a work week. Pick a Monday." });
  if (startDate <= today) return res.status(400).json({ error: "Pick a Monday after today: days that have started are not changed." });

  // ---- the trade and both agents -----------------------------------------------------------------
  const agentCols = "id,name,lob,assembled_agent_id,excluded";
  const shellCols = "id,days,start_local,end_local,timezone,schedule";
  let t, asg;
  try {
    [t] = await sb("GET",
      `shift_trades?id=eq.${Number(id)}&select=*,` +
      `requester:agents!shift_trades_requester_id_fkey(${agentCols}),partner:agents!shift_trades_partner_id_fkey(${agentCols}),` +
      `requester_shift:shift_shells!shift_trades_requester_shift_id_fkey(${shellCols}),` +
      `partner_shift:shift_shells!shift_trades_partner_shift_id_fkey(${shellCols})`);
    if (t) asg = await sb("GET", `assignments?select=agent_id,shift_id,pushed_at&agent_id=in.(${t.requester_id},${t.partner_id})`);
  } catch (err) {
    return res.status(502).json({ error: String(err.message || err) });
  }
  if (!t) return res.status(404).json({ error: "Trade not found." });
  // The database part (start_date, approve_trade_after_push) must be there before Assembled is touched.
  if (!("start_date" in t)) return res.status(409).json({ error: "Trades after the push are not set up in the database yet. Run supabase/shift-trades.sql in Supabase first." });
  if (t.status !== "pending_admin") return res.status(409).json({ error: `This trade is not waiting for approval any more (it is ${t.status.replace("_", " ")}).` });
  const A = t.requester, B = t.partner;
  if (!t.requester_shift || !t.partner_shift) return res.status(409).json({ error: "One of the shifts in this trade has been deleted. Reject it." });
  if (A.excluded || B.excluded) return res.status(409).json({ error: `${A.excluded ? A.name : B.name} has been removed from bidding. Reject this trade.` });
  for (const p of [A, B]) if (!p.assembled_agent_id) return res.status(409).json({ error: `${p.name} has no Assembled agent id. Run the sync on the Agents tab.` });
  const rowOf = p => asg.find(r => r.agent_id === p.id);
  if (rowOf(A)?.shift_id !== t.requester_shift_id || rowOf(B)?.shift_id !== t.partner_shift_id) {
    return res.status(409).json({ error: "Their assigned shifts have changed since they asked (auto assign was re-run or another trade was approved). Reject this trade and ask them to request it again." });
  }
  const pushed = [A, B].filter(p => rowOf(p)?.pushed_at);
  if (pushed.length !== 2) {
    return res.status(409).json({ error: pushed.length
      ? `${pushed[0].name} is in Assembled but ${pushed[0] === A ? B.name : A.name} is not. Push the other schedule first, or reject this trade.`
      : "Neither schedule is in Assembled yet. Approve it without a start date: it only changes Results." });
  }

  // Each side: who moves from which shell to which.
  const sides = [
    { who: "A", person: A, oldShell: t.requester_shift, newShell: t.partner_shift },
    { who: "B", person: B, oldShell: t.partner_shift, newShell: t.requester_shift },
  ];
  const issues = [], warnings = [];

  // Rest-day swaps from startDate on were planned on the old shifts, so they come first.
  try {
    const swaps = await sb("GET", `swap_requests?select=id,status,give_date,take_date,start_date,end_date,requester_id,partner_id` +
      `&status=in.(pending_partner,pending_admin,approved)&end_date=gte.${startDate}` +
      `&or=(requester_id.in.(${A.id},${B.id}),partner_id.in.(${A.id},${B.id}))`);
    for (const s of swaps || []) {
      const names = [A, B].filter(p => [s.requester_id, s.partner_id].includes(p.id)).map(p => p.name).join(" and ");
      const days = s.give_date ? `${niceDate(s.give_date)} and ${niceDate(s.take_date)}` : s.start_date === s.end_date ? niceDate(s.start_date) : `${niceDate(s.start_date)} to ${niceDate(s.end_date)}`;
      issues.push(s.status === "approved"
        ? `${names} ${names.includes(" and ") ? "have" : "has"} an approved day swap on ${days}, which used the old shifts. Pick a start date after it.`
        : `${names} ${names.includes(" and ") ? "have" : "has"} a day swap waiting on ${days}. Reject or approve it first, or pick a start date after it.`);
    }
  } catch { /* no swaps table: no swaps */ }

  // ---- what is in Assembled ----------------------------------------------------------------------
  const lastDate = addDays(startDate, LOOK_AHEAD_DAYS - 1);
  const from = Math.floor(Date.parse(`${addDays(startDate, -LOOK_BACK_DAYS)}T00:00:00Z`) / 1000);
  const to = Math.floor(Date.parse(`${addDays(lastDate, 2)}T00:00:00Z`) / 1000);
  let types;
  try {
    types = asList(await asm("/v0/activity_types"), "activity_types");
    for (const s of sides) {
      const asmId = s.person.assembled_agent_id, seen = new Set(), list = [];
      for (let f = from; f < to; f += MAX_SPAN) {
        for (const a of asList(await asm(`/v0/activities?start_time=${f}&end_time=${Math.min(f + MAX_SPAN, to)}&agents=${encodeURIComponent(asmId)}`), "activities")) {
          const piece = a.id_with_timestamps || `${a.id}_${a.start_time}_${a.end_time}`;
          if (a.agent_id !== asmId || a.deleted || seen.has(piece)) continue;
          seen.add(piece);
          list.push({ id: a.id, type_id: a.type_id, start_time: a.start_time, end_time: a.end_time, description: a.description || null });
        }
      }
      s.activities = list;
    }
  } catch (err) {
    return res.status(502).json({ error: String(err.message || err) });
  }
  const typeOf = Object.fromEntries(types.map(x => [x.id, x]));
  const typeName = id => (typeOf[id] || {}).name || "Unknown type";
  const kind = id => /break/i.test(typeName(id)) ? "break" : /lunch/i.test(typeName(id)) ? "lunch"
    : !typeOf[id] ? "other" : typeOf[id].timeoff ? "timeoff" : typeOf[id].productive ? "work" : "other";

  // How far each schedule is pushed, and the event type its shifts use.
  for (const s of sides) {
    // To the end (Sunday) of the last week their schedule is pushed, so that week is whole on the new shift.
    const last = pushedThrough({ shell: s.oldShell, startDate, endDate: lastDate, activities: s.activities, kind });
    s.through = last && [addDays(last, (7 - new Date(`${last}T00:00:00Z`).getUTCDay()) % 7), lastDate].sort()[0];
    const count = {};
    for (const date of s.through ? eachDate(startDate, s.through) : []) {
      const win = shellWindow(s.oldShell, date);
      if (!win) continue;
      for (const a of chainAround(s.activities, win)) if (kind(a.type_id) === "work") count[a.type_id] = (count[a.type_id] || 0) + (a.end_time - a.start_time);
    }
    s.shiftTypeId = Object.keys(count).sort((x, y) => count[y] - count[x])[0] || null;
  }
  for (const s of sides) if (!s.shiftTypeId) s.shiftTypeId = sides.find(o => o.shiftTypeId)?.shiftTypeId || null;
  for (const s of sides) {
    const days = String(s.newShell.days || "").split(",").filter(x => x.trim() !== "").length;
    s.plan = planShiftChange({ oldShell: s.oldShell, newShell: s.newShell, startDate, endDate: s.through, activities: s.activities,
      kind, shiftTypeId: s.shiftTypeId, maxRun: Math.min(13, days + 1), name: s.person.name });
    issues.push(...s.plan.issues);
    if (!s.through) warnings.push(`${s.person.name} has no shifts in Assembled from ${niceDate(startDate)}, so nothing changes there for them. The next push uses their new shift.`);
    if (s.through === lastDate && pushedThrough({ shell: s.oldShell, startDate: lastDate, endDate: lastDate, activities: s.activities, kind })) warnings.push(`${s.person.name} has shifts in Assembled after ${niceDate(lastDate)}. Only the 12 weeks up to then are changed; fix the later weeks in Assembled by hand.`);
  }

  // ---- Zoho: each agent's new schedule, permanent, From startDate ---------------------------------
  const zc = zohoClient();
  let zoho = { off: "Zoho is not connected." };
  if (zc.connected) {
    try {
      const [names, saved] = await Promise.all([zc.employeeNames(),
        sb("GET", `zoho_names?select=agent_id,zoho_name&agent_id=in.(${A.id},${B.id})`).catch(() => [])]);
      const nameSet = new Set(names), savedOf = Object.fromEntries((saved || []).map(x => [x.agent_id, x.zoho_name]));
      zoho = { sendingOn: zc.sendingOn, people: sides.map(s => {
        const zohoName = savedOf[s.person.id] && nameSet.has(savedOf[s.person.id]) ? savedOf[s.person.id] : Z.matchEmployee(s.person.name, names).best;
        const { record, problems } = Z.buildRecord({ zohoName, shell: s.newShell, fromDate: startDate, toDate: s.through || addDays(startDate, 6), tzOffsetMs, onlyRange: false });
        return { name: s.person.name, zohoName, problems, record };
      }) };
    } catch (err) { zoho = { sendingOn: zc.sendingOn, error: String(err.message || err).slice(0, 200), people: [] }; }
  }

  // ---- the summary -------------------------------------------------------------------------------
  const summary = {
    trade: true, id: t.id, startDate, issues, warnings,
    people: sides.map(s => ({
      name: s.person.name, from: s.oldShell, to: s.newShell, through: s.through,
      removed: s.plan.removedDays, added: s.plan.addedDays, moves: s.plan.moves, droppedBreaks: s.plan.droppedBreaks,
      kept: s.plan.kept.length, notes: s.plan.notes,
      outside: s.plan.outside.map(o => ({ ...o, type: typeName(o.type_id) })),
      conflicts: s.plan.conflicts.map(c => ({ date: c.date, found: c.found.map(typeName).join(", ") })),
      shiftType: s.shiftTypeId ? typeName(s.shiftTypeId) : null,
    })),
    zoho: zoho.people ? { sendingOn: zoho.sendingOn, error: zoho.error, people: zoho.people.map(({ record: _r, ...p }) => p) } : zoho,
  };
  if (action === "preview") return res.status(200).json({ preview: true, ...summary });

  // ---- approve -----------------------------------------------------------------------------------
  if (issues.length) return res.status(409).json({ error: "This trade has issues to sort out first.", ...summary });
  const bulk = (asmId, list) => list.map(e => ({ action: "create", activity: { agent_id: asmId, type_id: e.type_id, start_time: e.start_time, end_time: e.end_time,
    ...(e.description ? { description: e.description } : {}) } }));
  const createAll = async list => { for (let i = 0; i < list.length; i += 200) await asm("/v0/activities/bulk", { method: "POST", body: JSON.stringify({ activities: list.slice(i, i + 200) }) }); };
  const originals = list => list.flatMap(d => bulk(d.asmId, d.restore));

  // 1. Take off the old days (and anything the new shifts land on). Assembled deletes by agent and
  //    time range, and each range holds exactly that block.
  const deleted = [];
  try {
    for (const s of sides) {
      for (const d of s.plan.deletes) {
        await asm("/v0/activities", { method: "DELETE", body: JSON.stringify({ start_time: d.start, end_time: d.end, agent_ids: [s.person.assembled_agent_id] }) });
        deleted.push({ ...d, asmId: s.person.assembled_agent_id });
      }
    }
  } catch (err) {
    let restored = true;
    try { await createAll(originals(deleted)); } catch { restored = false; }
    return res.status(502).json({ error: `${err.message}. ${restored ? "Nothing was changed: the schedules were put back." : `Some days could not be put back; check ${A.name}'s and ${B.name}'s schedules in Assembled from ${niceDate(startDate)}.`}` });
  }

  // 2. The new shifts, then training, meetings and time off back on top of them.
  try {
    await createAll(sides.flatMap(s => bulk(s.person.assembled_agent_id, s.plan.shifts)));
    await createAll(sides.flatMap(s => bulk(s.person.assembled_agent_id, s.plan.kept)));
  } catch (err) {
    // Clear what was created on those days and put the old days back.
    let restored = true;
    try {
      for (const s of sides) {
        const spans = [...s.plan.deletes.map(d => [d.start, d.end]), ...s.plan.shifts.map(x => [x.start_time, x.end_time])];
        for (const [start, end] of spans) await asm("/v0/activities", { method: "DELETE", body: JSON.stringify({ start_time: start, end_time: end, agent_ids: [s.person.assembled_agent_id] }) });
      }
      await createAll(originals(deleted));
    } catch { restored = false; }
    return res.status(502).json({ error: `${err.message}. ${restored ? "The old schedules were put back." : `Check ${A.name}'s and ${B.name}'s schedules in Assembled from ${niceDate(startDate)}: the change only partly went through.`}` });
  }

  // 3. The app: exchange the assignments and approve. Assembled is already done, so a failure here
  //    is reported, not undone.
  const result = {
    through: Object.fromEntries(sides.map(s => [s.who, s.through])),
    removed: sides.reduce((n, s) => n + s.plan.removedDays.length, 0),
    added: sides.reduce((n, s) => n + s.plan.addedDays.length, 0),
  };
  try {
    await sb("POST", "rpc/approve_trade_after_push", { p_id: t.id, p_start: startDate, p_by: me.email, p_note: (note || "").trim() || null, p_result: result });
  } catch (err) {
    return res.status(500).json({ error: `Assembled is updated, but the app could not record the trade (${String(err.message || err).slice(0, 200)}). Their shifts in Results are not exchanged yet: tell your app admin.`, ...summary });
  }

  // 4. Zoho: a permanent schedule for each agent. A problem is reported, not undone.
  if (zoho.people && zoho.sendingOn && !zoho.error) {
    const sent = [];
    for (const p of zoho.people) {
      if (p.problems.length) { sent.push({ name: p.name, zohoName: p.zohoName, ok: false, error: p.problems.join("; ") }); continue; }
      try {
        const [x] = await zc.addSchedules([p.record]);
        sent.push(x.ok ? { name: p.name, zohoName: p.zohoName, ok: true, id: x.id } : { name: p.name, zohoName: p.zohoName, ok: false, error: x.error });
      } catch (err) { sent.push({ name: p.name, zohoName: p.zohoName, ok: false, error: String(err.message || err).slice(0, 200) }); }
    }
    summary.zoho.result = sent;
    await sb("PATCH", `shift_trades?id=eq.${t.id}`, { result: { ...result, zoho: sent } }).catch(() => {});
  }
  return res.status(200).json({ ok: true, status: "approved", ...summary });
}

module.exports = { tradeAfterPush };
