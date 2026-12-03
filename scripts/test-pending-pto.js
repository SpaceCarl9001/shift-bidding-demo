// Offline tests for the Pending PTO page's rules (lib/pendingPto.js). No network.
// Run: npm run test:pending-pto
const test = require("node:test");
const assert = require("node:assert/strict");
const { requestDays, planPending, matchCredits } = require("../lib/pendingPto");
const { dayStartIn } = require("../lib/ptoCapacity");

const ET = "America/New_York";
const at = (date, hour = 0) => dayStartIn(date, ET) + hour * 3600;      // ET wall time on a date, as UNIX seconds
const DATES = ["2026-11-24", "2026-11-25", "2026-11-26"];

// A capacity like readCapacity's: Sales allows `allowed` a day, with `onPto` already approved.
function capacity({ allowed = 3, onPto = {}, sched = {}, scheduled = 20 } = {}) {
  const schedByAgent = {}, ptoByAgent = {};
  for (const [agent, days] of Object.entries(sched)) schedByAgent[agent] = new Set(days);
  for (const [date, agents] of Object.entries(onPto)) for (const a of agents) {
    (ptoByAgent[a] ||= new Set()).add(date); (schedByAgent[a] ||= new Set()).add(date);
  }
  return {
    lobs: ["Sales", "Support", "Service Recovery"].map(lob => ({ lob, percent: 5, days: DATES.map(date => ({
      date, scheduled: lob === "Sales" ? scheduled : 0, allowed: lob === "Sales" ? allowed : 0,
      onPto: lob === "Sales" ? (onPto[date] || []).map(a => `Name ${a}`) : [],
    })) })),
    schedByAgent, ptoByAgent,
  };
}
const roster = [
  { id: 1, name: "Ana Reyes", lob: "Sales", assembled_id: "p1", assembled_agent_id: "a1" },
  { id: 2, name: "Ben Cruz", lob: "Sales", assembled_id: "p2", assembled_agent_id: "a2" },
  { id: 3, name: "Carla Santos", lob: "Sales", assembled_id: "p3", assembled_agent_id: "a3" },
  { id: 4, name: "Dan Lim", lob: "Sales", assembled_id: "p4", assembled_agent_id: "a4" },
];
const allWork = { a1: DATES, a2: DATES, a3: DATES, a4: DATES };
// Assembled files a time-off request under the person id (agents.assembled_id); schedules and
// PTO activities use the agent id (agents.assembled_agent_id).
const req = (id, agent, created, start, end, description = "") => ({ id, agent_id: agent, created_at: created, start_time: start, end_time: end, description });
const fullDay = date => [at(date), at(DATES[DATES.indexOf(date) + 1] || "2026-11-27")];

test("requestDays: a full ET day is one day of 24 hours", () => {
  assert.deepEqual(requestDays(at("2026-11-24"), at("2026-11-25"), DATES), [{ date: "2026-11-24", hours: 24 }]);
});

test("requestDays: a multi-day request is split per ET day, and days outside the window are dropped", () => {
  assert.deepEqual(requestDays(at("2026-11-23"), at("2026-11-26"), DATES),
    [{ date: "2026-11-24", hours: 24 }, { date: "2026-11-25", hours: 24 }]);
});

test("requestDays: a partial day keeps its own length", () => {
  assert.deepEqual(requestDays(at("2026-11-25", 8), at("2026-11-25", 17), DATES), [{ date: "2026-11-25", hours: 9 }]);
});

test("first filed, first served: approved PTO takes slots first, then pending requests in filing order", () => {
  const cap = capacity({ allowed: 3, onPto: { "2026-11-24": ["x9"] }, sched: allWork });
  const rows = planPending({
    requests: [
      req("r3", "p3", 300, ...fullDay("2026-11-24")),     // filed last
      req("r1", "p1", 100, ...fullDay("2026-11-24")),
      req("r2", "p2", 200, ...fullDay("2026-11-24")),
    ], roster, capacity: cap, dates: DATES, paidHours: {}, credits: null,
  });
  assert.deepEqual(rows.map(r => r.id), ["r1", "r2", "r3"]);
  assert.deepEqual(rows.map(r => r.headcount), ["within", "within", "over"]);
  assert.deepEqual(rows.map(r => r.days[0].position), [2, 3, 4]);
  assert.equal(rows[2].days[0].allowed, 3);
});

