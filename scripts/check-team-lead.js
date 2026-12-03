// Checks lib/teamLead.js: which LOB coaches which (Escalations and Escalations US coach with Service Recovery),
// who is a LOB's team lead, the "shift they work now" rule, and the lead page's coach cards.
// No network. Run: npm run check:team-lead
const { SETTING_KEY, hostOf, poolFor, leadLobFor, checkCoachingSetting, currentShiftId, leadView } = require("../lib/teamLead");

let fails = 0;
const check = (label, ok, detail) => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : "  -> " + String(JSON.stringify(detail)).slice(0, 240)}`); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const S = { "Service Recovery": { lead: "lead@x.com", with: ["Escalations", "Escalations US"] } };

check("the setting key is lob_coaching", SETTING_KEY === "lob_coaching");

// hostOf / poolFor
check("a LOB listed in another's 'with' is coached by that LOB", hostOf("Escalations", S) === "Service Recovery");
check("a LOB nobody lists coaches itself", hostOf("Sales", S) === "Sales");
check("with no setting, every LOB coaches itself", hostOf("Escalations", null) === "Escalations");
check("the pool is the host first, then the LOBs it coaches with", same(poolFor("Escalations US", S), ["Service Recovery", "Escalations", "Escalations US"]), poolFor("Escalations US", S));
check("the host's own pool is the same", same(poolFor("Service Recovery", S), ["Service Recovery", "Escalations", "Escalations US"]));
check("a LOB on its own is a pool of one", same(poolFor("Sales", S), ["Sales"]));

// leadLobFor
check("the lead's email matches whatever its case and spaces", leadLobFor(" Lead@X.com ", S) === "Service Recovery");
check("someone who isn't a lead gets null", leadLobFor("other@x.com", S) === null);
check("no email gets null", leadLobFor("", S) === null && leadLobFor(null, null) === null);

// checkCoachingSetting
check("a LOB cannot coach with itself", checkCoachingSetting({ A: { with: ["A"] } }) !== null);
check("a LOB cannot coach with two LOBs", checkCoachingSetting({ A: { with: ["C"] }, B: { with: ["C"] } }) !== null);
check("a LOB that coaches others cannot itself be coached by another", checkCoachingSetting({ A: { with: ["B"] }, B: { with: ["D"] } }) !== null);
check("a LOB with an empty coaching entry may still be listed", checkCoachingSetting({ A: { with: ["B"] }, B: { lead: null, with: [] } }) === null);
check("a LOB coached by another cannot keep its own team lead (they would silently see the host's pool)", checkCoachingSetting({ A: { with: ["B"] }, B: { lead: "x@x.com", with: [] } }) !== null);
{
  const { checkPoolCandidates } = require("../lib/teamLead");
  check("a LOB with no coaches of its own can coach with another", checkPoolCandidates("Service Recovery", ["Escalations", "Escalations US"], ["Service Recovery", "Sales"]) === null);
  check("a LOB that has its own coaches cannot be pooled into another", checkPoolCandidates("Service Recovery", ["Escalations", "Sales"], ["Service Recovery", "Sales"]) !== null);
  check("a coach bid group cannot be pooled", checkPoolCandidates("Service Recovery", ["Sales Coaches"], []) !== null);
}
check("two LOBs cannot share a lead", checkCoachingSetting({ A: { lead: "a@x.com" }, B: { lead: "A@x.com" } }) !== null);
check("the Service Recovery setting is valid", checkCoachingSetting(S) === null);
check("an empty setting is valid", checkCoachingSetting({}) === null && checkCoachingSetting(null) === null);

// currentShiftId: the latest pushed assignment, else the shift kept from before a new bid, else the first assignment
const asg = [
  { id: 1, agent_id: 7, shift_id: 100, pushed_at: null },
  { id: 2, agent_id: 8, shift_id: 200, pushed_at: "2026-11-01T00:00:00Z" },
  { id: 3, agent_id: 8, shift_id: 201, pushed_at: "2026-11-20T00:00:00Z" },
  { id: 4, agent_id: 9, shift_id: 300, pushed_at: null },
];
const prev = [{ agent_id: 9, shift_id: 399 }, { agent_id: 8, shift_id: 299 }];
check("the latest pushed shift wins", currentShiftId(8, asg, prev) === 201);
check("before a push, the shift kept from before the new bid wins", currentShiftId(9, asg, prev) === 399);
check("otherwise the first assignment", currentShiftId(7, asg, prev) === 100);
check("no rows gives null", currentShiftId(5, asg, prev) === null);

// leadView
const shell = (days, s, e) => ({ days, start_local: s, end_local: e, timezone: "America/New_York" });
const v = leadView({
  lob: "Service Recovery", pool: ["Service Recovery", "Escalations"],
  coaches: [
    { id: 2, name: "Zed", lob: "Service Recovery", ...shell("1,2", "09:00", "17:00"), agent_id: 1, assembled_team_id: "t" },
    { id: 1, name: "Amy", lob: "Service Recovery", ...shell("3,4", "13:00", "00:00") },
  ],
  saved: [{ agent_id: 11, coach_id: 1 }, { agent_id: 10, coach_id: 1 }, { agent_id: 12, coach_id: 99 }],
  agents: [{ id: 10, name: "Bea", lob: "Escalations" }, { id: 11, name: "Abe", lob: "Service Recovery" }, { id: 12, name: "Cal", lob: "Service Recovery" }, { id: 13, name: "Dee", lob: "Escalations" }],
  shiftOf: { 10: shell("0,1", "09:00", "20:00"), 12: shell("2,3", "11:00", "22:00") },
});
check("the view keeps the LOB and its pool", v.lob === "Service Recovery" && same(v.pool, ["Service Recovery", "Escalations"]), v);
check("coaches are listed A to Z", same(v.coaches.map(c => c.name), ["Amy", "Zed"]), v.coaches);
check("each coach shows only their schedule fields", same(v.coaches[0].schedule, shell("3,4", "13:00", "00:00")) && v.coaches[0].lob === undefined, v.coaches[0]);
check("a coach's agents are listed A to Z with their LOB", same(v.coaches[0].agents.map(a => [a.name, a.lob]), [["Abe", "Service Recovery"], ["Bea", "Escalations"]]), v.coaches[0].agents);
check("an agent with no shift has shift null", v.coaches[0].agents[0].shift === null, v.coaches[0].agents[0]);
check("an agent's shift is given", same(v.coaches[0].agents[1].shift, shell("0,1", "09:00", "20:00")));
check("a coach with no agents has an empty list", v.coaches[1].agents.length === 0);
check("agents saved to a coach that no longer exists, or never saved, have no coach", same(v.unassigned.map(a => a.name), ["Cal", "Dee"]), v.unassigned);
check("nothing about agents' ids leaks", !JSON.stringify(v).includes('"id":1') && !JSON.stringify(v.unassigned).includes('"id"'), v);

// leadPayloadFromRows: the server's raw table rows into the lead page, each agent with the shift they work now
{
  const { leadPayloadFromRows } = require("../lib/teamLead");
  const full = id => ({ id, lob: "Service Recovery", set_name: "SR", seats: 1, schedule: "x", archived_at: null, ...shell("1,2,3,4", "09:00", "20:00") });
  const p = leadPayloadFromRows({
    lob: "Service Recovery", pool: ["Service Recovery", "Escalations"],
    coaches: [{ id: 1, name: "Amy", ...shell("3,4", "13:00", "00:00") }],
    saved: [{ agent_id: 10, coach_id: 1 }],
    agents: [{ id: 10, name: "Bea", lob: "Escalations" }, { id: 11, name: "Abe", lob: "Service Recovery" }],
    assignments: [{ id: 5, agent_id: 10, shift_id: 500, pushed_at: null }, { id: 6, agent_id: 11, shift_id: 600, pushed_at: "2026-11-20T00:00:00Z" }],
    previous: [{ agent_id: 10, shift_id: 501 }],
    shells: [full(500), full(501), full(600)],
  });
  check("payload says lead: true", p.lead === true);
  check("an agent's shift is the one they work now (kept from before the new bid)", p.coaches[0].agents[0].name === "Bea" && p.coaches[0].agents[0].shift && p.coaches[0].agents[0].shift.days === "1,2,3,4", p.coaches[0]);
  const s = p.unassigned[0].shift;
  check("shift details hide the set name, seats, id and LOB", s && !("set_name" in s) && !("seats" in s) && !("id" in s) && !("lob" in s) && s.start_local === "09:00", s);
  check("an agent whose shift no longer exists has shift null",
    leadPayloadFromRows({ lob: "X", pool: ["X"], coaches: [], saved: [], agents: [{ id: 1, name: "A", lob: "X" }], assignments: [{ id: 1, agent_id: 1, shift_id: 9, pushed_at: null }], previous: [], shells: [] }).unassigned[0].shift === null);
}

// planCoachSave: saving pooled coach groups touches only the pool's agents
{
  const { planCoachSave } = require("../lib/teamLead");
  const base = { poolAgentIds: [10, 11, 12], coachIds: [1, 2], savedAgentIds: [10, 12, 99] };
  const ok = planCoachSave({ ...base, rows: [{ agent_id: 10, coach_id: 1, overlap_minutes: 600 }, { agent_id: 11, coach_id: 2 }] });
  check("valid rows are saved", !ok.error && ok.upsert.length === 2 && ok.upsert[1].overlap_minutes === null, ok);
  check("pool agents left out lose their saved coach; agents outside the pool are untouched", JSON.stringify(ok.remove) === "[12]", ok.remove);
  check("an agent outside the pool is refused", !!planCoachSave({ ...base, rows: [{ agent_id: 99, coach_id: 1 }] }).error);
  check("a coach outside the LOB is refused", !!planCoachSave({ ...base, rows: [{ agent_id: 10, coach_id: 7 }] }).error);
  check("an agent listed twice is refused", !!planCoachSave({ ...base, rows: [{ agent_id: 10, coach_id: 1 }, { agent_id: 10, coach_id: 2 }] }).error);
  check("rows must be a list", !!planCoachSave({ ...base, rows: "x" }).error);
}

// coachPageFromRows: a coach sees only their own saved group, across the pool
{
  const { coachPageFromRows } = require("../lib/teamLead");
  const full = id => ({ id, schedule: "x", set_name: "SR", seats: 1, lob: "Service Recovery", ...shell("1,2,3,4", "09:00", "20:00") });
  const rows = {
    lob: "Service Recovery", pool: ["Service Recovery", "Escalations US"],
    coaches: [{ id: 1, name: "Mira", ...shell("0,3,4,5", "09:00", "20:00") }, { id: 2, name: "Elle", ...shell("0,1,2,3", "11:00", "22:00") }],
    saved: [{ agent_id: 10, coach_id: 1 }, { agent_id: 11, coach_id: 2 }, { agent_id: 12, coach_id: 1 }],
    agents: [{ id: 10, name: "Vera", lob: "Escalations US" }, { id: 11, name: "Gus", lob: "Escalations US" }, { id: 12, name: "Ari", lob: "Service Recovery" }, { id: 13, name: "Nobody", lob: "Service Recovery" }],
    assignments: [{ id: 1, agent_id: 10, shift_id: 500, pushed_at: "2026-11-27T00:00:00Z" }], previous: [], shells: [full(500)],
  };
  const p = coachPageFromRows(rows, 1, true);
  check("the coach page is theirs", p.coach === true && p.published === true && p.name === "Mira" && p.lob === "Service Recovery", p);
  check("it lists only their own agents, A to Z, with LOB", JSON.stringify(p.agents.map(a => [a.name, a.lob])) === '[["Ari","Service Recovery"],["Vera","Escalations US"]]', p.agents);
  check("each agent has the shift they work now", p.agents[1].shift && p.agents[1].shift.start_local === "09:00" && !("set_name" in p.agents[1].shift), p.agents[1]);
  check("it carries the coach's schedule", p.schedule.days === "0,3,4,5" && p.schedule.start_local === "09:00", p.schedule);
  check("nothing about other coaches or unassigned agents", !JSON.stringify(p).includes("Gus") && !JSON.stringify(p).includes("Elle") && !JSON.stringify(p).includes("Nobody"), p);
  const u = coachPageFromRows(rows, 1, false);
  check("before the groups are published, no agents are shown", u.coach === true && u.published === false && u.agents.length === 0 && u.name === "Mira", u);
}

// coachTeamsToSwap: Update Assembled swaps only the app's coach groups, never other teams under "<LOB> Coaches"
{
  const { coachTeamsToSwap, nextTeams } = require("../lib/coaching");
  const teams = [
    { id: "P", name: "Service Recovery Coaches", parent_id: null },
    { id: "M", name: "Coach Mira", parent_id: "P" },
    { id: "E", name: "Coach Elle", parent_id: "P" },
    { id: "TC", name: "Team Harbor (US)", parent_id: "P" },
    { id: "X", name: "Leads Huddle", parent_id: "P" },
    { id: "SUB", name: "Coach Old", parent_id: "TC" },
  ];
  const swap = coachTeamsToSwap(teams, new Set(["P", "M", "E", "TC", "X", "SUB"]), ["X"]);
  check("Coach … teams under the parent are swapped", swap.has("M") && swap.has("E") && swap.has("SUB"), [...swap]);
  check("a team an app coach uses is swapped whatever its name", swap.has("X"), [...swap]);
  check("Team Harbor (US) and the parent itself are kept", !swap.has("TC") && !swap.has("P"), [...swap]);
  const next = nextTeams(["TC", "M", "OTHER"], swap, "E");
  check("a US Escalations agent keeps Team Harbor and swaps only their app coach group", JSON.stringify([...next].sort()) === JSON.stringify(["E", "OTHER", "TC"]), next);
}

console.log(fails ? `\n${fails} check(s) failed` : "\nAll team lead checks passed");
process.exit(fails ? 1 : 0);
