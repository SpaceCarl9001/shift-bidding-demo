// Offline tests for the RTA Schedule cell logic (public/rta-schedule.js). npm run test:rta-schedule
const test = require("node:test");
const assert = require("node:assert/strict");
const R = require("../public/rta-schedule.js");

test("fmtTime: hours, midnight, noon and minutes", () => {
  assert.equal(R.fmtTime("09:00"), "9am");
  assert.equal(R.fmtTime("00:00"), "12am");
  assert.equal(R.fmtTime("12:00"), "12pm");
  assert.equal(R.fmtTime("09:30"), "9:30am");
  assert.equal(R.fmtTime("13:00"), "1pm");
});

test("fmtRange: like the sheet, overnight included", () => {
  assert.equal(R.fmtRange("09:00", "18:00"), "9am - 6pm");
  assert.equal(R.fmtRange("00:00", "09:00"), "12am - 9am");
  assert.equal(R.fmtRange("19:00", "06:00"), "7pm - 6am");
});

test("shellWorks: weekday numbers, 0 = Sunday", () => {
  assert.equal(R.shellWorks({ days: "1,2,3,4" }, "2026-11-30"), true);   // Monday
  assert.equal(R.shellWorks({ days: "1,2,3,4" }, "2026-12-04"), false);  // Friday
  assert.equal(R.shellWorks({ days: "0,6" }, "2026-12-06"), true);       // Sunday
});

const shell = { days: "1,2,3,4,5", start_local: "09:00", end_local: "18:00" };

test("cellFor: a day change wins over the shell", () => {
  assert.deepEqual(R.cellFor({ shell, change: { kind: "VL" }, date: "2026-11-30" }), { kind: "VL", text: "VL" });
  assert.deepEqual(R.cellFor({ shell, change: { kind: "RD" }, date: "2026-11-30" }), { kind: "RD", text: "RD" });
  assert.deepEqual(R.cellFor({ shell, change: { kind: "HOURS", start_local: "14:00", end_local: "01:00" }, date: "2026-11-30" }),
    { kind: "HOURS", text: "2pm - 1am" });
  assert.deepEqual(R.cellFor({ shell, change: { kind: "RDOT", start_local: "09:00", end_local: "18:00" }, date: "2026-12-05" }),
    { kind: "RDOT", text: "RDOT 9am - 6pm" });
  assert.deepEqual(R.cellFor({ shell, change: { kind: "RDOT" }, date: "2026-12-05" }), { kind: "RDOT", text: "RDOT" });
});

test("cellFor: shell hours on a working day, RD on a day off", () => {
  assert.deepEqual(R.cellFor({ shell, change: null, date: "2026-11-30" }), { kind: "SHIFT", text: "9am - 6pm" });
  assert.deepEqual(R.cellFor({ shell, change: null, date: "2026-12-05" }), { kind: "RD", text: "RD" });
});

test("cellFor: an overnight shell shows on its start day only", () => {
  const night = { days: "1", start_local: "19:00", end_local: "06:00" };
  assert.deepEqual(R.cellFor({ shell: night, change: null, date: "2026-11-30" }), { kind: "SHIFT", text: "7pm - 6am" });
  assert.deepEqual(R.cellFor({ shell: night, change: null, date: "2026-12-01" }), { kind: "RD", text: "RD" });
});

test("cellFor: no shell and no change is No shift, not RD", () => {
  assert.deepEqual(R.cellFor({ shell: null, change: null, date: "2026-11-30" }), { kind: "NONE", text: "No shift" });
});

test("orderRows: schedule shell beats assignment beats manual; role default; sort order then name", () => {
  const members = [{ id: 1, name: "Zed" }, { id: 2, name: "Amy" }, { id: 3, name: "Bob" }, { id: 4, name: "Cy" }];
  const shellsById = { 10: { id: 10 }, 11: { id: 11 }, 12: { id: 12 } };
  const rows = R.orderRows(members,
    [{ agent_id: 1, role: "RTA Lead", sort_order: 10, shift_id: 10 }, { agent_id: 3, role: null, sort_order: 20, shift_id: null }],
    [{ agent_id: 1, shift_id: 11 }, { agent_id: 3, shift_id: 11 }],
    [{ agent_id: 3, shift_id: 12 }, { agent_id: 2, shift_id: 12 }],
    shellsById);
  assert.deepEqual(rows.map(r => r.agent.name), ["Zed", "Bob", "Amy", "Cy"]);
  assert.deepEqual(rows.map(r => r.role), ["RTA Lead", "RTA", "RTA", "RTA"]);
  assert.deepEqual(rows.map(r => r.shell && r.shell.id), [10, 11, 12, null]);
});

test("weekDates: seven days from Monday", () => {
  assert.deepEqual(R.weekDates("2026-11-30"),
    ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]);
  assert.deepEqual(R.weekDates("2026-12-28").slice(-2), ["2027-01-02", "2027-01-03"]);
});

test("reorder: moves one row to a new place, the rest keep their order", () => {
  assert.deepEqual(R.reorder([1, 2, 3, 4], 0, 2), [2, 3, 1, 4]);   // drag the first down below the third
  assert.deepEqual(R.reorder([1, 2, 3, 4], 3, 0), [4, 1, 2, 3]);   // drag the last to the top
  assert.deepEqual(R.reorder([1, 2, 3, 4], 1, 1), [1, 2, 3, 4]);   // dropped where it was
  assert.deepEqual(R.reorder([1, 2, 3, 4], 1, 9), [1, 3, 4, 2]);   // past the end goes last
});

test("cellFor: A is absent or sick leave", () => {
  assert.deepEqual(R.cellFor({ shell, change: { kind: "A" }, date: "2026-11-30" }), { kind: "A", text: "A" });
});

test("cellFor: a note on its own keeps the usual shift or RD", () => {
  assert.deepEqual(R.cellFor({ shell, change: { kind: null, note: "Training 2-3pm" }, date: "2026-11-30" }), { kind: "SHIFT", text: "9am - 6pm" });
  assert.deepEqual(R.cellFor({ shell, change: { kind: null, note: "On call" }, date: "2026-12-05" }), { kind: "RD", text: "RD" });
});

test("requestText: a pending request reads like the cell it asks for, with a question mark", () => {
  assert.equal(R.requestText({ kind: "VL" }), "VL?");
  assert.equal(R.requestText({ kind: "HOURS", start_local: "10:00", end_local: "19:00" }), "10am - 7pm?");
  assert.equal(R.requestText({ kind: "RDOT", start_local: "09:00", end_local: "18:00" }), "RDOT 9am - 6pm?");
});
