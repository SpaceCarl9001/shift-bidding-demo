// Who Assembled still treats as active. Assembled refuses an activity for a deleted person, or one outside
// the person's start_date/end_date, and refuses the whole bulk request with it, so one leaver would block
// everyone else's shifts. api/apply-schedules.js skips those shifts; api/sync-assembled.js marks roster
// agents Assembled deleted as not bidding. Checked by scripts/check-assembled-active.js.

// Why Assembled would refuse this activity for this person, or null. `person` is the /v0/people record
// (null when Assembled has none). Dates are unix seconds; 0 or null means no limit.
function inactiveReason(person, activity) {
  if (!person || person.deleted) return "deleted";
  if (person.start_date && activity.start_time < person.start_date) return "not started";
  if (person.end_date && activity.end_time > person.end_date) return "ended";
  return null;
}

// Roster agents still bidding whose Assembled person is missing from the live people list, or listed as
// deleted. The sync confirms each one with Assembled before changing anything. An empty list returns
// nobody, so a failed or empty read never takes everyone off the bid.
function notInLiveList(appAgents, livePeople) {
  if (!livePeople || !livePeople.length) return [];
  const live = new Set(livePeople.filter(p => !p.deleted).map(p => String(p.id)));
  return (appAgents || []).filter(a => !a.excluded && a.assembled_id && !live.has(String(a.assembled_id)));
}

module.exports = { inactiveReason, notInLiveList };