test("a multi-day request is over if any of its days is over, and each day says which", () => {
  const cap = capacity({ allowed: 1, onPto: { "2026-11-25": ["x9"] }, sched: allWork });
  const [row] = planPending({ requests: [req("r1", "p1", 100, at("2026-11-24"), at("2026-11-26"))],
    roster, capacity: cap, dates: DATES, paidHours: {}, credits: null });
  assert.equal(row.headcount, "over");
  assert.deepEqual(row.days.map(d => d.status), ["within", "over"]);
});

test("a rest day (agent not scheduled) takes no slot and no hours", () => {
  const cap = capacity({ allowed: 0, sched: { a1: ["2026-11-24"] } });
  const [row] = planPending({ requests: [req("r1", "p1", 100, at("2026-11-24"), at("2026-11-26"))],
    roster, capacity: cap, dates: DATES, paidHours: { 1: 8 }, credits: null });
  assert.deepEqual(row.days.map(d => d.status), ["over", "rest"]);
  assert.equal(row.hoursNeeded, 8);
});

test("a day the agent already has approved PTO is not counted again", () => {
  const cap = capacity({ allowed: 1, onPto: { "2026-11-24": ["a1"] }, sched: allWork });
  const [row] = planPending({ requests: [req("r1", "p1", 100, ...fullDay("2026-11-24"))],
    roster, capacity: cap, dates: DATES, paidHours: { 1: 8 }, credits: null });
  assert.equal(row.days[0].status, "already");
  assert.equal(row.headcount, "within");
  assert.equal(row.hoursNeeded, 0);
});

test("a day with no one in the LOB scheduled yet cannot be checked", () => {
  const cap = capacity({ allowed: 0, scheduled: 0, sched: {} });
  const [row] = planPending({ requests: [req("r1", "p1", 100, ...fullDay("2026-11-24"))],
    roster, capacity: cap, dates: DATES, paidHours: { 1: 10 }, credits: null });
  assert.equal(row.days[0].status, "noschedule");
  assert.equal(row.headcount, "unchecked");
  assert.equal(row.hoursNeeded, 10, "hours still assume a working day");
});

test("an agent with nothing in Assembled that whole week is not on a rest day: their schedule isn't there yet", () => {
  const cap = capacity({ allowed: 5, sched: { a2: DATES } });          // the LOB is scheduled, a1 is not
  const [row] = planPending({ requests: [req("r1", "p1", 100, ...fullDay("2026-11-24"))],
    roster, capacity: cap, dates: DATES, paidHours: { 1: 10 }, credits: null });
  assert.equal(row.days[0].status, "noschedule");
  assert.equal(row.headcount, "unchecked");
  assert.equal(row.hoursNeeded, 10);
});

test("hours: a full day is the agent's paid hours; a partial day its own length, capped at paid hours", () => {
  const cap = capacity({ allowed: 5, sched: allWork });
  const rows = planPending({ requests: [
    req("full", "p1", 100, ...fullDay("2026-11-24")),
    req("part", "p2", 200, at("2026-11-25", 9), at("2026-11-25", 13)),
    req("shift", "p3", 300, at("2026-11-25", 8), at("2026-11-25", 19)),    // an 11 hour shift = 10 paid
  ], roster, capacity: cap, dates: DATES, paidHours: { 1: 10, 2: 8, 3: 10 }, credits: null });
  assert.deepEqual(rows.map(r => r.hoursNeeded), [10, 4, 10]);
  assert.deepEqual(rows.map(r => r.hoursAssumed), [false, false, false]);
});

// Assembled turns an approved request into PTO over the agent's shifts inside it, one event per shift
// starting where the request or the shift starts, and PTO Capacity counts it on that start's ET date.
// So a request is counted on the dates of the shift pieces it covers, not split at ET midnight.
const run = (date, hour, hours) => ({ start: at(date, hour), end: at(date, hour) + hours * 3600 });

