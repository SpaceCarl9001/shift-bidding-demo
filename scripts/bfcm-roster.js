// Takes the BFCM Team OT contest roster: each coach group's active agents in Assembled, saved to
// lib/bfcm-roster.json. The contest locks headcount at its start date (Nov 23), so run this once,
// that day, and commit the file; lib/otContest.js reads it for every ranking after.
//   node scripts/bfcm-roster.js            (reads ASSEMBLED_API_KEY from .env.local / .env)
//
// Teams: the coach groups, the teams directly under "<LOB> Coaches". Category: Sales, Support, or
// Specialty (every other LOB, Service Recovery included), as the contest guidelines set them.
// Active agent: an Assembled person with an agent id who is not deleted, is staffable and has no
// end date before the contest starts. US specialists (Assembled site "US": US Sales, Team Harbor (US))
// are not in the contest at all: not in the headcount, the OT or the attendance. They are listed under
// "excluded" so the file shows who was left out.
// One team per agent, so no OT counts twice: an agent in two coach groups counts for the group whose
// name starts with "Coach" (over a "Lead ..." or "Team ..." group), then the bigger group, then the
// first one listed. The other groups are kept in "alsoIn" so the choice can be checked. Groups left
// with no agents are not in the contest. To move someone, edit the file by hand.

const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");
for (const f of [".env.local", ".env"]) {
  let text = "";
  try { text = fs.readFileSync(path.join(root, f), "utf8"); } catch { continue; }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
}
const { assembledClient } = require("../lib/assembled");

const CONTEST = { name: "BFCM Team OT Contest", start: "2026-11-23", end: "2026-12-06" };
const categoryOf = lob => (lob === "Sales" || lob === "Support" ? lob : "Specialty");
const asList = (o, key) => { const inner = (o && o[key]) || []; return Array.isArray(inner) ? inner : Object.values(inner); };

(async () => {
  if (!process.env.ASSEMBLED_API_KEY) throw new Error("ASSEMBLED_API_KEY is not set (.env.local)");
  const { call } = assembledClient(process.env.ASSEMBLED_API_KEY);
  const get = async p => { const r = await call(`https://api.assembledhq.com${p}`); if (!r.ok) throw new Error(`${p} ${r.status}`); return r.json(); };
  const teams = asList(await get("/v0/teams"), "teams");
  const siteName = Object.fromEntries(asList(await get("/v0/sites"), "sites").map(x => [x.id, String(x.name || "").trim()]));
  let people = [];
  for (let offset = 0; offset < 10000; offset += 500) {
    const raw = await get(`/v0/people?limit=500&offset=${offset}`);
    const batch = asList(raw, "people");
    people = people.concat(batch);
    if (!batch.length || people.length >= (raw.total || 0)) break;
  }

  const groups = [];
  for (const parent of teams) {
    const m = /^(.*) Coaches$/.exec(String(parent.name || ""));
    if (!m || parent.parent_id) continue;
    for (const g of teams.filter(t => t.parent_id === parent.id)) groups.push({ id: g.id, name: String(g.name).trim(), lob: m[1] });
  }
  const byId = Object.fromEntries(groups.map(g => [g.id, g]));
  const isUS = p => siteName[p.site] === "US";
  const active = p => !p.deleted && p.agent_id && p.staffable !== false && !(p.end_date && String(p.end_date).slice(0, 10) < CONTEST.start) && !isUS(p);
  const excluded = people.filter(p => !p.deleted && p.agent_id && isUS(p) && (p.teams || []).some(t => byId[t]))
    .map(p => ({ agentId: p.agent_id, name: [p.first_name, p.last_name].filter(Boolean).join(" "), reason: "US specialist (site US)",
                 groups: (p.teams || []).filter(t => byId[t]).map(t => byId[t].name) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const size = {};
  for (const p of people) if (active(p)) for (const t of p.teams || []) if (byId[t]) size[t] = (size[t] || 0) + 1;

  const roster = Object.fromEntries(groups.map(g => [g.id, []]));
  for (const p of people) {
    if (!active(p)) continue;
    const mine = (p.teams || []).filter(t => byId[t]);
    if (!mine.length) continue;
    const ranked = [...mine].sort((a, b) => /^Coach /.test(byId[b].name) - /^Coach /.test(byId[a].name) || size[b] - size[a]);
    const name = [p.first_name, p.last_name].filter(Boolean).join(" ") || p.email || p.agent_id;
    const entry = { agentId: p.agent_id, name };
    if (ranked.length > 1) entry.alsoIn = ranked.slice(1).map(t => byId[t].name);
    roster[ranked[0]].push(entry);
  }

  const out = {
    contest: CONTEST,
    takenAt: new Date().toISOString(),
    excluded,
    teams: groups.filter(g => roster[g.id].length).map(g => ({
      teamId: g.id, name: g.name, lob: g.lob, category: categoryOf(g.lob),
      agents: roster[g.id].sort((a, b) => a.name.localeCompare(b.name)),
    })).sort((a, b) => a.category.localeCompare(b.category) || a.lob.localeCompare(b.lob) || a.name.localeCompare(b.name)),
  };
  fs.writeFileSync(path.join(root, "lib", "bfcm-roster.json"), JSON.stringify(out, null, 2) + "\n");
  for (const t of out.teams) console.log(`${t.category.padEnd(10)} ${t.lob.padEnd(20)} ${t.name.padEnd(22)} ${t.agents.length}`);
  console.log(`Left out (${excluded.length}): ${excluded.map(x => x.name).join(", ")}`);
  const dropped = groups.filter(g => !roster[g.id].length).map(g => g.name);
  if (dropped.length) console.log("No agents of their own (not in the contest):", dropped.join(", "));
  const shared = out.teams.flatMap(t => t.agents.filter(a => a.alsoIn).map(a => `${a.name}: ${t.name} (also ${a.alsoIn.join(", ")})`));
  if (shared.length) console.log("In two groups, counted once:\n  " + shared.join("\n  "));
})().catch(e => { console.error(e.message); process.exit(1); });
