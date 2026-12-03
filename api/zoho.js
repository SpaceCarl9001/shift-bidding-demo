// Admin only: Apply to Zoho. Each agent's assigned shift becomes a record in the Zoho Creator form
// Employee_Schedule_Update (owner your-zoho-owner, app time-tracker); see lib/zoho.js for the
// field rules and the name matching, and supabase/zoho.sql for the confirmed Zoho names.
//
// Env: ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, ZOHO_REFRESH_TOKEN (a Zoho API Console client with the
// ZohoCreator.form.CREATE and ZohoCreator.meta.form.READ scopes). Optional: ZOHO_ACCOUNTS_URL
// (default https://accounts.zoho.com), ZOHO_CREATOR_URL (default https://www.zohoapis.com/creator/v2.1).
// Sending also needs ZOHO_SEND=on, so a preview can never write by mistake.
// For a local look without Zoho keys, ZOHO_EMPLOYEES_FILE can point to a JSON list of employee names.
//
// Body: { action, lob, ... }
//   status:   whether Zoho is connected and sending is on.
//   preview:  { fromDate, toDate, onlyRange?, agentIds? } -> one row per agent with a shift: their Zoho name (saved,
//             or the best match), the record that would be sent, and anything that stops it.
//   send:     the same, sent to Zoho (needs "push", ZOHO_SEND=on). Only rows with no problems.

const { isAdminEmail, hasPermission } = require("../lib/admins");
const { tzOffsetMs } = require("../lib/schedule");
const Z = require("../lib/zoho");
const { zohoClient } = require("../lib/zohoClient");

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return res.status(500).json({ error: "Server is missing environment variables. Check Vercel settings." });
  const token = (req.headers.authorization || "").replace("Bearer ", "");
  if (!token) return res.status(401).json({ error: "Not signed in" });
  const userResp = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${token}` } });
  if (!userResp.ok) return res.status(401).json({ error: "Invalid session" });
  const me = await userResp.json();
  if (!(await isAdminEmail(me.email))) return res.status(403).json({ error: "Admins only" });

  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = {}; } }
  const { action, lob } = body || {};
  // The RTA group has no Assembled schedules, Zoho records or coach groups (supabase/rta.sql).
  if (lob === "RTA") return res.status(400).json({ error: "Not used for the RTA group. Its schedule is on the RTA Schedule page." });
  if (!["status", "preview", "send"].includes(action) || !lob) return res.status(400).json({ error: "Need an action (status, preview or send) and a LOB." });

  const zc = zohoClient();
  const { connected, sendingOn } = zc;
  const status = { connected, sendingOn, localList: zc.localList };
  if (action === "status") return res.status(200).json(status);
  if (action === "send") {
    if (!(await hasPermission(me.email, "push"))) return res.status(403).json({ error: "You do not have permission to send schedules. You can still preview." });
    if (!sendingOn) return res.status(409).json({ error: connected ? "Sending to Zoho is turned off (ZOHO_SEND)." : "Zoho is not connected yet." });
  }

  const sbGet = async path => {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}` } });
    if (!r.ok) throw new Error(`Supabase ${path.split("?")[0]} ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return r.json();
  };

  try {
    const { fromDate, toDate, agentIds } = body, onlyRange = body.onlyRange === true;
    const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
    if (!isDate(fromDate) || !isDate(toDate) || fromDate > toDate) return res.status(200).json({ ...status, error: "Pick the From and To dates." });
    const only = Array.isArray(agentIds) && agentIds.length ? new Set(agentIds.map(Number)) : null;

    const [asg, saved, names] = await Promise.all([
      sbGet("assignments?select=agent_id,shift_shells(id,days,start_local,end_local,timezone,set_name),agents(id,name,lob,excluded)&limit=10000"),
      sbGet("zoho_names?select=agent_id,zoho_name&limit=10000").catch(() => null),
      zc.employeeNames(),
    ]);
    const savedName = Object.fromEntries((saved || []).map(s => [s.agent_id, s.zoho_name]));
    const nameSet = new Set(names);
    const rows = asg.filter(a => a.agents && a.shift_shells && a.agents.lob === lob && !a.agents.excluded && (!only || only.has(a.agent_id)))
      .sort((x, y) => x.agents.name.localeCompare(y.agents.name)).map(a => {
        let zohoName = null, how = "none", candidates = [];
        if (savedName[a.agent_id] && (!names.length || nameSet.has(savedName[a.agent_id]))) { zohoName = savedName[a.agent_id]; how = "saved"; }
        else if (names.length) ({ best: zohoName, how, candidates } = Z.matchEmployee(a.agents.name, names));
        const { record, problems } = Z.buildRecord({ zohoName, shell: a.shift_shells, fromDate, toDate, tzOffsetMs, onlyRange });
        if (savedName[a.agent_id] && how !== "saved") problems.push(`the saved Zoho name "${savedName[a.agent_id]}" is not in Zoho's list any more`);
        return { agentId: a.agent_id, name: a.agents.name, shell: a.shift_shells, zohoName, how, candidates, record, problems };
      });

    if (action === "preview") return res.status(200).json({ ...status, fromDate, toDate, onlyRange, employees: names, savedTable: saved !== null, rows });

    // ---- send: only rows with nothing wrong, 50 records a request ------------------------------
    const ready = rows.filter(r => !r.problems.length), done = [], failed = [];
    const results = await zc.addSchedules(ready.map(r => r.record));
    ready.forEach((r, k) => { const x = results[k]; (x.ok ? done : failed).push({ name: r.name, zohoName: r.zohoName, id: x.id, error: x.error }); });
    return res.status(200).json({ ...status, done, failed, skipped: rows.filter(r => r.problems.length).map(r => ({ name: r.name, problems: r.problems })) });
  } catch (err) {
    return res.status(502).json({ ...status, error: String(err.message || err) });
  }
};
