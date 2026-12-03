// Checks lib/shrinkage.js's focus-events helper (the Shrinkage page's "Absent, NCNS, Coverage Absence,
// Overtime Absence and Undertime" table): which Assembled types count under which column, and how a shift's time adds up.
// No network. Run: npm run check:shrinkage-focus
const { FOCUS, focusOfShift } = require("../lib/shrinkage");

let fails = 0;
const check = (label, ok, detail) => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : "  -> " + String(JSON.stringify(detail)).slice(0, 240)}`); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const typeName = { a: "Absent", n: "NCNS", c: "Coverage Absence", o: "Overtime Absence", e: "Extra Overtime Absence", t: "Tardy", w: "Phones", u: "Undertime" };
const seg = (type_id, start_time, end_time) => ({ type_id, start_time, end_time });
const H = 3600;

check("the columns are Absent, NCNS, Coverage Absence, Overtime Absence, Undertime, in that order",
  same(FOCUS.map(f => f.label), ["Absent", "NCNS", "Coverage Absence", "Overtime Absence", "Undertime"]), FOCUS.map(f => f.label));

let r = focusOfShift([seg("w", 0, 4 * H), seg("t", 4 * H, 5 * H)], typeName);
check("a shift with no focus events has nothing", r.total === 0 && same(r.byType, {}), r);

r = focusOfShift([seg("a", 0, 8 * H)], typeName);
check("a whole-shift Absent counts its hours under Absent", r.total === 8 * H && same(r.byType, { Absent: 8 * H }), r);

r = focusOfShift([seg("o", 0, 2 * H), seg("e", 2 * H, 3 * H)], typeName);
check("Overtime Absence and Extra Overtime Absence both count as Overtime Absence", same(r.byType, { "Overtime Absence": 3 * H }) && r.total === 3 * H, r);

r = focusOfShift([seg("a", 0, 4 * H), seg("n", 2 * H, 6 * H)], typeName);
check("overlapping events count once in the total", r.total === 6 * H, r);
check("...but fully under each column", same(r.byType, { Absent: 4 * H, NCNS: 4 * H }), r.byType);

r = focusOfShift([seg("a", 0, 1 * H), seg("a", 0, 1 * H)], typeName);
check("the same segment twice counts once", r.total === H && r.byType.Absent === H, r);

r = focusOfShift([seg("t", 0, H), seg("c", H, 3 * H), seg("w", 3 * H, 8 * H)], typeName);
check("Tardy and working time are left out; Coverage Absence counts", r.total === 2 * H && same(r.byType, { "Coverage Absence": 2 * H }), r);

r = focusOfShift([seg("w", 0, 6 * H), seg("u", 6 * H, 8 * H)], typeName);
check("Undertime counts under Undertime", r.total === 2 * H && same(r.byType, { Undertime: 2 * H }), r);

console.log(fails ? `\n${fails} check(s) failed` : "\nAll checks passed");
process.exit(fails ? 1 : 0);
