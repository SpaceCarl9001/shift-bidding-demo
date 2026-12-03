// Checks lib/otContest.js's ranking with made-up Assembled data: what OT counts, the shift date rule,
// headcount and per-head maths, attendance (the Shrinkage formula) and the 93% qualifier, the
// tie-breakers, and the leader. No network. Run: npm run check:ot-contest
const { summarize, contestDates, checkDates, checkCoaches, coachTeamFor, coachView } = require("../lib/otContest");
const { localToUnix } = require("../lib/schedule");

let fails = 0;
const check = (label, ok, detail) => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : "  -> " + JSON.stringify(detail).slice(0, 240)}`); };
const at = (date, hh, mm = 0) => localToUnix(...date.split("-").map(Number), hh, mm, "America/New_York");
const types = ["Open", "Overtime", "Extra Overtime", "PTO Coverage", "Unplanned Overtime", "Overtime Absence", "Absent", "Break"]
  .map((name, i) => ({ id: `t${i}`, name }));
const T = Object.fromEntries(types.map(t => [t.name, t.id]));
const act = (agent, type, date, h1, h2, m1 = 0, m2 = 0) => ({ agent_id: agent, type_id: T[type], start_time: at(date, h1, m1), end_time: at(date, h2, m2) });
const team = (teamId, category, ids) => ({ teamId, name: teamId, lob: category, category, agents: ids.map(id => ({ agentId: id, name: id })) });
const find = (cats, id) => cats.flatMap(c => c.teams).find(t => t.teamId === id);

// contestDates
check("days run from the start through today", JSON.stringify(contestDates({ start: "2026-11-23", end: "2026-12-06" }, "2026-11-25")) === JSON.stringify(["2026-11-23", "2026-11-24", "2026-11-25"]));
check("no days before the contest starts", contestDates({ start: "2026-11-23", end: "2026-12-06" }, "2026-11-20").length === 0);
check("stops at the contest end", contestDates({ start: "2026-11-23", end: "2026-12-06" }, "2026-12-20").length === 14);

const dates = ["2026-11-23", "2026-11-24"];
{
  // S1: two agents, one does 1h Overtime + 2h Extra OT + 1h PTO Coverage; Unplanned OT and OT Absence don't count.
  const roster = { teams: [team("S1", "Sales", ["a", "b"])] };
  const activities = [
    act("a", "Open", "2026-11-23", 9, 17), act("a", "Overtime", "2026-11-23", 17, 18), act("a", "Extra Overtime", "2026-11-23", 18, 20),
    act("a", "PTO Coverage", "2026-11-24", 9, 10), act("a", "Unplanned Overtime", "2026-11-24", 10, 12), act("a", "Overtime Absence", "2026-11-24", 12, 13),
    act("a", "Extra Overtime", "2026-11-23", 18, 20),                  // a duplicate segment (same agent, type, times) counts once
    act("b", "Open", "2026-11-23", 9, 17),
    act("zz", "Overtime", "2026-11-23", 9, 17),                      // not on the roster: ignored
  ];
  const t = find(summarize({ roster, dates, types, activities }), "S1");
  check("only Overtime, Extra Overtime and PTO Coverage count", t.otHours === 4 && t.byType.Overtime === 1 && t.byType["Extra Overtime"] === 2 && t.byType["PTO Coverage"] === 1, t);
  check("per head divides by the whole locked headcount, agents without OT included", t.headcount === 2 && t.perHead === 2, t);
  check("participation is the share of the team with any OT", t.participants === 1 && t.participation === 50, t);
  check("agents list each person's hours, most first", t.agents[0].name === "a" && t.agents[0].otHours === 4 && t.agents[1].otHours === 0, t.agents);
}
{
  // Shift date rule: an overnight shift starting Nov 22 (before the contest) does not count; one starting Nov 24 does, past midnight.
  const roster = { teams: [team("S2", "Sales", ["c"])] };
  const activities = [
    act("c", "Open", "2026-11-22", 20, 23), { ...act("c", "Extra Overtime", "2026-11-22", 23, 23), end_time: at("2026-11-23", 2) },
    act("c", "Open", "2026-11-24", 20, 23), { ...act("c", "Extra Overtime", "2026-11-24", 23, 23), end_time: at("2026-11-25", 1) },
  ];
  const t = find(summarize({ roster, dates, types, activities }), "S2");
  check("OT counts on the day its shift starts (before-contest shift left out)", t.otHours === 2, t);
}
{
  // Attendance: 8h scheduled, 1h Absent -> 87.5%, so the team does not qualify even with the most OT per head.
  const roster = { teams: [team("P1", "Support", ["d"]), team("P2", "Support", ["e"])] };
  const activities = [
    act("d", "Open", "2026-11-23", 9, 12), act("d", "Absent", "2026-11-23", 12, 13), act("d", "Overtime", "2026-11-23", 13, 17),
    act("e", "Open", "2026-11-23", 9, 16), act("e", "Overtime", "2026-11-23", 16, 17),
  ];
  const cats = summarize({ roster, dates, types, activities });
  const p1 = find(cats, "P1"), p2 = find(cats, "P2");
  check("attendance is 100% - unplanned / scheduled", p1.attendance === 87.5 && p1.scheduledHours === 8 && p1.unplannedHours === 1, p1);
  check("under 93% does not qualify", p1.qualifies === false && p2.qualifies === true, [p1.qualifies, p2.qualifies]);
  check("ranked by OT per head regardless of attendance", p1.rank === 1 && p2.rank === 2, [p1.rank, p2.rank]);
  check("the leader is the top team that qualifies", !p1.leader && p2.leader, [p1.leader, p2.leader]);
}
{
  // Ties on OT per head go to participation, then attendance.
  const roster = { teams: [team("X1", "Specialty", ["f", "g"]), team("X2", "Specialty", ["h", "i"]), team("X3", "Specialty", ["j", "k"])] };
  const activities = [
    act("f", "Overtime", "2026-11-23", 9, 11),                                   // X1: 2h by one of two -> 1/head, 50%
    act("h", "Overtime", "2026-11-23", 9, 10), act("i", "Overtime", "2026-11-23", 9, 10), // X2: 1h each -> 1/head, 100%
    act("j", "Overtime", "2026-11-23", 9, 10), act("k", "Overtime", "2026-11-23", 9, 10), act("k", "Absent", "2026-11-23", 10, 11), // X3: 1/head, 100%, lower attendance
  ];
  const ids = summarize({ roster, dates, types, activities }).find(c => c.category === "Specialty").teams.map(t => t.teamId);
  check("ties: participation first, then attendance", JSON.stringify(ids) === JSON.stringify(["X2", "X3", "X1"]), ids);
}
{
  const roster = { teams: [team("Z1", "Sales", ["m"])] };
  const cats = summarize({ roster, dates, types, activities: [] });
  check("every category is listed, with its prize", cats.map(c => `${c.category}:${c.prize}`).join() === "Sales:5000,Support:5000,Specialty:3000", cats);
  check("no leader until someone has OT", find(cats, "Z1").leader === false && find(cats, "Z1").attendance === null, find(cats, "Z1"));
}

// Editable contest dates (the contest may be extended)
check("an extended range can be saved", checkDates("2026-11-23", "2026-12-13") === null);
check("the end can't be before the start", /before/.test(checkDates("2026-11-23", "2026-11-22") || ""));
check("impossible or missing dates are refused", !!checkDates("2026-02-30", "2026-03-01") && !!checkDates("", ""));
check("at most 62 days", checkDates("2026-11-23", "2027-01-23") === null && /62 days/.test(checkDates("2026-11-23", "2027-01-24") || ""));
check("an extension past the old end keeps counting", contestDates({ start: "2026-11-23", end: "2026-12-13" }, "2026-12-10").length === 18);

// Coach view: their own team only, nothing that compares teams
{
  const roster = { teams: [team("C1", "Sales", ["p", "q"]), team("C2", "Sales", ["r"])] };
  const activities = [act("p", "Overtime", "2026-11-23", 17, 19), act("q", "Extra Overtime", "2026-11-24", 17, 18), act("r", "Overtime", "2026-11-23", 9, 17)];
  const c1 = find(summarize({ roster, dates, types, activities }), "C1");
  check("team days: each day's OT and the running total", JSON.stringify(c1.days) === JSON.stringify([
    { date: "2026-11-23", otHours: 2, runningHours: 2 }, { date: "2026-11-24", otHours: 1, runningHours: 3 }]), c1.days);
  const v = coachView(c1), text = JSON.stringify(v);
  check("coach view keeps their total, split, days and agents", v.otHours === 3 && v.byType.Overtime === 2 && v.days.length === 2 && v.agents.length === 2, v);
  check("coach view has no rank, leader, per head, participation rate or attendance",
    !/"(rank|leader|perHead|participation|attendance|qualifies|scheduledHours|unplannedHours|teamId|category)"/.test(text), Object.keys(v));
  check("coach view has no other team in it", !/"r"|C2/.test(text), text);

  const ok = checkCoaches({ C1: " Coach.One@Example.com ", C2: "" }, roster);
  check("coach access: emails are trimmed and lowercased, blanks remove a coach", !ok.error && JSON.stringify(ok.teams) === JSON.stringify({ C1: "coach.one@example.com" }), ok);
  check("coach access: one email can't coach two teams", /both/.test(checkCoaches({ C1: "a@x.com", C2: "A@x.com" }, roster).error || ""));
  check("coach access: not an email", /isn't an email/.test(checkCoaches({ C1: "coach one" }, roster).error || ""));
  check("coach access: unknown team", /isn't in the contest/.test(checkCoaches({ ZZ: "a@x.com" }, roster).error || ""));
  check("a saved coach gets their team, by email in any case", (coachTeamFor("Coach.One@example.com", { teams: ok.teams }, roster) || {}).teamId === "C1");
  check("anyone else gets no team", coachTeamFor("other@example.com", { teams: ok.teams }, roster) === null && coachTeamFor("", { teams: { C1: "" } }, roster) === null);
}

console.log(fails ? `\n${fails} failed` : "\nAll OT contest checks passed.");
process.exit(fails ? 1 : 0);
