// The Team Lead page (api/workforce.js, report "lead"). View only, for the LOB's lead.
// Body: { report: "lead", action: "mine" }            -> { lead: false } or the page (lib/teamLead.js leadPayloadFromRows)
//       { report: "lead", action: "coach" }           -> { coach: false } or the coach's own team (coachPageFromRows)
//       { report: "lead", action: "preview", lob }    -> admins: the page as that LOB's lead sees it
// Required env vars: SUPABASE_URL, SUPABASE_SERVICE_KEY

const { isAdminEmail } = require("./admins");
const { readSetting } = require("./otContest");
const { SETTING_KEY, hostOf, poolFor, leadLobFor, leadPayloadFromRows, coachPageFromRows } = require("./teamLead");

const headers = () => ({ apikey: process.env.SUPABASE_SERVICE_KEY, Authorization: `Bearer ${process.env.SUPABASE_SERVICE_KEY}` });
async function sbGet(path) {
  const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/${path}`, { headers: headers() });
  if (!r.ok) throw new Error(`Supabase ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}
const inList = values => `(${values.map(v => `"${String(v).replace(/"/g, '\\"')}"`).join(",")})`;

// The raw rows for the LOB that `lob` coaches with: its coaches, the pool's agents, their saved
// coach, and the shifts they work now.
async function loadPoolRows(lob, setting) {
  const host = hostOf(lob, setting), pool = poolFor(lob, setting);
  const [coaches, agents] = await Promise.all([
    sbGet(`coaches?select=id,name,days,start_local,end_local,timezone&lob=eq.${encodeURIComponent(host)}`),
    sbGet(`agents?select=id,name,lob&excluded=eq.false&lob=in.${encodeURIComponent(inList(pool))}&limit=5000`),
  ]);
  const ids = agents.map(a => a.id), coachIds = coaches.map(c => c.id);
  const [saved, assignments, previous] = await Promise.all([
    coachIds.length ? sbGet(`coach_assignments?select=agent_id,coach_id&coach_id=in.(${coachIds.join(",")})`) : [],
    ids.length ? sbGet(`assignments?select=id,agent_id,shift_id,pushed_at&agent_id=in.(${ids.join(",")})`) : [],
    ids.length ? sbGet(`previous_assignments?select=agent_id,shift_id&agent_id=in.(${ids.join(",")})`) : [],
  ]);
  const shiftIds = [...new Set([...assignments, ...previous].map(x => x.shift_id).filter(Boolean))];
  const shells = shiftIds.length ? await sbGet(`shift_shells?select=id,days,start_local,end_local,timezone,schedule&id=in.(${shiftIds.join(",")})`) : [];
  return { lob: host, pool, coaches, saved, agents, assignments, previous, shells };
}
const loadLeadPage = async (lob, setting) => leadPayloadFromRows(await loadPoolRows(lob, setting));

// The signed-in coach's coach record (coaches.agent_id is their agent row), or null.
async function coachRecordFor(email) {
  const e = String(email || "").trim().toLowerCase();
  if (!e) return null;
  const [agent] = await sbGet(`agents?select=id&email=eq.${encodeURIComponent(e)}`);
  if (!agent) return null;
  const [coach] = await sbGet(`coaches?select=id,lob&agent_id=eq.${agent.id}&limit=1`);
  return coach || null;
}
// A coach's own team, once their LOB's coach groups are published.
async function loadCoachPage(email, setting) {
  const coach = await coachRecordFor(email);
  if (!coach) return { coach: false };
  const host = hostOf(coach.lob, setting);
  const [rows, pub] = await Promise.all([
    loadPoolRows(host, setting),
    sbGet(`coach_lob_settings?select=coaches_published_at&lob=eq.${encodeURIComponent(host)}`),
  ]);
  return coachPageFromRows(rows, coach.id, !!(pub[0] && pub[0].coaches_published_at));
}

// Is this email a LOB's team lead? (api/setup-account.js lets them sign in although they don't bid.)
async function isLeadEmail(email) {
  return !!leadLobFor(email, await readSetting(SETTING_KEY));
}
// Is this email a coach in the app? (They may sign in to see their own team although they don't bid.)
async function isCoachRecordEmail(email) {
  return !!(await coachRecordFor(email));
}

async function teamLead(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return res.status(500).json({ error: "Server is missing environment variables. Check Vercel settings." });
  const token = (req.headers.authorization || "").replace("Bearer ", "");
  if (!token) return res.status(401).json({ error: "Not signed in" });
  const userResp = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${token}` } });
  if (!userResp.ok) return res.status(401).json({ error: "Invalid session" });
  const user = await userResp.json();
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = {}; } }
  body = body || {};
  try {
    const setting = await readSetting(SETTING_KEY);
    if (body.action === "mine") {
      const lob = leadLobFor(user.email, setting);
      return res.status(200).json(lob ? await loadLeadPage(lob, setting) : { lead: false });
    }
    if (body.action === "coach") return res.status(200).json(await loadCoachPage(user.email, setting));
    if (body.action === "preview") {
      if (!(await isAdminEmail(user.email))) return res.status(403).json({ error: "Admins only" });
      if (!body.lob) return res.status(400).json({ error: "Need a LOB." });
      const host = hostOf(body.lob, setting);
      return res.status(200).json({ ...(await loadLeadPage(host, setting)), leadEmail: (setting && setting[host] && setting[host].lead) || null });
    }
    return res.status(400).json({ error: "Need an action (mine, coach or preview)." });
  } catch (err) {
    return res.status(502).json({ error: String(err.message || err) });
  }
}

module.exports = teamLead;
module.exports.loadLeadPage = loadLeadPage;
module.exports.isLeadEmail = isLeadEmail;
module.exports.isCoachRecordEmail = isCoachRecordEmail;
module.exports.loadCoachPage = loadCoachPage;
