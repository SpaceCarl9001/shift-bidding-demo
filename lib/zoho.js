// Apply to Zoho: turning an agent's assigned shift shell into a record for the Zoho Creator form
// Employee_Schedule_Update (app time-tracker), and finding the agent in that form's Employee list.
// Pure functions, no I/O: api/zoho.js reads Zoho and Supabase and sends the records.
//
// Field rules (agreed 2026-10-02):
//   Employee is a multi-select in Zoho, so it is sent as a list with the one name (a plain name is refused
//     with "Invalid column value for Employee").
//   WHPD (Working Hours per Day) = paid hours: the shell's length minus the 1 hour lunch, so a 5x9 sends
//     8 and a 4x11 sends 10. The form only offers 4, 5, 6, 8, 10, 11 and 12.
//   Rest_Day = the days the shell does not work. Schedule_Start / Schedule_End = the shell's times in
//     US/Eastern (the form's time zone), 24 hour.
//   Only_for_this_range: unticked for a permanent schedule (bid results), ticked for a temporary one, so
//     the agent's usual schedule applies again after To. Part_Timer is left unticked; Site and Account
//     are never set (Zoho fills them in).

const WHPD_OPTIONS = [4, 5, 6, 8, 10, 11, 12];
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FORM_TZ = "America/New_York";

