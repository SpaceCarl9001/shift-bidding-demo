// Team leads and shared coaching (docs/superpowers/specs/2026-11-26-team-lead-view-design.md).
// One app_settings value, "lob_coaching", says for a LOB who its team lead is and which other LOBs
// its coaches also coach ("with"). Escalations and Escalations US have their own LOBs only so their bids stay
// apart; they coach with Service Recovery:
//   { "Service Recovery": { "lead": "lead@…", "with": ["Escalations", "Escalations US"], "by": "…", "at": "…" } }
// A LOB's "pool" is its host (the LOB whose coaches cover it) and every LOB the host coaches with.

const SETTING_KEY = "lob_coaching";

const entries = setting => (setting && typeof setting === "object" ? Object.entries(setting) : []);
const withOf = entry => (entry && Array.isArray(entry.with) ? entry.with : []);
const normEmail = e => String(e || "").trim().toLowerCase();

// The LOB whose coaches cover `lob`: the LOB that lists it in "with", else itself.
function hostOf(lob, setting) {
  const found = entries(setting).find(([, v]) => withOf(v).includes(lob));
  return found ? found[0] : lob;
}

// The host first, then every LOB it coaches with.
function poolFor(lob, setting) {
  const host = hostOf(lob, setting);
  const entry = setting && setting[host];
  return [host, ...withOf(entry).filter(l => l !== host)];
}

// The LOB this email leads, or null.
function leadLobFor(email, setting) {
  const e = normEmail(email);
  if (!e) return null;
  const found = entries(setting).find(([, v]) => normEmail(v && v.lead) === e);
  return found ? found[0] : null;
}

// What is wrong with a setting, or null when it is fine.
function checkCoachingSetting(setting) {
  const list = entries(setting), hostedBy = {}, leads = {};
  for (const [lob, v] of list) {
    for (const other of withOf(v)) {
      if (other === lob) return `${lob} cannot coach with itself.`;
      if (hostedBy[other]) return `${other} already coaches with ${hostedBy[other]}.`;
      hostedBy[other] = lob;
    }
    const lead = normEmail(v && v.lead);
    if (lead) {
      if (leads[lead]) return `${lead} is already the team lead for ${leads[lead]}.`;
      leads[lead] = lob;
    }
  }
  for (const [lob, v] of list) {
    if (hostedBy[lob] && withOf(v).length) return `${lob} coaches with ${hostedBy[lob]}, so it cannot have LOBs coaching with it.`;
    // A lead on a LOB coached by another would silently see the host's whole pool.
    if (hostedBy[lob] && normEmail(v && v.lead)) return `${lob} has its own team lead (${normEmail(v.lead)}). Clear it on ${lob}'s Coaches tab first.`;
  }
  return null;
}

// Which LOBs may coach with `host`: only bid LOBs that have no coaches of their own, so pooling
// never takes over another LOB's coaches and saved groups. `lobsWithCoaches`: LOBs with coach rows.
function checkPoolCandidates(host, withLobs, lobsWithCoaches) {
  const own = new Set(lobsWithCoaches || []);
  for (const l of withLobs || []) {
    if (/ Coaches$/.test(l)) return `${l} is a coach bid group, not a LOB.`;
    if (l !== host && own.has(l)) return `${l} has its own coaches, so it cannot share ${host}'s coaches.`;
  }
  return null;
}

// The shift an agent works now (as current_shift_id in supabase/new-bid.sql): the latest pushed
// assignment, else the shift kept from before a new bid, else their first assignment.
function currentShiftId(agentId, assignments, previous) {
  const mine = (assignments || []).filter(a => a.agent_id === agentId);
  const pushed = mine.filter(a => a.pushed_at).sort((a, b) => String(b.pushed_at).localeCompare(String(a.pushed_at)));
  if (pushed.length) return pushed[0].shift_id;
  const kept = (previous || []).find(p => p.agent_id === agentId);
  if (kept) return kept.shift_id;
  const first = mine.sort((a, b) => a.id - b.id)[0];
  return first ? first.shift_id : null;
}