test("overnight shift: a 10pm-7am request is one day, on the date the shift starts, at its paid hours", () => {
  const cap = capacity({ allowed: 1, sched: allWork });
  cap.runsByAgent = { a1: [run("2026-11-24", 22, 9), run("2026-11-25", 22, 9)] };
  const [row] = planPending({ requests: [req("r1", "p1", 100, at("2026-11-24", 22), at("2026-11-25", 7))],
    roster, capacity: cap, dates: DATES, paidHours: {}, credits: null });
  assert.deepEqual(row.days.map(d => [d.date, d.status, d.hours]), [["2026-11-24", "within", 8]]);
  assert.equal(row.hoursNeeded, 8);
  assert.equal(row.hoursAssumed, false);
});

test("overnight shift: a midnight-to-midnight request counts once, on that date", () => {
  const cap = capacity({ allowed: 1, sched: allWork });
  cap.runsByAgent = { a1: [run("2026-11-24", 22, 9), run("2026-11-25", 22, 9)] };
  const [row] = planPending({ requests: [req("r1", "p1", 100, ...fullDay("2026-11-25"))],
    roster, capacity: cap, dates: DATES, paidHours: {}, credits: null });
  assert.deepEqual(row.days.map(d => [d.date, d.status]), [["2026-11-25", "within"]]);
  assert.equal(row.hoursNeeded, 8, "7 h of one shift + 2 h of the next, capped at a day's paid hours");
});

test("a day shift inside a 24 hour request needs its paid hours", () => {
  const cap = capacity({ allowed: 2, sched: allWork });
  cap.runsByAgent = { a1: [run("2026-11-24", 10, 11), run("2026-11-25", 10, 11)] };
  const [row] = planPending({ requests: [req("r1", "p1", 100, at("2026-11-24"), at("2026-11-26"))],
    roster, capacity: cap, dates: DATES, paidHours: {}, credits: null });
  assert.deepEqual(row.days.map(d => [d.date, d.hours]), [["2026-11-24", 10], ["2026-11-25", 10]]);
});

test("a multi-day request with a week not scheduled yet is not checked, even if other days fit", () => {
  const cap = capacity({ allowed: 5, sched: { a1: ["2026-11-24"] } });
  cap.lobs[0].days[2].scheduled = 0;                                    // nobody in Sales scheduled on the 26th
  const [row] = planPending({ requests: [req("r1", "p1", 100, at("2026-11-24"), at("2026-11-27"))],
    roster, capacity: cap, dates: DATES, paidHours: { 1: 8 }, credits: null });
  assert.deepEqual(row.days.map(d => d.status), ["within", "rest", "noschedule"]);
  assert.equal(row.headcount, "unchecked");
});

test("hours: the agent's shift that day in Assembled comes first, then their shift in the app", () => {
  const cap = capacity({ allowed: 5, sched: allWork });
  cap.paidByAgentDay = { a1: { "2026-11-24": 10 }, a2: { "2026-11-25": 8 } };
  const rows = planPending({ requests: [
    req("r1", "p1", 100, at("2026-11-24"), at("2026-11-26")),          // Tue from Assembled, Wed from the app
    req("r2", "p2", 200, ...fullDay("2026-11-25")),
  ], roster, capacity: cap, dates: DATES, paidHours: { 1: 8 }, credits: null });
  assert.deepEqual(rows[0].days.map(d => d.hours), [10, 8]);
  assert.equal(rows[0].hoursNeeded, 18);
  assert.equal(rows[1].hoursNeeded, 8);
  assert.equal(rows[1].hoursAssumed, false);
});

test("hours: no current shift in the app assumes 8 paid hours", () => {
  const cap = capacity({ allowed: 5, sched: allWork });
  const [row] = planPending({ requests: [req("r1", "p1", 100, ...fullDay("2026-11-24"))],
    roster, capacity: cap, dates: DATES, paidHours: {}, credits: null });
  assert.equal(row.hoursNeeded, 8);
  assert.equal(row.hoursAssumed, true);
});

test("VL: each request shows the hours left before it, and an agent's earlier requests use them first", () => {
  const cap = capacity({ allowed: 5, sched: allWork });
  const rows = planPending({ requests: [
    req("r1", "p1", 100, ...fullDay("2026-11-24")),
    req("r2", "p1", 200, ...fullDay("2026-11-25")),
    req("r3", "p2", 300, ...fullDay("2026-11-24")),
  ], roster, capacity: cap, dates: DATES, paidHours: { 1: 8, 2: 8 },
  credits: { connected: true, byAgentId: { 1: { vl: 12, sl: 4.2 }, 2: null } } });
  assert.deepEqual(rows.map(r => r.vl.state), ["ok", "short", "nomatch"]);
  assert.deepEqual(rows.slice(0, 2).map(r => r.vl.left), [12, 4]);
  assert.equal(rows[0].vl.sl, 4.2);
});

