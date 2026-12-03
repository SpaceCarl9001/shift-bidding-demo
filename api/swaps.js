// Admin only: review day swaps that both agents have agreed to.
// Required env vars: ASSEMBLED_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_KEY (admins: the admins table and/or ADMIN_EMAILS)
//
// Body: { action: "preview" | "approve" | "reject" | "zoho", id, date?, note? }
//   With trade: true, a permanent shift trade after the push instead: { trade: true, action:
//   "preview" | "approve", id, startDate, note? } (lib/tradeAfterPush.js).
//   preview: shows what would be removed from and added to each agent's days in Assembled.
//   approve: makes the change in Assembled and marks the swap approved.
//   reject:  marks the swap rejected. Nothing changes in Assembled.
//   zoho:    for an approved rest-day swap whose Zoho update failed: sends the Zoho records again,
//            using each agent's working day as Assembled has it now. Agents Zoho already accepted are
//            skipped, so nobody gets the records twice.
// Rest-day swaps (give_date/take_date): each agent's own working day moves onto their day off in
// the same week, as Shift Swap with breaks and lunch kept, so daily and weekly hours stay the same.
// Older one-day swaps (no give_date): each agent gets a copy of the other's day; `date` can change it.
// Zoho (rest-day swaps): once Assembled is updated, each agent also gets two one-day records in Zoho's
// Employee Schedule Update form, both "Only for this range": the day they give is a rest day, and the
// day they take is a working day at the new times (lib/zoho.js swapDayRecords). The preview says who
// will be updated. If Zoho fails, the swap stays approved and the admin is told to update Zoho by hand.

