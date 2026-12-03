// Checks the RTA group lock (supabase/rta.sql) against the live Supabase project: without the "rta"
// permission an admin cannot change anything in the RTA group, even with every other permission; with
// it they can; only "rta" holders can give it out; an RTA agent can still save their own bids.
// The lock is tied to the group name "RTA", so this works in that group with clearly named temporary
// rows (shells "rta-check ...", agent "RTA Check ...") and deletes every row and login it made.
// It never replaces a real RTA bid window: the bid part is skipped if one exists. Run: npm run check:rta
const fs = require("fs"), path = require("path");
const envFile = path.join(__dirname, "..", ".env.local");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
const { SUPABASE_URL: url, SUPABASE_ANON_KEY: anon, SUPABASE_SERVICE_KEY: k } = process.env;

const RTA = "RTA", OTHER = "__rta_test__", stamp = Date.now(), password = `Rta-${stamp}-pw`;
const GUARD = /RTA permission/;
const svcH = { apikey: k, Authorization: `Bearer ${k}`, "Content-Type": "application/json", Prefer: "return=representation" };
const parse = t => { try { return t ? JSON.parse(t) : null; } catch { return t; } };
const svc = async (method, p, body) => {
  const r = await fetch(`${url}/rest/v1/${p}`, { method, headers: svcH, body: body && JSON.stringify(body) });
  return { ok: r.ok, status: r.status, data: parse(await r.text()) };
};
const as = token => async (method, p, body) => {
  const prefer = /on_conflict=/.test(p) ? "resolution=merge-duplicates,return=representation" : "return=representation";
  const r = await fetch(`${url}/rest/v1/${p}`, { method, headers: { apikey: anon, Authorization: `Bearer ${token}`, "Content-Type": "application/json", Prefer: prefer }, body: body && JSON.stringify(body) });
  return { ok: r.ok, status: r.status, data: parse(await r.text()) };
};
let fails = 0, r2;
const check = (label, ok, detail) => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : "  -> " + JSON.stringify(detail).slice(0, 240)}`); };
const refused = r => !r.ok && GUARD.test(JSON.stringify(r.data));
const shellRow = (lob, n) => ({ lob, seats: 1, days: "1,2,3,4,5", start_local: "09:00", end_local: "18:00", timezone: "America/New_York", schedule: `rta-check ${stamp} ${n}` });

(async () => {
  const probe = await svc("GET", "rta_day_changes?select=agent_id&limit=1");
  if (probe.status !== 200) { console.error("The RTA tables are not in the database yet. Run supabase/rta.sql first."); process.exit(1); }
  const emails = { a: `rta-a-${stamp}@example.com`, b: `rta-b-${stamp}@example.com`, agent: `rta-agent-${stamp}@example.com` };
  const base = ["roster", "shells", "windows", "assign", "manual", "admins"];
  const users = {}, made = { shells: [], agents: [], window: false };
  try {
    const [agent] = (await svc("POST", "agents", { email: emails.agent, name: `RTA Check ${stamp}`, lob: OTHER, assembled_id: `rta-check-${stamp}`, excluded: false })).data;
    made.agents.push(agent.id);
    for (const key of Object.keys(emails)) {
      const u = await (await fetch(`${url}/auth/v1/admin/users`, { method: "POST", headers: svcH, body: JSON.stringify({ email: emails[key], password, email_confirm: true }) })).json();
      const t = await (await fetch(`${url}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: anon, "Content-Type": "application/json" }, body: JSON.stringify({ email: emails[key], password }) })).json();
      users[key] = { id: u.id, rest: as(t.access_token) };
    }
    const ins = await svc("POST", "admins", [{ email: emails.a, permissions: base }, { email: emails.b, permissions: [...base, "rta"] }]);
    if (!ins.ok) throw new Error("could not add the temporary admins: " + JSON.stringify(ins.data));
    const A = users.a.rest, B = users.b.rest, AG = users.agent.rest;

    // ---- shells
    let r = await A("POST", "shift_shells", shellRow(RTA, "a"));
    check("without rta: cannot add an RTA shell (even with Shift shells)", refused(r), r);
    if (r.ok) made.shells.push(r.data[0].id);
    r = await A("POST", "shift_shells", shellRow(OTHER, "other"));
    check("without rta: other LOBs are unchanged (can add a shell there)", r.ok && r.data.length === 1, r);
    if (r.ok) made.shells.push(r.data[0].id);
    r = await B("POST", "shift_shells", shellRow(RTA, "b"));
    check("with rta: can add an RTA shell", r.ok && r.data.length === 1, r);
    const rtaShell = r.ok ? r.data[0] : null;
    if (rtaShell) made.shells.push(rtaShell.id);
    if (rtaShell) {
      r = await A("PATCH", `shift_shells?id=eq.${rtaShell.id}`, { seats: 2 });
      check("without rta: cannot change an RTA shell", refused(r), r);
    }

    // ---- people with no LOB, and the rank import's upsert (no lob in the payload), are not RTA
    const [noLob] = (await svc("POST", "agents", { email: `rta-nolob-${stamp}@example.com`, name: `RTA Check NoLob ${stamp}`, lob: null, assembled_id: `rta-nolob-${stamp}`, excluded: true })).data;
    made.agents.push(noLob.id);
    r = await A("PATCH", `agents?id=eq.${noLob.id}`, { rank: 5 });
    check("without rta: can still change someone with no LOB", r.ok && r.data.length === 1, r);
    r = await A("POST", "agents?on_conflict=email", [{ email: emails.agent, rank: 2 }]);
    check("without rta: rank import upsert still works for other LOBs", r.ok, r);

    // ---- moving people in and out
    r = await A("PATCH", `agents?id=eq.${agent.id}`, { lob: RTA });
    check("without rta: cannot move someone into the RTA group", refused(r), r);
    r = await B("PATCH", `agents?id=eq.${agent.id}`, { lob: RTA, lob_locked: true });
    check("with rta: can move someone into the RTA group", r.ok && r.data[0]?.lob === RTA, r);
    r = await A("PATCH", `agents?id=eq.${agent.id}`, { lob: OTHER });
    check("without rta: cannot move someone out of the RTA group", refused(r), r);

    // ---- assignments
    if (rtaShell) {
      r = await A("POST", "manual_assignments", { agent_id: agent.id, shift_id: rtaShell.id });
      check("without rta: cannot manually assign in the RTA group", refused(r), r);
      r = await A("POST", "assignments", { agent_id: agent.id, shift_id: rtaShell.id });
      check("without rta: cannot write RTA assignments", refused(r), r);
      r = await B("POST", "assignments", { agent_id: agent.id, shift_id: rtaShell.id });
      check("with rta: can write RTA assignments", r.ok && r.data.length === 1, r);
    }

    // ---- day changes (the RTA Schedule page)
    r = await A("POST", "rta_day_changes", { agent_id: agent.id, date: "2026-12-07", kind: "VL" });
    check("without rta: cannot set a day change", !r.ok, r);
    r = await B("POST", "rta_day_changes", { agent_id: agent.id, date: "2026-12-07", kind: "VL" });
    check("with rta: can set a day change", r.ok && r.data.length === 1, r);
    r = await A("GET", `rta_day_changes?agent_id=eq.${agent.id}`);
    check("without rta: can still view day changes", r.ok && r.data.length === 1, r);
    r = await B("POST", "rta_day_changes", { agent_id: agent.id, date: "2026-12-08", kind: "NOPE" });
    check("only known day-change kinds are saved", !r.ok, r);
    r = await B("POST", "rta_day_changes", { agent_id: agent.id, date: "2026-12-09", kind: "A", note: "Sick" });
    check("A (absent or sick leave) with a note is saved", r.ok && r.data[0]?.kind === "A" && r.data[0]?.note === "Sick", r);
    r = await B("POST", "rta_day_changes", { agent_id: agent.id, date: "2026-12-10", kind: null, note: "Training 2-3pm" });
    check("a note on its own (usual shift) is saved", r.ok && r.data[0]?.kind === null, r);
    r = await B("POST", "rta_day_changes", { agent_id: agent.id, date: "2026-12-11", kind: null, note: "  " });
    check("a day with no kind and no note is refused", !r.ok, r);

    // ---- requests from RTAs (the temporary agent is in the RTA group now, signed in as themselves)
    r = await AG("POST", "rpc/request_rta_day", { p_date: "2026-12-14", p_kind: "VL", p_note: "Family trip" });
    check("an RTA can request a change on their own day", r.ok && typeof r.data === "number", r);
    const reqId = r.data;
    r = await AG("POST", "rta_day_changes", { agent_id: agent.id, date: "2026-12-15", kind: "VL" });
    check("an RTA still cannot change the schedule directly", !r.ok, r);
    r = await A("POST", "rpc/request_rta_day", { p_date: "2026-12-14", p_kind: "VL" });
    check("someone outside the RTA group cannot request", !r.ok && /RTA group/.test(JSON.stringify(r.data)), r);
    r = await A("POST", "rpc/decide_rta_request", { p_id: reqId, p_approve: true });
    check("without rta: cannot approve a request", !r.ok && /RTA permission/.test(JSON.stringify(r.data)), r);
    r = await A("GET", `rta_requests?id=eq.${reqId}&select=status,kind`);
    check("every admin can see requests", r.ok && r.data[0]?.status === "pending", r);
    r = await AG("POST", "rpc/request_rta_day", { p_date: "2026-12-14", p_kind: "A", p_note: "Sick" });
    const reqId2 = r.data;
    r = await svc("GET", `rta_requests?agent_id=eq.${agent.id}&date=eq.2026-12-14&select=id,status`);
    check("a newer request for the same day replaces the older one", r.ok && r.data.filter(x => x.status === "pending").length === 1
      && r.data.find(x => x.id === reqId)?.status === "cancelled", r);
    r = await B("POST", "rpc/decide_rta_request", { p_id: reqId2, p_approve: true });
    check("with rta: can approve a request", r.ok, r);
    r = await svc("GET", `rta_day_changes?agent_id=eq.${agent.id}&date=eq.2026-12-14&select=kind,note`);
    check("approving writes the day change, with the request's note", r.ok && r.data[0]?.kind === "A" && r.data[0]?.note === "Sick", r);
    r = await AG("POST", "rpc/request_rta_day", { p_date: "2026-12-16", p_kind: "HOURS", p_start: "10:00", p_end: "19:00" });
    const reqId3 = r.data;
    r = await AG("POST", "rpc/cancel_rta_request", { p_id: reqId3 });
    check("an RTA can cancel their own waiting request", r.ok, r);
    r = await AG("POST", "rpc/request_rta_day", { p_date: "2026-12-17", p_kind: "RDOT" });
    r = await B("POST", "rpc/decide_rta_request", { p_id: r.data, p_approve: false, p_note: "Covered" });
    r2 = await svc("GET", `rta_day_changes?agent_id=eq.${agent.id}&date=eq.2026-12-17&select=kind`);
    check("denying leaves the schedule as it was", r.ok && r2.ok && r2.data.length === 0, { r, r2 });

    // ---- the permission itself
    r = await A("PATCH", `admins?email=eq.${encodeURIComponent(emails.a)}`, { permissions: [...base, "rta"] });
    check("without rta: cannot give themselves rta", refused(r) || (r.ok && r.data.length === 0), r);
    r = await B("PATCH", `admins?email=eq.${encodeURIComponent(emails.b)}`, { permissions: base });
    check("nobody can take away their own rta", !r.ok, r);
    r = await A("PATCH", `admins?email=eq.${encodeURIComponent(emails.b)}`, { email: `rta-renamed-${stamp}@example.com` });
    check("without rta: cannot rename an admin who has rta (moving it to another login)", refused(r), r);
    if (r.ok && r.data.length) emails.renamed = `rta-renamed-${stamp}@example.com`;
    r = await B("PATCH", `admins?email=eq.${encodeURIComponent(emails.a)}`, { permissions: [...base, "rta"] });
    check("with rta: can give rta to another admin", r.ok && r.data[0]?.permissions.includes("rta"), r);
    await svc("PATCH", `admins?email=eq.${encodeURIComponent(emails.a)}`, { permissions: base });

    // ---- an RTA agent saving their own bids
    const existing = (await svc("GET", `bid_windows?lob=eq.${RTA}&select=lob`)).data || [];
    if (existing.length) console.log("SKIP  own bids: the RTA group has a real bid window, which this check will not replace");
    else if (rtaShell) {
      r = await A("POST", "rpc/replace_bid_window", { p_lob: RTA, p_opens: new Date(Date.now() - 60e3).toISOString(), p_closes: new Date(Date.now() + 3600e3).toISOString(), p_require_full_ranking: false });
      check("without rta: cannot open an RTA bid window", refused(r), r);
      r = await B("POST", "rpc/replace_bid_window", { p_lob: RTA, p_opens: new Date(Date.now() - 60e3).toISOString(), p_closes: new Date(Date.now() + 3600e3).toISOString(), p_require_full_ranking: false });
      made.window = r.ok;
      check("with rta: can open an RTA bid window", r.ok, r);
      await svc("DELETE", `assignments?agent_id=eq.${agent.id}`);
      r = await AG("POST", "rpc/replace_my_bids", { p_bids: [{ shift_id: rtaShell.id, priority: 1 }] });
      check("an RTA agent can still save their own bids", r.ok, r);
    }
  } catch (err) {
    fails++; console.log("FAIL  " + err.message);
  } finally {
    for (const id of made.agents) {
      for (const t of ["bids2", "assignments", "manual_assignments", "rta_day_changes", "rta_people", "rta_requests"]) await svc("DELETE", `${t}?agent_id=eq.${id}`);
      await svc("DELETE", `agents?id=eq.${id}`);
    }
    for (const id of made.shells) await svc("DELETE", `shift_shells?id=eq.${id}`);
    if (made.window) await svc("DELETE", `bid_windows?lob=eq.${RTA}`);
    await svc("DELETE", `admins?email=in.(${Object.values(emails).map(encodeURIComponent).join(",")})`);
    for (const u of Object.values(users)) if (u.id) await fetch(`${url}/auth/v1/admin/users/${u.id}`, { method: "DELETE", headers: svcH });
    const left = (await svc("GET", `shift_shells?schedule=like.${encodeURIComponent(`rta-check ${stamp}*`)}&select=id`)).data || [];
    check("cleaned up everything it made", left.length === 0, left);
  }
  console.log(fails ? `\n${fails} check(s) failed.` : "\nAll RTA lock checks passed.");
  process.exit(fails ? 1 : 0);
})();
