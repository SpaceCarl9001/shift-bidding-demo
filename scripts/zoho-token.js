// Connects the app to Zoho: turns a one-time Zoho grant code into a refresh token, saved in .env.local.
// Nothing secret is printed.
//
// 1. https://api-console.zoho.com > Add Client > Self Client (or open the existing one) > Generate Code:
//      Scope: ZohoCreator.form.CREATE,ZohoCreator.meta.form.READ,ZohoCreator.report.READ
//      Time duration: 10 minutes. Description: Shift Manager app
//    (report.READ is for Pending PTO's VL credits. Generate the code while signed in to Zoho as someone who
//    can open Attendance app > Leave Credits (Admin).)
// 2. In .env.local, set ZOHO_CLIENT_ID and ZOHO_CLIENT_SECRET (Client Secret tab) and ZOHO_GRANT_CODE.
// 3. Within the 10 minutes: npm run zoho:connect
// It saves ZOHO_REFRESH_TOKEN (and ZOHO_CREATOR_URL for your Zoho region), removes the used grant code,
// and checks that the app can read the Employee Schedule Update form and the Leave Credits report.
// ZOHO_SEND is not changed. Then paste the new ZOHO_REFRESH_TOKEN into Vercel (Production) and redeploy.
//
// Leave Credits key (--credits): when the Zoho login that can see Leave Credits is not the one Apply to Zoho
// writes as, make a Self Client while signed in as that login, generate a code with just ZohoCreator.report.READ,
// set ZOHO_CREDITS_CLIENT_ID, ZOHO_CREDITS_CLIENT_SECRET and ZOHO_CREDITS_GRANT_CODE, and run
// npm run zoho:connect -- --credits. It saves ZOHO_CREDITS_REFRESH_TOKEN and checks Leave Credits only.
const fs = require("fs"), path = require("path");
const file = path.join(__dirname, "..", ".env.local");
if (!fs.existsSync(file)) { console.error(".env.local not found."); process.exit(1); }
process.loadEnvFile(file);
const forCredits = process.argv.includes("--credits"), P = forCredits ? "ZOHO_CREDITS_" : "ZOHO_";
const [id, secret, code] = ["CLIENT_ID", "CLIENT_SECRET", "GRANT_CODE"].map(k => String(process.env[P + k] || "").trim());
const accounts = process.env.ZOHO_ACCOUNTS_URL || "https://accounts.zoho.com";
if (!id || !secret || !code) { console.error(`Set ${P}CLIENT_ID, ${P}CLIENT_SECRET and ${P}GRANT_CODE in .env.local first.`); process.exit(1); }

// Sets or removes KEY=value lines in .env.local, keeping everything else as it is.
function setEnv(changes) {
  const nl = fs.readFileSync(file, "utf8").includes("\r\n") ? "\r\n" : "\n";
  let lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  for (const [k, v] of Object.entries(changes)) {
    const i = lines.findIndex(l => l.startsWith(`${k}=`));
    if (v === null) { if (i >= 0) lines.splice(i, 1); continue; }
    if (i >= 0) lines[i] = `${k}=${v}`; else lines.splice(lines.length && lines[lines.length - 1] === "" ? lines.length - 1 : lines.length, 0, `${k}=${v}`);
  }
  fs.writeFileSync(file, lines.join(nl));
}

(async () => {
  const q = new URLSearchParams({ grant_type: "authorization_code", client_id: id, client_secret: secret, code });
  const r = await fetch(`${accounts}/oauth/v2/token?${q}`, { method: "POST" });
  const j = await r.json().catch(() => ({}));
  if (!j.refresh_token) {
    console.error(`Zoho did not give a refresh token: ${j.error || r.status}.`
      + (j.error === "invalid_code" ? " The code expired or was already used, or your Zoho account is in another region (set ZOHO_ACCOUNTS_URL, e.g. https://accounts.zoho.eu). Generate a new code and try again." : ""));
    process.exit(1);
  }
  const creator = `${String(j.api_domain || "https://www.zohoapis.com").replace(/\/$/, "")}/creator/v2.1`;
  if (forCredits) {
    setEnv({ ZOHO_CREDITS_REFRESH_TOKEN: j.refresh_token, ZOHO_CREDITS_GRANT_CODE: null });
    console.log("Saved ZOHO_CREDITS_REFRESH_TOKEN in .env.local, and removed the used grant code.");
  } else {
    setEnv({ ZOHO_REFRESH_TOKEN: j.refresh_token, ZOHO_CREATOR_URL: creator, ZOHO_GRANT_CODE: null });
    console.log(`Saved ZOHO_REFRESH_TOKEN and ZOHO_CREATOR_URL (${creator}) in .env.local, and removed the used grant code.`);
  }

  // Read-only check: the form's fields, with the access token Zoho just gave (main key only).
  if (!forCredits) {
  const m = await fetch(`${creator}/meta/your-zoho-owner/time-tracker/form/Employee_Schedule_Update/fields`,
    { headers: { Authorization: `Zoho-oauthtoken ${j.access_token}`, Accept: "application/json" } });
  const meta = await m.json().catch(() => ({}));
  const emp = (meta.fields || []).find(f => f.link_name === "Employee");
  console.log(m.ok && emp ? `Check passed: the app can read the Employee Schedule Update form (${(emp.choices || []).length} employees).`
    : `Saved, but reading the form failed (${m.status}): ${JSON.stringify(meta).slice(0, 200)}`);
  }

  // Read-only check for Pending PTO: one page of the Attendance app's Leave Credits.
  const c = await fetch(`${creator}/data/your-zoho-owner/attendance-app/report/Leave_Credits_Admin?max_records=200`,
    { headers: { Authorization: `Zoho-oauthtoken ${j.access_token}`, Accept: "application/json" } });
  const credits = await c.json().catch(() => ({}));
  console.log(c.ok && credits.code === 3000 ? `Check passed: the app can read the Attendance app's Leave Credits (VL credits for Pending PTO).`
    : `Reading Leave Credits failed (${c.status}): ${JSON.stringify(credits).slice(0, 200)}. Pending PTO will show VL credits as not available`
      + (c.status === 401 ? " — the code was made without the ZohoCreator.report.READ scope." : c.status === 403 ? " — this Zoho account cannot see the Leave Credits report." : "."));
})().catch(e => { console.error(e.message); process.exit(1); });
