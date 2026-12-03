// RTA Schedule cell logic, shared by the browser (window.RtaSchedule) and the offline tests
// (scripts/test-rta-schedule.js). Dates are plain "YYYY-MM-DD" calendar days, worked out in UTC so the
// viewer's own timezone never shifts them; times are "HH:MM" in ET, as on the shift shells.
(function () {
  const pad = n => String(n).padStart(2, "0");
  const ymd = d => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const addDays = (date, n) => { const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };

  // "09:00" -> "9am", "00:00" -> "12am", "12:00" -> "12pm", "09:30" -> "9:30am".
  function fmtTime(hhmm) {
    const [h, m] = String(hhmm || "").split(":").map(Number);
    if (!Number.isFinite(h)) return "";
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return `${h12}${m ? `:${pad(m)}` : ""}${h < 12 ? "am" : "pm"}`;
  }
  const fmtRange = (start, end) => `${fmtTime(start)} - ${fmtTime(end)}`;

  // Whether the shell works on this calendar day (shell.days: "0,1,..." with 0 = Sunday). An overnight
  // shift belongs to the day it starts.
  function shellWorks(shell, date) {
    if (!shell || !shell.days) return false;
    const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
    return String(shell.days).split(",").map(x => Number(x.trim())).includes(dow);
  }

  // One cell: the day change if there is one, else the shell's hours on a working day, else RD;
  // "No shift" when the person has neither.
  function cellFor({ shell, change, date }) {
    if (change && change.kind) {
      const k = change.kind;
      const hours = change.start_local && change.end_local ? fmtRange(change.start_local, change.end_local) : "";
      if (k === "HOURS") return { kind: k, text: hours || "Hours" };
      if ((k === "RDOT" || k === "HDRDOT") && hours) return { kind: k, text: `${k} ${hours}` };
      return { kind: k, text: k };
    }
    if (!shell) return { kind: "NONE", text: "No shift" };
    if (shellWorks(shell, date)) return { kind: "SHIFT", text: fmtRange(shell.start_local, shell.end_local) };
    return { kind: "RD", text: "RD" };
  }

  // The page's rows: each RTA group member with their role, sort order and the shell the schedule uses
  // (rta_people.shift_id, else their assignment, else their manual assignment). Sorted by sort_order
  // (unset last), then name.
  function orderRows(members, rtaPeople, assignments, manual, shellsById) {
    const byAgent = list => Object.fromEntries((list || []).map(x => [x.agent_id, x]));
    const people = byAgent(rtaPeople), assigned = byAgent(assignments), manually = byAgent(manual);
    const rows = (members || []).map(agent => {
      const p = people[agent.id] || {};
      const shiftId = p.shift_id ?? (assigned[agent.id] && assigned[agent.id].shift_id) ?? (manually[agent.id] && manually[agent.id].shift_id) ?? null;
      return { agent, role: p.role || "RTA", sortOrder: p.sort_order ?? null, shell: shiftId != null ? (shellsById[shiftId] || null) : null };
    });
    return rows.sort((a, b) => (a.sortOrder === null) - (b.sortOrder === null) || (a.sortOrder ?? 0) - (b.sortOrder ?? 0)
      || String(a.agent.name).localeCompare(String(b.agent.name)));
  }

  const weekDates = monday => Array.from({ length: 7 }, (_, i) => addDays(monday, i));

  // A new copy of list with the item at index `from` moved to index `to` (clamped to the end).
  function reorder(list, from, to) {
    const out = [...list];
    const [item] = out.splice(from, 1);
    out.splice(Math.max(0, Math.min(to, out.length)), 0, item);
    return out;
  }

  // How a pending request shows on the grid: the cell it asks for, with a question mark.
  const requestText = req => `${cellFor({ shell: null, change: req, date: "2000-01-03" }).text}?`;

  const api = { fmtTime, fmtRange, shellWorks, cellFor, orderRows, weekDates, reorder, requestText };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else window.RtaSchedule = api;
})();