test("VL: not connected to Zoho says so on every row", () => {
  const cap = capacity({ allowed: 5, sched: allWork });
  const [row] = planPending({ requests: [req("r1", "p1", 100, ...fullDay("2026-11-24"))],
    roster, capacity: cap, dates: DATES, paidHours: {}, credits: { connected: false, error: "x" } });
  assert.equal(row.vl.state, "off");
});

test("an agent not on the PTO LOBs' roster is listed with no headcount limit", () => {
  const cap = capacity({ allowed: 5, sched: { zz: DATES } });
  const [row] = planPending({ requests: [req("r1", "pz", 100, ...fullDay("2026-11-24"))],
    roster, capacity: cap, dates: DATES, paidHours: {}, credits: null, people: { pz: { name: "Zed Outside", assembled_agent_id: "zz" } } });
  assert.equal(row.headcount, "none");
  assert.equal(row.name, "Zed Outside");
  assert.equal(row.lob, "");
});

test("a request whose days are all past the window is left out", () => {
  const cap = capacity({ sched: allWork });
  const rows = planPending({ requests: [req("r1", "p1", 100, at("2026-12-20"), at("2026-12-21"))],
    roster, capacity: cap, dates: DATES, paidHours: {}, credits: null });
  assert.equal(rows.length, 0);
});

// ---- PTO Capacity's pending table: which dates to check, the agent's email, and the suggestion ----------
const { pendingDates, suggestion } = require("../lib/pendingPto");

test("pendingDates: the next 45 days, plus the week shown when it falls outside them", () => {
  const plain = pendingDates("2026-11-28");
  assert.equal(plain.length, 45);
  assert.deepEqual([plain[0], plain[44]], ["2026-11-28", "2027-01-11"]);
  assert.deepEqual(pendingDates("2026-11-28", "2026-12-14"), plain, "a week inside the 45 days adds nothing");
  const later = pendingDates("2026-11-28", "2027-02-01");
  assert.equal(later.length, 52);
  assert.deepEqual(later.slice(-7), ["2027-02-01", "2027-02-02", "2027-02-03", "2027-02-04", "2027-02-05", "2027-02-06", "2027-02-07"]);
  const partly = pendingDates("2026-11-28", "2026-11-23");
  assert.deepEqual(partly.slice(0, 6), ["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28"], "this week's earlier days come first, once");
  assert.equal(new Set(partly).size, partly.length);
});

test("rows carry the agent's email", () => {
  const cap = capacity({ allowed: 5, sched: allWork });
  const withEmail = roster.map(a => ({ ...a, email: `${a.name.split(" ")[0].toLowerCase()}@example.com` }));
  const [row] = planPending({ requests: [req("r1", "p1", 100, ...fullDay("2026-11-24"))],
    roster: withEmail, capacity: cap, dates: DATES, paidHours: { 1: 8 }, credits: null });
  assert.equal(row.email, "ana@example.com");
});

test("an agent outside the PTO LOBs still gets their LOB, email and PTO credits", () => {
  const cap = capacity({ allowed: 5, sched: { zz: DATES } });
  const [row] = planPending({ requests: [req("r1", "pz", 100, ...fullDay("2026-11-24"))],
    roster, capacity: cap, dates: DATES, paidHours: { 9: 8 },
    credits: { connected: true, byAgentId: { 9: { vl: 4, sl: 0 } } },
    people: { pz: { id: 9, name: "Zed Outside", lob: "Specialty Teams", email: "zed@example.com", assembled_agent_id: "zz" } } });
  assert.equal(row.headcount, "none");
  assert.equal(row.lob, "Specialty Teams");
  assert.equal(row.email, "zed@example.com");
  assert.equal(row.hoursNeeded, 8, "their own shift's paid hours");
  assert.deepEqual([row.vl.state, row.vl.left], ["short", 4]);
});

