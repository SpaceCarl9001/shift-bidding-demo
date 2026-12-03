// Offline check of the Zoho records for an approved rest-day swap (lib/zoho.js swapDayRecords).
// No keys or network needed: node scripts/check-zoho-swap.js
// Zoho's Employee Schedule Update form refuses a record unless Rest_Day has as many days as the hours
// imply (2 for 8 paid hours, 3 for 10), even for a one-day range. Swap 111 (2026-10-15) failed on that.

const assert = require("assert");
const Z = require("../lib/zoho");
const { tzOffsetMs } = require("../lib/schedule");
const { zohoError } = require("../lib/zohoClient");

const et = (date, hhmm) => Math.floor(Date.parse(`${date}T${hhmm}:00-04:00`) / 1000);
let passed = 0;
const check = (label, fn) => { fn(); passed++; console.log(`ok  ${label}`); };

// Swap 111: Xyza (5x9, Mon-Fri 08:00-17:00) gives Tue 10/20 and takes Sat 10/24;
// Christopher (4x11, Wed-Sat 10:00-21:00) gives Sat 10/24 and takes Tue 10/20.
const xyza = Z.swapDayRecords({
  zohoName: "Zara Mae Lopez", shell: { days: "1,2,3,4,5", start_local: "08:00", end_local: "17:00", timezone: "America/New_York" },
  restDate: "2026-10-20", workDate: "2026-10-24", workStart: et("2026-10-24", "10:00"), workEnd: et("2026-10-24", "19:00"), tzOffsetMs,
});
const chris = Z.swapDayRecords({
  zohoName: "Christopher Bell Tanner", shell: { days: "3,4,5,6", start_local: "10:00", end_local: "21:00", timezone: "America/New_York" },
  restDate: "2026-10-24", workDate: "2026-10-20", workStart: et("2026-10-20", "08:00"), workEnd: et("2026-10-20", "19:00"), tzOffsetMs,
});

check("no problems for either agent", () => { assert.deepStrictEqual(xyza.problems, []); assert.deepStrictEqual(chris.problems, []); });

check("8 paid hours: both records list 2 rest days, the week's real ones (Sun + the given Tue)", () => {
  for (const r of xyza.records) assert.deepStrictEqual(r.Rest_Day, ["Sunday", "Tuesday"]);
  assert.strictEqual(xyza.records[0].WHPD, "8");
});

check("10 paid hours: both records list 3 rest days (Sun, Mon + the given Sat)", () => {
  for (const r of chris.records) assert.deepStrictEqual(r.Rest_Day, ["Sunday", "Monday", "Saturday"]);
  assert.strictEqual(chris.records[0].WHPD, "10");
});

check("rest-day record: the given day is a rest day, at the usual times", () => {
  const [rest] = xyza.records;
  assert.strictEqual(rest.From_Date, "20 Oct 2026");
  assert.strictEqual(rest.To_Date, "20 Oct 2026");
  assert.ok(rest.Rest_Day.includes("Tuesday"));
  assert.strictEqual(rest.Schedule_Start, "08:00:00");
  assert.strictEqual(rest.Only_for_this_range, true);
});

check("work-day record: the taken day is not a rest day, at the new times", () => {
  const [, work] = xyza.records;
  assert.strictEqual(work.From_Date, "24 Oct 2026");
  assert.ok(!work.Rest_Day.includes("Saturday"));
  assert.strictEqual(work.Schedule_Start, "10:00:00");
  assert.strictEqual(work.Schedule_End, "19:00:00");
  const [, cWork] = chris.records;
  assert.ok(!cWork.Rest_Day.includes("Tuesday"));
  assert.strictEqual(cWork.Schedule_Start, "08:00:00");
  assert.strictEqual(cWork.Schedule_End, "19:00:00");
});

check("Zoho's refusals read as plain messages", () => {
  const refused = { error: [{ task: "alert", alert_message: ["Please select 2 rest days"] }, { task: "cancel_submit", message: "Failed to add data." }] };
  assert.strictEqual(zohoError(refused), "Zoho: Please select 2 rest days");
  assert.match(zohoError({ code: 3001, message: "Invalid column value for Employee" }), /Invalid column value/);
});

console.log(`\n${passed} checks passed.`);