// ---- names -------------------------------------------------------------------------------------
// Lowercase words without accents, punctuation or nicknames in brackets: "Daniel (Dan) Brooks" ->
// ["daniel", "brooks"], "Niña Del Mar" -> ["nina", "del", "mar"].
const words = name => String(name || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
  .replace(/\(.*?\)/g, " ").replace(/[^a-z\s-]/g, " ").split(/[\s-]+/).filter(w => w.length > 1 && !["jr", "sr", "ii", "iii", "ma"].includes(w));

// Ranks Zoho employee names against an app name. Zoho names usually carry a middle name
// ("Alvin Joseph Estrada"), so the strongest match is the same first word and the same last word.
//   exact:    the same words
//   firstLast: same first and last word
//   lastPlus: same last word, and the app's first name is another word of the Zoho name
// Returns { best, how, candidates }: best only when exactly one name matches at the strongest level.
function matchEmployee(appName, zohoNames) {
  const a = words(appName);
  if (!a.length) return { best: null, how: "none", candidates: [] };
  const first = a[0], last = a[a.length - 1];
  const levels = { exact: [], firstLast: [], lastPlus: [] };
  for (const z of zohoNames) {
    const w = words(z);
    if (!w.length) continue;
    if (w.join(" ") === a.join(" ")) levels.exact.push(z);
    else if (w[0] === first && w[w.length - 1] === last) levels.firstLast.push(z);
    else if (w.includes(last) && w.includes(first)) levels.lastPlus.push(z);
  }
  for (const how of ["exact", "firstLast", "lastPlus"]) {
    if (levels[how].length === 1) return { best: levels[how][0], how, candidates: levels[how] };
    if (levels[how].length > 1) return { best: null, how: "several", candidates: levels[how].slice(0, 8) };
  }
  return { best: null, how: "none", candidates: [] };
}

// ---- the record ----------------------------------------------------------------------------------
const zohoDate = date => { const [y, m, d] = date.split("-").map(Number); return `${String(d).padStart(2, "0")} ${MONTHS[m - 1]} ${y}`; };
// A shell's start or end time ("HH:MM" in its own time zone) as US/Eastern "HH:MM:SS", on a sample date.
function easternTime(hhmm, timezone, sampleDate, tzOffsetMs) {
  const [h, m] = String(hhmm).split(":").map(Number);
  if (!timezone || timezone === FORM_TZ) return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00`;
  const [y, mo, d] = sampleDate.split("-").map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, m);
  const utc = guess - tzOffsetMs(guess - tzOffsetMs(guess, timezone), timezone);
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: FORM_TZ, hourCycle: "h23", hour: "2-digit", minute: "2-digit" })
    .formatToParts(new Date(utc)).map(x => [x.type, x.value]));
  return `${p.hour}:${p.minute}:00`;
}
// Paid hours a day: the shell's length minus the 1 hour lunch.
function paidHours(shell) {
  const [sh, sm] = String(shell.start_local).split(":").map(Number), [eh, em] = String(shell.end_local).split(":").map(Number);
  let mins = eh * 60 + em - (sh * 60 + sm);
  if (mins <= 0) mins += 24 * 60;
  return mins / 60 - 1;
}
// The form record for one agent, and any problems that stop it from being sent.
function buildRecord({ zohoName, shell, fromDate, toDate, tzOffsetMs, onlyRange = false }) {
  const problems = [];
  const hours = paidHours(shell);
  if (!WHPD_OPTIONS.includes(hours)) problems.push(`${hours} paid hours a day is not an option in Zoho (${WHPD_OPTIONS.join(", ")})`);
  const works = String(shell.days || "").split(",").map(Number);
  const rest = DAY_NAMES.filter((_, i) => !works.includes(i));
  if (!rest.length) problems.push("the shell works every day, so there is no rest day to send");
  if (!zohoName) problems.push("no Zoho employee picked");
  return {
    problems,
    record: {
      Employee: zohoName ? [zohoName] : null,   // a multi-select in Zoho: a list, even for one person
      From_Date: zohoDate(fromDate),
      To_Date: zohoDate(toDate),
      WHPD: String(hours),
      Rest_Day: rest,
      Schedule_Start: easternTime(shell.start_local, shell.timezone, fromDate, tzOffsetMs),
      Schedule_End: easternTime(shell.end_local, shell.timezone, fromDate, tzOffsetMs),
      Part_Timer: false,
      Only_for_this_range: !!onlyRange,
    },
  };
}

// ---- approved rest-day swaps ----------------------------------------------------------------------
// For one agent in an approved rest-day swap, two one-day records, both Only_for_this_range so the rest
// of their schedule stays as it is: restDate becomes a rest day, and workDate a working day from
// workStart to workEnd (UNIX seconds: the partner's usual start time, for the agent's own hours).
// Zoho's form refuses a record whose Rest_Day count doesn't fit the hours ("Please select 2 rest days"
// for 8 paid hours, 3 for 10), even for a one-day range. So both records list the agent's real rest
// days for that week: their usual rest days, minus the day they take, plus the day they give. A swap
// trades one day for one, so the count stays what Zoho expects.
const weekday = date => DAY_NAMES[new Date(`${date}T00:00:00Z`).getUTCDay()];
const etClock = unix => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: FORM_TZ, hourCycle: "h23", hour: "2-digit", minute: "2-digit" })
    .formatToParts(new Date(unix * 1000)).map(x => [x.type, x.value]));
  return `${p.hour}:${p.minute}:00`;
};
function swapDayRecords({ zohoName, shell, restDate, workDate, workStart, workEnd, tzOffsetMs }) {
  const problems = [];
  if (!zohoName) problems.push("no Zoho employee found");
  const hours = paidHours(shell);
  if (!WHPD_OPTIONS.includes(hours)) problems.push(`${hours} paid hours a day is not an option in Zoho`);
  if (!(workEnd > workStart)) problems.push("the new working day's times are missing");
  const works = String(shell.days || "").split(",").filter(s => s !== "").map(Number);
  const weekRest = DAY_NAMES.filter((d, i) => (!works.includes(i) && d !== weekday(workDate)) || d === weekday(restDate));
  if (!weekRest.length) problems.push("no rest days left for that week");
  const base = { Employee: zohoName ? [zohoName] : null, WHPD: String(hours), Part_Timer: false, Only_for_this_range: true, Rest_Day: weekRest };
  const rest = { ...base, From_Date: zohoDate(restDate), To_Date: zohoDate(restDate),
    Schedule_Start: easternTime(shell.start_local, shell.timezone, restDate, tzOffsetMs), Schedule_End: easternTime(shell.end_local, shell.timezone, restDate, tzOffsetMs) };
  const work = { ...base, From_Date: zohoDate(workDate), To_Date: zohoDate(workDate),
    Schedule_Start: workStart ? etClock(workStart) : null, Schedule_End: workEnd ? etClock(workEnd) : null };
  return { problems, records: [rest, work] };
}

module.exports = { swapDayRecords, WHPD_OPTIONS, DAY_NAMES, FORM_TZ, words, matchEmployee, paidHours, buildRecord, zohoDate };