const sRow = (over = {}) => ({ headcount: "within", hoursNeeded: 16, days: [{ date: "2026-12-14", status: "within" }, { date: "2026-12-15", status: "within" }],
  vl: { state: "ok", left: 40, need: 16 }, ...over });
test("suggestion: enough PTO credits and within the limit -> approve", () => {
  assert.deepEqual(suggestion(sRow()), { action: "approve", reasons: [] });
  assert.equal(suggestion(sRow({ headcount: "none" })).action, "approve", "a team with no PTO limit only needs the credits");
});
test("suggestion: not enough PTO credits -> warning with how many hours short", () => {
  const s = suggestion(sRow({ vl: { state: "short", left: 10, need: 16 } }));
  assert.equal(s.action, "warn");
  assert.deepEqual(s.reasons, ["Not enough PTO credits: 10 h left, needs 16 h (6 h short)"]);
});
test("suggestion: credits already used up by the agent's earlier requests -> 0 h left, the whole request short", () => {
  const s = suggestion(sRow({ vl: { state: "short", left: -10, need: 10, earlier: 20 } }));
  assert.deepEqual(s.reasons, ["Not enough PTO credits: 0 h left after their earlier pending requests, needs 10 h (10 h short)"]);
});
test("VL: each row says how many hours the agent's earlier pending requests used", () => {
  const cap = capacity({ allowed: 5, sched: allWork });
  const rows = planPending({ requests: [req("r1", "p1", 100, ...fullDay("2026-11-24")), req("r2", "p1", 200, ...fullDay("2026-11-25"))],
    roster, capacity: cap, dates: DATES, paidHours: { 1: 8 }, credits: { connected: true, byAgentId: { 1: { vl: 12, sl: 0 } } } });
  assert.deepEqual(rows.map(r => r.vl.earlier), [0, 8]);
});
test("suggestion: over the PTO limit -> warning naming the day", () => {
  const s = suggestion(sRow({ headcount: "over", days: [{ date: "2026-12-14", status: "within" }, { date: "2026-12-15", status: "over", position: 4, allowed: 3 }] }));
  assert.equal(s.action, "warn");
  assert.deepEqual(s.reasons, ["Over the PTO limit on Dec 15"]);
});
test("suggestion: credits unknown or the day not checkable -> check by hand, never approve", () => {
  assert.deepEqual(suggestion(sRow({ vl: { state: "off", need: 16 } })), { action: "check", reasons: ["PTO credits not available from Zoho"] });
  assert.deepEqual(suggestion(sRow({ vl: { state: "nomatch", need: 16 } })).reasons, ["No match in Zoho Leave Credits"]);
  assert.deepEqual(suggestion(sRow({ headcount: "unchecked" })), { action: "check", reasons: ["No schedule in Assembled yet, so the limit is not checked"] });
});
test("suggestion: a warning wins over check-by-hand, and every reason is listed", () => {
  const s = suggestion(sRow({ headcount: "over", days: [{ date: "2026-12-15", status: "over" }], vl: { state: "nomatch", need: 16 } }));
  assert.equal(s.action, "warn");
  assert.deepEqual(s.reasons, ["Over the PTO limit on Dec 15", "No match in Zoho Leave Credits"]);
});

// ---- Zoho: reading Leave Credits (lib/zohoClient.js), with fetch stubbed ----------------------------
const { zohoClient } = require("../lib/zohoClient");
const ZENV = { ZOHO_CLIENT_ID: "id", ZOHO_CLIENT_SECRET: "secret", ZOHO_REFRESH_TOKEN: "refresh" };
function stubFetch(pages) {
  const calls = [];
  const real = global.fetch;
  global.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), headers: opts.headers || {} });
    if (String(url).includes("/oauth/v2/token")) return new Response(JSON.stringify({ access_token: "tok" }), { status: 200 });
    const p = pages.shift();
    return new Response(JSON.stringify(p.body), { status: p.status || 200, headers: p.cursor ? { record_cursor: p.cursor } : {} });
  };
  return { calls, restore: () => { global.fetch = real; } };
}

