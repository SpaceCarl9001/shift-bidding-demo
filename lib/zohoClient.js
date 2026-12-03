// The app's connection to Zoho Creator (the time tracker), shared by api/zoho.js (Apply to Zoho),
// api/swaps.js (approved day swaps) and lib/pendingPto.js (VL credits, read from the Attendance app). Settings come from the environment, trimmed, since values
// pasted into Vercel from a Windows .env file can carry a stray line break:
//   ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, ZOHO_REFRESH_TOKEN   the app's Zoho API Console client
//   ZOHO_CREDITS_CLIENT_ID, ZOHO_CREDITS_CLIENT_SECRET, ZOHO_CREDITS_REFRESH_TOKEN   optional: a second key, from a Zoho
//     login that can see Attendance app > Leave Credits (Admin), used only to read it (else the main key is used)
//   ZOHO_ACCOUNTS_URL (default https://accounts.zoho.com), ZOHO_CREATOR_URL (default https://www.zohoapis.com/creator/v2.1)
//   ZOHO_SEND=on   needed before anything is written to Zoho
//   ZOHO_EMPLOYEES_FILE   local only: a JSON list of employee names, for a look without Zoho keys

const fs = require("fs");
const OWNER = "your-zoho-owner", APP = "time-tracker", FORM = "Employee_Schedule_Update";
// Pending PTO's VL credits live in another Creator app, the Attendance app.
const ATTENDANCE_APP = "attendance-app", CREDITS_REPORT = "Leave_Credits_Admin";
const CREDIT_ACCOUNTS = ["Contoso", "Contoso Sales"];
let employeeCache = null;                                   // { at, names } per server instance

// A refused record's reason. The form's own checks answer with tasks like
// [{ task: "alert", alert_message: ["Please select 2 rest days"] }, { task: "cancel_submit", ... }],
// so show those messages rather than the raw JSON.
function zohoError(x) {
  const e = x.error || x.message || x;
  const alerts = Array.isArray(e) ? e.flatMap(t => (t && t.alert_message) || []).filter(Boolean) : [];
  return alerts.length ? `Zoho: ${alerts.join("; ")}` : JSON.stringify(e).slice(0, 200);
}