const { isAdminEmail, hasPermission } = require("../lib/admins");
const { planDaySwap, planRestDaySwap, tzOffsetMs } = require("../lib/schedule");
const Z = require("../lib/zoho");
const { zohoClient } = require("../lib/zohoClient");
const { tradeAfterPush } = require("../lib/tradeAfterPush");

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });

  const { ASSEMBLED_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!ASSEMBLED_API_KEY || !SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
    return res.status(500).json({ error: "Server is missing environment variables. Check Vercel settings." });
  }
  const sbHeaders = { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`, "Content-Type": "application/json" };

  // ---- auth ----------------------------------------------------------
  const token = (req.headers.authorization || "").replace("Bearer ", "");
  if (!token) return res.status(401).json({ error: "Not signed in" });
  const userResp = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${token}` } });
  if (!userResp.ok) return res.status(401).json({ error: "Invalid session" });
  const me = await userResp.json();
  if (!(await isAdminEmail(me.email))) return res.status(403).json({ error: "Admins only" });

  // ---- input and the swap -------------------------------------------
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = {}; } }
  const { action, id, note } = body || {};
  // Permanent shift trades after the push: preview and approve (lib/tradeAfterPush.js).
  if (body && body.trade) {
    if (action === "approve" && !(await hasPermission(me.email, "swaps"))) {
      return res.status(403).json({ error: "You do not have permission to approve trades. You can still preview them." });
    }
    return tradeAfterPush({ body, me, res });
  }
  if (["approve", "reject", "zoho"].includes(action) && !(await hasPermission(me.email, "swaps"))) {
    return res.status(403).json({ error: "You do not have permission to approve or reject swaps. You can still preview them." });
  }
  if (!["preview", "approve", "reject", "zoho"].includes(action) || !Number.isInteger(Number(id))) {
    return res.status(400).json({ error: "Need an action (preview, approve, reject or zoho) and a swap id." });
  }

  async function sb(method, path, payload) {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
      method, headers: { ...sbHeaders, Prefer: "return=representation" }, body: payload ? JSON.stringify(payload) : undefined,
    });
    if (!r.ok) throw new Error(`Supabase ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return r.json();
  }
  // Each agent's name in Zoho's Employee list: the one saved on the Apply to Zoho tab if it's still in
  // the list, else the best match by name.
  async function zohoNameFinder(zc, agents) {
    const [names, saved] = await Promise.all([zc.employeeNames(),
      sb("GET", `zoho_names?select=agent_id,zoho_name&agent_id=in.(${agents.map(p => p.id).join(",")})`).catch(() => [])]);
    const nameSet = new Set(names), savedOf = Object.fromEntries(saved.map(x => [x.agent_id, x.zoho_name]));
    return p => savedOf[p.id] && nameSet.has(savedOf[p.id]) ? savedOf[p.id] : Z.matchEmployee(p.name, names).best;
  }
  // Sends one agent's two swap records; { name, zohoName, ok, ids } or { name, ok: false, error }.
  async function sendZohoRecords(zc, p) {
    if (p.problems.length) return { name: p.name, zohoName: p.zohoName, ok: false, error: p.problems.join("; ") };
    try {
      const out = await zc.addSchedules(p.records);
      const bad = out.filter(x => !x.ok);
      return bad.length ? { name: p.name, zohoName: p.zohoName, ok: false, error: [...new Set(bad.map(x => x.error))].join("; ") }
        : { name: p.name, zohoName: p.zohoName, ok: true, ids: out.map(x => x.id) };
    } catch (err) { return { name: p.name, zohoName: p.zohoName, ok: false, error: String(err.message || err).slice(0, 200) }; }
  }

  // action "zoho": send an approved rest-day swap to Zoho again, for the agents Zoho hasn't accepted yet.
  // The new working day's times are read from Assembled, where the swap is already in place.
  async function sendSwapToZoho(swap) {
    if (swap.status !== "approved" || !swap.give_date) return res.status(409).json({ error: "Only approved rest-day swaps can be sent to Zoho." });
    if (!swap.requester_shift || !swap.partner_shift) return res.status(409).json({ error: "One of the shifts in this swap has been deleted." });
    const zc = zohoClient();
    if (!zc.sendingOn) return res.status(409).json({ error: zc.connected ? "Sending to Zoho is turned off (ZOHO_SEND)." : "Zoho is not connected." });
    const before = (swap.result && Array.isArray(swap.result.zoho)) ? swap.result.zoho : [];
    const done = new Set(before.filter(x => x.ok).map(x => x.name));
    const todo = [
      { person: swap.requester, shell: swap.requester_shift, restDate: swap.give_date, workDate: swap.take_date },
      { person: swap.partner, shell: swap.partner_shift, restDate: swap.take_date, workDate: swap.give_date },
    ].filter(x => !done.has(x.person.name));
    if (!todo.length) return res.status(200).json({ ok: true, zoho: before, note: "Zoho already has both agents' records." });

    const aHeaders = { Authorization: "Basic " + Buffer.from(ASSEMBLED_API_KEY + ":").toString("base64") };
    // The agent's events that start on that date in their shell's time zone: their whole working day.
    async function workSpan(agentId, date, timezone) {
      const guess = Date.parse(`${date}T00:00:00Z`);
      const from = Math.floor((guess - tzOffsetMs(guess - tzOffsetMs(guess, timezone), timezone)) / 1000), to = from + 86400;
      const r = await fetch(`https://api.assembledhq.com/v0/activities?start_time=${from}&end_time=${to + 18 * 3600}&agents=${encodeURIComponent(agentId)}`, { headers: aHeaders });
      if (!r.ok) throw new Error(`Assembled activities (${r.status}): ${(await r.text()).slice(0, 200)}`);
      const found = (await r.json()).activities || {};
      const day = (Array.isArray(found) ? found : Object.values(found)).filter(a => a.agent_id === agentId && a.start_time >= from && a.start_time < to);
      return day.length ? { start: Math.min(...day.map(a => a.start_time)), end: Math.max(...day.map(a => a.end_time)) } : {};
    }
    let results;
    try {
      const zohoNameOf = await zohoNameFinder(zc, todo.map(x => x.person));
      results = [];
      for (const x of todo) {
        if (!x.person.assembled_agent_id) { results.push({ name: x.person.name, ok: false, error: "no Assembled agent id" }); continue; }
        const span = await workSpan(x.person.assembled_agent_id, x.workDate, x.shell.timezone);
        const zohoName = zohoNameOf(x.person);
        const { problems, records } = Z.swapDayRecords({ zohoName, shell: x.shell, restDate: x.restDate, workDate: x.workDate, workStart: span.start, workEnd: span.end, tzOffsetMs });
        results.push(await sendZohoRecords(zc, { name: x.person.name, zohoName, problems, records }));
      }
    } catch (err) {
      return res.status(502).json({ error: String(err.message || err).slice(0, 300) });
    }
    // Keep earlier successes, replace the rest with this attempt.
    const zoho = [...before.filter(x => x.ok), ...results];
    await sb("PATCH", `swap_requests?id=eq.${swap.id}&status=eq.approved`, { result: { ...(swap.result || {}), zoho, zohoSentAt: new Date().toISOString() } });
    return res.status(200).json({ ok: true, zoho });
  }

  const agentCols = "id,name,lob,assembled_agent_id,excluded";
  const shellCols = "id,days,start_local,end_local,timezone,schedule";
  let swap;
  try {
    [swap] = await sb("GET",
      `swap_requests?id=eq.${Number(id)}&select=*,` +
      `requester:agents!swap_requests_requester_id_fkey(${agentCols}),partner:agents!swap_requests_partner_id_fkey(${agentCols}),` +
      `requester_shift:shift_shells!swap_requests_requester_shift_id_fkey(${shellCols}),` +
      `partner_shift:shift_shells!swap_requests_partner_shift_id_fkey(${shellCols})`);
  } catch (err) {
    return res.status(502).json({ error: String(err.message || err) });
  }
  if (!swap) return res.status(404).json({ error: "Swap not found." });
  if (action === "zoho") return sendSwapToZoho(swap);
  if (swap.status !== "pending_admin") {
    return res.status(409).json({ error: `This swap is not waiting for approval any more (it is ${swap.status.replace("_", " ")}).` });
  }
  const decided = { decided_at: new Date().toISOString(), decided_by: me.email, admin_note: (note || "").trim() || null };

  if (action === "reject") {
    await sb("PATCH", `swap_requests?id=eq.${swap.id}&status=eq.pending_admin`, { status: "rejected", ...decided });
    return res.status(200).json({ ok: true, status: "rejected" });
  }

  // ---- the date and checks -------------------------------------------
  const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
  const restDay = !!swap.give_date;
  const date = restDay ? swap.give_date : body.date || body.startDate || swap.start_date;
  if (!isDate(date)) return res.status(400).json({ error: "Pick the day to swap." });
  const days = restDay ? [swap.give_date, swap.take_date] : [date];
  const firstDay = [...days].sort()[0], lastDay = [...days].sort().pop();

  const A = swap.requester, B = swap.partner;
  if (!swap.requester_shift || !swap.partner_shift) return res.status(409).json({ error: "One of the shifts in this swap has been deleted." });
  if (A.excluded || B.excluded) return res.status(409).json({ error: `${A.excluded ? A.name : B.name} has been removed from bidding.` });
  for (const p of [A, B]) {
    if (!p.assembled_agent_id) return res.status(409).json({ error: `${p.name} has no Assembled agent id. Run the sync on the Agents tab.` });
  }
  // A day swap changes real events in Assembled, so both agents' new schedules must be pushed first.
  // (Before the push, agents trade shifts instead; see shift-trades.sql.)
  // During a new bid (supabase/new-bid.sql) the shift they work now is the one kept from before it,
  // which is in Assembled. Older databases have no previous_assignments: nobody is kept then.
  const [pushedRows, keptRows] = await Promise.all([
    sb("GET", `assignments?select=agent_id,pushed_at&agent_id=in.(${A.id},${B.id})`),
    sb("GET", `previous_assignments?select=agent_id&agent_id=in.(${A.id},${B.id})`).catch(() => []),
  ]);
  const notPushed = [A, B].filter(p => !pushedRows.some(r => r.agent_id === p.id && r.pushed_at) && !keptRows.some(r => r.agent_id === p.id));
  if (notPushed.length) {
    return res.status(409).json({ error: `${notPushed.map(p => p.name).join(" and ")} ${notPushed.length === 1 ? "is" : "are"} not in Assembled yet. Push the schedule first, then approve day swaps.` });
  }
  const others = (await sb("GET",
    `swap_requests?select=id,give_date,take_date,start_date,end_date&id=neq.${swap.id}&status=in.(pending_partner,pending_admin,approved)` +
    `&or=(requester_id.in.(${A.id},${B.id}),partner_id.in.(${A.id},${B.id}))&start_date=lte.${lastDay}&end_date=gte.${firstDay}`))
    .filter(o => o.give_date ? days.includes(o.give_date) || days.includes(o.take_date) : days.some(d => d >= o.start_date && d <= o.end_date));
  if (others.length) {
    return res.status(409).json({ error: `${A.name} or ${B.name} already has another swap on ${days.join(" or ")}.` });
  }

  // ---- what is in Assembled -----------------------------------------
  const aHeaders = { Authorization: "Basic " + Buffer.from(ASSEMBLED_API_KEY + ":").toString("base64"), "Content-Type": "application/json" };
  const from = Math.floor(Date.parse(`${firstDay}T00:00:00Z`) / 1000) - 2 * 86400;
  const to = Math.floor(Date.parse(`${lastDay}T00:00:00Z`) / 1000) + 3 * 86400;
  async function agentActivities(agentId) {
    const r = await fetch(`https://api.assembledhq.com/v0/activities?start_time=${from}&end_time=${to}&agents=${encodeURIComponent(agentId)}`, { headers: aHeaders });
    if (!r.ok) throw new Error(`Assembled activities (${r.status}): ${(await r.text()).slice(0, 200)}`);
    const found = (await r.json()).activities || {};
    return (Array.isArray(found) ? found : Object.values(found)).filter(a => a.agent_id === agentId);
  }
  let activitiesA, activitiesB, types = [];
  try {
    [activitiesA, activitiesB] = await Promise.all([agentActivities(A.assembled_agent_id), agentActivities(B.assembled_agent_id)]);
    const tr = await fetch("https://api.assembledhq.com/v0/activity_types", { headers: aHeaders });
    if (!tr.ok) throw new Error(`Assembled activity types (${tr.status})`);
    const inner = (await tr.json()).activity_types || {};
    types = Array.isArray(inner) ? inner : Object.values(inner);
  } catch (err) {
    return res.status(502).json({ error: String(err.message || err) });
  }
  const typeName = Object.fromEntries(types.map(t => [t.id, t.name]));
  const swapType = types.find(t => !t.deleted && /^shift swap$/i.test(String(t.name || "").trim()));
  if (!swapType) return res.status(409).json({ error: 'Assembled has no "Shift Swap" activity type. Create one in Assembled first.' });
  // Breaks and lunch are copied as they are; everything else in the day becomes Shift Swap.
  const keepType = id => /break|lunch/i.test(typeName[id] || "");

  const common = { shellA: swap.requester_shift, shellB: swap.partner_shift, activitiesA, activitiesB,
    nameA: A.name, nameB: B.name, swapTypeId: swapType.id, keepType };
  const plan = restDay ? planRestDaySwap({ giveDate: swap.give_date, takeDate: swap.take_date, ...common }) : planDaySwap({ date, ...common });
  const events = list => list.map(a => ({ start: a.start_time, end: a.end_time, type: typeName[a.type_id] || "Unknown type" }));
  const summary = {
    date, restDay, giveDate: swap.give_date, takeDate: swap.take_date,
    requester: { name: A.name, timezone: swap.requester_shift.timezone },
    partner: { name: B.name, timezone: swap.partner_shift.timezone },
    // For a rest-day swap: A's day on giveDate is removed and A works takeDate; B the other way round.
    a: { removed: events(plan.blockA), added: events(plan.toA), removedDate: restDay ? swap.give_date : date, addedDate: restDay ? swap.take_date : date },
    b: { removed: events(plan.blockB), added: events(plan.toB), removedDate: restDay ? swap.take_date : date, addedDate: restDay ? swap.give_date : date },
    issues: plan.issues,
  };
  // Zoho: who gets which records (rest-day swaps only).
  const zc = zohoClient();
  let zohoPlan = null;
  if (restDay && zc.connected) {
    try {
      const zohoNameOf = await zohoNameFinder(zc, [A, B]);
      const span = list => list.length ? { start: Math.min(...list.map(a => a.start_time)), end: Math.max(...list.map(a => a.end_time)) } : {};
      const people = [
        { person: A, shell: swap.requester_shift, restDate: swap.give_date, workDate: swap.take_date, ...span(plan.toA) },
        { person: B, shell: swap.partner_shift, restDate: swap.take_date, workDate: swap.give_date, ...span(plan.toB) },
      ].map(x => {
        const zohoName = zohoNameOf(x.person);
        const { problems, records } = Z.swapDayRecords({ zohoName, shell: x.shell, restDate: x.restDate, workDate: x.workDate, workStart: x.start, workEnd: x.end, tzOffsetMs });
        return { name: x.person.name, zohoName, problems, records };
      });
      zohoPlan = { sendingOn: zc.sendingOn, people };
    } catch (err) { zohoPlan = { sendingOn: zc.sendingOn, error: String(err.message || err).slice(0, 200), people: [] }; }
  }
  summary.zoho = zohoPlan ? { sendingOn: zohoPlan.sendingOn, error: zohoPlan.error, people: zohoPlan.people.map(({ records: _r, ...p }) => p) }
    : { off: restDay ? "Zoho is not connected." : "Only rest-day swaps update Zoho." };
  if (action === "preview") return res.status(200).json({ preview: true, ...summary });

  // ---- approve --------------------------------------------------------
  if (plan.issues.length) return res.status(409).json({ error: "This swap has issues to sort out first.", ...summary });

  const asmId = { A: A.assembled_agent_id, B: B.assembled_agent_id };
  const create = (a, agentId) => ({ action: "create", activity: { agent_id: agentId, type_id: a.type_id, start_time: a.start_time, end_time: a.end_time } });
  async function createAll(list) {
    for (let i = 0; i < list.length; i += 200) {
      const r = await fetch("https://api.assembledhq.com/v0/activities/bulk", {
        method: "POST", headers: aHeaders, body: JSON.stringify({ activities: list.slice(i, i + 200) }),
      });
      if (!r.ok) throw new Error(`Assembled create failed (${r.status}): ${(await r.text()).slice(0, 200)}`);
    }
  }
  const originals = who => (who === "A" ? plan.blockA : plan.blockB).map(a => create(a, asmId[who]));

  // 1. Remove both agents' working days. Assembled can only delete by agent and time range, and
  //    each day's range contains exactly that day's events.
  const deleted = [];
  try {
    for (const w of plan.deletes) {
      const r = await fetch("https://api.assembledhq.com/v0/activities", {
        method: "DELETE", headers: aHeaders,
        body: JSON.stringify({ start_time: w.start, end_time: w.end, agent_ids: [asmId[w.who]] }),
      });
      if (!r.ok) throw new Error(`Assembled delete failed (${r.status}): ${(await r.text()).slice(0, 200)}`);
      deleted.push(w.who);
    }
  } catch (err) {
    // Put back whatever was already removed, so neither agent is left without a schedule.
    let restored = true;
    try { await createAll(deleted.flatMap(originals)); } catch { restored = false; }
    return res.status(502).json({
      error: `${err.message}. ${restored ? "Nothing was changed: the schedules were put back." : `Some of ${A.name}'s and ${B.name}'s events could not be put back; check their schedules in Assembled for ${days.join(" and ")}.`}`,
    });
  }

  // 2. Give each agent the other's day: Shift Swap for the work, breaks and lunch as they were.
  try {
    await createAll([...plan.toA.map(a => create(a, asmId.A)), ...plan.toB.map(a => create(a, asmId.B))]);
  } catch (err) {
    let restored = true;
    try { await createAll([...originals("A"), ...originals("B")]); } catch { restored = false; }
    return res.status(502).json({
      error: `${err.message}. ${restored
        ? `The original schedules were put back, but check ${A.name} and ${B.name} in Assembled for ${days.join(" and ")} in case some Shift Swap events were also created.`
        : `Check ${A.name}'s and ${B.name}'s schedules in Assembled for ${days.join(" and ")}: the swap only partly went through.`}`,
    });
  }

  // 3. Zoho: two one-day records per agent. Assembled is already done, so a Zoho problem is reported,
  //    not undone.
  let zohoResult = null;
  if (zohoPlan && zohoPlan.sendingOn && !zohoPlan.error) {
    zohoResult = [];
    for (const p of zohoPlan.people) zohoResult.push(await sendZohoRecords(zc, p));
    summary.zoho.result = zohoResult;
  }

  await sb("PATCH", `swap_requests?id=eq.${swap.id}&status=eq.pending_admin`, {
    status: "approved", ...(restDay ? {} : { start_date: date, end_date: date }), ...decided,
    result: { removed: plan.blockA.length + plan.blockB.length, added: plan.toA.length + plan.toB.length, toRequester: plan.toA.length, toPartner: plan.toB.length,
      ...(zohoResult ? { zoho: zohoResult } : {}) },
  });
  return res.status(200).json({ ok: true, status: "approved", ...summary });
};