// The lead page: each coach with their schedule and agents, and the agents with no coach.
function leadView({ lob, pool, coaches, saved, agents, shiftOf }) {
  const byName = (a, b) => String(a.name).localeCompare(String(b.name));
  const coachIds = new Set((coaches || []).map(c => c.id));
  const coachOf = Object.fromEntries((saved || []).filter(s => coachIds.has(s.coach_id)).map(s => [s.agent_id, s.coach_id]));
  const person = a => ({ name: a.name, lob: a.lob, shift: (shiftOf && shiftOf[a.id]) || null });
  const list = [...(agents || [])].sort(byName);
  return {
    lob, pool,
    coaches: [...(coaches || [])].sort(byName).map(c => ({
      name: c.name,
      schedule: { days: c.days, start_local: c.start_local, end_local: c.end_local, timezone: c.timezone },
      agents: list.filter(a => coachOf[a.id] === c.id).map(person),
    })),
    unassigned: list.filter(a => !coachOf[a.id]).map(person),
  };
}

// The lead page from the server's raw rows: each agent gets the shift they work now, with only
// the fields the agents' own pages show (like my_coach_agents in supabase/coaching.sql).
function leadPayloadFromRows({ lob, pool, coaches, saved, agents, assignments, previous, shells }) {
  const shellById = Object.fromEntries((shells || []).map(s => [s.id, s]));
  const shiftOf = {};
  for (const a of agents || []) {
    const s = shellById[currentShiftId(a.id, assignments, previous)];
    if (s) shiftOf[a.id] = { days: s.days, start_local: s.start_local, end_local: s.end_local, timezone: s.timezone, schedule: s.schedule };
  }
  return { lead: true, ...leadView({ lob, pool, coaches, saved, agents, shiftOf }) };
}

// A coach's "My team" page: only their own saved group, and nothing until the groups are published.
function coachPageFromRows(rows, coachId, published) {
  const coach = (rows.coaches || []).find(c => c.id === coachId);
  if (!coach) return { coach: false };
  const saved = (rows.saved || []).filter(s => s.coach_id === coachId);
  const mine = new Set(saved.map(s => s.agent_id));
  const view = leadPayloadFromRows({ ...rows, coaches: [coach], saved, agents: published ? (rows.agents || []).filter(a => mine.has(a.id)) : [] });
  const c = view.coaches[0];
  return { coach: true, published: !!published, lob: view.lob, pool: view.pool, name: c.name, schedule: c.schedule, agents: c.agents };
}

// Saving pooled coach groups (api/coaching.js "save"): which rows to write and which pool agents
// lose their saved coach. Agents outside the pool are never touched.
function planCoachSave({ rows, poolAgentIds, coachIds, savedAgentIds }) {
  if (!Array.isArray(rows)) return { error: "Send the coach groups as a list." };
  const pool = new Set((poolAgentIds || []).map(Number)), coaches = new Set((coachIds || []).map(Number)), seen = new Set();
  const upsert = [];
  for (const r of rows) {
    const agent = Number(r && r.agent_id), coach = Number(r && r.coach_id);
    if (!pool.has(agent)) return { error: `Agent ${r && r.agent_id} is not in these LOBs.` };
    if (!coaches.has(coach)) return { error: `Coach ${r && r.coach_id} is not one of this LOB's coaches.` };
    if (seen.has(agent)) return { error: `Agent ${agent} is listed twice.` };
    seen.add(agent);
    upsert.push({ agent_id: agent, coach_id: coach, overlap_minutes: Number.isFinite(Number(r.overlap_minutes)) && r.overlap_minutes != null ? Math.round(Number(r.overlap_minutes)) : null });
  }
  const remove = (savedAgentIds || []).map(Number).filter(id => pool.has(id) && !seen.has(id));
  return { upsert, remove };
}

module.exports = { SETTING_KEY, hostOf, poolFor, leadLobFor, checkCoachingSetting, checkPoolCandidates, currentShiftId, leadView, leadPayloadFromRows, coachPageFromRows, planCoachSave };