function zohoClient(source = process.env) {
  const env = Object.fromEntries(["ZOHO_CLIENT_ID", "ZOHO_CLIENT_SECRET", "ZOHO_REFRESH_TOKEN", "ZOHO_CREDITS_CLIENT_ID", "ZOHO_CREDITS_CLIENT_SECRET", "ZOHO_CREDITS_REFRESH_TOKEN", "ZOHO_ACCOUNTS_URL", "ZOHO_CREATOR_URL", "ZOHO_SEND", "ZOHO_EMPLOYEES_FILE"]
    .map(k => [k, String(source[k] || "").trim() || undefined]));
  const connected = !!(env.ZOHO_CLIENT_ID && env.ZOHO_CLIENT_SECRET && env.ZOHO_REFRESH_TOKEN);
  const sendingOn = connected && String(env.ZOHO_SEND || "").toLowerCase() === "on";
  const creditsKey = !!(env.ZOHO_CREDITS_CLIENT_ID && env.ZOHO_CREDITS_CLIENT_SECRET && env.ZOHO_CREDITS_REFRESH_TOKEN);
  const creditsConnected = creditsKey || connected;
  const tokens = {};

  // An access token for the main key, or for the Leave Credits key when it is set and asked for.
  async function token(forCredits = false) {
    const which = forCredits && creditsKey ? "credits" : "main";
    if (tokens[which]) return tokens[which];
    const [id, secret, refresh] = which === "credits"
      ? [env.ZOHO_CREDITS_CLIENT_ID, env.ZOHO_CREDITS_CLIENT_SECRET, env.ZOHO_CREDITS_REFRESH_TOKEN]
      : [env.ZOHO_CLIENT_ID, env.ZOHO_CLIENT_SECRET, env.ZOHO_REFRESH_TOKEN];
    const q = new URLSearchParams({ refresh_token: refresh, client_id: id, client_secret: secret, grant_type: "refresh_token" });
    const r = await fetch(`${env.ZOHO_ACCOUNTS_URL || "https://accounts.zoho.com"}/oauth/v2/token?${q}`, { method: "POST" });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw new Error(`Zoho sign-in failed: ${j.error || r.status}`);
    return (tokens[which] = j.access_token);
  }
  async function request(path, options = {}) {
    const r = await fetch(`${env.ZOHO_CREATOR_URL || "https://www.zohoapis.com/creator/v2.1"}${path}`, { ...options,
      headers: { Authorization: `Zoho-oauthtoken ${await token()}`, Accept: "application/json", "Content-Type": "application/json", ...(options.headers || {}) } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Zoho ${path.split("?")[0]} failed (${r.status}): ${JSON.stringify(j).slice(0, 200)}`);
    return j;
  }
  // The Employee Schedule Update form's Employee choices (names), cached for 30 minutes.
  async function employeeNames() {
    if (employeeCache && Date.now() - employeeCache.at < 30 * 60e3) return employeeCache.names;
    let names = [];
    if (connected) {
      const meta = await request(`/meta/${OWNER}/${APP}/form/${FORM}/fields`);
      const emp = (meta.fields || []).find(f => f.link_name === "Employee");
      names = emp && Array.isArray(emp.choices) ? emp.choices.map(c => c.display_value ?? c.value ?? c) : [];
    } else if (env.ZOHO_EMPLOYEES_FILE) {
      names = JSON.parse(fs.readFileSync(env.ZOHO_EMPLOYEES_FILE, "utf8"));
    }
    names = names.filter(n => n && !/^(No Employee Available|Administrator)$/.test(n));
    employeeCache = { at: Date.now(), names };
    return names;
  }
  // Adds Employee Schedule Update records, 50 a request. Returns one result per record, in order:
  // { ok: true, id } or { ok: false, error }. Throws if sending is off.
  async function addSchedules(records) {
    if (!sendingOn) throw new Error(connected ? "Sending to Zoho is turned off (ZOHO_SEND)." : "Zoho is not connected.");
    const out = [];
    for (let i = 0; i < records.length; i += 50) {
      const batch = records.slice(i, i + 50);
      try {
        const res = await request(`/data/${OWNER}/${APP}/form/${FORM}`, { method: "POST", body: JSON.stringify({ data: batch, result: { message: true } }) });
        const results = Array.isArray(res.result) ? res.result : [res];
        batch.forEach((_, k) => { const x = results[k] || {}; out.push(x.code === 3000 ? { ok: true, id: x.data && x.data.ID } : { ok: false, error: zohoError(x) }); });
      } catch (err) { batch.forEach(() => out.push({ ok: false, error: String(err.message || err).slice(0, 200) })); }
    }
    return out;
  }
  // Every Contoso record of the Leave Credits report in the Attendance app (Remaining_VL_Hrs,
  // Remaining_SL_Hrs, Name, Employee_ID, Zoho_Email...), 1000 a page. Needs the ZohoCreator.report.READ
  // scope and a Zoho login that can see the report. Read only.
  async function leaveCredits() {
    const base = env.ZOHO_CREATOR_URL || "https://www.zohoapis.com/creator/v2.1";
    const criteria = CREDIT_ACCOUNTS.map(a => `AccountHR.Account == "${a}"`).join(" || ");
    const url = `${base}/data/${OWNER}/${ATTENDANCE_APP}/report/${CREDITS_REPORT}?max_records=1000&criteria=${encodeURIComponent(`(${criteria})`)}`;
    const out = [];
    for (let cursor = null; ;) {
      const r = await fetch(url, { headers: { Authorization: `Zoho-oauthtoken ${await token(true)}`, Accept: "application/json", ...(cursor ? { record_cursor: cursor } : {}) } });
      const j = await r.json().catch(() => ({}));
      if (j.code === 9280) return out;                       // no (more) records
      if (r.status === 401) throw new Error(creditsKey
        ? "The Leave Credits key cannot read reports. Reconnect it with the ZohoCreator.report.READ scope (npm run zoho:connect -- --credits), then update ZOHO_CREDITS_REFRESH_TOKEN in Vercel."
        : "The app's Zoho key cannot read reports yet. Reconnect it with the ZohoCreator.report.READ scope (npm run zoho:connect), then update ZOHO_REFRESH_TOKEN in Vercel.");
      if (r.status === 403 || j.code === 2898) throw new Error("The Zoho account connected to the app cannot see the Leave Credits report in the Attendance app.");
      if (!r.ok || j.code !== 3000) throw new Error(`Zoho Leave Credits failed (${r.status}): ${JSON.stringify(j).slice(0, 200)}`);
      out.push(...(j.data || []));
      cursor = r.headers.get("record_cursor");
      if (!cursor) return out;
    }
  }
  return { connected, creditsConnected, sendingOn, localList: !connected && !!env.ZOHO_EMPLOYEES_FILE, employeeNames, addSchedules, leaveCredits };
}

module.exports = { zohoClient, zohoError };