test("leaveCredits: reads the Attendance app's Leave Credits for Contoso, following record_cursor", async () => {
  const f = stubFetch([
    { body: { code: 3000, data: [{ Name: "A" }] }, cursor: "c2" },
    { body: { code: 3000, data: [{ Name: "B" }] } },
  ]);
  try {
    const rows = await zohoClient(ZENV).leaveCredits();
    assert.deepEqual(rows.map(r => r.Name), ["A", "B"]);
    const reads = f.calls.filter(c => !c.url.includes("oauth"));
    assert.match(reads[0].url, /\/data\/your-zoho-owner\/attendance-app\/report\/Leave_Credits_Admin\?/);
    assert.match(decodeURIComponent(reads[0].url), /AccountHR\.Account == "Contoso"/);
    assert.equal(reads[1].headers.record_cursor, "c2");
  } finally { f.restore(); }
});

test("leaveCredits: no records is an empty list", async () => {
  const f = stubFetch([{ status: 400, body: { code: 9280, message: "No records found" } }]);
  try { assert.deepEqual(await zohoClient(ZENV).leaveCredits(), []); } finally { f.restore(); }
});

test("leaveCredits: a key without the report read scope says to reconnect", async () => {
  const f = stubFetch([{ status: 401, body: { code: 2945, description: "Invalid OAuthscope" } }]);
  try { await assert.rejects(zohoClient(ZENV).leaveCredits(), /npm run zoho:connect/); } finally { f.restore(); }
});

test("leaveCredits: a Zoho login that may not see the report says so", async () => {
  const f = stubFetch([{ status: 403, body: { code: 2898, message: "Permission denied to view record(s)." } }]);
  try { await assert.rejects(zohoClient(ZENV).leaveCredits(), /cannot see the Leave Credits report/); } finally { f.restore(); }
});

test("leaveCredits: uses the separate Leave Credits key (ZOHO_CREDITS_*) when it is set", async () => {
  const f = stubFetch([{ body: { code: 3000, data: [{ Name: "A" }] } }]);
  try {
    const zc = zohoClient({ ...ZENV, ZOHO_CREDITS_CLIENT_ID: "cid", ZOHO_CREDITS_CLIENT_SECRET: "csecret", ZOHO_CREDITS_REFRESH_TOKEN: "crefresh" });
    assert.equal(zc.creditsConnected, true);
    await zc.leaveCredits();
    const sign = f.calls.find(c => c.url.includes("/oauth/v2/token"));
    assert.match(sign.url, /client_id=cid/);
    assert.match(sign.url, /refresh_token=crefresh/);
  } finally { f.restore(); }
});

test("leaveCredits: the Leave Credits key works without the main Zoho key", async () => {
  const zc = zohoClient({ ZOHO_CREDITS_CLIENT_ID: "cid", ZOHO_CREDITS_CLIENT_SECRET: "csecret", ZOHO_CREDITS_REFRESH_TOKEN: "crefresh" });
  assert.equal(zc.connected, false);
  assert.equal(zc.creditsConnected, true);
});

test("leaveCredits: without ZOHO_CREDITS_* it uses the main key", async () => {
  const f = stubFetch([{ body: { code: 3000, data: [] } }]);
  try {
    const zc = zohoClient(ZENV);
    assert.equal(zc.creditsConnected, true);
    await zc.leaveCredits();
    assert.match(f.calls.find(c => c.url.includes("/oauth/v2/token")).url, /client_id=id&/);
  } finally { f.restore(); }
});

test("matchCredits: a confirmed Zoho name wins, else a unique first+last name match, else no match", () => {
  const credits = [
    { Name: "Ana Maria Reyes", Remaining_VL_Hrs: "68.30", Remaining_SL_Hrs: "4.20" },
    { Name: "Benjamin Cruz", Remaining_VL_Hrs: "10.00", Remaining_SL_Hrs: "0.00" },
    { Name: "Carla Mae Santos", Remaining_VL_Hrs: "1.00", Remaining_SL_Hrs: "" },
    { Name: "Carla Joy Santos", Remaining_VL_Hrs: "2.00", Remaining_SL_Hrs: "" },
  ];
  const by = matchCredits(roster, { 2: "Benjamin Cruz" }, credits);
  assert.deepEqual(by[1], { vl: 68.3, sl: 4.2, name: "Ana Maria Reyes" });
  assert.deepEqual(by[2], { vl: 10, sl: 0, name: "Benjamin Cruz" });
  assert.equal(by[3], null, "two Carla Santos: no guess");
  assert.equal(by[4], null);
});
