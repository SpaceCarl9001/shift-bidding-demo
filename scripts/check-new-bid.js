// Checks "Start a new bid" (supabase/new-bid.sql) and the rules that follow it: the old bid is
// cleared, each agent's pushed shift is kept as their current schedule, old shells leave the bid,
// rest-day swaps carry on with the current shifts, and permanent trades and bids use the new bid.
// Runs against the live Supabase project with throwaway agents in LOB "__newbid_test__" that are
// deleted afterwards. Never touches Assembled (the swap approval check stops before it).
// Run: npm run check:new-bid
const fs = require("fs"), path = require("path");
const envFile = path.join(__dirname, "..", ".env.local");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
const swapsHandler = require("../api/swaps.js");
const { SUPABASE_URL: url, SUPABASE_ANON_KEY: anon, SUPABASE_SERVICE_KEY: k } = process.env;

const LOB = "__newbid_test__", stamp = Date.now(), password = `NewBid-${stamp}-pw`;
const svcH = { apikey: k, Authorization: `Bearer ${k}`, "Content-Type": "application/json", Prefer: "return=representation" };
const svc = async (method, p, body) => {
  const r = await fetch(`${url}/rest/v1/${p}`, { method, headers: svcH, body: body && JSON.stringify(body) });
  const t = await r.text(); return { ok: r.ok, status: r.status, data: t ? JSON.parse(t) : null };
};
const as = token => async (method, p, body) => {
  const r = await fetch(`${url}/rest/v1/${p}`, { method, headers: { apikey: anon, Authorization: `Bearer ${token}`, "Content-Type": "application/json", Prefer: "return=representation" }, body: body && JSON.stringify(body) });
  const t = await r.text(); let data = null; try { data = t ? JSON.parse(t) : null; } catch { data = t; }
  return { ok: r.ok, status: r.status, data };
};
// A date in the work week k weeks from now (k = 0 is this week); i = 0 for Monday ... 6 for Sunday.
const wk = (k, i) => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 7 * k + i); return d.toISOString().slice(0, 10); };
const MON = 0, THU = 3, SAT = 5, SUN = 6;
let fails = 0;
const check = (label, ok, detail) => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : "  -> " + JSON.stringify(detail).slice(0, 260)}`); };
const callApi = (token, body) => new Promise(resolve => {
  const res = { status(c) { this.c = c; return this; }, json(b) { resolve({ status: this.c, body: b }); } };
  swapsHandler({ method: "POST", headers: { authorization: `Bearer ${token}` }, body }, res);
});

(async () => {
  if ((await svc("GET", "previous_assignments?select=agent_id&limit=1")).status !== 200) {
    console.error("public.previous_assignments does not exist. Run supabase/new-bid.sql in the Supabase SQL Editor first."); process.exit(1);
  }
  const users = {}, emails = {};
  for (const key of ["A", "B", "C", "ADMIN"]) emails[key] = `newbid-${key.toLowerCase()}-${stamp}@example.com`;
  try {
    // ---- the last bid: two shells, A and B pushed to Assembled, C assigned but never pushed
    const [s1, s2] = (await svc("POST", "shift_shells", [
      { lob: LOB, seats: 2, days: "1,2,3,4,5", start_local: "08:00", end_local: "17:00", timezone: "UTC", schedule: "old s1" },
      { lob: LOB, seats: 2, days: "0,1,2,3", start_local: "11:00", end_local: "22:00", timezone: "UTC", schedule: "old s2" },
    ])).data;
    const agentRows = (await svc("POST", "agents", ["A", "B", "C"].map(key => ({
      email: emails[key], name: `NewBid ${key}`, lob: LOB, assembled_id: `newbid-${key}-${stamp}`,
      assembled_agent_id: `newbid-test-${key}-${stamp}`, bid_submitted_at: new Date().toISOString(),
    })))).data;
    const id = Object.fromEntries(agentRows.map(a => [a.name.slice(-1), a.id]));
    const pushedAt = new Date(Date.now() - 86400000).toISOString();
    await svc("POST", "assignments", [
      { agent_id: id.A, shift_id: s1.id, pushed_at: pushedAt }, { agent_id: id.B, shift_id: s2.id, pushed_at: pushedAt },
      { agent_id: id.C, shift_id: s1.id, pushed_at: null },
    ]);
    await svc("POST", "bids2", [{ agent_id: id.A, shift_id: s1.id, priority: 1 }, { agent_id: id.A, shift_id: s2.id, priority: 2 },
      { agent_id: id.B, shift_id: s2.id, priority: 1 }]);
    await svc("POST", "manual_assignments", [{ agent_id: id.C, shift_id: s1.id, assigned_by: "check-new-bid@example.com" }]);
    await svc("POST", "bid_windows", { lob: LOB, opens_at: wk(-3, MON) + "T00:00:00Z", closes_at: wk(-2, MON) + "T00:00:00Z" });
    await svc("POST", "published_results", { lob: LOB });
    await svc("POST", "swap_windows", { lob: LOB, kind: "trade", opens_at: wk(-1, MON) + "T00:00:00Z", closes_at: wk(4, MON) + "T00:00:00Z" });
    const trade = (await svc("POST", "shift_trades", { lob: LOB, requester_id: id.A, partner_id: id.B, requester_shift_id: s1.id, partner_shift_id: s2.id, status: "pending_admin" })).data[0];
    await svc("POST", "admins", { email: emails.ADMIN, permissions: ["roster", "shells", "windows", "assign", "swaps", "push", "manual"] });
    for (const key of ["A", "B", "C", "ADMIN"]) {
      const u = await (await fetch(`${url}/auth/v1/admin/users`, { method: "POST", headers: svcH, body: JSON.stringify({ email: emails[key], password, email_confirm: true }) })).json();
      const t = await (await fetch(`${url}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: anon, "Content-Type": "application/json" }, body: JSON.stringify({ email: emails[key], password }) })).json();
      users[key] = { id: u.id, token: t.access_token, rest: as(t.access_token) };
    }
    const A = users.A.rest, B = users.B.rest, ADMIN = users.ADMIN.rest;
    const rpc = (who, fn, args) => who("POST", `rpc/${fn}`, args);

    // ---- who may start one
    let r = await rpc(A, "start_new_bid", { p_lob: LOB });
    check("agents cannot start a new bid", !r.ok, r.data);
    r = await rpc(ADMIN, "start_new_bid", { p_lob: `${LOB} Coaches` });
    check("coach groups are refused (they have Reset)", !r.ok && /Reset/.test(r.data.message), r.data);
    await svc("PATCH", `admins?email=eq.${encodeURIComponent(emails.ADMIN)}`, { permissions: ["windows", "assign"] });
    r = await rpc(ADMIN, "start_new_bid", { p_lob: LOB });
    check("admins without the Shift shells permission cannot start one", !r.ok && /permission/.test(r.data.message), r.data);
    await svc("PATCH", `admins?email=eq.${encodeURIComponent(emails.ADMIN)}`, { permissions: ["roster", "shells", "windows", "assign", "swaps", "push", "manual"] });

    // ---- start it
    r = await rpc(ADMIN, "start_new_bid", { p_lob: LOB });
    check("start_new_bid runs", r.ok, r.data);
    const d = r.data || {};
    check("it reports what it did (2 shells, 2 kept, 3 rankings, 3 results, 1 manual, 1 trade)",
      d.shells === 2 && d.kept === 2 && d.rankings === 3 && d.results === 3 && d.manual === 1 && d.trades === 1, d);
    const shells = (await svc("GET", `shift_shells?select=id,archived_at&lob=eq.${LOB}`)).data;
    check("the old shells are kept, set aside", shells.length === 2 && shells.every(s => s.archived_at), shells);
    const kept = (await svc("GET", `previous_assignments?select=agent_id,shift_id,lob&agent_id=in.(${id.A},${id.B},${id.C})&order=agent_id`)).data;
    check("A and B (pushed) keep their shift as the current schedule; C (never pushed) does not",
      kept.length === 2 && kept.find(x => x.agent_id === id.A)?.shift_id === s1.id && kept.find(x => x.agent_id === id.B)?.shift_id === s2.id, kept);
    check("the old results, rankings and manual seats are gone",
      !(await svc("GET", `assignments?select=id&agent_id=in.(${id.A},${id.B},${id.C})`)).data.length
      && !(await svc("GET", `bids2?select=id&agent_id=in.(${id.A},${id.B},${id.C})`)).data.length
      && !(await svc("GET", `manual_assignments?select=agent_id&agent_id=in.(${id.A},${id.B},${id.C})`)).data.length);
    check("submit times are cleared", (await svc("GET", `agents?select=bid_submitted_at&lob=eq.${LOB}`)).data.every(a => !a.bid_submitted_at));
    check("the bid window, publishing and trade window are removed",
      !(await svc("GET", `bid_windows?select=id&lob=eq.${LOB}`)).data.length
      && !(await svc("GET", `published_results?select=lob&lob=eq.${LOB}`)).data.length
      && !(await svc("GET", `swap_windows?select=lob&lob=eq.${LOB}&kind=eq.trade`)).data.length);
    const tr = (await svc("GET", `shift_trades?select=status,admin_note&id=eq.${trade.id}`)).data[0];
    check("the waiting trade is cancelled with a note", tr.status === "cancelled" && /new .* bid started/.test(tr.admin_note), tr);
    check("when it started is recorded", (await svc("GET", `app_settings?select=value&key=eq.new_bid_started:${LOB}`)).data.length === 1);
    r = await rpc(ADMIN, "start_new_bid", { p_lob: LOB });
    check("with no shells left in the bid, starting again is refused", !r.ok && /no shift shells/.test(r.data.message), r.data);

    // ---- the agents' side during the new bid, before new results
    r = await rpc(A, "swap_board", {});
    const board = r.data;
    check("swap board: not published, new bid running", r.ok && board.published === false && board.new_bid === true, board);
    check("swap board: A's current shift is the old one, and no new shift yet",
      board.me.current_shift?.id === s1.id && board.me.shift === null && board.me.current_pushed === true, board.me);
    const colB = board.colleagues.find(c => c.id === id.B);
    check("swap board: B is listed with their current shift; C (no current shift) is not",
      colB?.current_shift?.id === s2.id && !board.colleagues.some(c => c.id === id.C), board.colleagues);
    r = await rpc(A, "trade_board", {});
    check("trades are closed until the new results are published", r.ok && r.data.published === false, r.data);
    r = await rpc(A, "my_shift_shells", {});
    check("the bid page lists no old shells", r.ok && r.data.length === 0, r.data);
    r = await rpc(A, "request_day_swap", { p_partner_id: id.B, p_give: wk(1, THU), p_take: wk(1, SUN), p_note: "new bid check" });
    check("A can ask B for a rest-day swap on their current shifts", r.ok && Number.isInteger(r.data), r.data);
    const swapId = r.data;
    r = await rpc(B, "respond_swap", { p_id: swapId, p_accept: true });
    check("B can accept it", r.ok, r.data);

    // The approval needs both current shifts in Assembled: A and B are kept (pushed). C is not.
    const cSwap = (await svc("POST", "swap_requests", { lob: LOB, requester_id: id.A, partner_id: id.C, requester_shift_id: s1.id, partner_shift_id: s1.id,
      start_date: wk(2, MON), end_date: wk(2, SAT), give_date: wk(2, THU), take_date: wk(2, SAT), status: "pending_admin" })).data[0];
    r = await callApi(users.ADMIN.token, { action: "approve", id: cSwap.id });
    check("approval treats a kept shift as in Assembled (only C is named as not in Assembled)",
      r.status === 409 && /NewBid C is not in Assembled yet/.test(r.body.error || "") && !/NewBid A/.test(r.body.error || ""), r);

    // ---- the new bid: a new shell, bids, results
    const [s3, s3b] = (await ADMIN("POST", "shift_shells", [
      { lob: LOB, seats: 3, days: "2,3,4,5,6", start_local: "13:00", end_local: "22:00", timezone: "UTC", schedule: "new s3" },
      { lob: LOB, seats: 3, days: "1,2,3,4,5", start_local: "07:00", end_local: "16:00", timezone: "UTC", schedule: "new s3b" },
    ])).data;
    r = await rpc(A, "my_shift_shells", {});
    check("the bid page lists only the new shells", r.ok && r.data.length === 2 && r.data.every(x => [s3.id, s3b.id].includes(x.id)), r.data);
    await svc("POST", "bid_windows", { lob: LOB, opens_at: wk(-1, MON) + "T00:00:00Z", closes_at: wk(2, MON) + "T00:00:00Z", require_full_ranking: true });
    r = await rpc(A, "replace_my_bids", { p_bids: [{ shift_id: s1.id, priority: 1 }] });
    check("agents cannot rank an old shell", !r.ok && /own LOB/.test(r.data.message), r.data);
    r = await rpc(A, "replace_my_bids", { p_bids: [{ shift_id: s3.id, priority: 1 }, { shift_id: s3b.id, priority: 2 }] });
    check("full ranking counts only the new shells (2 picks are enough)", r.ok, r.data);
    r = await rpc(ADMIN, "assign_open_seat", { p_agent_id: id.C, p_shift_id: s1.id });
    check("no manual seat on an old shell", !r.ok && /earlier bid/.test(r.data.message), r.data);
    r = await rpc(ADMIN, "replace_assignments", { p_agent_ids: [id.A, id.B], p_rows: [{ agent_id: id.A, shift_id: s3.id }, { agent_id: id.B, shift_id: s3.id }] });
    check("auto assign saves the new results", r.ok, r.data);
    r = await rpc(ADMIN, "move_to_open_seat", { p_agent_id: id.A, p_shift_id: s3b.id });
    check("a waiting day swap on the old shift does not block moving A's new result", r.ok, r.data);
    await svc("POST", "published_results", { lob: LOB });

    r = await rpc(A, "swap_board", {});
    check("published: A's new shift and current shift both show",
      r.ok && r.data.published === true && r.data.new_bid === true && r.data.me.shift?.id === s3b.id && r.data.me.current_shift?.id === s1.id, r.data.me);
    r = await rpc(B, "request_day_swap", { p_partner_id: id.A, p_give: wk(3, MON), p_take: wk(3, SUN) });
    check("rest-day swaps still use the current shifts (B gives Mon, takes Sun; A works Mon on s1, off Sun)",
      !r.ok && /also works on/.test(r.data.message), r.data);

    // ---- starting over in the middle of a new bid
    r = await rpc(ADMIN, "start_new_bid", { p_lob: LOB });
    check("starting again mid-bid keeps the earlier current shifts (results not pushed yet)", r.ok && r.data.kept === 0, r.data);
    const again = (await svc("GET", `previous_assignments?select=agent_id,shift_id&agent_id=eq.${id.A}`)).data;
    check("A still keeps the first shift", again[0]?.shift_id === s1.id, again);

    // ---- the push moves an agent over: what Apply to Assembled does after a push
    const s4 = (await ADMIN("POST", "shift_shells", { lob: LOB, seats: 3, days: "0,1,2,3,4", start_local: "06:00", end_local: "15:00", timezone: "UTC", schedule: "new s4" })).data[0];
    await svc("POST", "assignments", { agent_id: id.A, shift_id: s4.id, pushed_at: new Date().toISOString() });
    await svc("DELETE", `previous_assignments?agent_id=eq.${id.A}`);
    await svc("POST", "published_results", { lob: LOB });
    r = await rpc(A, "swap_board", {});
    check("after the push, A's current shift is the new one", r.ok && r.data.me.current_shift?.id === s4.id, r.data.me);
    r = await rpc(B, "swap_board", {});
    check("B (not pushed yet) still works the old shift, and the bid still shows as running", r.ok && r.data.me.current_shift?.id === s2.id && r.data.new_bid === true, r.data.me);
    await svc("DELETE", `previous_assignments?agent_id=eq.${id.B}`);
    r = await rpc(B, "swap_board", {});
    check("once everyone is pushed, the new bid is over", r.ok && r.data.new_bid === false, r.data);
  } catch (err) {
    fails++; console.log(`FAIL  the check stopped early: ${err.stack || err.message}`);
  } finally {
    const agents = (await svc("GET", `agents?select=id&lob=eq.${LOB}`)).data || [];
    const ids = agents.map(a => a.id).join(",");
    if (ids) {
      await svc("DELETE", `swap_requests?requester_id=in.(${ids})`);
      await svc("DELETE", `shift_trades?requester_id=in.(${ids})`);
      await svc("DELETE", `previous_assignments?agent_id=in.(${ids})`);
      await svc("DELETE", `manual_assignments?agent_id=in.(${ids})`);
      await svc("DELETE", `assignments?agent_id=in.(${ids})`);
      await svc("DELETE", `bids2?agent_id=in.(${ids})`);
    }
    await svc("DELETE", `swap_windows?lob=eq.${LOB}`);
    await svc("DELETE", `bid_windows?lob=eq.${LOB}`);
    await svc("DELETE", `published_results?lob=eq.${LOB}`);
    await svc("DELETE", `app_settings?key=eq.new_bid_started:${LOB}`);
    await svc("DELETE", `shift_shells?lob=eq.${LOB}`);
    await svc("DELETE", `agents?lob=eq.${LOB}`);
    await svc("DELETE", `admins?email=eq.${encodeURIComponent(emails.ADMIN)}`);
    for (const u of Object.values(users)) if (u.id) await fetch(`${url}/auth/v1/admin/users/${u.id}`, { method: "DELETE", headers: svcH });
    const left = (await svc("GET", `agents?select=id&lob=eq.${LOB}`)).data || [];
    const shellsLeft = (await svc("GET", `shift_shells?select=id&lob=eq.${LOB}`)).data || [];
    console.log(`Cleanup done (${left.length} test agents, ${shellsLeft.length} test shells left).`);
  }
  console.log(fails ? `\n${fails} check(s) failed.` : "\nAll new bid checks passed.");
  process.exit(fails ? 1 : 0);
})();
