// Checks lib/assembledActive.js: which shifts Assembled would refuse because the person is deleted or the
// shift falls outside their start/end dates (api/apply-schedules.js skips those), and which roster agents
// the sync should mark as not bidding because Assembled deleted them (api/sync-assembled.js).
// No network. Run: npm run check:assembled-active
const { inactiveReason, notInLiveList } = require("../lib/assembledActive");

let fails = 0;
const check = (label, ok, detail) => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : "  -> " + String(JSON.stringify(detail)).slice(0, 240)}`); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const D = 86400, nov2 = 1793637605;                // Wilma Rodriguez's end_date in Assembled (Nov 2 2026)
const shift = (start, hours = 9) => ({ start_time: start, end_time: start + hours * 3600 });

// inactiveReason(person, activity)
check("an active person with no end date: nothing wrong", inactiveReason({ deleted: false, start_date: 1589947200, end_date: null }, shift(nov2 + 20 * D)) === null);
check("a deleted person: deleted", inactiveReason({ deleted: true, start_date: 1589947200, end_date: nov2 }, shift(nov2 + 20 * D)) === "deleted");
check("no person record at all (404): deleted", inactiveReason(null, shift(nov2)) === "deleted");
check("a shift after their end date: ended", inactiveReason({ deleted: false, end_date: nov2 }, shift(nov2 + D)) === "ended");
check("a shift running past their end date: ended", inactiveReason({ deleted: false, end_date: nov2 }, shift(nov2 - 3600)) === "ended");
check("a shift that ends before their end date: fine", inactiveReason({ deleted: false, end_date: nov2 }, shift(nov2 - 10 * 3600)) === null);
check("a shift before their start date: not started", inactiveReason({ deleted: false, start_date: nov2 }, shift(nov2 - D)) === "not started");
check("start/end dates of 0 mean none", inactiveReason({ deleted: false, start_date: 0, end_date: 0 }, shift(nov2)) === null);

// notInLiveList(appAgents, livePeople): roster agents still bidding whose Assembled person is not in the live list
const app = [
  { id: 1, name: "Active", assembled_id: "p1", excluded: false },
  { id: 2, name: "Wilma", assembled_id: "p2", excluded: false },
  { id: 3, name: "Already out", assembled_id: "p3", excluded: true },
  { id: 4, name: "No Assembled id", assembled_id: null, excluded: false },
  { id: 5, name: "Listed but deleted", assembled_id: "p5", excluded: false },
];
const live = [{ id: "p1", deleted: false }, { id: "p5", deleted: true }];
check("only bidding agents missing from the live list (or listed as deleted) come back",
  same(notInLiveList(app, live).map(a => a.id), [2, 5]), notInLiveList(app, live));
check("an empty live list returns nobody (a failed read must not remove everyone)", same(notInLiveList(app, []), []));

console.log(fails ? `\n${fails} check(s) failed` : "\nAll assembled-active checks passed");
process.exit(fails ? 1 : 0);
