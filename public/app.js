let sb;
let ADMIN_EMAILS = [];
const app = document.getElementById("app");
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const el = sel => document.querySelector(sel);
// The Shift Manager mark (public/brand/mark.svg): a week board with three shifts booked. The empty
// slots take the text colour, so it works on the dark sidebar and sign-in panel.
const BRAND_MARK = `<svg class="brand-mark" viewBox="0 0 64 64" aria-hidden="true">
  <g fill="none" stroke="currentColor" stroke-opacity=".38" stroke-width="2">${[[4,6],[19,6],[34,6],[4,25],[34,25],[49,25],[4,44],[19,44],[49,44]]
    .map(([x,y])=>`<rect x="${x}" y="${y}" width="12" height="14" rx="3"/>`).join("")}</g>
  <rect x="49" y="6" width="12" height="14" rx="4" fill="#e0533a"/><rect x="19" y="25" width="12" height="14" rx="4" fill="#e39b12"/><rect x="34" y="44" width="12" height="14" rx="4" fill="#0e9483"/></svg>`;

const DAY_NAMES = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
const TZ_LIST = ["America/New_York","America/Chicago","America/Denver","America/Los_Angeles",
                 "America/Phoenix","Asia/Manila","UTC"];

// Admin sections. tone picks the colour the whole page takes on for that section.
const TABS = [
  { t:"agents",  label:"Agents",             tone:"teal",   blurb:"Sync the roster from Assembled, import scorecard ranks, and check who is linked." },
  { t:"shifts",  label:"Shift shells",       tone:"amber",  blurb:"The shifts agents can bid on, and how many seats each one has." },
  { t:"window",  label:"Bid window",         tone:"coral",  blurb:"When each LOB is allowed to submit bids." },
  { t:"assign",  label:"Auto assign",        tone:"violet", blurb:"Hand out shifts in rank order, one LOB at a time." },
  { t:"results", label:"Results",            tone:"moss",   blurb:"Saved assignments: review them, publish them to agents, and export." },
  { t:"swaps",   label:"Swaps",              tone:"rose",   blurb:"Shift trades and day swaps agents have agreed between themselves, waiting for your review." },
  { t:"coaches", label:"Coaches",            tone:"copper", blurb:"Share each LOB's agents out between its coaches, matched to each coach's schedule, and update their coach groups in Assembled." },
  { t:"push",    label:"Apply to Assembled", tone:"cobalt", blurb:"The last step: put the final assigned shifts on the Assembled staffing timeline." },
  { t:"zoho",    label:"Apply to Zoho",      tone:"plum",   blurb:"Update each agent's schedule in Zoho (Employee Schedule Update in the time tracker) from their assigned shift." },
];
const pad2 = n => String(n).padStart(2,"0");
// Most shells an agent can pick. Keep in step with c_max_picks in supabase/save-functions.sql.
const MAX_PICKS = 20;
// With "use all picks" on, agents must pick this many: MAX_PICKS, or every shell in a smaller LOB.
const picksNeeded = shellCount => Math.min(MAX_PICKS, shellCount);

// Everyone works to US Eastern time, so every time in the app is shown and entered in ET,
// whatever timezone the viewer's computer is set to.
const APP_TZ = "America/New_York";
const fmtET = t => `${new Date(t).toLocaleString("en-US", { timeZone:APP_TZ, month:"short", day:"numeric", year:"numeric", hour:"numeric", minute:"2-digit" })} ET`;
const etParts = t => Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone:APP_TZ, hourCycle:"h23",
  year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", second:"2-digit" })
  .formatToParts(new Date(t)).map(p=>[p.type, p.value]));
// A timestamp as ET wall-clock time for <input type="datetime-local">.
const toLocalInput = t => { const p = etParts(t); return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`; };
// A datetime-local value read as ET wall-clock time.
function fromETInput(value){
  const [y, mo, d, h, mi] = value.split(/[-T:]/).map(Number), wall = Date.UTC(y, mo - 1, d, h, mi);
  const offset = at => { const s = Math.floor(at / 1000) * 1000, p = etParts(s);
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - s; };
  const first = wall - offset(wall);
  return new Date(wall - offset(first));   // second pass lands right around daylight saving changes
}
const etToday = () => { const p = etParts(Date.now()); return `${p.year}-${p.month}-${p.day}`; };
const rankChip = r => r!=null ? `<span class="rank">${esc(r)}</span>` : `<span class="muted">none</span>`;
// Agents approved for a schedule accommodation are placed before everyone else in their LOB:
// Tier 1 first, then Tier 2, then Tier 3, then any approved before tiers existed (no tier yet).
const ACCOM_TIERS = [1, 2, 3];
const accomTier = a => a && a.accommodation ? (ACCOM_TIERS.includes(a.accommodation_tier) ? a.accommodation_tier : null) : undefined;
const accomBadge = a => {
  const t = accomTier(a);
  if(t === undefined) return "";
  return t ? `<span class="pill accom" title="Approved for accommodation, Tier ${t}: placed before everyone else">Accommodation &middot; Tier ${t}</span>`
    : `<span class="pill accom notier" title="Approved for accommodation without a tier: placed after Tier 3. Set a tier.">Accommodation &middot; no tier</span>`;
};
// Accommodation order: 1, 2, 3, then no tier (4); everyone else is not accommodated (5).
const accomOrder = a => { const t = accomTier(a); return t === undefined ? 5 : t || 4; };

let currentUser = null;
let myAgent = null;

async function initSupabase(){
  const r = await fetch("/api/config");
  const config = await r.json().catch(()=>({}));
  if(!r.ok || !config.url || !config.anonKey){
    throw new Error(config.error || "Supabase is not configured yet.");
  }
  ADMIN_EMAILS = config.adminEmails || [];
  sb = supabase.createClient(config.url, config.anonKey);
}

async function authedFetch(path, options){
  const { data:{ session } } = await sb.auth.getSession();
  const opts = options || {};
  opts.headers = Object.assign({}, opts.headers, {
    Authorization: `Bearer ${session.access_token}`,
    "Content-Type": "application/json",
  });
  const r = await fetch(path, opts);
  const body = await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(body.error || `Request failed (${r.status})`);
  return body;
}

// ---------------------------------------------------------------- AUTH
async function boot(){
  try {
    await initSupabase();
  } catch(error) {
    app.innerHTML = `<div class="center"><div class="card"><h2>Configuration error</h2><div class="msg err">${esc(error.message)}</div></div></div>`;
    return;
  }
  const { data } = await sb.auth.getUser();
  currentUser = data.user;
  if(!currentUser){ renderLogin(); return; }
  renderApp();
}
function isAdmin(){
  return currentUser && ADMIN_EMAILS.map(e=>e.toLowerCase())
    .includes((currentUser.email||"").toLowerCase());
}
function renderLogin(){
  const bars = [["coral",6,48],["amber",28,54],["teal",2,36],["violet",42,40],["moss",16,60]];
  app.innerHTML = `
    <div class="login">
      <section class="login-art" aria-hidden="true">
        <div class="brand">${BRAND_MARK}Shift<br>Manager</div>
        <h1>Pick your <em>shift</em>, in order of rank.</h1>
        <div class="timeline">
          ${bars.map(([c,x,w])=>`<span style="--c:var(--c-${c});--x:${x}%;--w:${w}%"></span>`).join("")}
        </div>
        <p class="login-foot">Rank 1 chooses first, then rank 2, and so on down the list.</p>
      </section>
      <section class="login-form">
        <div class="card layer">
          <h2 id="loginTitle">Sign in</h2>
          <div id="loginMsg"></div>
          <form id="loginForm" novalidate>
            <label for="email">Work email</label>
            <input id="email" type="email" autocomplete="username" placeholder="name@company.com" />
            <div id="pwStep" hidden>
              <label for="pw">Password</label><input id="pw" type="password" autocomplete="current-password" />
              <div id="pw2Wrap" hidden><label for="pw2">Confirm password</label><input id="pw2" type="password" autocomplete="new-password" /></div>
              <label class="check"><input id="pwShow" type="checkbox" /> Show password</label>
            </div>
            <div class="actions">
              <button id="loginBtn" type="submit">Continue</button>
              <button id="backBtn" type="button" class="ghost" hidden>Use a different email</button>
            </div>
          </form>
          <p class="muted" id="loginHint" style="margin-top:16px">First time here? Enter the work email Assembled has for you, and you will be asked to create a password.</p>
        </div>
      </section>
    </div>`;
  el("#loginForm").onsubmit = e=>{ e.preventDefault(); loginNext(); };
  el("#backBtn").onclick = ()=> setLoginStage("email");
  el("#pwShow").onchange = ()=> showLoginPasswords(el("#pwShow").checked);
  el("#email").focus();
}
function loginMsg(t,k){ el("#loginMsg").innerHTML = t ? `<div class="msg ${k}">${esc(t)}</div>` : ""; }
// "Show password" shows both boxes (password and confirm) as plain text.
function showLoginPasswords(show){
  el("#pwShow").checked = show;
  for(const id of ["#pw","#pw2"]) el(id).type = show ? "text" : "password";
}

// Sign-in is two steps: email first, then either the password (existing login) or creating one.
// New logins are created by /api/setup-account for roster emails only, already confirmed,
// so no confirmation email is needed.
const MIN_PASSWORD = 8;
let loginStage = "email";
function setLoginStage(stage){
  loginStage = stage;
  const setup = stage === "setup", askPw = stage !== "email";
  el("#pwStep").hidden = !askPw;
  el("#pw2Wrap").hidden = !setup;
  el("#backBtn").hidden = !askPw;
  el("#loginHint").hidden = askPw;
  el("#email").readOnly = askPw;
  el("#pw").autocomplete = setup ? "new-password" : "current-password";
  el("#pw").placeholder = setup ? `At least ${MIN_PASSWORD} characters` : "Your password";
  el("#loginTitle").textContent = setup ? "Create your password" : "Sign in";
  el("#loginBtn").textContent = stage === "email" ? "Continue" : setup ? "Create account and sign in" : "Sign in";
  el("#pw").value = ""; el("#pw2").value = "";
  showLoginPasswords(false);
  if(askPw) el("#pw").focus(); else { loginMsg(""); el("#email").focus(); }
}
async function setupAccount(payload){
  const r = await fetch("/api/setup-account", { method:"POST", headers:{ "Content-Type":"application/json" }, body:JSON.stringify(payload) });
  const b = await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(b.error || `Request failed (${r.status})`);
  return b;
}
async function loginNext(){
  const email = el("#email").value.trim().toLowerCase(), btn = el("#loginBtn");
  if(!email){ loginMsg("Enter your work email.","err"); return; }
  btn.disabled = true;
  try{
    if(loginStage === "email"){
      const { status, reason } = await setupAccount({ email, action:"check" });
      if(status === "has_account"){ setLoginStage("signin"); loginMsg(""); }
      else if(status === "can_setup"){
        setLoginStage("setup");
        loginMsg(reason === "reset"
          ? "Your admin reset your login. Create a new password to sign in."
          : "Welcome! This is your first time signing in. Create a password to finish setting up your account.","good");
      }
      else if(status === "removed") loginMsg("You are not included in the current shift bid. If you think this is a mistake, ask your admin.","warn");
      else loginMsg(`We couldn't find ${email} in the shift bid roster. Use the work email Assembled has for you, or ask your admin.`,"err");
      return;
    }
    const password = el("#pw").value;
    if(loginStage === "setup"){
      if(password.length < MIN_PASSWORD){ loginMsg(`Your password must be at least ${MIN_PASSWORD} characters.`,"err"); return; }
      if(password !== el("#pw2").value){ loginMsg("The two passwords do not match.","err"); return; }
      await setupAccount({ email, password, action:"setup" });
    } else if(!password){ loginMsg("Enter your password.","err"); return; }

    const { error } = await sb.auth.signInWithPassword({ email, password });
    if(error){
      loginMsg(/invalid login/i.test(error.message)
        ? "That password is not right. If you forgot it, ask your admin to reset your login, then come back here and create a new password."
        : error.message, "err");
      return;
    }
    location.reload();
  }catch(err){ loginMsg(err.message,"err"); }
  finally{ btn.disabled = false; }
}
async function signOut(){ await sb.auth.signOut(); location.reload(); }

// ---------------------------------------------------------------- SHELL
async function renderApp(){
  const role = isAdmin() ? "Admin" : "Agent";
  app.innerHTML = `
    <div class="shell" id="shell">
      <aside class="rail">
        <div class="brand">${BRAND_MARK}Shift<br>Manager</div>
        <div id="railLob"></div>
        <nav class="tabs" id="railNav"></nav>
        <div class="rail-foot">
          <button class="acct" id="acctBtn" type="button" title="${esc(currentUser.email)}" aria-haspopup="true" aria-expanded="false" aria-controls="acctMenu">
            <span class="acct-id"><span class="role-tag">${role}</span><span class="who">${esc(currentUser.email)}</span></span>
            <svg class="acct-caret" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 10l4-4 4 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          <div class="rail-actions acct-menu" id="acctMenu">
            <hr class="acct-sep" />
            <button class="ghost small" id="themeBtn" type="button"></button>
            <button class="ghost small" id="pwBtn">Change password</button>
            <button class="ghost small" id="outBtn">Sign out</button>
          </div>
        </div>
      </aside>
      <main id="view"></main>
      <div id="pwModal" class="modal-bg hidden"></div>
    </div>`;
  el("#outBtn").onclick = signOut;
  el("#pwBtn").onclick = openPasswordBox;
  // Colour theme switch (smTheme is in index.html): brand colours or the original warm ones, remembered per browser.
  const themeBtn = el("#themeBtn");
  const showTheme = t => { themeBtn.textContent = t === "classic" ? "Brand colours" : "Warm colours";
    themeBtn.title = t === "classic" ? "Switch to the brand colour theme" : "Switch back to the original warm colour theme"; };
  showTheme(smTheme());
  themeBtn.onclick = () => showTheme(smTheme(smTheme() === "classic" ? "brand" : "classic"));
  // Sidebar footer is one account button that opens a menu: the admin reports (PTO Capacity, Shrinkage, Admins, added
  // by renderAdmin), then colours, password and sign out. Picking anything, clicking elsewhere or Escape closes it.
  const acctMenu = (open) => { el("#acctMenu").classList.toggle("open", open); el("#acctBtn").setAttribute("aria-expanded", open); };
  el("#acctBtn").onclick = () => acctMenu(!el("#acctMenu").classList.contains("open"));
  el("#acctMenu").addEventListener("click", e => { if(e.target.closest("button")) acctMenu(false); });
  document.addEventListener("click", e => { if(el("#acctMenu") && !e.target.closest(".rail-foot")) acctMenu(false); });
  document.addEventListener("keydown", e => {
    if(e.key === "Escape" && el("#acctMenu")?.classList.contains("open")){ acctMenu(false); el("#acctBtn").focus(); }
  });
  if(isAdmin()) renderAdmin(); else renderAgent();
}
function openPasswordBox(){
  const box = el("#pwModal");
  box.innerHTML = `<div class="modal">
    <h2>Change your password</h2>
    <label for="pw1">New password</label><input id="pw1" type="password" autocomplete="new-password" placeholder="At least ${MIN_PASSWORD} characters" />
    <label for="pw2">Confirm new password</label><input id="pw2" type="password" autocomplete="new-password" placeholder="Type it again" />
    <div id="pwMsg"></div>
    <div class="actions" style="justify-content:flex-end">
      <button class="ghost" id="pwCancel">Cancel</button>
      <button id="pwSave">Save password</button>
    </div>
  </div>`;
  box.classList.remove("hidden");
  el("#pwCancel").onclick = closePasswordBox;
  el("#pwSave").onclick = changePassword;
  el("#pw1").focus();
}
function closePasswordBox(){ const box = el("#pwModal"); box.classList.add("hidden"); box.innerHTML = ""; }
async function changePassword(){
  const p1 = el("#pw1").value, p2 = el("#pw2").value, msg = el("#pwMsg");
  if(p1.length<MIN_PASSWORD){ msg.innerHTML = `<div class="msg err">Password must be at least ${MIN_PASSWORD} characters.</div>`; return; }
  if(p1!==p2){ msg.innerHTML = `<div class="msg err">The two passwords do not match.</div>`; return; }
  const btn = el("#pwSave");
  btn.disabled = true;
  const { error } = await sb.auth.updateUser({ password:p1 });
  if(error){ btn.disabled = false; msg.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
  msg.innerHTML = `<div class="msg good">Password updated.</div>`;
  setTimeout(closePasswordBox, 1200);
}

// ---------------------------------------------------------------- ADMIN
// Each LOB runs its own bid: every admin tab works on currentLob only.
let adminTab = "home";
let currentLob = "", adminLobs = [];
const LOB_KEY = "shiftBidding.lob";
const NON_BID_LOBS = ["Unassigned", "Multiple LOBs"];
// The RTA team's own group (supabase/rta.sql): only admins with the "rta" permission can change it.
const RTA_LOB = "RTA";
const rtaLocked = ()=> currentLob === RTA_LOB && !can("rta");
// ---- admin permissions (the admins table; see supabase/rls-policies.sql) ----
// Every admin can view every tab; changing things needs the matching permission. The database
// and the server check these too; here they only decide which controls are usable.
const PERMISSIONS = [
  { key:"roster",  label:"Roster & ranks",         hint:"Agents tab: sync, ranks, remove and restore, accommodation, reset logins" },
  { key:"shells",  label:"Shift shells",           hint:"Add, edit, label and remove shells" },
  { key:"windows", label:"Bid & trade windows",    hint:"Open, close and cancel bid windows and trade windows" },
  { key:"assign",  label:"Auto assign",            hint:"Run auto assign" },
  { key:"swaps",   label:"Approve trades & swaps", hint:"Approve or reject shift trades and day swaps" },
  { key:"push",    label:"Push to Assembled",      hint:"Apply schedules to Assembled (anyone can preview)" },
  { key:"manual",  label:"Manual assignment",      hint:"Assign a shift to an agent directly" },
  { key:"admins",  label:"Manage admins",          hint:"Add and remove admins and change these permissions" },
  { key:"rta",     label:"RTA group & schedule",   hint:"Change the RTA group (people, shells, windows, assignments) and the RTA Schedule" },
];
// What admins could do before permissions existed, and the default for a new admin.
const STANDARD_PERMS = ["roster", "shells", "windows", "assign", "swaps", "push"];
let myPerms = null;
const can = p => !!myPerms && myPerms.includes(p);
// Whether this admin may set manual assignments. Asked once, with the permissions.
let canAssignManually = null;
async function loadMyPermissions(){
  const { data, error } = await sb.rpc("my_permissions");
  if(!error && Array.isArray(data)){ myPerms = data; canAssignManually = data.includes("manual"); return; }
  // Before permissions were set up in the database: everything admins could do then.
  myPerms = [...STANDARD_PERMS];
  const m = await sb.rpc("can_assign_manually");
  canAssignManually = !m.error && m.data === true;
  if(canAssignManually) myPerms.push("manual");
}
// Per tab: controls that need a permission. Without it they are disabled (the tab stays viewable).
const PERMISSION_LOCKS = {
  agents: [{ perm:"roster", sel:"#caFind, #caList button, input.rank-input, #syncBtn, #rankFile, #rankClear, #rankApply, #bulkBtn, #accomOn, #accomOff, #accomTier, #agentList .pick-one, #pickAll, #agentList button[data-reset], #agentList button[data-id], #agentList button[data-clear-bids]" },
           { perm:"windows", sel:"#agentList button[data-clear-bids]" }],
  shifts: [{ perm:"shells", sel:"button, input, select, textarea", allow:"#shSort, #shShow, button[data-who], #shellCsvTemplate" }],
  window: [{ perm:"windows", sel:"button, input, select" }, { perm:"shells", sel:"#nbStart, #nbYes" }, { perm:"assign", sel:"#nbStart, #nbYes" }],
  assign: [{ perm:"assign", sel:"#runBtn" }],
  results:[{ perm:"assign", sel:"#pubBtn, #unpubBtn" }],
  swaps:  [{ perm:"swaps", sel:"button[data-act=approve], button[data-act=reject], button[data-trade-act], .swNote, .trNote" },
           { perm:"windows", sel:"#twSave, #twCloseNow, #twRemove, #twOpen, #twClose, #twFromBid" }],
  push:   [{ perm:"push", sel:"#pushBtn, #brApply, #brSettings input, #brSettings select, #brSettings button" }],
  zoho:   [{ perm:"push", sel:"#zSend, #zSaveAll, input.z-name, button[data-z-pick]" }],
  coaches:[{ perm:"roster", sel:"#leadCard input, #leadCard button:not(#leadPreview), #coachForm input, #coachForm select, #coachForm button, button[data-coach-edit], button[data-coach-del], #ctPlan, #ctShuffle, #ctSave, select.ct-move, #csCount, #csApply, #csOut select, #csOut input, #cgPub, #cgUnpub, #cbUse, #cbFind, #cbList button, #coachBid input.rank-input, button[data-cb-remove]" },
           { perm:"push", sel:"#ctApply" }, { perm:"shells", sel:"#cbCreate" },
           { perm:"windows", sel:"#cbwSave, #cbwClose, #cbwOpen, #cbwCloseAt" }, { perm:"assign", sel:"#cbAssign, #cbReset" }],
};
let lockObserver = null;
function applyPermissionLocks(tabKey){
  if(lockObserver){ lockObserver.disconnect(); lockObserver = null; }
  const rules = (PERMISSION_LOCKS[tabKey] || []).filter(r=>!can(r.perm) || rtaLocked());
  const panel = el("#panel");
  if(!rules.length || !panel) return;
  const names = rules.map(r=>PERMISSIONS.find(p=>p.key === r.perm).label);
  panel.insertAdjacentHTML("beforebegin",
    rtaLocked() ? `<div class="msg warn perm-note">You can view the RTA group, but only admins with the RTA permission can change it.</div>`
      : `<div class="msg warn perm-note">You can view this tab, but changing ${esc(names.join(" or "))} needs a permission you do not have. Ask an admin who can manage admins.</div>`);
  const lock = ()=> rules.forEach(r=> panel.querySelectorAll(r.sel).forEach(x=>{
    if(r.allow && x.matches(r.allow)) return;
    if(!x.disabled){ x.disabled = true; x.title = "You do not have permission to change this"; }
  }));
  lock();
  lockObserver = new MutationObserver(lock);
  lockObserver.observe(panel, { childList:true, subtree:true, attributes:true, attributeFilter:["disabled"] });
}
// The Admins screen is not one of the numbered steps, so it is reached from the sidebar footer.
const ADMINS_TAB = { t:"admins", label:"Admins", tone:"slate", blurb:"Who can use the admin screens, and what each admin can change." };
// PTO Capacity is not a bid step either, so it is reached from the sidebar footer too.
// Shrinkage is a report too, so it sits in the sidebar footer next to PTO Capacity.
const SHRINK_TAB = { t:"shrink", label:"Shrinkage", tone:"rose", blurb:"Unplanned absence each day as a share of scheduled hours, by LOB. Click a cell to see who was out." };
// The BFCM Team OT contest leaderboard is another report in the sidebar footer menu.
const OTC_TAB = { t:"otc", label:"OT Contest", tone:"amber", blurb:"BFCM Team OT Contest: each coach's team ranked by OT hours per head within Sales, Support and Specialty." };
const RTA_TAB = { t:"rta", label:"RTA Schedule", tone:"slate", blurb:"The RTA team's week: each person's shift, rest days and day changes." };
const PTO_TAB = { t:"pto", label:"PTO Capacity", tone:"teal", blurb:"How many agents each LOB can have on PTO each day, how many already are, and how many slots are left." };
async function renderAdmin(){
  if(myPerms === null) await loadMyPermissions();
  if(adminTab === "admins" && !can("admins")) adminTab = "agents";
  const special = { admins:ADMINS_TAB, pto:PTO_TAB, shrink:SHRINK_TAB, otc:OTC_TAB, rta:RTA_TAB, home:HOME_TAB }[adminTab];
  const i = adminTab === "admins" ? TABS.length : adminTab === "pto" ? TABS.length + 1 : adminTab === "shrink" ? TABS.length + 2 : adminTab === "otc" ? TABS.length + 3 : adminTab === "rta" ? TABS.length + 4 : adminTab === "home" ? -1 : TABS.findIndex(x=>x.t===adminTab), tab = special || TABS[i];
  const foot = document.querySelector(".rail-actions");
  if(foot && can("admins") && !el("#adminsBtn")){
    foot.insertAdjacentHTML("afterbegin", `<button class="ghost small" id="adminsBtn" type="button">Admins</button>`);
    el("#adminsBtn").onclick = ()=>{ if(!leaveUnsavedOk()) return; adminTab = "admins"; renderAdmin(); };
  }
  if(foot && !el("#ptoBtn")){
    foot.insertAdjacentHTML("afterbegin", `<button class="ghost small" id="ptoBtn" type="button">PTO Capacity</button>`);
    el("#ptoBtn").onclick = ()=>{ if(!leaveUnsavedOk()) return; adminTab = "pto"; renderAdmin(); };
  }
  if(el("#ptoBtn") && !el("#shrinkBtn")){
    el("#ptoBtn").insertAdjacentHTML("afterend", `<button class="ghost small" id="shrinkBtn" type="button">Shrinkage</button>`);
    el("#shrinkBtn").onclick = ()=>{ if(!leaveUnsavedOk()) return; adminTab = "shrink"; renderAdmin(); };
  }
  if(el("#shrinkBtn") && !el("#otcBtn")){
    el("#shrinkBtn").insertAdjacentHTML("afterend", `<button class="ghost small" id="otcBtn" type="button">OT Contest</button>`);
    el("#otcBtn").onclick = ()=>{ if(!leaveUnsavedOk()) return; adminTab = "otc"; renderAdmin(); };
  }
  if(el("#otcBtn") && !el("#rtaBtn")){
    el("#otcBtn").insertAdjacentHTML("afterend", `<button class="ghost small" id="rtaBtn" type="button">RTA Schedule</button>`);
    el("#rtaBtn").onclick = ()=>{ if(!leaveUnsavedOk()) return; adminTab = "rta"; renderAdmin(); };
  }
  if(el("#rtaBtn")) el("#rtaBtn").classList.toggle("active", adminTab === "rta");
  if(el("#ptoBtn")) el("#ptoBtn").classList.toggle("active", adminTab === "pto");
  if(el("#shrinkBtn")) el("#shrinkBtn").classList.toggle("active", adminTab === "shrink");
  if(el("#otcBtn")) el("#otcBtn").classList.toggle("active", adminTab === "otc");
  if(el("#adminsBtn")) el("#adminsBtn").classList.toggle("active", adminTab === "admins");
  el("#shell").style.setProperty("--tone", `var(--c-${tab.tone})`);
  el("#view").classList.toggle("pto-wide", adminTab === "pto" || adminTab === "shrink" || adminTab === "rta" || adminTab === "home");
  adminLobs = (await getLobs(true)).filter(l=>!isCoachLob(l));
  if(!adminLobs.includes(currentLob)){
    let saved = ""; try{ saved = localStorage.getItem(LOB_KEY) || ""; }catch{}
    currentLob = adminLobs.includes(saved) ? saved : (adminLobs.find(l=>!NON_BID_LOBS.includes(l)) || adminLobs[0] || "");
  }
  el("#railLob").innerHTML = `
    <label class="rail-switch"><span>Working on</span>
      <select id="lobSwitch">${adminLobs.length
        ? adminLobs.map(l=>`<option ${l===currentLob?"selected":""}>${esc(l)}</option>`).join("")
        : `<option value="">No LOBs yet</option>`}</select>
    </label>`;
  el("#lobSwitch").onchange = e=>{
    if(!leaveUnsavedOk()){ e.target.value = currentLob; return; }
    currentLob = e.target.value;
    try{ localStorage.setItem(LOB_KEY, currentLob); }catch{}
    renderAdmin();
  };
  el("#railNav").innerHTML = `
    <button data-t="home" class="rail-home ${adminTab==="home"?"active":""}" style="--tab:var(--c-teal)">
      <span class="tab-num" aria-hidden="true">⌂</span>Home
    </button>` + TABS.map((x,n)=>`
    <button data-t="${x.t}" class="${x.t===adminTab?"active":""}" style="--tab:var(--c-${x.tone})">
      <span class="tab-num">${pad2(n+1)}</span>${x.label}
    </button>`).join("");
  el("#railNav").querySelectorAll("button").forEach(b=>{
    b.onclick = ()=>{ if(!leaveUnsavedOk()) return; adminTab=b.dataset.t; renderAdmin(); };
  });
  el("#railNav .active")?.scrollIntoView({ block:"nearest", inline:"nearest" });   // none on the Admins screen
  markPendingSwaps();
  el("#view").innerHTML = `
    <div class="panel-head">
      <span class="panel-num">${adminTab === "home" ? "⌂" : pad2(i+1)}</span>
      <h1><span>${tab.label}</span></h1>
      <p>${currentLob && !special ? `<b class="lob-chip">${esc(currentLob)}</b>` : ""}${tab.blurb}</p>
    </div>
    <div id="panel"></div>`;
  if(adminTab === "admins"){ adminAdmins(); return; }
  if(adminTab === "pto"){ adminPto(); return; }
  if(adminTab === "shrink"){ adminShrinkage(); return; }
  if(adminTab === "otc"){ adminOtContest(); return; }
  if(adminTab === "rta"){ adminRtaSchedule(); return; }
  if(adminTab === "home"){ adminHome(); return; }
  if(adminTab !== "agents" && !currentLob){
    el("#panel").innerHTML = `<div class="card layer span-8"><h2>No LOBs yet</h2>
      <p class="muted">Sync agents from Assembled on the Agents tab first. Each LOB then gets its own ranks, shift shells, bid window and results.</p></div>`;
    return;
  }
  if(currentLob === RTA_LOB && ["push", "zoho", "coaches", "swaps"].includes(adminTab)){
    el("#panel").innerHTML = `<div class="card layer span-8"><h2>Not used for the RTA group</h2>
      <p class="muted">The RTA group has no schedules in Assembled or Zoho, coach groups or swaps. Its schedule is on the RTA Schedule page.</p>
      <div class="actions"><button class="ghost small" id="toRtaSchedule" type="button">Open the RTA Schedule</button></div></div>`;
    el("#toRtaSchedule").onclick = ()=>{ adminTab = "rta"; renderAdmin(); };
    return;
  }
  ({agents:adminAgents, shifts:adminShifts, window:adminWindow,
    assign:adminAssign, results:adminResults, push:adminPush, swaps:adminSwaps, coaches:adminCoaches, zoho:adminZoho})[adminTab]();
  applyPermissionLocks(adminTab);
}

// ---- Admins screen (only for admins with "Manage admins")
// ---------------------------------------------------------------- HOME
// The admin landing page: what needs attention today across every bid group, each group's progress,
// the RTAs on today, and shortcuts to the reports. Read only; everything comes from Supabase.
const HOME_TAB = { t:"home", label:"Home", tone:"teal", blurb:"What needs you today across every bid group, and shortcuts to the reports." };
const homeFirstName = ()=>{ const w = String(currentUser.email || "").split("@")[0].split(/[._-]/)[0]; return w ? w[0].toUpperCase() + w.slice(1) : "there"; };
const homeGreeting = ()=>{ const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening"; };
const homeWhen = t => new Date(t).toLocaleString("en-US", { timeZone:APP_TZ, month:"short", day:"numeric", hour:"numeric", minute:"2-digit" });

async function adminHome(){
  const today = ptoToday();
  el("#panel").innerHTML = `
    <section class="home-hero">
      <div>
        <p class="home-date">${esc(ptoFmt(today, { weekday:"long", month:"long", day:"numeric", year:"numeric" }))} · ET</p>
        <h2>${esc(homeGreeting())}, ${esc(homeFirstName())}</h2>
        <p class="home-sub">Here's what's happening across Shift Manager today.</p>
      </div>
    </section>
    <div class="home-tiles" id="homeTiles">${[1,2,3,4].map(()=>`<div class="home-tile is-loading"><span class="home-num">–</span><span class="home-label">Loading…</span></div>`).join("")}</div>
    <div class="card home-lobs"><div class="home-card-head"><h2>Bid groups at a glance</h2><span class="muted">Click a group to open it</span></div><div id="homeLobs"><p class="muted">Loading…</p></div></div>
    <aside class="card home-rta"><div class="home-card-head"><h2>RTAs today</h2><button class="ghost small" id="homeToRta" type="button">RTA Schedule</button></div><div id="homeRta"><p class="muted">Loading…</p></div></aside>
    <div class="card home-links"><h2>Reports</h2><div class="home-link-grid">
      ${[["pto", "PTO Capacity", "Slots left per LOB per day, and the pending requests to approve.", "teal"],
         ["shrink", "Shrinkage", "Unplanned absence each day as a share of scheduled hours.", "rose"],
         ["otc", "OT Contest", "Each coach's team ranked by OT hours per head.", "amber"],
         ["rta", "RTA Schedule", "The RTA team's week: shifts, rest days and day changes.", "slate"]]
        .map(([t, label, text, tone])=>`<button class="home-link" data-go="${t}" type="button" style="--lk:var(--c-${tone})"><b>${label}</b><span>${text}</span></button>`).join("")}
    </div></div>`;
  el("#homeToRta").onclick = ()=>{ adminTab = "rta"; renderAdmin(); };
  el("#panel").querySelectorAll("[data-go]").forEach(b=>{ b.onclick = ()=>{ adminTab = b.dataset.go; renderAdmin(); }; });
  loadHomeOverview();
  loadHomeRta(today);
}

async function loadHomeOverview(){
  const [ag, sh, win, asg, pub, swaps] = await Promise.all([
    sb.from("agents").select("lob,excluded"),
    sb.from("shift_shells").select("lob,archived_at"),
    sb.from("bid_windows").select("lob,opens_at,closes_at"),
    sb.from("assignments").select("pushed_at, agents(lob,excluded)"),
    sb.from("published_results").select("lob"),
    pendingSwapCounts().catch(()=>({})),
  ]);
  if(!el("#homeTiles")) return;
  const bad = [ag, sh, win, asg].find(r=>r.error);
  if(bad){ el("#homeLobs").innerHTML = `<div class="msg err">${esc(bad.error.message)}</div>`; return; }
  const now = Date.now(), published = new Set((pub.data || []).map(p=>p.lob));
  const lobs = [...new Set([...ag.data.map(a=>a.lob), ...sh.data.map(s=>s.lob)].filter(l=>l && !NON_BID_LOBS.includes(l)))].sort((a, b)=>
    isCoachLob(a) - isCoachLob(b) || (a === RTA_LOB) - (b === RTA_LOB) || a.localeCompare(b));
  const by = lob => {
    const agents = ag.data.filter(a=>a.lob === lob && !a.excluded).length;
    const shells = sh.data.filter(s=>s.lob === lob && !s.archived_at).length;
    const w = win.data.find(x=>x.lob === lob);
    const rows = asg.data.filter(a=>a.agents && a.agents.lob === lob && !a.agents.excluded);
    const pushed = rows.filter(a=>a.pushed_at).length;
    const open = w && now >= Date.parse(w.opens_at) && now < Date.parse(w.closes_at);
    const windowText = !w ? `<span class="muted">No window</span>`
      : open ? `<span class="home-pill ok">Open</span> closes ${esc(homeWhen(w.closes_at))}`
      : now < Date.parse(w.opens_at) ? `<span class="home-pill warn">Opens</span> ${esc(homeWhen(w.opens_at))}`
      : `<span class="muted">Closed ${esc(homeWhen(w.closes_at))}</span>`;
    return { lob, agents, shells, assigned:rows.length, pushed, open, windowText, published: published.has(lob), swaps: swaps[lob] || 0 };
  };
  const groups = lobs.map(by).filter(g=>g.agents || g.shells || g.assigned);   // skip groups nobody is in
  const totalSwaps = Object.values(swaps).reduce((a, b)=>a + b, 0);
  const openNow = groups.filter(g=>g.open);
  const unpublished = groups.filter(g=>g.assigned && !g.published && g.lob !== RTA_LOB);
  const toPush = groups.filter(g=>g.published && g.assigned > g.pushed && g.lob !== RTA_LOB && !isCoachLob(g.lob));
  const tile = (num, label, sub, tone, go) => `<button class="home-tile" type="button" style="--tt:var(--c-${tone})" ${go ? `data-tile="${go}"` : ""}>
      <span class="home-num">${num}</span><span class="home-label">${label}</span><span class="home-tsub">${sub}</span></button>`;
  el("#homeTiles").innerHTML = [
    tile(totalSwaps, "Swaps & trades waiting", totalSwaps ? Object.entries(swaps).map(([l, n])=>`${esc(l)} ${n}`).join(" · ") : "Nothing to approve", totalSwaps ? "coral" : "moss",
      totalSwaps ? `swaps|${Object.keys(swaps)[0]}` : ""),
    tile(openNow.length, `Bid window${openNow.length === 1 ? "" : "s"} open now`, openNow.length ? openNow.map(g=>esc(g.lob)).join(" · ") : "None open", openNow.length ? "violet" : "slate",
      openNow.length ? `window|${openNow[0].lob}` : ""),
    tile(unpublished.length, "Results not published", unpublished.length ? unpublished.map(g=>esc(g.lob)).join(" · ") : "All published", unpublished.length ? "amber" : "moss",
      unpublished.length ? `results|${unpublished[0].lob}` : ""),
    tile(toPush.reduce((a, g)=>a + g.assigned - g.pushed, 0), "Shifts not in Assembled yet", toPush.length ? toPush.map(g=>`${esc(g.lob)} ${g.assigned - g.pushed}`).join(" · ") : "Everything published is pushed", toPush.length ? "cobalt" : "moss",
      toPush.length ? `push|${toPush[0].lob}` : ""),
  ].join("");
  el("#homeTiles").querySelectorAll("[data-tile]").forEach(b=>{ b.onclick = ()=>{ const [t, lob] = b.dataset.tile.split("|"); homeOpen(lob, t); }; });

  el("#homeLobs").innerHTML = !groups.length ? `<p class="muted">No bid groups yet. Sync agents from Assembled on the Agents tab.</p>`
    : `<div class="home-scroll"><table class="home-table"><thead><tr><th>Group</th><th>Agents</th><th>Shells</th><th>Bid window</th><th>Results</th><th>In Assembled</th></tr></thead><tbody>
      ${groups.map(g=>`<tr data-lob="${esc(g.lob)}" tabindex="0">
        <td><b>${esc(g.lob)}</b>${g.swaps ? ` <span class="home-pill warn" title="Swaps and trades waiting">${g.swaps} waiting</span>` : ""}</td>
        <td>${g.agents}</td><td>${g.shells}</td><td>${g.windowText}</td>
        <td>${!g.assigned ? `<span class="muted">None yet</span>` : `${g.assigned} assigned ${g.published ? `<span class="home-pill ok">Published</span>` : `<span class="home-pill warn">Not published</span>`}`}</td>
        <td>${g.lob === RTA_LOB || isCoachLob(g.lob) ? `<span class="muted">n/a</span>` : !g.assigned ? `<span class="muted">–</span>`
          : `<span class="home-bar" title="${g.pushed} of ${g.assigned}"><i style="width:${Math.round(100 * g.pushed / g.assigned)}%"></i></span> ${g.pushed}/${g.assigned}`}</td>
      </tr>`).join("")}</tbody></table></div>`;
  el("#homeLobs").querySelectorAll("tr[data-lob]").forEach(tr=>{
    const go = ()=> homeOpen(tr.dataset.lob, "agents");
    tr.onclick = go; tr.onkeydown = e=>{ if(e.key === "Enter") go(); };
  });
}
// Opens a bid group's tab (coach groups open on their LOB's Coaches tab).
function homeOpen(lob, tab){
  if(isCoachLob(lob)){ lob = baseLobOf(lob); tab = "coaches"; }
  currentLob = lob; try{ localStorage.setItem(LOB_KEY, lob); }catch{}
  adminTab = tab; renderAdmin();
}

async function loadHomeRta(today){
  const box = el("#homeRta");
  const m = await sb.from("agents").select("id,name").eq("lob", RTA_LOB).eq("excluded", false);
  if(!el("#homeRta")) return;
  if(m.error || !m.data.length){ box.innerHTML = `<p class="muted">${m.error ? esc(m.error.message) : "No one is in the RTA group yet."}</p>`; return; }
  const ids = m.data.map(x=>x.id);
  const [people, asg, man, ch] = await Promise.all([
    sb.from("rta_people").select("agent_id,role,sort_order,shift_id"),
    sb.from("assignments").select("agent_id,shift_id").in("agent_id", ids),
    sb.from("manual_assignments").select("agent_id,shift_id").in("agent_id", ids),
    sb.from("rta_day_changes").select("agent_id,date,kind,start_local,end_local,note").eq("date", today),
  ]);
  const shellIds = [...new Set([...(people.data || []), ...(asg.data || []), ...(man.data || [])].map(x=>x.shift_id).filter(x=>x != null))];
  const sh = shellIds.length ? await sb.from("shift_shells").select("id,days,start_local,end_local").in("id", shellIds) : { data:[] };
  if(!el("#homeRta")) return;
  const rows = RtaSchedule.orderRows(m.data, people.data || [], asg.data || [], man.data || [], Object.fromEntries((sh.data || []).map(s=>[s.id, s])));
  const changes = Object.fromEntries((ch.data || []).map(c=>[c.agent_id, c]));
  const cells = rows.map(r=>({ r, c: RtaSchedule.cellFor({ shell:r.shell, change:changes[r.agent.id], date:today }), note:(changes[r.agent.id] || {}).note }));
  const working = cells.filter(x=>["SHIFT", "HOURS", "RDOT", "HDRDOT"].includes(x.c.kind));
  const waiting = can("rta") ? await sb.from("rta_requests").select("id", { count:"exact", head:true }).eq("status", "pending") : null;
  if(!el("#homeRta")) return;
  const nWaiting = waiting && !waiting.error ? waiting.count || 0 : 0;
  box.innerHTML = `${nWaiting ? `<p class="home-rta-req"><button class="ghost small" id="homeRtaReq" type="button">${nWaiting} RTA request${nWaiting === 1 ? "" : "s"} waiting</button></p>` : ""}
    <p class="home-rta-count"><b>${working.length}</b> of ${cells.length} working today</p>
    <ul class="home-rta-list">${cells.map(x=>`<li><span>${esc(x.r.agent.name)}${x.r.role !== "RTA" ? ` <small>${esc(x.r.role)}</small>` : ""}</span>
      <span class="rta-cell rta-k-${x.c.kind.toLowerCase()}${x.note ? " rta-has-note" : ""}"${x.note ? ` title="Note: ${esc(x.note)}"` : ""}>${esc(x.c.text)}</span></li>`).join("")}</ul>`;
  if(el("#homeRtaReq")) el("#homeRtaReq").onclick = ()=>{ adminTab = "rta"; renderAdmin(); };
}

// ---------------------------------------------------------------- RTA SCHEDULE
// The RTA team's week (supabase/rta.sql; cell logic in public/rta-schedule.js): each person's shift from
// the shell the schedule uses, RD on days off, and one-day changes on top. Every admin can view; admins
// with the "rta" permission add people, set roles and order, and change days.
let rtaWeek = null, rtaState = null, rtaEditing = null;
const RTA_DAY_KINDS = ["RD", "VL", "HDVL", "A", "RDOT", "HDRDOT"];
const RTA_KIND_TITLES = { RD:"Rest day", VL:"Vacation leave", HDVL:"Half-day vacation leave", A:"Absent or sick leave",
  RDOT:"Rest day overtime", HDRDOT:"Half-day rest day overtime" };
const rtaMissing = e => /rta_people|rta_day_changes|does not exist|schema cache/i.test(String(e && e.message));
// RTAs without the permission can request changes on their own row; an "rta" admin approves or denies.
const rtaMe = ()=> String(currentUser.email || "").toLowerCase();
const rtaIsMine = row => !!row && String(row.agent.email || "").toLowerCase() === rtaMe();

async function adminRtaSchedule(){
  if(!rtaWeek) rtaWeek = ptoMonday(ptoToday());
  const edit = can("rta");
  el("#panel").innerHTML = `
    ${weekBarHtml("rta")}
    <div class="card rta-card">
      <div id="rtaGrid"><p class="muted">Loading the RTA schedule…</p></div>
      <div id="rtaEdit" class="rta-edit" hidden></div>
      <div id="rtaMsg"></div>
    </div>
    <div class="card rta-card rta-requests" id="rtaRequests" hidden></div>
    ${edit ? `<div class="card rta-card rta-team">
      <div class="rta-team-head">
        <div><h2>RTA team</h2>
          <p class="muted">Usual shifts come from the RTA group's shift shells. Set them up and assign them on its tabs, then click "Use these results on the RTA Schedule" on its Results tab.</p></div>
        <div class="rta-team-links"><button class="ghost small" id="rtaToShells" type="button">RTA shift shells</button>
          <button class="ghost small" id="rtaToResults" type="button">RTA results</button></div>
      </div>
      <div class="rta-team-add">
        <label for="rtaFind">Add a person</label>
        <input type="search" id="rtaFind" placeholder="Search by name or email" autocomplete="off">
      </div>
      <div id="rtaFound"></div>
      <div id="rtaTeamMsg"></div>
    </div>` : `<p class="muted rta-foot" id="rtaFoot">Only admins with the RTA permission can change this schedule.</p>`}`;
  const go = week => { rtaWeek = week; rtaEditing = null; loadRta(); };
  el("#rtaPrev").onclick = ()=> go(ptoAddDays(rtaWeek, -7));
  el("#rtaNext").onclick = ()=> go(ptoAddDays(rtaWeek, 7));
  el("#rtaThis").onclick = ()=> go(ptoMonday(ptoToday()));
  wireWeekBar({ p:"rta", getWeek: ()=> rtaWeek, go, reload: loadRta, alive: ()=> !!el("#rtaGrid") });
  if(el("#rtaRefresh")) el("#rtaRefresh").title = "Reload the RTA schedule now (it also refreshes every 10 minutes)";
  if(edit) wireRtaTeam();
  loadRta();
}

async function loadRta(){
  const week = rtaWeek, dates = RtaSchedule.weekDates(week);
  el("#rtaWeekLabel").innerHTML = `Week of <b>${esc(ptoFmt(week, { month:"short", day:"numeric" }))} – ${esc(ptoFmt(dates[6], { month:"short", day:"numeric", year:"numeric" }))}</b>`;
  el("#rtaThis").disabled = week === ptoMonday(ptoToday());
  const fail = e => { if(el("#rtaGrid")) el("#rtaGrid").innerHTML = `<div class="msg err">${rtaMissing(e) ? "The RTA tables are not in the database yet. Run supabase/rta.sql in Supabase first." : esc(e.message || e)}</div>`; };
  const m = await sb.from("agents").select("id,name,email").eq("lob", RTA_LOB).eq("excluded", false).order("name");
  if(m.error) return fail(m.error);
  const members = m.data || [], ids = members.map(x=>x.id);
  const none = { data:[], error:null };
  const [people, asg, man, changes, reqs] = await Promise.all([
    sb.from("rta_people").select("agent_id,role,sort_order,shift_id"),
    ids.length ? sb.from("assignments").select("agent_id,shift_id").in("agent_id", ids) : none,
    ids.length ? sb.from("manual_assignments").select("agent_id,shift_id").in("agent_id", ids) : none,
    sb.from("rta_day_changes").select("agent_id,date,kind,start_local,end_local,note").gte("date", dates[0]).lte("date", dates[6]),
    sb.from("rta_requests").select("id,agent_id,date,kind,start_local,end_local,note,requested_by,requested_at")
      .eq("status", "pending").gte("date", dates[0]).lte("date", dates[6]),
  ]);
  const bad = [people, asg, man, changes].find(r=>r.error);
  if(bad) return fail(bad.error);
  const shellIds = [...new Set([...people.data, ...asg.data, ...man.data].map(x=>x.shift_id).filter(x=>x != null))];
  const sh = shellIds.length ? await sb.from("shift_shells").select("id,days,start_local,end_local,schedule").in("id", shellIds) : none;
  if(sh.error) return fail(sh.error);
  if(week !== rtaWeek || !el("#rtaGrid")) return;
  const shellsById = Object.fromEntries(sh.data.map(s=>[s.id, s]));
  rtaState = { week, dates, members, people: people.data,
    rows: RtaSchedule.orderRows(members, people.data, asg.data, man.data, shellsById),
    changes: Object.fromEntries(changes.data.map(c=>[`${c.agent_id}|${c.date}`, c])),
    // Requests need the updated rta.sql; without it the page works as before.
    requestsOn: !reqs.error,
    requests: reqs.error ? {} : Object.fromEntries(reqs.data.map(q=>[`${q.agent_id}|${q.date}`, q])) };
  const mine = rtaState.rows.find(rtaIsMine);
  if(el("#rtaFoot") && mine && rtaState.requestsOn) el("#rtaFoot").textContent = "Click one of your days to request a change. Requests wait for approval by an admin with the RTA permission.";
  wfStamp("rta");
  renderRta();
  loadRtaRequests();
}

function renderRta(){
  const s = rtaState, grid = el("#rtaGrid");
  if(!s || !grid) return;
  const edit = can("rta"), today = ptoToday();
  if(!s.rows.length){
    grid.innerHTML = `<p class="muted pto-empty">No one is in the RTA group yet.${edit ? " Add people in RTA team below." : ""}</p>`;
    el("#rtaEdit").hidden = true;
    return;
  }
  const head = s.dates.map(d=>`<th class="${d === today ? "rta-today" : ""}">${esc(ptoFmt(d, { weekday:"short" }))}<small>${esc(ptoFmt(d, { month:"numeric", day:"numeric" }))}</small></th>`).join("");
  grid.innerHTML = `<div class="rta-scroll"><table class="rta-table"><colgroup><col class="rta-col-name"><col class="rta-col-role">${s.dates.map(()=>"<col>").join("")}</colgroup>
    <thead><tr><th>Name</th><th>Role</th>${head}</tr></thead><tbody>
    ${s.rows.map(r=>`<tr data-agent="${r.agent.id}"${edit ? ` class="rta-drag-row" title="Drag the row to move ${esc(r.agent.name)} up or down"` : ""}>
      <td class="rta-name"><div class="rta-name-in">${edit ? `<span class="rta-grip" aria-hidden="true">⠿</span>` : ""}<b>${esc(r.agent.name)}</b>${edit
        ? `<button class="rta-x" data-remove type="button" title="Take ${esc(r.agent.name)} out of the RTA group" aria-label="Remove ${esc(r.agent.name)}">×</button>` : ""}</div></td>
      <td class="rta-role">${edit ? `<input class="rta-role-in" value="${esc(r.role)}" aria-label="Role of ${esc(r.agent.name)}" maxlength="40">` : esc(r.role)}</td>
      ${s.dates.map(d=>{
        const key = `${r.agent.id}|${d}`, req = s.requests[key];
        const c = RtaSchedule.cellFor({ shell:r.shell, change:s.changes[key], date:d });
        const on = rtaEditing && rtaEditing.agentId === r.agent.id && rtaEditing.date === d;
        const note = (s.changes[key] || {}).note || "";
        const day = ptoFmt(d, { weekday:"short", month:"short", day:"numeric" });
        const clickable = edit || (s.requestsOn && rtaIsMine(r));
        const what = [req && `Requested: ${RtaSchedule.requestText(req).slice(0, -1)}, waiting for approval${req.note ? ` (${req.note})` : ""}`,
          `${req ? "Now: " : ""}${RTA_KIND_TITLES[c.kind] || c.text}`, note && `Note: ${note}`].filter(Boolean).join("\n");
        const title = [edit ? `Change ${r.agent.name} on ${day}` : clickable ? `Request a change on ${day}` : "", what].filter(Boolean).join("\n");
        const kind = req ? req.kind.toLowerCase() : c.kind.toLowerCase();
        return `<td class="rta-cell rta-k-${kind}${req ? " rta-pending" : ""}${note ? " rta-has-note" : ""}${d === today ? " rta-today" : ""}${on ? " rta-on" : ""}" data-date="${d}"
          ${clickable ? `tabindex="0" role="button"` : ""}${title ? ` title="${esc(title)}"` : ""}>${esc(req ? RtaSchedule.requestText(req) : c.text)}</td>`;
      }).join("")}
    </tr>`).join("")}</tbody></table></div>`;
  wireRtaCells();
  if(edit) wireRtaGrid();
  renderRtaEdit();
}

// Clicking a day: the editor for "rta" admins, the request form for the RTA on their own row.
function wireRtaCells(){
  el("#rtaGrid").querySelectorAll("td.rta-cell[role=button]").forEach(td=>{
    const open = ()=>{ rtaEditing = { agentId: Number(td.closest("tr").dataset.agent), date: td.dataset.date }; renderRta(); };
    td.onclick = ()=>{ if(!rtaSuppressClick) open(); };
    td.onkeydown = e=>{ if(e.key === "Enter" || e.key === " "){ e.preventDefault(); open(); } };
  });
}

function wireRtaGrid(){
  const grid = el("#rtaGrid");
  grid.querySelectorAll("input.rta-role-in").forEach(inp=>{
    inp.onchange = async ()=>{
      const agentId = Number(inp.closest("tr").dataset.agent);
      const { error } = await sb.from("rta_people").upsert({ agent_id:agentId, role:inp.value.trim() || null, updated_at:new Date().toISOString() }, { onConflict:"agent_id" });
      rtaNote(error ? `<div class="msg err">${esc(error.message)}</div>` : "");
      if(!error){ const p = rtaState.rows.find(r=>r.agent.id === agentId); if(p) p.role = inp.value.trim() || "RTA"; }
    };
  });
  wireRtaDrag(grid);
  grid.querySelectorAll("button[data-remove]").forEach(b=>{ b.onclick = async ()=>{
    const r = rtaState.rows.find(x=>x.agent.id === Number(b.closest("tr").dataset.agent));
    if(!r || !confirm(`Take ${r.agent.name} out of the RTA group?\n\nThey leave this schedule. Their day changes are kept, and you can add them back later.`)) return;
    const { error } = await sb.from("agents").update({ excluded:true }).eq("id", r.agent.id);
    if(error) return rtaNote(`<div class="msg err">${esc(error.message)}</div>`);
    loadRta();
  }; });
}

// Drag a row (anywhere but its inputs and buttons) to change the order. A drag starts after the pointer
// moves 6px, so a plain click on a day still opens the day editor.
let rtaDrag = null, rtaSuppressClick = false;
function wireRtaDrag(grid){
  const rows = ()=> [...grid.querySelectorAll("tbody tr[data-agent]")];
  const unmark = ()=> rows().forEach(tr=>tr.classList.remove("rta-drop-before", "rta-drop-after", "rta-dragging"));
  grid.onpointerdown = e=>{
    const tr = e.target.closest("tbody tr[data-agent]");
    if(!tr || e.button !== 0 || e.target.closest("input, button, select, textarea, a")) return;
    rtaDrag = { tr, y:e.clientY, on:false, pointerId:e.pointerId, from:rows().indexOf(tr), to:null };
  };
  grid.onpointermove = e=>{
    const d = rtaDrag;
    if(!d || e.pointerId !== d.pointerId) return;
    if(!d.on){
      if(Math.abs(e.clientY - d.y) < 6) return;
      d.on = true;
      d.tr.classList.add("rta-dragging");
      document.body.classList.add("rta-drag-active");
      try{ d.tr.setPointerCapture(e.pointerId); }catch{}
    }
    e.preventDefault();
    const list = rows();
    let to = list.length;                       // insert before this row; list.length = after the last
    for(let i = 0; i < list.length; i++){ const b = list[i].getBoundingClientRect(); if(e.clientY < b.top + b.height / 2){ to = i; break; } }
    list.forEach(tr=>tr.classList.remove("rta-drop-before", "rta-drop-after"));
    if(to < list.length) list[to].classList.add("rta-drop-before"); else list[list.length - 1].classList.add("rta-drop-after");
    d.to = to;
  };
  const end = async e=>{
    const d = rtaDrag;
    if(!d || e.pointerId !== d.pointerId) return;
    rtaDrag = null;
    document.body.classList.remove("rta-drag-active");
    if(!d.on) return;                            // a plain click
    rtaSuppressClick = true; setTimeout(()=>{ rtaSuppressClick = false; }, 0);
    unmark();
    if(d.to === null) return;
    const target = d.to > d.from ? d.to - 1 : d.to;
    if(target === d.from) return;
    const order = RtaSchedule.reorder(rtaState.rows.map(r=>r.agent.id), d.from, target);
    rtaState.rows = order.map(id=>rtaState.rows.find(r=>r.agent.id === id));
    renderRta();                                 // show the new order straight away, then save it
    const { error } = await sb.from("rta_people").upsert(order.map((id, n)=>({ agent_id:id, sort_order:(n + 1) * 10, updated_at:new Date().toISOString() })), { onConflict:"agent_id" });
    if(error){ rtaNote(`<div class="msg err">The new order was not saved: ${esc(error.message)}</div>`); loadRta(); }
  };
  grid.onpointerup = end;
  grid.onpointercancel = e=>{ if(rtaDrag && e.pointerId === rtaDrag.pointerId){ rtaDrag = null; document.body.classList.remove("rta-drag-active"); unmark(); } };
}

const rtaNote = html => { if(el("#rtaMsg")) el("#rtaMsg").innerHTML = html; };

// The editor under the grid for the clicked day: usual shift, RD, VL, HDVL, A, RDOT, HDRDOT or other hours,
// and a note (kept whatever the day is set to; a note on its own leaves the usual shift).
function renderRtaEdit(){
  const box = el("#rtaEdit");
  if(!box) return;
  const s = rtaState, e = rtaEditing;
  const row = e && s.rows.find(r=>r.agent.id === e.agentId);
  if(!row || !s.dates.includes(e.date)){ box.hidden = true; box.innerHTML = ""; return; }
  if(!can("rta")) return renderRtaRequestForm(box, row, e);
  const cur = s.changes[`${e.agentId}|${e.date}`], req = s.requests[`${e.agentId}|${e.date}`];
  const usual = RtaSchedule.cellFor({ shell:row.shell, change:null, date:e.date }).text;
  box.hidden = false;
  box.innerHTML = `
    <div class="rta-edit-head"><b>${esc(row.agent.name)}</b> · ${esc(ptoFmt(e.date, { weekday:"long", month:"short", day:"numeric" }))}
      <span class="muted">Usual: ${esc(usual)}${cur && cur.kind ? ` · now ${esc(RtaSchedule.cellFor({ shell:row.shell, change:cur, date:e.date }).text)}` : ""}</span>
      <button class="ghost small" id="rtaEditClose" type="button">Close</button></div>
    ${req ? `<div class="rta-req-box">
      <span><b>${esc(row.agent.name)}</b> asked for <b>${esc(RtaSchedule.requestText(req).slice(0, -1))}</b>${req.note ? ` · “${esc(req.note)}”` : ""}
        <small class="muted">${esc(fmtET(req.requested_at))}</small></span>
      <span class="rta-req-acts"><button class="small" data-decide="${req.id}" data-ok="1" type="button">Approve</button>
        <button class="small ghost" data-decide="${req.id}" type="button">Deny</button></span></div>` : ""}
    <div class="rta-edit-btns">
      <button class="small ${cur && cur.kind ? "ghost" : ""}" data-kind="USUAL" type="button">Usual shift</button>
      ${RTA_DAY_KINDS.map(k=>`<button class="small rta-k-${k.toLowerCase()} ${cur && cur.kind === k ? "rta-picked" : ""}" data-kind="${k}" type="button" title="${esc(RTA_KIND_TITLES[k])}">${k}</button>`).join("")}
    </div>
    <div class="rta-edit-hours">
      <label>Hours <input type="time" id="rtaStart" value="${esc(cur && cur.start_local || "")}"> to <input type="time" id="rtaEnd" value="${esc(cur && cur.end_local || "")}"></label>
      <button class="small" data-kind="HOURS" type="button">Save these hours</button>
      <span class="muted">Hours are ET. With RDOT or HDRDOT they are optional and show next to it.</span>
    </div>
    <div class="rta-edit-note">
      <label for="rtaNote">Note</label>
      <textarea id="rtaNote" rows="2" maxlength="300" placeholder="For example: training 2-3pm, covering for Nina">${esc(cur && cur.note || "")}</textarea>
      <button class="small" id="rtaNoteSave" type="button">Save note</button>
    </div>
    <div id="rtaEditMsg"></div>`;
  el("#rtaNoteSave").onclick = ()=> saveRtaNote(el("#rtaNoteSave"));
  el("#rtaEditClose").onclick = ()=>{ rtaEditing = null; renderRta(); };
  box.querySelectorAll("button[data-kind]").forEach(b=>{ b.onclick = ()=> saveRtaDay(b.dataset.kind, b); });
  wireRtaDecide(box, el("#rtaEditMsg"));
}

// The request form an RTA sees on their own day: what to ask for, an optional note, and their waiting request.
function renderRtaRequestForm(box, row, e){
  const s = rtaState, key = `${e.agentId}|${e.date}`, cur = s.changes[key], req = s.requests[key];
  const now = RtaSchedule.cellFor({ shell:row.shell, change:cur, date:e.date }).text;
  box.hidden = false;
  box.innerHTML = `
    <div class="rta-edit-head"><b>Request a change</b> · ${esc(ptoFmt(e.date, { weekday:"long", month:"short", day:"numeric" }))}
      <span class="muted">Now: ${esc(now)}</span>
      <button class="ghost small" id="rtaEditClose" type="button">Close</button></div>
    ${req ? `<div class="rta-req-box"><span>You asked for <b>${esc(RtaSchedule.requestText(req).slice(0, -1))}</b>${req.note ? ` · “${esc(req.note)}”` : ""}.
        Waiting for approval.</span>
      <span class="rta-req-acts"><button class="small ghost" id="rtaReqCancel" type="button">Cancel request</button></span></div>` : ""}
    <div class="rta-edit-note">
      <label for="rtaReqNote">Note (optional)</label>
      <textarea id="rtaReqNote" rows="2" maxlength="300" placeholder="For example: family trip, doctor's appointment"></textarea>
    </div>
    <p class="muted rta-req-hint">${req ? "Pick another option to replace your request:" : "Pick what you're asking for. It waits for approval before the schedule changes."}</p>
    <div class="rta-edit-btns">
      ${RTA_DAY_KINDS.map(k=>`<button class="small rta-k-${k.toLowerCase()}" data-ask="${k}" type="button" title="${esc(RTA_KIND_TITLES[k])}">${k}</button>`).join("")}
    </div>
    <div class="rta-edit-hours">
      <label>Hours <input type="time" id="rtaStart"> to <input type="time" id="rtaEnd"></label>
      <button class="small" data-ask="HOURS" type="button">Request these hours</button>
      <span class="muted">Hours are ET. With RDOT or HDRDOT they are optional.</span>
    </div>
    <div id="rtaEditMsg"></div>`;
  el("#rtaEditClose").onclick = ()=>{ rtaEditing = null; renderRta(); };
  const msg = el("#rtaEditMsg");
  box.querySelectorAll("button[data-ask]").forEach(b=>{ b.onclick = async ()=>{
    const kind = b.dataset.ask, start = el("#rtaStart").value, end = el("#rtaEnd").value;
    if(kind === "HOURS" && !(start && end)){ msg.innerHTML = `<div class="msg err">Pick a start and an end time.</div>`; return; }
    const withHours = kind === "HOURS" || ((kind === "RDOT" || kind === "HDRDOT") && start && end);
    b.disabled = true;
    const { error } = await sb.rpc("request_rta_day", { p_date:e.date, p_kind:kind, p_start: withHours ? start : null, p_end: withHours ? end : null,
      p_note: el("#rtaReqNote").value.trim() || null });
    b.disabled = false;
    if(error){ msg.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
    rtaNote(`<div class="msg good">Request sent for ${esc(ptoFmt(e.date, { weekday:"short", month:"short", day:"numeric" }))}. It shows on the schedule with a “?” until it's approved.</div>`);
    rtaEditing = null; loadRta();
  }; });
  if(el("#rtaReqCancel")) el("#rtaReqCancel").onclick = async ()=>{
    const { error } = await sb.rpc("cancel_rta_request", { p_id:req.id });
    if(error){ msg.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
    rtaEditing = null; loadRta();
  };
}

// Approve / Deny buttons (data-decide="<request id>", data-ok on Approve) for "rta" admins.
function wireRtaDecide(root, msgEl){
  root.querySelectorAll("button[data-decide]").forEach(b=>{ b.onclick = async ()=>{
    const approve = !!b.dataset.ok;
    const note = approve ? null : prompt("Deny this request? You can add a reason (optional):", "");
    if(!approve && note === null) return;
    b.disabled = true;
    const { error } = await sb.rpc("decide_rta_request", { p_id:Number(b.dataset.decide), p_approve:approve, p_note:note || null });
    b.disabled = false;
    if(error){ if(msgEl) msgEl.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
    rtaEditing = null; loadRta();
  }; });
}

// Under the grid: every waiting request ("rta" admins, with Approve / Deny), or your own recent requests.
async function loadRtaRequests(){
  const box = el("#rtaRequests");
  if(!box || !rtaState || !rtaState.requestsOn) return;
  const approver = can("rta"), mine = rtaState.rows.find(rtaIsMine);
  if(!approver && !mine){ box.hidden = true; return; }
  let q = sb.from("rta_requests").select("id,agent_id,date,kind,start_local,end_local,note,status,requested_at,decided_by,decided_at,decision_note");
  q = approver ? q.eq("status", "pending").order("date") : q.eq("agent_id", mine.agent.id).order("requested_at", { ascending:false }).limit(15);
  const { data, error } = await q;
  if(!el("#rtaRequests")) return;
  const names = Object.fromEntries(rtaState.members.map(m=>[m.id, m.name]));
  const day = d => ptoFmt(d, { weekday:"short", month:"short", day:"numeric" });
  const ask = r => esc(RtaSchedule.requestText(r).slice(0, -1));
  const STATUS = { pending:["warn", "Waiting"], approved:["ok", "Approved"], denied:["err", "Denied"], cancelled:["muted", "Cancelled"] };
  box.hidden = false;
  box.innerHTML = error ? `<div class="msg err">${esc(error.message)}</div>`
    : approver ? `<h2>Requests waiting${data.length ? ` <span class="rta-req-count">${data.length}</span>` : ""}</h2>
      ${!data.length ? `<p class="muted">No requests waiting.</p>` : `<ul class="rta-req-list">${data.map(r=>`<li>
        <span><b>${esc(names[r.agent_id] || "Someone")}</b> · ${esc(day(r.date))} · asked for <b>${ask(r)}</b>${r.note ? ` · “${esc(r.note)}”` : ""}
          <small class="muted">${esc(fmtET(r.requested_at))}</small></span>
        <span class="rta-req-acts"><button class="small" data-decide="${r.id}" data-ok="1" type="button">Approve</button>
          <button class="small ghost" data-decide="${r.id}" type="button">Deny</button></span></li>`).join("")}</ul>`}<div id="rtaReqMsg"></div>`
    : `<h2>Your requests</h2>${!data.length ? `<p class="muted">You haven't requested any changes yet. Click one of your days above.</p>`
      : `<ul class="rta-req-list">${data.map(r=>`<li>
        <span>${esc(day(r.date))} · <b>${ask(r)}</b>${r.note ? ` · “${esc(r.note)}”` : ""}${r.decision_note ? ` <small class="muted">Reason: ${esc(r.decision_note)}</small>` : ""}</span>
        <span class="pend-badge ${STATUS[r.status][0]}">${STATUS[r.status][1]}</span></li>`).join("")}</ul>`}`;
  if(approver) wireRtaDecide(box, el("#rtaReqMsg"));
}

async function saveRtaDay(kind, btn){
  const e = rtaEditing, msg = el("#rtaEditMsg");
  if(!e) return;
  const start = el("#rtaStart").value, end = el("#rtaEnd").value, key = `${e.agentId}|${e.date}`;
  if(kind === "HOURS" && !(start && end)){ msg.innerHTML = `<div class="msg err">Pick a start and an end time.</div>`; return; }
  btn.disabled = true;
  let error;
  const note = ((rtaState.changes[key] || {}).note || "").trim() || null;   // a note stays whatever the day is set to
  if(kind === "USUAL" && !note){
    ({ error } = await sb.from("rta_day_changes").delete().eq("agent_id", e.agentId).eq("date", e.date));
    if(!error) delete rtaState.changes[key];
  } else {
    const k = kind === "USUAL" ? null : kind;
    const withHours = k === "HOURS" || ((k === "RDOT" || k === "HDRDOT") && start && end);
    const row = { agent_id:e.agentId, date:e.date, kind:k, start_local: withHours ? start : null, end_local: withHours ? end : null, note,
      updated_by:(currentUser.email || "").toLowerCase(), updated_at:new Date().toISOString() };
    ({ error } = await sb.from("rta_day_changes").upsert(row, { onConflict:"agent_id,date" }));
    if(!error) rtaState.changes[key] = row;
  }
  btn.disabled = false;
  if(error){ msg.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
  renderRta();
}

// Saves the note for the open day, keeping what the day is set to. Clearing the note on a usual day
// removes the row.
async function saveRtaNote(btn){
  const e = rtaEditing, msg = el("#rtaEditMsg");
  if(!e) return;
  const key = `${e.agentId}|${e.date}`, cur = rtaState.changes[key], note = el("#rtaNote").value.trim() || null;
  if(!cur && !note) return;
  btn.disabled = true;
  let error;
  if(!note && !(cur && cur.kind)){
    ({ error } = await sb.from("rta_day_changes").delete().eq("agent_id", e.agentId).eq("date", e.date));
    if(!error) delete rtaState.changes[key];
  } else {
    const row = { agent_id:e.agentId, date:e.date, kind: cur ? cur.kind : null, start_local: cur ? cur.start_local : null, end_local: cur ? cur.end_local : null,
      note, updated_by:(currentUser.email || "").toLowerCase(), updated_at:new Date().toISOString() };
    ({ error } = await sb.from("rta_day_changes").upsert(row, { onConflict:"agent_id,date" }));
    if(!error) rtaState.changes[key] = row;
  }
  btn.disabled = false;
  if(error){ msg.innerHTML = `<div class="msg err">${esc(/kind_check|kind_or_note|not-null/.test(error.message) ? "Run the updated supabase/rta.sql in Supabase first." : error.message)}</div>`; return; }
  renderRta();
}

// Adding people to the RTA group, and the links to its tabs (rta holders only).
function wireRtaTeam(){
  const input = el("#rtaFind"), box = el("#rtaFound"), msgEl = el("#rtaTeamMsg");
  const openTab = tab => { currentLob = RTA_LOB; try{ localStorage.setItem(LOB_KEY, RTA_LOB); }catch{} adminTab = tab; renderAdmin(); };
  el("#rtaToShells").onclick = ()=> openTab("shifts");
  el("#rtaToResults").onclick = ()=> openTab("results");
  let timer = null;
  const clean = ()=> input.value.trim().replace(/[,()*]/g, " ").trim();
  const search = async ()=>{
    const q = clean();
    if(q.length < 2){ box.innerHTML = ""; return; }
    const { data: found, error } = await sb.from("agents").select("id,name,email,lob,excluded")
      .or(`name.ilike.*${q}*,email.ilike.*${q}*`).order("name").limit(30);
    if(clean() !== q) return;
    if(error){ box.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
    const data = found.filter(x=>!(x.lob === RTA_LOB && !x.excluded)).slice(0, 15);
    box.innerHTML = !data.length ? `<p class="muted">Nobody found. People appear here after a sync from Assembled.</p>`
      : `<table><tbody>${data.map(x=>`<tr><td><b>${esc(x.name)}</b><div class="muted">${esc(x.email)}</div></td>
          <td class="muted">${x.lob === RTA_LOB ? "taken out of the RTA group" : `now in ${esc(x.lob || "no LOB")}${x.excluded ? " (not bidding)" : ""}`}</td>
          <td style="text-align:right"><button class="small" data-rta-add="${x.id}" type="button">${x.lob === RTA_LOB ? "Add back" : "Add"}</button></td></tr>`).join("")}</tbody></table>`;
    box.querySelectorAll("[data-rta-add]").forEach(b=>{ b.onclick = async ()=>{
      const person = data.find(x=>x.id === Number(b.dataset.rtaAdd));
      // Rows left in their old LOB would be locked to RTA admins once they move, so they must be cleared first.
      if(person.lob !== RTA_LOB){
        const counts = await Promise.all(["assignments", "manual_assignments", "bids2"].map(t=>
          sb.from(t).select("agent_id", { count:"exact", head:true }).eq("agent_id", person.id)));
        const failed = counts.find(c=>c.error);
        if(failed){ msgEl.innerHTML = `<div class="msg err">Could not check ${esc(person.name)}'s shifts and rankings: ${esc(failed.error.message)}</div>`; return; }
        const [asg, man, bids] = counts.map(c=>c.count || 0);
        if(asg || man || bids){
          const what = [asg && "an assigned shift", man && "a manual assignment", bids && "saved rankings"].filter(Boolean).join(", ");
          msgEl.innerHTML = `<div class="msg err">${esc(person.name)} has ${esc(what)} in ${esc(person.lob || "their LOB")}. Clear that there first if they should be in the RTA group.</div>`;
          return;
        }
      }
      const change = person.lob === RTA_LOB ? { excluded:false, lob_locked:true }
        : { lob:RTA_LOB, excluded:false, lob_locked:true, rank:null, accommodation:false, accommodation_tier:null };
      b.disabled = true;
      const { data: done, error: e } = await sb.from("agents").update(change).eq("id", person.id).select("id");
      if(e || !done?.length){ b.disabled = false; msgEl.innerHTML = `<div class="msg err">${esc(e ? e.message : `${person.name} could not be added.`)}</div>`; return; }
      msgEl.innerHTML = `<div class="msg good">${esc(person.name)} is in the RTA group.</div>`;
      input.value = ""; box.innerHTML = "";
      loadRta();
    }; });
  };
  input.oninput = ()=>{ clearTimeout(timer); timer = setTimeout(search, 250); };
}

// ---------------------------------------------------------------- PTO CAPACITY
// Per LOB, per day of one Monday-to-Sunday week (ET): slots allowed (threshold % of the agents
// scheduled that day, rounded up), agents with PTO in Assembled that day, and slots left. The panel on the
// right lists who is on PTO, filtered by LOB, date and name; clicking a day card filters to that day.
let ptoWeek = null, ptoData = null;
const ptoFilter = { lob:"", date:"", q:"" };
const PTO_LOB_TONE = { "Sales":"cobalt", "Support":"teal", "Service Recovery":"coral" };
const ymdUTC = d => d.toISOString().slice(0, 10);
const ptoAddDays = (date, n) => { const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return ymdUTC(d); };
const ptoToday = () => { const p = etParts(Date.now()); return `${p.year}-${p.month}-${p.day}`; };
const ptoMonday = date => ptoAddDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
const ptoFmt = (date, opts) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { timeZone:"UTC", ...opts });
const ptoPlural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const ptoTone = lob => `var(--c-${PTO_LOB_TONE[lob] || "slate"})`;
const ptoTag = lob => `<span class="pto-tag" style="--lobc:${ptoTone(lob)}">${esc(lob)}</span>`;

// ---- Week bar shared by PTO Capacity and Shrinkage: previous/next week, a collapsible calendar
// to jump to any week, a Refresh button, and an automatic refresh every 10 minutes while the page
// is open and visible (a background tab catches up within a minute of coming back).
const WF_AUTO_REFRESH_MS = 10 * 60 * 1000;
let wfTimer = null, wfLast = 0;
const ICON_CAL = `<svg class="wk-ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>`;
const ICON_REFRESH = `<svg class="wk-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v5h-5"/></svg>`;
const wkMonthAdd = (first, n) => { const d = new Date(`${first}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return ymdUTC(d); };

function weekBarHtml(p){
  return `
    <div class="pto-bar">
      <button class="ghost small" id="${p}Prev" type="button">&lsaquo; Previous week</button>
      <div class="wk-pick">
        <button class="wk-calbtn" id="${p}Cal" type="button" aria-expanded="false" aria-controls="${p}CalPop" title="Pick a week from the calendar">
          ${ICON_CAL}<span class="pto-week" id="${p}WeekLabel"></span><i class="wk-caret" aria-hidden="true"></i></button>
        <div class="wk-cal" id="${p}CalPop" role="dialog" aria-label="Pick a week" hidden></div>
      </div>
      <button class="ghost small" id="${p}Next" type="button">Next week &rsaquo;</button>
      <button class="ghost small" id="${p}This" type="button">This week</button>
      <span id="${p}Msg"></span>
      <span class="wk-refresh">
        <span class="wk-updated" id="${p}Updated" title="Refreshes automatically every 10 minutes"></span>
        <button class="ghost small" id="${p}Refresh" type="button" title="Reload from Assembled now (it also refreshes every 10 minutes)">${ICON_REFRESH}Refresh</button>
      </span>
    </div>`;
}

// Records a successful load: the "Updated" time in the bar, and the clock for the auto refresh.
function wfStamp(p){
  wfLast = Date.now();
  const u = el(`#${p}Updated`);
  if(u) u.textContent = `Updated ${new Date().toLocaleTimeString([], { hour:"numeric", minute:"2-digit" })} · auto every 10 min`;
}

// p: id prefix; getWeek/go: the page's week; reload: reloads the week; alive: is the page still shown.
function wireWeekBar({ p, getWeek, go, reload, alive }){
  const btn = el(`#${p}Cal`), pop = el(`#${p}CalPop`);
  let month = null;                          // "YYYY-MM-01" shown in the calendar
  const close = ()=>{ pop.hidden = true; btn.setAttribute("aria-expanded", "false"); };
  const draw = ()=>{
    const today = ptoToday(), thisWeek = ptoMonday(today), sel = getWeek(), ym = month.slice(0, 7), next = wkMonthAdd(month, 1);
    let rows = "";
    for(let w = ptoMonday(month); w < next; w = ptoAddDays(w, 7)){
      const days = [0, 1, 2, 3, 4, 5, 6].map(i => ptoAddDays(w, i));
      rows += `<button type="button" class="wk-row ${w === sel ? "sel" : ""} ${w === thisWeek ? "now" : ""}" data-week="${w}"
                 aria-label="Week of ${esc(ptoFmt(w, { month:"long", day:"numeric", year:"numeric" }))}">${days.map(d =>
        `<span class="${d.slice(0, 7) !== ym ? "out" : ""} ${d === today ? "today" : ""}">${Number(d.slice(8))}</span>`).join("")}</button>`;
    }
    pop.innerHTML = `
      <div class="wk-cal-head">
        <button class="ghost small" type="button" data-m="-1" aria-label="Previous month">&lsaquo;</button>
        <b>${esc(ptoFmt(month, { month:"long", year:"numeric" }))}</b>
        <button class="ghost small" type="button" data-m="1" aria-label="Next month">&rsaquo;</button>
      </div>
      <div class="wk-dows">${["Mo","Tu","We","Th","Fr","Sa","Su"].map(d => `<span>${d}</span>`).join("")}</div>
      ${rows}
      <div class="wk-cal-foot"><span>Pick any day to open its week</span><button class="ghost small" type="button" data-now>This week</button></div>`;
    pop.querySelectorAll("[data-m]").forEach(b => b.onclick = ()=>{ month = wkMonthAdd(month, Number(b.dataset.m)); draw(); });
    pop.querySelectorAll(".wk-row").forEach(b => b.onclick = ()=>{ close(); if(b.dataset.week !== getWeek()) go(b.dataset.week); });
    pop.querySelector("[data-now]").onclick = ()=>{ close(); if(thisWeek !== getWeek()) go(thisWeek); };
  };
  btn.onclick = ()=>{
    if(!pop.hidden) return close();
    month = getWeek().slice(0, 8) + "01"; draw();
    pop.hidden = false; btn.setAttribute("aria-expanded", "true");
    (pop.querySelector(".wk-row.sel") || pop.querySelector(".wk-row")).focus();
  };
  pop.addEventListener("click", e => e.stopPropagation());   // month arrows redraw the calendar; keep it open
  pop.addEventListener("keydown", e => { if(e.key === "Escape"){ close(); btn.focus(); } });

  const refresh = async ()=>{
    const b = el(`#${p}Refresh`);
    if(!b || b.disabled) return;
    wfLast = Date.now();                     // a failed load waits 10 minutes too, rather than retrying every minute
    b.disabled = true; b.classList.add("busy");
    try{ await reload(); }
    finally{ const b2 = el(`#${p}Refresh`); if(b2){ b2.disabled = false; b2.classList.remove("busy"); } }
  };
  el(`#${p}Refresh`).onclick = refresh;
  clearInterval(wfTimer);
  wfTimer = setInterval(()=>{
    if(!alive()){ clearInterval(wfTimer); wfTimer = null; return; }
    if(document.hidden || Date.now() - wfLast < WF_AUTO_REFRESH_MS) return;
    if(document.activeElement && document.activeElement.closest(".pto-threshold")) return;   // don't wipe a threshold being typed
    refresh();
  }, 60 * 1000);
}
// One listener for every page: a click outside an open calendar closes it.
document.addEventListener("click", e => {
  document.querySelectorAll(".wk-cal:not([hidden])").forEach(pop => {
    if(!pop.parentElement.contains(e.target)){ pop.hidden = true; pop.parentElement.querySelector(".wk-calbtn")?.setAttribute("aria-expanded", "false"); }
  });
});

async function adminPto(){
  if(!ptoWeek) ptoWeek = ptoMonday(ptoToday());
  el("#panel").innerHTML = `
    ${weekBarHtml("pto")}
    <div class="pto-main" id="ptoLobs"><div class="card"><p class="muted">Loading PTO from Assembled…</p></div></div>
    <aside class="card pto-side">
      <h2>Agents on PTO <span class="pto-count" id="ptoCount"></span></h2>
      <div class="pto-filters">
        <select id="ptoFLob" aria-label="LOB"></select>
        <select id="ptoFDate" aria-label="Date"></select>
        <input type="search" id="ptoFQ" placeholder="Search by name" aria-label="Search by name">
        <button class="ghost small" id="ptoFClear" type="button">Clear filters</button>
      </div>
      <div id="ptoList" class="pto-list"></div>
    </aside>
    ${pendCardHtml()}`;
  const go = week => { ptoWeek = week; ptoFilter.date = ""; loadPto(); loadPending(); };
  el("#ptoPrev").onclick = ()=> go(ptoAddDays(ptoWeek, -7));
  el("#ptoNext").onclick = ()=> go(ptoAddDays(ptoWeek, 7));
  el("#ptoThis").onclick = ()=> go(ptoMonday(ptoToday()));
  wireWeekBar({ p:"pto", getWeek: ()=> ptoWeek, go, reload: ()=> Promise.all([loadPto(), loadPending(true)]), alive: ()=> !!el("#ptoLobs") });
  wirePendCard();
  el("#ptoFLob").onchange = e=>{ ptoFilter.lob = e.target.value; ptoRefreshFilters(); };
  el("#ptoFDate").onchange = e=>{ ptoFilter.date = e.target.value; ptoRefreshFilters(); };
  el("#ptoFQ").value = ptoFilter.q;
  el("#ptoFQ").oninput = e=>{ ptoFilter.q = e.target.value; renderPtoList(); };
  el("#ptoFClear").onclick = ()=>{ Object.assign(ptoFilter, { lob:"", date:"", q:"" }); el("#ptoFQ").value = ""; ptoRefreshFilters(); };
  loadPto();
  if(pendData) renderPending();          // show the last load right away, then refresh it
  loadPending(true);
}

async function loadPto(){
  const sunday = ptoAddDays(ptoWeek, 6);
  el("#ptoWeekLabel").innerHTML = `Week of <b>${esc(ptoFmt(ptoWeek, { month:"short", day:"numeric" }))} – ${esc(ptoFmt(sunday, { month:"short", day:"numeric", year:"numeric" }))}</b>`;
  el("#ptoThis").disabled = ptoWeek === ptoMonday(ptoToday());
  el("#ptoList").innerHTML = `<p class="muted">Loading…</p>`;
  el("#ptoCount").textContent = "";
  const week = ptoWeek;
  let data;
  try{ data = await authedFetch("/api/workforce", { method:"POST", body: JSON.stringify({ action:"week", weekStart: week }) }); }
  catch(err){ el("#ptoLobs").innerHTML = `<div class="msg err">${esc(err.message)}</div>`; el("#ptoList").innerHTML = ""; return; }
  if(week !== ptoWeek || !el("#ptoLobs")) return;     // the week changed (or the page was left) while loading
  ptoData = data;
  wfStamp("pto");
  const today = ptoToday();
  el("#ptoLobs").innerHTML = data.lobs.map(l => {
    const booked = l.days.reduce((n, d) => n + d.onPto.length, 0), capacity = l.days.reduce((n, d) => n + d.allowed, 0);
    const overDays = l.days.filter(d => d.onPto.length > d.allowed).length;
    return `
    <section class="card pto-lob" data-lob="${esc(l.lob)}" style="--lobc:${ptoTone(l.lob)}">
      <div class="pto-head">
        <h2>${esc(l.lob)}</h2>
        <span class="pto-math">${ptoPlural(l.weekScheduled, "agent")} scheduled this week · <b>${l.percent}% of each day's scheduled agents</b>, rounded up
          · ${booked} of ${capacity} slots used this week${overDays ? ` · <span class="pto-over-txt">over on ${ptoPlural(overDays, "day")}</span>` : ""}</span>
        <form class="pto-threshold">
          <label>Threshold <input type="number" min="0" max="100" step="0.5" value="${l.percent}" ${data.canEdit ? "" : `disabled title="Needs the Manage admins permission"`}> %</label>
          <button class="small" type="submit" ${data.canEdit ? "" : "disabled"}>Save</button>
        </form>
      </div>
      <div class="pto-days">${l.days.map(d => {
        const on = d.onPto.length, left = d.allowed - on, exact = Number(d.exact.toFixed(2)), cov = d.coverage.length;
        const state = left < 0 ? "over" : left === 0 ? "full" : "open";
        const fill = d.allowed ? Math.min(100, on / d.allowed * 100) : (on ? 100 : 0);
        return `
        <div class="pto-day ${state} ${d.date === today ? "today" : ""} ${d.date < today ? "past" : ""}" data-date="${d.date}" role="button" tabindex="0"
             title="${d.scheduled} scheduled × ${l.percent}% = ${exact}${exact === d.baseAllowed ? "" : `, rounded up to ${d.baseAllowed}`}${cov ? `, + ${cov} PTO coverage = ${d.allowed} allowed` : ""}. ${on ? `Click to show the ${ptoPlural(on, "agent")} on PTO.` : "No one on PTO."}">
          <div class="pto-dow"><b>${esc(ptoFmt(d.date, { weekday:"short" }))}</b> ${esc(ptoFmt(d.date, { month:"short", day:"numeric" }))}${d.date === today ? `<em>Today</em>` : ""}</div>
          <div class="pto-left"><b>${left < 0 ? -left : left}</b><span>${left < 0 ? "over" : left === 1 ? "slot left" : "slots left"}</span>${cov ? `<i class="pto-cov">+${cov} covered</i>` : ""}</div>
          <div class="pto-meter"><i style="width:${fill}%"></i></div>
          <div class="pto-nums">Allowed <b>${d.allowed}</b> · On PTO <b>${on}</b></div>
          <div class="pto-nums">of <b>${d.scheduled}</b> scheduled</div>
        </div>`;
      }).join("")}</div>
    </section>`;
  }).join("");
  // A day card filters the list to that LOB and day; clicking it again clears the filter.
  el("#ptoLobs").querySelectorAll(".pto-day").forEach(t => {
    const pick = ()=>{
      const lob = t.closest(".pto-lob").dataset.lob, date = t.dataset.date;
      const same = ptoFilter.lob === lob && ptoFilter.date === date;
      Object.assign(ptoFilter, same ? { lob:"", date:"" } : { lob, date });
      ptoRefreshFilters();
    };
    t.onclick = pick;
    t.onkeydown = e=>{ if(e.key === "Enter" || e.key === " "){ e.preventDefault(); pick(); } };
  });
  el("#ptoLobs").querySelectorAll(".pto-threshold").forEach(f => f.onsubmit = async e => {
    e.preventDefault();
    const lob = f.closest(".pto-lob").dataset.lob, percent = Number(f.querySelector("input").value);
    f.querySelector("button").disabled = true;
    try{
      await authedFetch("/api/workforce", { method:"POST", body: JSON.stringify({ action:"threshold", lob, percent }) });
      el("#ptoMsg").innerHTML = `<span class="pill ok">${esc(lob)} threshold saved: ${percent}%</span>`;
      loadPto();
    }catch(err){
      el("#ptoMsg").innerHTML = `<span class="pill err">${esc(err.message)}</span>`;
      f.querySelector("button").disabled = false;
    }
  });
  ptoRefreshFilters();
}

// Fills the LOB and date dropdowns from the loaded week, then redraws the list and the card highlight.
function ptoRefreshFilters(){
  if(!ptoData) return;
  const dates = ptoData.lobs[0] ? ptoData.lobs[0].days.map(d => d.date) : [];
  if(ptoFilter.date && !dates.includes(ptoFilter.date)) ptoFilter.date = "";
  el("#ptoFLob").innerHTML = `<option value="">All LOBs</option>` + ptoData.lobs.map(l =>
    `<option value="${esc(l.lob)}" ${l.lob === ptoFilter.lob ? "selected" : ""}>${esc(l.lob)}</option>`).join("");
  el("#ptoFDate").innerHTML = `<option value="">Whole week</option>` + dates.map(d =>
    `<option value="${d}" ${d === ptoFilter.date ? "selected" : ""}>${esc(ptoFmt(d, { weekday:"short", month:"short", day:"numeric" }))}</option>`).join("");
  el("#ptoLobs").querySelectorAll(".pto-day").forEach(t =>
    t.classList.toggle("sel", t.closest(".pto-lob").dataset.lob === ptoFilter.lob && t.dataset.date === ptoFilter.date));
  renderPtoList();
}

function renderPtoList(){
  if(!ptoData) return;
  const q = ptoFilter.q.trim().toLowerCase(), hit = (...names) => !q || names.some(n => String(n || "").toLowerCase().includes(q));
  const rows = [];        // { lob, date, name, coveredBy } for PTO; { lob, date, coverage:{ by, note } } for unmatched coverage
  for(const l of ptoData.lobs){
    if(ptoFilter.lob && l.lob !== ptoFilter.lob) continue;
    for(const d of l.days){
      if(ptoFilter.date && d.date !== ptoFilter.date) continue;
      for(const name of d.onPto) if(hit(name, d.covered[name])) rows.push({ lob:l.lob, date:d.date, name, coveredBy:d.covered[name] });
      for(const c of d.coverage) if(!c.covers && hit(c.by, c.note)) rows.push({ lob:l.lob, date:d.date, name:c.by, coverage:c });
    }
  }
  const pto = rows.filter(r => !r.coverage);
  const people = new Set(pto.map(r => r.lob + "|" + r.name)).size, covered = pto.filter(r => r.coveredBy).length;
  el("#ptoCount").textContent = pto.length ? `${ptoPlural(people, "agent")} · ${ptoPlural(pto.length, "day")}${covered ? ` · ${covered} covered` : ""}` : "";
  if(!rows.length){ el("#ptoList").innerHTML = `<p class="muted pto-empty">No one is on PTO for these filters.</p>`; return; }
  const byDate = {};
  for(const r of rows) (byDate[r.date] ||= []).push(r);
  el("#ptoList").innerHTML = Object.keys(byDate).sort().map(date => {
    const list = byDate[date].sort((a, b) => !!a.coverage - !!b.coverage || a.lob.localeCompare(b.lob) || a.name.localeCompare(b.name));
    return `<div class="pto-group">
      <h3>${esc(ptoFmt(date, { weekday:"long", month:"short", day:"numeric" }))}<span>${list.filter(r => !r.coverage).length}</span></h3>
      <ul>${list.map(r => r.coverage ? `
        <li class="pto-covrow" title="This PTO Coverage adds a slot, but its note does not name anyone on PTO that day.">
          <span class="pto-name"><span class="pto-covlbl">PTO Coverage</span> by ${esc(r.name)}<small>${esc(r.coverage.note || "No note")}</small></span>${ptoTag(r.lob)}</li>` : `
        <li><span class="pto-name">${esc(r.name)}${r.coveredBy ? `<small class="pto-covby">Covered by ${esc(r.coveredBy)}</small>` : ""}</span>${ptoTag(r.lob)}</li>`).join("")}</ul>
    </div>`;
  }).join("");
}

// ---------------------------------------------------------------- PENDING PTO (under PTO Capacity)
// The PTO requests still pending in Assembled that touch the week PTO Capacity shows, oldest filed first
// (first filed, first served), each with the agent's PTO credits (Remaining VL hours in Zoho), whether it
// fits the LOB's PTO limit, and a suggestion: approve when the credits cover it and it fits, a warning when
// they don't. Requests are still approved in Assembled, then Zoho (Assembled's API can't approve or deny).
// The rows come from lib/pendingPto.js, which checks the next 45 days plus the week shown, so a week inside
// those 45 days is filtered here without asking the server again.
let pendData = null, pendSeq = 0;
const pendFilter = { lob:"", q:"", show:"" };
const pendHrs = h => `${Number(Number(h).toFixed(2))} h`;
const pendEt = (t, opts) => new Date(t * 1000).toLocaleString("en-US", { timeZone:"America/New_York", ...opts });
const pendWeekDates = week => [0, 1, 2, 3, 4, 5, 6].map(i => ptoAddDays(week, i));
const pendHasWeek = week => !!pendData && pendWeekDates(week).every(d => pendData.dates.includes(d));
const PEND_LOADING = `<p class="muted">Loading pending PTO requests from Assembled and PTO credits from Zoho… this takes about 15 seconds.</p>`;

function pendCardHtml(){
  return `
    <section class="card pend-card" id="pendCard">
      <div class="pend-head">
        <h2>Pending requests touching this week <span class="pto-count" id="pendCount"></span></h2>
        <div class="pend-bar">
          <select id="pendLob" aria-label="LOB"><option value="">All LOBs</option></select>
          <select id="pendShow" aria-label="Suggestion">
            <option value="">All suggestions</option><option value="approve">Approve</option><option value="warn">Warnings</option><option value="check">Check by hand</option>
          </select>
          <input type="search" id="pendQ" placeholder="Search by name or email" aria-label="Search by name or email">
        </div>
      </div>
      <div id="pendZoho"></div>
      <div id="pendTable">${PEND_LOADING}</div>
      <p class="muted pend-note"><b>PTO credits</b> are the agent's Remaining VL hours in Zoho (Attendance app &gt; Leave Credits). A request needs the agent's paid hours on each day it covers (their shift that day minus the 1 hour lunch), or less for a part day, and an agent's earlier pending requests use their hours first.
        <b>Capacity check</b> uses the numbers above: approved PTO takes each day's slots first, then pending requests take what is left in the order they were filed.
        <b>Suggestion</b>: Approve when the credits cover the request and it fits; a warning when the credits are short or a day is over the limit. Approve or deny in Assembled, then Zoho.</p>
    </section>`;
}

function wirePendCard(){
  el("#pendLob").onchange = e=>{ pendFilter.lob = e.target.value; renderPending(); };
  el("#pendShow").value = pendFilter.show;
  el("#pendShow").onchange = e=>{ pendFilter.show = e.target.value; renderPending(); };
  el("#pendQ").value = pendFilter.q;
  el("#pendQ").oninput = e=>{ pendFilter.q = e.target.value; renderPending(); };
}

// Loads the pending requests for the week shown, unless the last load already covers it (force: reload anyway).
async function loadPending(force = false){
  const week = ptoWeek;
  if(!force && pendHasWeek(week)){ renderPending(); return; }
  if(!pendHasWeek(week)) el("#pendTable").innerHTML = PEND_LOADING;
  const seq = ++pendSeq;
  let data;
  try{ data = await authedFetch("/api/workforce", { method:"POST", body: JSON.stringify({ report:"pending", weekStart: week }) }); }
  catch(err){
    if(seq === pendSeq && el("#pendTable")) el("#pendTable").innerHTML = `<div class="msg err">Could not load pending PTO: ${esc(err.message)}</div>`;
    return;
  }
  if(seq !== pendSeq || !el("#pendTable")) return;   // a newer load started, or the page was left, while loading
  data.dates = data.dates || [];
  pendData = data;
  if(week === ptoWeek || pendHasWeek(ptoWeek)) renderPending();
}

function renderPending(){
  if(!pendData || !el("#pendTable")) return;
  const d = pendData, week = pendWeekDates(ptoWeek);
  if(!pendHasWeek(ptoWeek)){ el("#pendTable").innerHTML = PEND_LOADING; return; }
  const inWeek = d.rows.filter(r => r.days.some(x => week.includes(x.date)));
  const lobs = [...new Set(inWeek.map(r => r.lob))].sort((a, b) => (a === "") - (b === "") || a.localeCompare(b));
  if(pendFilter.lob && !lobs.includes(pendFilter.lob === "-" ? "" : pendFilter.lob)) pendFilter.lob = "";
  el("#pendLob").innerHTML = `<option value="">All LOBs</option>` + lobs.map(l =>
    `<option value="${esc(l || "-")}" ${(l || "-") === pendFilter.lob ? "selected" : ""}>${esc(l || "Other teams")}</option>`).join("");
  el("#pendZoho").innerHTML = d.zoho.state === "ok" ? "" : `<div class="msg warn">PTO credits can't be shown yet: ${esc(d.zoho.message)}</div>`;
  const q = pendFilter.q.trim().toLowerCase();
  const rows = inWeek.filter(r => (!pendFilter.lob || (r.lob || "-") === pendFilter.lob)
    && (!pendFilter.show || r.suggestion.action === pendFilter.show)
    && (!q || r.name.toLowerCase().includes(q) || String(r.email || "").toLowerCase().includes(q)));
  // By day (the request's first day in this week), then first filed first, to work through PTO day by day.
  const firstDay = r => r.days.map(x => x.date).filter(x => week.includes(x)).sort()[0];
  const filed = v => typeof v === "number" ? v * 1000 : (Date.parse(v) || 0);
  rows.sort((a, b) => firstDay(a).localeCompare(firstDay(b)) || filed(a.filedAt) - filed(b.filedAt));
  const n = a => inWeek.filter(r => r.suggestion.action === a).length;
  el("#pendCount").textContent = inWeek.length
    ? `${ptoPlural(inWeek.length, "request")} · ${n("approve")} approve · ${n("warn")} ${n("warn") === 1 ? "warning" : "warnings"}${n("check") ? ` · ${n("check")} to check` : ""}${rows.length !== inWeek.length ? ` · showing ${rows.length}` : ""}`
    : "";
  if(!rows.length){
    el("#pendTable").innerHTML = `<p class="muted pto-empty">${inWeek.length ? "No requests for these filters." : "No PTO requests are pending for this week."}</p>`;
    return;
  }
  el("#pendTable").innerHTML = `<div class="pend-scroll"><table class="pend-table"><thead><tr>
      <th>Agent</th><th>LOB</th><th>Type</th><th>Requested</th><th>Dates</th><th>PTO credits</th><th>Capacity check</th><th>Suggestion</th></tr></thead><tbody>
    ${rows.map(r => `<tr class="pend-${r.suggestion.action}">
      <td><b>${esc(r.name)}</b>${r.email ? `<small>${esc(r.email)}</small>` : ""}</td>
      <td>${r.lob ? esc(r.lob) : `<span class="muted">Other team</span>`}</td>
      <td>PTO${r.reason ? `<small>“${esc(r.reason)}”</small>` : ""}</td>
      <td class="pend-mono">${esc(pendEt(r.filedAt, { month:"short", day:"numeric", hour:"numeric", minute:"2-digit" }))}</td>
      <td class="pend-mono">${pendDates(r)}</td>
      <td>${pendCredits(r, d.zoho.state)}</td>
      <td>${pendCapacity(r)}</td>
      <td>${pendSuggestion(r.suggestion)}</td>
    </tr>`).join("")}</tbody></table></div>`;
}

// "Dec 14", "Dec 14 – Dec 15", or a part day with its ET times.
function pendDates(r){
  const day = x => ptoFmt(x, { month:"short", day:"numeric" });
  const first = r.days[0].date, last = r.days[r.days.length - 1].date;
  if(first === last && r.end - r.start < 86400){
    const t = x => pendEt(x, { hour:"numeric", minute:"2-digit" });
    return `${esc(day(first))}<small>${esc(t(r.start))} – ${esc(t(r.end))} ET</small>`;
  }
  return first === last ? esc(day(first)) : `${esc(day(first))} – ${esc(day(last))}`;
}

function pendCredits(r, zohoState){
  const assumed = r.hoursAssumed ? `<small>No shift found: 8 h a day assumed</small>` : "";
  const need = `<small>Needs ${esc(pendHrs(r.hoursNeeded))}</small>`;
  if(r.vl.state === "off") return `<span class="muted">${zohoState === "ok" ? "—" : "Not available"}</span>${need}${assumed}`;
  if(r.vl.state === "nomatch") return `<span class="muted">No Zoho match</span>${need}${assumed}`;
  const short = r.vl.state === "short", left = Math.max(0, r.vl.left);
  const earlier = r.vl.earlier ? `<small>${esc(pendHrs(r.vl.earlier))} used by their earlier pending requests</small>` : "";
  return `<b class="${short ? "pend-short" : ""}">${esc(pendHrs(left))} left</b>`
    + `<small>Needs ${esc(pendHrs(r.hoursNeeded))}${short ? ` · <b class="pend-short">${esc(pendHrs(r.hoursNeeded - left))} short</b>` : ""}</small>${earlier}${assumed}`;
}

const PEND_DAY_TEXT = { rest:"rest day", already:"PTO already approved", noschedule:"no schedule yet", nolimit:"no limit" };
function pendCapacity(r){
  const detail = r.days.length > 1 ? `<small>${r.days.map(x => `${esc(ptoFmt(x.date, { month:"short", day:"numeric" }))}: ${x.position
    ? `${x.position} of ${x.allowed}${x.status === "over" ? ` <b class="pend-short">over</b>` : ""}` : esc(PEND_DAY_TEXT[x.status] || x.status)}`).join("<br>")}</small>` : "";
  if(r.headcount === "none") return `<span class="pend-badge muted">No limit</span>`;
  if(r.headcount === "unchecked") return `<span class="pend-badge warn">Not checked</span>${detail}`;
  if(r.headcount === "over") return `<span class="pend-badge err">Over</span>${detail}`;
  const one = r.days.length === 1 && r.days[0].position ? `<small>${r.days[0].position} of ${r.days[0].allowed}</small>` : "";
  return `<span class="pend-badge ok">Fits</span>${one || detail}`;
}

function pendSuggestion(s){
  const why = s.reasons.length ? `<small>${s.reasons.map(esc).join("<br>")}</small>` : "";
  if(s.action === "approve") return `<span class="pend-sugg ok">Approve</span>`;
  if(s.action === "warn") return `<span class="pend-sugg warn">&#9888; Warning</span>${why}`;
  return `<span class="pend-sugg check">Check by hand</span>${why}`;
}

// ---------------------------------------------------------------- SHRINKAGE
// Unplanned absence (Absent, NCNS, Tardy, MIA, Undertime, Coverage Absence, Sick Time, LOA) per LOB
// per day of one Monday-to-Sunday week (ET), as a share of scheduled hours. The numbers come from
// lib/shrinkage.js; the panel on the right lists who was out, and clicking a cell filters it.
let shrinkWeek = null, shrinkData = null, shrinkDay = "";
const shrinkFilter = { lob:"", date:"", q:"" };
const SHRINK_TONE = { "Support":"teal", "Sales":"cobalt", "Service Recovery":"coral", "Specialty Teams":"violet", "Overall":"slate" };
const shrinkPct = d => d.scheduledHours ? d.outHours / d.scheduledHours * 100 : 0;
const shrinkLevel = p => p >= 10 ? "high" : p > 5 ? "watch" : "ok";
const shrinkFmtPct = p => `${p === 0 ? 0 : p < 10 ? p.toFixed(1) : p.toFixed(1).replace(/\.0$/, "")}%`;
const shrinkHrs = h => `${Number(h.toFixed(2))}h`;
const shrinkTag = lob => `<span class="pto-tag" style="--lobc:var(--c-${SHRINK_TONE[lob] || "slate"})">${esc(lob)}</span>`;

async function adminShrinkage(){
  if(!shrinkWeek) shrinkWeek = ptoMonday(ptoToday());
  el("#panel").innerHTML = `
    ${weekBarHtml("sh")}
    <div class="pto-main">
      <section class="card shr-card shr-day-card">
        <div class="shr-day-head">
          <h2>Absent, NCNS, Coverage, OT Absence &amp; Undertime</h2>
          <select id="shDay" aria-label="Day"></select>
        </div>
        <div id="shDay2"><p class="muted">Loading from Assembled…</p></div>
      </section>
      <section class="card shr-card">
        <div id="shTable"><p class="muted">Loading from Assembled…</p></div>
        <div class="shr-legend">
          <span><i class="ok"></i>5% and below: on track</span><span><i class="watch"></i>Above 5%, under 10%: monitor</span><span><i class="high"></i>10% and above: high</span>
          <span class="shr-key">Cell: shrinkage % · hours out / scheduled hours · agents out</span>
        </div>
        <p class="muted shr-note">Unplanned time is <b>Absent, NCNS, Tardy, MIA, Undertime, Coverage Absence, Sick Time and LOA</b>. Scheduled hours are each agent's shift (all its segments, breaks and lunch included); an agent out for a whole shift still counts that shift. A shift counts on the day it starts, even past midnight. LOBs come from team membership in Assembled; Specialty Teams is every team other than Support, Sales and Service Recovery. <b>Overall</b> adds up the hours of every row before dividing, so bigger LOBs weigh more.</p>
      </section>
    </div>
    <aside class="card pto-side">
      <h2>Who was out <span class="pto-count" id="shCount"></span></h2>
      <div class="pto-filters">
        <select id="shFLob" aria-label="LOB"></select>
        <select id="shFDate" aria-label="Date"></select>
        <input type="search" id="shFQ" placeholder="Search by name or type" aria-label="Search by name or type">
        <button class="ghost small" id="shFClear" type="button">Clear filters</button>
      </div>
      <div id="shList" class="pto-list"></div>
    </aside>`;
  const go = week => { shrinkWeek = week; shrinkFilter.date = ""; shrinkDay = ""; loadShrinkage(); };
  el("#shDay").onchange = e=>{ shrinkDay = e.target.value; renderShrinkDay(); };
  el("#shPrev").onclick = ()=> go(ptoAddDays(shrinkWeek, -7));
  el("#shNext").onclick = ()=> go(ptoAddDays(shrinkWeek, 7));
  el("#shThis").onclick = ()=> go(ptoMonday(ptoToday()));
  wireWeekBar({ p:"sh", getWeek: ()=> shrinkWeek, go, reload: loadShrinkage, alive: ()=> !!el("#shTable") });
  el("#shFLob").onchange = e=>{ shrinkFilter.lob = e.target.value; shrinkRefreshFilters(); };
  el("#shFDate").onchange = e=>{ shrinkFilter.date = e.target.value; shrinkRefreshFilters(); };
  el("#shFQ").value = shrinkFilter.q;
  el("#shFQ").oninput = e=>{ shrinkFilter.q = e.target.value; renderShrinkList(); };
  el("#shFClear").onclick = ()=>{ Object.assign(shrinkFilter, { lob:"", date:"", q:"" }); el("#shFQ").value = ""; shrinkRefreshFilters(); };
  loadShrinkage();
}

async function loadShrinkage(){
  el("#shWeekLabel").innerHTML = `Week of <b>${esc(ptoFmt(shrinkWeek, { month:"short", day:"numeric" }))} – ${esc(ptoFmt(ptoAddDays(shrinkWeek, 6), { month:"short", day:"numeric", year:"numeric" }))}</b>`;
  el("#shThis").disabled = shrinkWeek === ptoMonday(ptoToday());
  el("#shList").innerHTML = `<p class="muted">Loading…</p>`;
  el("#shCount").textContent = "";
  const week = shrinkWeek;
  let data;
  try{ data = await authedFetch("/api/workforce", { method:"POST", body: JSON.stringify({ report:"shrinkage", weekStart: week }) }); }
  catch(err){ el("#shTable").innerHTML = `<div class="msg err">${esc(err.message)}</div>`; el("#shList").innerHTML = ""; el("#shDay2").innerHTML = ""; return; }
  if(week !== shrinkWeek || !el("#shTable")) return;      // the week changed (or the page was left) while loading
  shrinkData = data;
  wfStamp("sh");
  const today = ptoToday(), dates = data.rows[0].days.map(d => d.date);
  if(!dates.includes(shrinkDay)) shrinkDay = dates.includes(today) ? today : dates[0];
  renderShrinkDay();
  el("#shTable").innerHTML = `
    <div class="shr-grid" role="table">
      <div class="shr-h shr-corner" role="columnheader">LOB</div>
      ${dates.map(d => `<div class="shr-h ${d === today ? "today" : ""}" role="columnheader"><b>${esc(ptoFmt(d, { weekday:"short" }))}</b>${esc(ptoFmt(d, { month:"numeric", day:"numeric" }))}${d === today ? "<em>Today</em>" : ""}</div>`).join("")}
      ${data.rows.map(r => `
        <div class="shr-lob ${r.lob === "Overall" ? "overall" : ""}" style="--lobc:var(--c-${SHRINK_TONE[r.lob] || "slate"})" role="rowheader">${r.lob === "Overall" ? "Overall <small>all LOBs</small>" : esc(r.lob)}</div>
        ${r.days.map(d => {
          const p = shrinkPct(d), n = r.lob === "Overall" ? new Set(d.out.map(o => o.lob + "|" + o.name)).size : d.out.length;
          return `<div class="shr-cell ${d.scheduledHours ? shrinkLevel(p) : "none"} ${r.lob === "Overall" ? "overall" : ""} ${d.date === today ? "today" : ""} ${d.date > today ? "future" : ""}"
                   data-lob="${esc(r.lob)}" data-date="${d.date}" role="button" tabindex="0" title="${n ? `Show the ${ptoPlural(n, "agent")} out` : "No one out"}">
            ${d.scheduledHours ? `<b>${shrinkFmtPct(p)}</b><span>${shrinkHrs(d.outHours)} / ${shrinkHrs(d.scheduledHours)}</span><small>${n ? ptoPlural(n, "agent") + " ›" : "&nbsp;"}</small>` : `<b>–</b><span>no shifts</span>`}
          </div>`;
        }).join("")}`).join("")}
    </div>`;
  el("#shTable").querySelectorAll(".shr-cell").forEach(c => {
    const pick = ()=>{
      const lob = c.dataset.lob === "Overall" ? "" : c.dataset.lob, date = c.dataset.date;
      const same = shrinkFilter.lob === lob && shrinkFilter.date === date;
      Object.assign(shrinkFilter, same ? { lob:"", date:"" } : { lob, date });
      shrinkRefreshFilters();
    };
    c.onclick = pick;
    c.onkeydown = e=>{ if(e.key === "Enter" || e.key === " "){ e.preventDefault(); pick(); } };
  });
  shrinkRefreshFilters();
}

// The day table: every LOB row (Sales, Support, Service Recovery, Specialty Teams), and only Absent, NCNS, Coverage Absence, Overtime Absence and Undertime
// (lib/shrinkage.js "focus"). Today's numbers are the day so far: they change as Assembled is updated.
const SHRINK_DAY_LOBS = ["Sales", "Support", "Service Recovery", "Specialty Teams"];
function renderShrinkDay(){
  if(!shrinkData || !el("#shDay2")) return;
  const today = ptoToday(), dates = shrinkData.rows[0].days.map(d => d.date);
  el("#shDay").innerHTML = dates.map(d => `<option value="${d}" ${d === shrinkDay ? "selected" : ""}>${esc(ptoFmt(d, { weekday:"short", month:"short", day:"numeric" }))}${d === today ? " (today)" : ""}</option>`).join("");
  const types = shrinkData.focusTypes || [];
  const rows = SHRINK_DAY_LOBS.map(lob => {
    const r = shrinkData.rows.find(x => x.lob === lob), d = r && r.days.find(x => x.date === shrinkDay);
    return d && d.focus ? { lob, d } : null;
  }).filter(Boolean);
  if(!rows.length){ el("#shDay2").innerHTML = `<p class="muted">No numbers for this day.</p>`; return; }
  const sum = get => rows.reduce((n, x) => n + get(x.d), 0);
  const total = { headcount: sum(d => d.headcount), scheduledHours: sum(d => d.scheduledHours),
    focus: { outHours: sum(d => d.focus.outHours), agentsOut: sum(d => d.focus.agentsOut), types: types.map((t, k) => ({ type:t, agents: sum(d => d.focus.types[k].agents), hours: sum(d => d.focus.types[k].hours) })) } };
  const line = (label, d, cls, tone) => {
    const p = d.scheduledHours ? d.focus.outHours / d.scheduledHours * 100 : 0;
    return `<tr class="${cls}">
      <th scope="row">${tone ? `<span class="shr-day-lob" style="--lobc:var(--c-${tone})">${label}</span>` : label}</th>
      <td class="num">${d.headcount}</td>
      <td class="num"><b>${d.headcount - (d.focus.agentsOut || 0)}</b></td>
      ${d.focus.types.map(t => `<td class="num">${t.agents ? `<b>${t.agents}</b><small>${shrinkHrs(t.hours)}</small>` : `<span class="muted">0</span>`}</td>`).join("")}
      <td class="num"><b>${shrinkHrs(d.focus.outHours)}</b><small>of ${shrinkHrs(d.scheduledHours)}</small></td>
      <td class="num">${d.scheduledHours ? `<span class="shr-pct ${shrinkLevel(p)}">${shrinkFmtPct(p)}</span>` : `<span class="muted">–</span>`}</td>
    </tr>`;
  };
  el("#shDay2").innerHTML = `
    <div class="shr-day-wrap"><table class="shr-day">
      <thead><tr><th>LOB</th><th class="num">Scheduled HC</th><th class="num" title="Scheduled HC minus the agents with an Absent, NCNS, Coverage Absence, OT Absence or Undertime">Actual HC</th>${types.map(t => `<th class="num">${esc(t === "Overtime Absence" ? "OT Absence" : t)}</th>`).join("")}<th class="num">Hours out</th><th class="num">Shrinkage</th></tr></thead>
      <tbody>${rows.map(x => line(esc(x.lob), x.d, "", SHRINK_TONE[x.lob])).join("")}${line("All LOBs", total, "total")}</tbody>
    </table></div>
    <p class="muted shr-note">${shrinkDay === today ? "<b>Today so far:</b> these change as Assembled is updated, so refresh to see the latest. " : ""}Event cells: agents · hours. Scheduled HC is everyone with a shift that day; Actual HC is Scheduled HC minus the agents with any of these five events (each counted once). Specialty Teams is every team other than Sales, Support and Service Recovery. Shrinkage is the hours of these five events ÷ scheduled hours (overlaps count once); OT Absence is Assembled's Overtime Absence and Extra Overtime Absence. This differs from the weekly grid below, which counts Tardy, MIA, Sick Time and LOA too, but not OT Absence.</p>`;
}

function shrinkRefreshFilters(){
  if(!shrinkData) return;
  const lobs = shrinkData.rows.filter(r => r.lob !== "Overall").map(r => r.lob), dates = shrinkData.rows[0].days.map(d => d.date);
  if(shrinkFilter.date && !dates.includes(shrinkFilter.date)) shrinkFilter.date = "";
  el("#shFLob").innerHTML = `<option value="">All LOBs</option>` + lobs.map(l => `<option ${l === shrinkFilter.lob ? "selected" : ""}>${esc(l)}</option>`).join("");
  el("#shFDate").innerHTML = `<option value="">Whole week</option>` + dates.map(d =>
    `<option value="${d}" ${d === shrinkFilter.date ? "selected" : ""}>${esc(ptoFmt(d, { weekday:"short", month:"short", day:"numeric" }))}</option>`).join("");
  el("#shTable").querySelectorAll(".shr-cell").forEach(c => {
    const lob = c.dataset.lob === "Overall" ? "" : c.dataset.lob;
    c.classList.toggle("sel", !!shrinkFilter.date && lob === shrinkFilter.lob && c.dataset.date === shrinkFilter.date);
  });
  renderShrinkList();
}

function renderShrinkList(){
  if(!shrinkData) return;
  const q = shrinkFilter.q.trim().toLowerCase(), rows = [];
  for(const r of shrinkData.rows){
    if(r.lob === "Overall" || (shrinkFilter.lob && r.lob !== shrinkFilter.lob)) continue;
    for(const d of r.days){
      if(shrinkFilter.date && d.date !== shrinkFilter.date) continue;
      for(const o of d.out) if(!q || o.name.toLowerCase().includes(q) || o.types.some(t => t.type.toLowerCase().includes(q))) rows.push({ ...o, lob:r.lob, date:d.date });
    }
  }
  const total = rows.reduce((n, r) => n + r.hours, 0);
  el("#shCount").textContent = rows.length ? `${ptoPlural(new Set(rows.map(r => r.lob + "|" + r.name)).size, "agent")} · ${shrinkHrs(total)}` : "";
  if(!rows.length){ el("#shList").innerHTML = `<p class="muted pto-empty">No unplanned absence for these filters.</p>`; return; }
  const byDate = {};
  for(const r of rows) (byDate[r.date] ||= []).push(r);
  el("#shList").innerHTML = Object.keys(byDate).sort().map(date => {
    const list = byDate[date].sort((a, b) => b.hours - a.hours || a.name.localeCompare(b.name));
    return `<div class="pto-group">
      <h3>${esc(ptoFmt(date, { weekday:"long", month:"short", day:"numeric" }))}<span>${shrinkHrs(list.reduce((n, r) => n + r.hours, 0))}</span></h3>
      <ul>${list.map(r => `<li><span class="pto-name">${esc(r.name)}<small>${r.types.map(t => `${esc(t.type)} ${shrinkHrs(t.hours)}`).join(" · ")}</small></span>${shrinkTag(r.lob)}</li>`).join("")}</ul>
    </div>`;
  }).join("");
}

// ---------------------------------------------------------------- OT CONTEST
// BFCM Team OT contest: each coach's team ranked by OT hours per head within Sales, Support and
// Specialty, from lib/otContest.js (which holds the rules). Click a team to see each agent's hours.
let otcData = null;
const OTC_TONE = { Sales:"cobalt", Support:"teal", Specialty:"violet" };
const otcH = h => `${Number((h || 0).toFixed(2))}h`;
const otcPct = p => p === null || p === undefined ? "–" : `${Number(p.toFixed(1))}%`;
const otcDay = (d, opts) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { timeZone:"UTC", ...(opts || { month:"short", day:"numeric" }) });
const otcDaysBetween = (a, b) => Math.round((new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / 86400000);

async function adminOtContest(){
  el("#panel").innerHTML = `
    <div class="otc-bar">
      <div class="otc-period" id="otcPeriod">BFCM Team OT Contest</div>
      <span class="muted" id="otcUpdated"></span>
      <button class="ghost small hidden" id="otcEdit" type="button" title="Change the contest dates, for example if the contest is extended">Edit dates</button>
      <button class="ghost small" id="otcReload" type="button">Refresh</button>
      <form class="otc-dates hidden" id="otcDates">
        <label>Start <input type="date" id="otcStart" required></label>
        <label>End <input type="date" id="otcEnd" required></label>
        <button type="submit" class="small" id="otcSave">Save dates</button>
        <button type="button" class="ghost small" id="otcCancel">Cancel</button>
        <p class="muted">Everyone sees the new dates. The headcount stays locked to the roster taken at the start.</p>
        <div id="otcDatesMsg"></div>
      </form>
    </div>
    <div id="otcBody" class="otc-body"><p class="muted">Loading from Assembled…</p></div>
    <section class="card otc-access hidden" id="otcAccess"></section>
    <section class="card otc-rules">
      <h2>How it's counted</h2>
      <ul>
        <li><b>OT hours</b> are <b>Overtime, Extra Overtime and PTO Coverage</b> logged in Assembled. Other OT types (Unplanned, Mock, Unauthorized, Overtime Absence) don't count. A shift's OT counts on the day the shift starts.</li>
        <li><b>OT per head</b> is the team's OT hours ÷ its headcount. <b>Headcount</b> is locked at the contest start: every active agent in the coach's group in Assembled on <span id="otcRosterAt">Nov 23</span>, including those with no OT. An agent in two coach groups counts once, for their "Coach …" group.</li>
        <li><b>US specialists</b> (Assembled site US: US Sales and Team Harbor) aren't in the contest: not in the headcount, the OT or the attendance.<span id="otcExcluded"></span></li>
        <li><b>Attendance</b> uses the Shrinkage formula over the contest days so far: 100% − unplanned hours (Absent, NCNS, Tardy, MIA, Undertime, Coverage Absence, Sick Time, LOA) ÷ scheduled hours. A team needs <b>93% or more</b> to win.</li>
        <li><b>Ties</b> on OT per head go to <b>participation</b> (share of the team with any OT), then attendance.</li>
        <li>Today's numbers are what's scheduled so far and can still change. Hours still need <b>Ops and RTA validation</b> (client-mandated, actually productive) before winners are announced.</li>
      </ul>
    </section>`;
  el("#otcReload").onclick = loadOtContest;
  // Contest dates (Manage admins): saved for everyone, so an extended contest keeps counting.
  const form = el("#otcDates");
  el("#otcEdit").onclick = ()=>{
    if(!otcData) return;
    el("#otcStart").value = otcData.contest.start; el("#otcEnd").value = otcData.contest.end;
    el("#otcDatesMsg").innerHTML = ""; form.classList.remove("hidden"); el("#otcEnd").focus();
  };
  el("#otcCancel").onclick = ()=> form.classList.add("hidden");
  form.onsubmit = async e=>{
    e.preventDefault();
    el("#otcSave").disabled = true;
    try{
      await authedFetch("/api/workforce", { method:"POST", body: JSON.stringify({ report:"otcontest", action:"dates", start: el("#otcStart").value, end: el("#otcEnd").value }) });
      form.classList.add("hidden");
      loadOtContest();
    }catch(err){ el("#otcDatesMsg").innerHTML = `<div class="msg err">${esc(err.message)}</div>`; }
    finally{ el("#otcSave").disabled = false; }
  };
  loadOtContest();
}

async function loadOtContest(){
  if(!el("#otcBody")) return;
  el("#otcReload").disabled = true;
  let d;
  try{ d = otcData = await authedFetch("/api/workforce", { method:"POST", body: JSON.stringify({ report:"otcontest" }) }); }
  catch(err){ if(el("#otcBody")) el("#otcBody").innerHTML = `<div class="msg err">${esc(err.message)}</div>`; return; }
  finally{ if(el("#otcReload")) el("#otcReload").disabled = false; }
  if(!el("#otcBody")) return;            // the page was left while loading
  const c = d.contest, total = otcDaysBetween(c.start, c.end) + 1;
  el("#otcPeriod").innerHTML = `${esc(c.name)} · <b>${esc(otcDay(c.start))} – ${esc(otcDay(c.end, { month:"short", day:"numeric", year:"numeric" }))}</b>`
    + (d.through ? `<span class="otc-day">Day ${d.dates.length} of ${total} · counted through ${esc(otcDay(d.through, { weekday:"short", month:"short", day:"numeric" }))}</span>`
                 : `<span class="otc-day">Starts ${esc(otcDay(c.start, { weekday:"short", month:"short", day:"numeric" }))}</span>`)
    + (c.by ? `<span class="otc-day">Dates changed by ${esc(c.by)} on ${esc(otcDay(c.at.slice(0, 10), { month:"short", day:"numeric" }))}</span>` : "");
  el("#otcEdit").classList.toggle("hidden", !d.canEdit);
  renderCoachAccess(d);
  el("#otcUpdated").textContent = `Updated ${new Date().toLocaleTimeString([], { hour:"numeric", minute:"2-digit" })}`;
  el("#otcRosterAt").textContent = otcDay(d.rosterTakenAt.slice(0, 10), { month:"short", day:"numeric", year:"numeric" });
  el("#otcExcluded").textContent = d.excluded && d.excluded.length ? ` Left out (${d.excluded.length}): ${d.excluded.join(", ")}.` : "";
  el("#otcBody").innerHTML = d.categories.map(cat => {
    const lead = cat.teams.find(t => t.leader);
    return `<section class="card otc-cat" style="--tone:var(--c-${OTC_TONE[cat.category] || "slate"})">
      <div class="otc-head">
        <h2>${esc(cat.category)}</h2>
        <span class="otc-prize">Php ${cat.prize.toLocaleString("en-US")}</span>
        <span class="otc-lead">${lead ? `Leading: <b>${esc(lead.name)}</b> · ${otcH(lead.perHead)} per head` : "No leader yet"}</span>
      </div>
      <div class="otc-scroll"><table class="otc-table">
        <thead><tr><th>#</th><th>Team</th><th class="num">Headcount</th><th class="num">Overtime</th><th class="num">Extra OT</th><th class="num">PTO Cov.</th>
          <th class="num">Total OT</th><th class="num">OT / head</th><th class="num">Participation</th><th class="num">Attendance</th><th></th></tr></thead>
        <tbody>${cat.teams.map(t => `
          <tr class="otc-row ${t.leader ? "lead" : ""}" data-team="${esc(t.teamId)}">
            <td><span class="rank">${t.rank}</span></td>
            <td><button class="otc-team" type="button" aria-expanded="false" title="Show each agent's hours">${esc(t.name)}</button><small class="otc-lob">${esc(t.lob)}</small></td>
            <td class="num">${t.headcount}</td>
            <td class="num">${otcH(t.byType["Overtime"])}</td><td class="num">${otcH(t.byType["Extra Overtime"])}</td><td class="num">${otcH(t.byType["PTO Coverage"])}</td>
            <td class="num"><b>${otcH(t.otHours)}</b></td>
            <td class="num otc-per">${otcH(t.perHead)}</td>
            <td class="num">${otcPct(t.participation)} <small>${t.participants}/${t.headcount}</small></td>
            <td class="num ${t.qualifies ? "" : "otc-low"}">${otcPct(t.attendance)}</td>
            <td>${t.leader ? `<span class="pill ok">Leading</span>` : !t.qualifies ? `<span class="pill err">Below ${d.qualify}%</span>` : ""}</td>
          </tr>`).join("")}</tbody>
      </table></div>
    </section>`;
  }).join("");
  el("#otcBody").querySelectorAll(".otc-team").forEach(b => b.onclick = ()=>{
    const tr = b.closest("tr"), open = tr.nextElementSibling;
    if(open && open.classList.contains("who-row")){ open.remove(); b.setAttribute("aria-expanded", "false"); return; }
    const team = d.categories.flatMap(x => x.teams).find(t => t.teamId === tr.dataset.team);
    b.setAttribute("aria-expanded", "true");
    tr.insertAdjacentHTML("afterend", `<tr class="who-row"><td colspan="${tr.children.length}">
      <table class="otc-agents"><thead><tr><th>Agent</th><th class="num">Overtime</th><th class="num">Extra OT</th><th class="num">PTO Cov.</th><th class="num">Total OT</th><th class="num">OT days</th><th class="num">Attendance</th></tr></thead>
      <tbody>${team.agents.map(a => `<tr class="${a.otHours ? "" : "otc-none"}"><td>${esc(a.name)}</td>
        <td class="num">${otcH(a.byType["Overtime"])}</td><td class="num">${otcH(a.byType["Extra Overtime"])}</td><td class="num">${otcH(a.byType["PTO Coverage"])}</td>
        <td class="num"><b>${otcH(a.otHours)}</b></td><td class="num">${a.otDays}</td>
        <td class="num ${a.attendance !== null && a.attendance < d.qualify ? "otc-low" : ""}" title="${a.unplannedHours}h unplanned of ${a.scheduledHours}h scheduled">${otcPct(a.attendance)}</td></tr>`).join("")}</tbody></table>
    </td></tr>`);
  });
}


// Coach access on the OT Contest page: one coach email per team (Manage admins). Suggestions come from
// the coach linked to the team's Assembled group on the Coaches tab and count only once saved.
function renderCoachAccess(d, note){
  const box = el("#otcAccess");
  if(!box || !d.coachAccess) return;
  const a = d.coachAccess, edit = d.canEdit;
  box.classList.remove("hidden");
  box.innerHTML = `<h2>Coach access</h2>
    <p class="muted">Each team's coach can sign in to see their own team's OT: the total, the running total by day and each agent's hours. They never see other teams, the rankings or who is leading. A coach who isn't on the agent roster creates their login on the sign-in page with the email saved here.${edit ? "" : " Changing this needs the Manage admins permission."}</p>
    <div class="otc-scroll"><table class="otc-access-table"><thead><tr><th>Team</th><th>Category</th><th>Coach email</th></tr></thead><tbody>
    ${a.teams.map(t => `<tr><td><b>${esc(t.name)}</b></td><td>${esc(t.category)}</td><td>${edit
      ? `<input type="email" data-team="${esc(t.teamId)}" value="${esc(t.email || t.suggested)}" placeholder="No coach yet" aria-label="Coach email for ${esc(t.name)}">${!t.email && t.suggested ? `<small class="otc-sug">Suggested from the Coaches tab. Not saved yet.</small>` : ""}`
      : (t.email ? esc(t.email) : `<span class="muted">No coach yet</span>`)}</td></tr>`).join("")}
    </tbody></table></div>
    ${edit ? `<div class="actions otc-access-actions"><button type="button" class="small" id="otcAccessSave">Save coach access</button>
      <span class="muted">${a.by ? `Last saved by ${esc(a.by)} on ${esc(otcDay(a.at.slice(0, 10)))}.` : "Not saved yet, so no coach can see their team."}</span></div>` : ""}
    <div id="otcAccessMsg">${note || ""}</div>`;
  if(!edit) return;
  el("#otcAccessSave").onclick = async ()=>{
    const teams = {};
    box.querySelectorAll("input[data-team]").forEach(i => { teams[i.dataset.team] = i.value; });
    el("#otcAccessSave").disabled = true;
    try{
      const r = await authedFetch("/api/workforce", { method:"POST", body: JSON.stringify({ report:"otcontest", action:"coaches", teams }) });
      Object.assign(a, { by: r.coaches.by, at: r.coaches.at });
      for(const t of a.teams) t.email = r.coaches.teams[t.teamId] || "";
      const n = Object.keys(r.coaches.teams).length;
      renderCoachAccess(d, `<div class="msg good">Saved. ${n} ${n === 1 ? "coach" : "coaches"} can now see their own team's OT.</div>`);
    }catch(err){
      el("#otcAccessMsg").innerHTML = `<div class="msg err">${esc(err.message)}</div>`;
      el("#otcAccessSave").disabled = false;
    }
  };
}

async function adminAdmins(){
  const me = (currentUser.email || "").toLowerCase();
  const boxes = (prefix, perms, lockSelf) => PERMISSIONS.map(p=>`
    <label class="perm-box" title="${esc(p.hint)}"><input type="checkbox" class="${prefix}" value="${p.key}" ${perms.includes(p.key) ? "checked" : ""}
      ${(lockSelf && p.key === "admins") || (p.key === "rta" && (!can("rta") || (lockSelf && perms.includes("rta")))) ? "disabled" : ""} /> ${esc(p.label)}${p.key === "rta" && !can("rta") ? ` <span class="perm-lock" title="Only admins with the RTA permission can give or take it.">(RTA admins only)</span>` : ""}${lockSelf && p.key === "admins" ? ` <span class="perm-lock" title="So you cannot lock yourself out. Another admin with Manage admins can change it for you.">(always on for you)</span>` : ""}</label>`).join("");
  el("#panel").innerHTML = `
    <div class="card layer span-8">
      <h2>Add an admin</h2>
      <label for="newAdmin">Email</label>
      <input id="newAdmin" type="email" placeholder="name@example.com" autocomplete="off" />
      <label>What they can change</label>
      <div class="perm-grid">${boxes("new-perm", STANDARD_PERMS, false)}</div>
      <div class="actions"><button id="addAdmin" type="button">Add admin</button></div>
      <div id="addAdminMsg"></div>
    </div>
    <aside class="note span-4 drop">
      <h3>How permissions work</h3>
      <p>Every admin can view every tab. These boxes decide what each one can change; without a box, those buttons are greyed out for them, and the database refuses the change too.</p>
      <p>A new admin signs in by entering their email on the sign-in page and creating a password.</p>
      <p>Changes apply the next time that admin opens or refreshes the app. You cannot remove yourself or your own Manage admins.</p>
    </aside>
    <div class="card"><h2>Admins</h2><div id="adminList" class="muted">Loading</div></div>`;

  const list = el("#adminList");
  const { data, error } = await sb.from("admins").select("email,permissions").order("email");
  if(error){
    list.innerHTML = `<div class="msg err">${/permissions/.test(error.message) ? "Admin permissions are not in the database yet. Run the Admin permissions SQL in Supabase first." : esc(error.message)}</div>`;
    el("#addAdmin").disabled = true; return;
  }
  list.classList.remove("muted");
  list.innerHTML = `<table class="admin-table"><thead><tr><th>Admin</th><th>Can change</th><th></th></tr></thead><tbody>
    ${data.map(a=>`<tr data-admin="${esc(a.email)}">
      <td><b>${esc(a.email)}</b>${a.email === me ? ` <span class="pill ok">you</span>` : ""}</td>
      <td><div class="perm-grid compact">${boxes("row-perm", a.permissions || [], a.email === me)}</div></td>
      <td style="text-align:right;white-space:nowrap"><button class="small" data-save-admin type="button">Save</button>
        ${a.email === me ? "" : `<button class="small danger" data-remove-admin type="button">Remove</button>`}</td>
    </tr>`).join("")}</tbody></table><div id="adminListMsg"></div>`;

  const msg = el("#adminListMsg"), picked = (root, cls) => [...root.querySelectorAll(`input.${cls}:checked`)].map(x=>x.value);
  list.querySelectorAll("tr[data-admin]").forEach(tr=>{
    const email = tr.dataset.admin;
    tr.querySelector("[data-save-admin]").onclick = async ()=>{
      const permissions = picked(tr, "row-perm");
      if(email === me && !permissions.includes("admins")) permissions.push("admins");
      const { data: done, error } = await sb.from("admins").update({ permissions }).eq("email", email).select("email");
      msg.innerHTML = error || !done?.length ? `<div class="msg err">${esc(error ? error.message : "That admin could not be changed.")}</div>`
        : `<div class="msg good">Saved ${esc(email)}: ${permissions.length ? esc(permissions.map(k=>PERMISSIONS.find(p=>p.key === k).label).join(", ")) : "view only"}.</div>`;
    };
    const rm = tr.querySelector("[data-remove-admin]");
    if(rm) rm.onclick = async ()=>{
      if(!confirm(`Remove ${email} as an admin?\n\nThey will no longer see the admin screens. If they are on the roster, they will see the agent page instead.`)) return;
      const { data: gone, error } = await sb.from("admins").delete().eq("email", email).select("email");
      if(error || !gone?.length){ msg.innerHTML = `<div class="msg err">${esc(error ? error.message : "That admin could not be removed.")}</div>`; return; }
      await adminAdmins();
      el("#adminListMsg").innerHTML = `<div class="msg good">Removed ${esc(email)} as an admin.</div>`;
    };
  });
  el("#addAdmin").onclick = async ()=>{
    const out = el("#addAdminMsg"), email = el("#newAdmin").value.trim().toLowerCase(), permissions = picked(el("#panel"), "new-perm");
    if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)){ out.innerHTML = `<div class="msg err">Enter a full email address.</div>`; return; }
    if(!email.endsWith("@example.com") && !confirm(`${email} is not a @example.com address. Check it for typos: anyone who can sign in with this email will be an admin.\n\nAdd it anyway?`)) return;
    if(data.some(a=>a.email === email)){ out.innerHTML = `<div class="msg warn">${esc(email)} is already an admin. Change their boxes in the list below.</div>`; return; }
    const { error } = await sb.from("admins").insert({ email, permissions });
    if(error){ out.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
    await adminAdmins();
    el("#addAdminMsg").innerHTML = `<div class="msg good">Added ${esc(email)} as an admin. They sign in by entering this email on the sign-in page and creating a password.</div>`;
  };
}

// CSV uploads only save when the admin clicks the button under the preview. Before leaving the
// tab or LOB with an unsaved preview, ask, so it is never lost without a warning.
function leaveUnsavedOk(){
  const shells = pendingShells.length, ranks = !!pendingRanks;
  if(coachDraft?.manual && coachDraft.changed && !shells && !ranks){
    if(!confirm("You have coach group changes that have not been saved yet.\n\nLeave without saving?")) return false;
    coachDraft = null; return true;
  }
  coachDraft = null;
  if(!shells && !ranks) return true;
  const what = shells ? `${shells} shift shell${shells===1?"":"s"}` : "rank changes";
  if(!confirm(`You have ${what} in a preview that ${shells ? (shells===1?"has":"have") : "have"} not been saved yet.\n\nLeave without saving?`)) return false;
  pendingShells = []; pendingRanks = null;
  return true;
}
window.addEventListener("beforeunload", e=>{
  if(pendingShells.length || pendingRanks){ e.preventDefault(); e.returnValue = ""; }
});

// Supabase returns at most 1000 rows per request. Bids can be far more than that (one row per
// agent per shell), so read them page by page. build() makes a fresh query each time.
async function selectAll(build, key = "id"){
  const rows = [];
  for(let from = 0; ; from += 1000){
    const { data, error } = await build().order(key).range(from, from + 999);
    if(error) return { data:null, error };
    rows.push(...data);
    if(data.length < 1000) return { data:rows, error:null };
  }
}

// LOBs from agents and shift shells. Removed people only count when includeRemoved is set.
async function getLobs(includeRemoved){
  let agentQuery = sb.from("agents").select("lob");
  if(!includeRemoved) agentQuery = agentQuery.eq("excluded", false);
  const { data:a } = await agentQuery;
  const { data:s } = await sb.from("shift_shells").select("lob");
  const all = [...(a||[]).map(r=>r.lob), ...(s||[]).map(r=>r.lob)].filter(Boolean);
  return [...new Set(all)].sort();
}
function describeShell(s, withSet = true){
  const set = withSet && s.set_name ? ` · ${setLabel(s.set_name)}` : "";
  if(s.days && s.start_local && s.end_local){
    const names = String(s.days).split(",").map(n=>DAY_NAMES[+n]).filter(Boolean).join(", ");
    return `${names} ${s.start_local} to ${s.end_local} ${s.timezone||""}`.trim() + set;
  }
  return (s.schedule || "(incomplete shift)") + set;
}

// Shift shell sets (e.g. Set A and Set B): an optional label on each shell, shown as a badge.
// Single letters get fixed colours so Set A and Set B always look the same.
const SET_TONES = ["teal","violet","amber","cobalt","coral","moss"];
const setLabel = name => { const t = String(name || "").trim(); return !t ? "" : /^set\b/i.test(t) ? t : `Set ${t}`; };
function setTone(name){
  const t = String(name || "").trim().toUpperCase();
  if(/^(SET\s*)?[A-Z]$/.test(t)) return SET_TONES[(t.slice(-1).charCodeAt(0) - 65) % SET_TONES.length];
  let h = 0; for(const c of t) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return SET_TONES[h % SET_TONES.length];
}
const setBadge = name => name ? `<span class="set-badge" style="--set:var(--c-${setTone(name)})">${esc(setLabel(name))}</span>` : "";
const cleanSetName = v => String(v || "").trim().replace(/^set\s+/i, "").slice(0, 20) || null;
function downloadCsv(filename, lines){
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([lines.join("\n")], {type:"text/csv"}));
  a.download = filename; a.click();
}

// ---- CSV parsing for shift shell uploads
// Handles quoted fields, "" escapes and CRLF. Drops blank lines.
function parseCsv(text){
  const rows = []; let row = [], field = "", quoted = false;
  text = text.replace(/^﻿/, "");
  for(let i=0; i<text.length; i++){
    const c = text[i];
    if(quoted){
      if(c === '"'){ if(text[i+1] === '"'){ field += '"'; i++; } else quoted = false; }
      else field += c;
    } else if(c === '"') quoted = true;
    else if(c === ","){ row.push(field); field = ""; }
    else if(c === "\n" || c === "\r"){
      if(c === "\r" && text[i+1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if(field !== "" || row.length){ row.push(field); rows.push(row); }
  return rows.filter(r=>r.some(v=>v.trim() !== ""));
}
const SHELL_COLUMNS = {
  lob:["lob","team","line of business"], days:["days","day","days of week","weekdays"],
  start:["start","start time","start_local","starts"], end:["end","end time","end_local","ends"],
  timezone:["timezone","time zone","tz"], seats:["seats","seat","slots","capacity"],
  set:["set","set name","shell set","schedule set","group"],
};
const DAY_WORDS = { sun:0,sunday:0, mon:1,monday:1, tue:2,tues:2,tuesday:2, wed:3,weds:3,wednesday:3,
                    thu:4,thur:4,thurs:4,thursday:4, fri:5,friday:5, sat:6,saturday:6 };
// "Mon-Fri", "Mon Wed Fri", "Sat/Sun", "weekdays", "1,2,3" -> [1,2,3,4,5]; null if unreadable.
function parseDays(text){
  const t = String(text||"").toLowerCase().trim();
  if(/^(daily|every ?day|all)$/.test(t)) return [0,1,2,3,4,5,6];
  if(/^weekdays?$/.test(t)) return [1,2,3,4,5];
  if(/^weekends?$/.test(t)) return [0,6];
  const one = w => w in DAY_WORDS ? DAY_WORDS[w] : (/^[0-6]$/.test(w) ? +w : null);
  const out = new Set();
  const ranged = t.replace(/\s*(?:–|—|-|\bto\b|\bthrough\b|\bthru\b)\s*/g, "-");
  for(const part of ranged.split(/[\s,;|/+&]+|\band\b/).filter(Boolean)){
    const [a, b, extra] = part.split("-");
    if(!a || extra !== undefined) return null;
    const from = one(a), to = b === undefined ? from : one(b);
    if(from === null || to === null) return null;
    for(let d = from; ; d = (d + 1) % 7){ out.add(d); if(d === to) break; }
  }
  return out.size ? [...out].sort((x,y)=>x-y) : null;
}
// "08:00", "8am", "5:30 PM", "1700", "8:00:00 AM" -> "HH:MM"; null if unreadable.
function parseTime(text){
  const m = String(text||"").trim().toLowerCase().replace(/\./g,"")
    .match(/^(\d{1,2}):?(\d{2})?(?::\d{2})?\s*(am|pm|a|p)?$/);
  if(!m) return null;
  let h = +m[1]; const min = +(m[2] || 0), ap = m[3];
  if(ap){ if(h < 1 || h > 12) return null; if(ap[0] === "p" && h !== 12) h += 12; if(ap[0] === "a" && h === 12) h = 0; }
  if(h > 23 || min > 59) return null;
  return `${pad2(h)}:${pad2(min)}`;
}
// Short US/Manila names map to real zones (plain "EST" would ignore daylight saving).
const TZ_ALIASES = {
  et:"America/New_York", est:"America/New_York", edt:"America/New_York", eastern:"America/New_York",
  ct:"America/Chicago", cst:"America/Chicago", cdt:"America/Chicago", central:"America/Chicago",
  mt:"America/Denver", mdt:"America/Denver", mountain:"America/Denver",
  pt:"America/Los_Angeles", pst:"America/Los_Angeles", pdt:"America/Los_Angeles", pacific:"America/Los_Angeles",
  pht:"Asia/Manila", manila:"Asia/Manila", utc:"UTC", gmt:"UTC",
};
function parseTimezone(text){
  const t = String(text||"").trim();
  if(!t) return "America/New_York";
  if(TZ_ALIASES[t.toLowerCase()]) return TZ_ALIASES[t.toLowerCase()];
  if(!t.includes("/")) return null;
  try{ return new Intl.DateTimeFormat("en-US", { timeZone:t }).resolvedOptions().timeZone; }catch{ return null; }
}

// ---- Agents tab
async function adminAgents(){
  el("#panel").innerHTML = (isCoachLob(currentLob) ? `
    <div class="card layer" id="coachAdd">
      <h2>Add coaches to ${esc(currentLob)}</h2>
      <p class="muted">Coaches bid here on the coach shells by their rank, like agents in a LOB. Find each coach (everyone synced from Assembled is listed, including people removed from bidding) and add them. Then upload their ranks below and open the bid window.</p>
      <label for="caFind">Find by name or email</label>
      <input id="caFind" type="search" name="coach-search" autocomplete="off" data-lpignore="true" data-1p-ignore placeholder="For example Nora" />
      <div id="caMsg"></div>
      <div id="caList"></div>
    </div>` : "") + `
    <div class="card layer span-5">
      <h2>Sync from Assembled</h2>
      <p class="muted">Pulls every active person and files them under their top-level team (Sales, Support, Service Recovery and so on). Existing ranks are kept. Run this at the start of each bid cycle.</p>
      <div class="actions"><button id="syncBtn">Sync from Assembled</button></div>
      <div id="syncMsg"></div>
    </div>
    <div class="card span-7 drop">
      ${currentLob ? `
      <h2>Import ${esc(currentLob)} ranks</h2>
      <p class="muted">Upload this LOB's scorecard as a CSV with <b>email</b> and <b>rank</b> columns. Rank 1 bids first. Ranks only compare within ${esc(currentLob)}, so every LOB can start at 1. Agents can share a rank: whoever submitted their bid first goes first. People from other LOBs in the file are skipped.</p>
      <input type="file" id="rankFile" accept=".csv,text/csv" />
      <div class="actions" style="margin-top:10px"><button class="ghost" id="rankTemplate" type="button">Download ${esc(currentLob)} template</button></div>
      <p class="muted" style="margin-top:6px">The template lists everyone in ${esc(currentLob)} with their email and name. Fill in the rank column, save it as CSV, and upload it here. The name column is only there to help you and is ignored.</p>
      <label class="check"><input type="checkbox" id="rankClear" checked /> Clear the rank of anyone in ${esc(currentLob)} who is not in this file</label>
      <div id="rankMsg"></div>
      <div id="rankPreview"></div>
      <div class="actions" id="rankSave" hidden><button id="rankApply">Apply ranks</button></div>` : `
      <h2>Import ranks</h2>
      <p class="muted">Sync from Assembled first. Then pick an LOB under "Working on" and upload that LOB's scorecard.</p>`}
    </div>
    <div class="card">
      <h2>${currentLob ? `${esc(currentLob)} roster` : "Agents"}</h2>
      <label class="check"><input type="checkbox" id="showRemoved" /> Show removed people</label>
      <div class="bulkbar">
        <span id="selCount">0 selected</span>
        <button class="small danger" id="bulkBtn" disabled>Remove selected</button>
        <select id="accomTier" class="bid-filter" aria-label="Accommodation tier">
          <option value="1">Tier 1</option><option value="2">Tier 2</option><option value="3">Tier 3</option>
        </select>
        <button class="small" id="accomOn" disabled>Approve accommodation</button>
        <button class="small ghost" id="accomOff" disabled>Clear accommodation</button>
        <span class="muted">Tick the box in the header to select everyone shown.</span>
      </div>
      <div id="bulkMsg"></div>
      <div id="agentList" class="muted">Loading</div>
    </div>`;
  el("#syncBtn").onclick = runSync;
  setupCoachAdd();
  if(currentLob){
    el("#rankFile").onchange = previewRanks;
    el("#rankTemplate").onclick = downloadRankTemplate;
    el("#rankClear").onchange = previewRanks;
    el("#rankApply").onclick = applyRanks;
  }
  el("#showRemoved").onchange = loadAgents;
  el("#bulkBtn").onclick = ()=> setExcluded(selectedAgentIds(), !el("#showRemoved").checked);
  el("#accomOn").onclick = ()=> setAccommodation(selectedAgentIds(), true, Number(el("#accomTier").value));
  el("#accomOff").onclick = ()=> setAccommodation(selectedAgentIds(), false);
  loadAgents();
}
async function runSync(){
  const msg = el("#syncMsg"), btn = el("#syncBtn");
  btn.disabled = true; msg.innerHTML = `<div class="msg warn">Syncing from Assembled</div>`;
  try{
    const b = await authedFetch("/api/sync-assembled", { method:"POST" });
    let note = `Synced ${b.synced} people across ${(b.lobs||[]).length} LOBs: ${esc((b.lobs||[]).join(", "))}.`;
    if(b.removed) note += ` ${b.removed} removed people stay out of bidding.`;
    if(b.missingAgentId) note += ` ${b.missingAgentId} have no Assembled agent id and cannot be pushed.`;
    const gone = b.markedNotBidding || [];
    msg.innerHTML = `<div class="msg good">${note}</div>`
      + (gone.length ? `<div class="msg warn">Marked ${gone.length} ${gone.length===1?"person":"people"} as not bidding because Assembled deleted them: ${gone.map(esc).join(", ")}.</div>` : "")
      + (b.deletedCheck ? `<div class="msg warn">${esc(b.deletedCheck)}</div>` : "");
    if(!currentLob) renderAdmin(); else loadAgents();
  }catch(err){ msg.innerHTML = `<div class="msg err">${esc(err.message)}</div>`; }
  btn.disabled = false;
}

// A rank CSV for the current LOB, pre-filled with everyone on the roster (current rank if any),
// sorted by rank then name. The import reads the email and rank columns and ignores the name.
async function downloadRankTemplate(){
  const msg = el("#rankMsg");
  const { data, error } = await sb.from("agents").select("name,email,rank").eq("lob", currentLob).eq("excluded", false);
  if(error){ msg.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
  if(!data.length){ msg.innerHTML = `<div class="msg warn">Nobody in ${esc(currentLob)} yet. Sync from Assembled first.</div>`; return; }
  const c = v => `"${String(v ?? "").replace(/"/g,'""')}"`;
  const rows = [...data].sort((a,b)=>(a.rank ?? Infinity) - (b.rank ?? Infinity) || String(a.name).localeCompare(String(b.name)));
  downloadCsv(`${currentLob.replace(/[^a-z0-9]+/gi,"-").toLowerCase()}-ranks.csv`,
    ["email,name,rank", ...rows.map(r=>[c(r.email), c(r.name), r.rank ?? ""].join(","))]);
  msg.innerHTML = `<div class="msg good">Downloaded a template with ${rows.length} ${esc(currentLob)} agents. Fill in the rank column (1 bids first), save as CSV, and upload it above.</div>`;
}

// Ranks read from the uploaded scorecard for currentLob, waiting for "Apply".
let pendingRanks = null;
async function previewRanks(){
  const msg = el("#rankMsg"), out = el("#rankPreview"), btn = el("#rankApply"), f = el("#rankFile").files[0];
  pendingRanks = null; btn.disabled = true; btn.textContent = "Apply ranks"; out.innerHTML = ""; msg.innerHTML = "";
  el("#rankSave").hidden = true;
  if(!f) return;
  const lob = currentLob, rows = parseCsv(await f.text());
  if(!rows.length){ msg.innerHTML = `<div class="msg err">The file is empty.</div>`; return; }

  // A header row is optional; without one, column 1 is email and column 2 is rank.
  let body = rows, emailCol = 0, rankCol = 1, firstLine = 1;
  const head = rows[0].map(h=>h.trim().toLowerCase());
  if(!head.some(h=>h.includes("@"))){
    emailCol = head.findIndex(h=>["email","e-mail","email address","work email"].includes(h));
    rankCol = head.findIndex(h=>["rank","ranking","position","scorecard rank"].includes(h));
    if(emailCol < 0 || rankCol < 0){
      msg.innerHTML = `<div class="msg err">The first row needs an "email" column and a "rank" column.</div>`; return;
    }
    body = rows.slice(1); firstLine = 2;
  }

  const { data: people, error } = await sb.from("agents").select("id,email,name,lob,rank,excluded");
  if(error){ msg.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
  const byEmail = Object.fromEntries(people.map(p=>[String(p.email).toLowerCase(), p]));
  const seen = new Set(), linesByRank = {};
  const checked = body.map((r, i)=>{
    const line = i + firstLine, email = String(r[emailCol] ?? "").trim().toLowerCase();
    const rankText = String(r[rankCol] ?? "").trim(), rank = Number(rankText), p = byEmail[email];
    let status = "ready", note = "";
    if(!email.includes("@")){ status = "error"; note = `"${email}" is not an email`; }
    else if(rankText === ""){ status = "skip"; note = "No rank filled in"; }
    else if(!Number.isInteger(rank) || rank < 1){ status = "error"; note = `Rank "${rankText}" must be a whole number of 1 or more`; }
    else if(!p){ status = "skip"; note = "Not in the roster"; }
    else if(p.lob !== lob){ status = "skip"; note = `In ${p.lob}, not ${lob}`; }
    else if(p.excluded){ status = "skip"; note = "Removed from bidding"; }
    else if(seen.has(email)){ status = "error"; note = "Listed twice in the file"; }
    if(status === "ready"){ seen.add(email); (linesByRank[rank] ||= []).push(line); }
    return { line, email, rank, rankText, p, status, note };
  });
  // Agents may share a rank: auto assign places them by who submitted their bid first.
  for(const c of checked){
    if(c.status === "ready" && linesByRank[c.rank].length > 1) c.shared = linesByRank[c.rank].filter(l=>l!==c.line);
  }
  const sharedRanks = Object.entries(linesByRank).filter(([, lines])=>lines.length > 1);
  const ready = checked.filter(c=>c.status === "ready"), errors = checked.filter(c=>c.status === "error");
  const skipped = checked.filter(c=>c.status === "skip");
  const inFile = new Set(ready.map(c=>c.email));
  const toClear = el("#rankClear").checked
    ? people.filter(p=>p.lob === lob && !p.excluded && p.rank != null && !inFile.has(String(p.email).toLowerCase()))
    : [];

  const statusCell = c => c.status === "ready" ? `<span class="pill ok">${c.p.rank === c.rank ? "Unchanged" : "Ready"}</span>${c.shared
      ? ` <span class="pill warn" title="Shared ranks go to whoever submitted their bid first">Shared with line ${c.shared.join(", ")}</span>` : ""}`
    : c.status === "skip" ? `<span class="pill warn">${esc(c.note)}</span>` : `<span class="pill err">${esc(c.note)}</span>`;
  out.innerHTML = `<table><thead><tr><th>Line</th><th>Name</th><th>Email</th><th>Rank</th><th>Status</th></tr></thead><tbody>
    ${checked.map(c=>`<tr><td>${c.line}</td><td>${esc(c.p ? c.p.name : "")}</td><td>${esc(c.email)}</td>
      <td>${c.p && c.status === "ready" && c.p.rank != null && c.p.rank !== c.rank ? `<span class="muted">${esc(c.p.rank)} &rarr;</span> ` : ""}${esc(c.rankText)}</td>
      <td>${statusCell(c)}</td></tr>`).join("")}
    ${toClear.map(p=>`<tr><td></td><td>${esc(p.name)}</td><td>${esc(p.email)}</td>
      <td><span class="muted">${esc(p.rank)} &rarr;</span> none</td><td><span class="pill warn">Not in file, rank cleared</span></td></tr>`).join("")}
    </tbody></table>`;

  if(errors.length){
    msg.innerHTML = `<div class="msg err">Fix the ${errors.length} problem${errors.length===1?"":"s"} marked below, then choose the file again. Nothing has been changed.</div>`;
    return;
  }
  if(!ready.length && !toClear.length){
    msg.innerHTML = `<div class="msg warn">No ${esc(lob)} ranks found in this file.</div>`; return;
  }
  pendingRanks = { lob, rows: [
    ...ready.map(c=>({ email:c.p.email, rank:c.rank })),
    ...toClear.map(p=>({ email:p.email, rank:null })),
  ] };
  const parts = [`${ready.length} ${esc(lob)} rank${ready.length===1?"":"s"} ready`];
  if(skipped.length) parts.push(`${skipped.length} line${skipped.length===1?"":"s"} skipped (no rank filled in, other LOBs, removed, or not in the roster)`);
  if(toClear.length) parts.push(`${toClear.length} ${toClear.length===1?"person":"people"} in ${esc(lob)} not in the file will have their rank cleared`);
  if(sharedRanks.length) parts.push(`${sharedRanks.length} rank${sharedRanks.length===1?" is":"s are"} shared (${sharedRanks.map(([r, lines])=>`rank ${r}: ${lines.length} agents`).join(", ")}). Agents who share a rank are placed by who submitted their bid first`);
  const applyLabel = `Apply ${ready.length} rank${ready.length===1?"":"s"}`;
  msg.innerHTML = `<div class="msg warn"><b>Preview only, nothing is saved yet.</b> ${parts.join(". ")}. Check the list, then click "${applyLabel}" below it to save.</div>`;
  el("#rankSave").hidden = false;
  btn.disabled = false;
  btn.textContent = applyLabel;
}
// Saves every rank change for the LOB in one request, so it either all applies or none does.
async function applyRanks(){
  const msg = el("#rankMsg"), btn = el("#rankApply");
  if(!pendingRanks || pendingRanks.lob !== currentLob) return;
  btn.disabled = true;
  const { error } = await sb.from("agents").upsert(pendingRanks.rows, { onConflict:"email" });
  if(error){ msg.innerHTML = `<div class="msg err">Nothing was changed: ${esc(error.message)}</div>`; btn.disabled = false; return; }
  msg.innerHTML = `<div class="msg good">Saved ${pendingRanks.rows.length} rank change${pendingRanks.rows.length===1?"":"s"} for ${esc(currentLob)}.</div>`;
  pendingRanks = null; btn.textContent = "Apply ranks";
  el("#rankFile").value = ""; el("#rankPreview").innerHTML = ""; el("#rankSave").hidden = true;
  loadAgents();
}

async function loadAgents(){
  const box = el("#agentList"), lob = currentLob, removed = el("#showRemoved")?.checked || false;
  el("#bulkBtn").textContent = removed ? "Restore selected" : "Remove selected";
  el("#bulkBtn").className = removed ? "small" : "small danger";
  let q = sb.from("agents").select("*").eq("excluded", removed)
    .order("lob").order("rank",{ascending:true,nullsFirst:false}).order("name");
  if(lob) q = q.eq("lob", lob);
  const [{ data, error }, logins, shellsRes] = await Promise.all([
    q, authedFetch("/api/accounts").catch(()=>null),
    lob ? sb.from("shift_shells").select("*").eq("lob", lob).is("archived_at", null).order("id") : Promise.resolve({ data:[] }),
  ]);
  if(error){ box.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; updateSelection(); return; }
  if(!data.length){
    box.innerHTML = removed ? `No removed people${lob?" in this LOB":""}.` : `No agents${lob?" in this LOB":" yet. Run the Assembled sync above"}.`;
    updateSelection(); return;
  }
  // Who has submitted a bid, and how many of their picks they used.
  const lobShells = shellsRes.data || [], shellById = Object.fromEntries(lobShells.map(s=>[s.id, s]));
  const [{ data: bidRows }, manual, { data: lobAsg }] = await Promise.all([
    selectAll(()=>sb.from("bids2").select("id,agent_id,shift_id,priority").in("agent_id", data.map(r=>r.id))),
    loadManual(),
    lob && !removed ? selectAll(()=>sb.from("assignments").select("id,agent_id,shift_id,pushed_at").in("agent_id", data.map(r=>r.id))) : Promise.resolve({ data: [] }),
  ]);
  // Once auto assign has saved results: who has a shift, and how many seats each shell has left.
  const hasResults = (lobAsg || []).length > 0;
  const shiftOf = Object.fromEntries((lobAsg || []).map(a=>[a.agent_id, a.shift_id]));
  const seatsTaken = {}; for(const a of lobAsg || []) seatsTaken[a.shift_id] = (seatsTaken[a.shift_id] || 0) + 1;
  const noShift = r => hasResults && !(r.id in shiftOf);
  const pushedIds = new Set((lobAsg || []).filter(a=>a.pushed_at).map(a=>a.agent_id));
  const manualUse = {};   // shell id -> how many agents are manually assigned to it
  for(const m of Object.values(manual)) manualUse[m.shift_id] = (manualUse[m.shift_id] || 0) + 1;
  const manualCell = r => { const m = manual[r.id]; if(!m) return "";
    const s = shellById[m.shift_id];
    return `<div class="manual-tag" title="Set by ${esc(m.assigned_by)} on ${esc(fmtET(m.assigned_at))}. Auto assign places this first; agents do not see it.">
      <span class="pill manual">Manual</span> ${s ? `${esc(describeShell(s, false))} ${setBadge(s.set_name)}` : `<span class="muted">a shell from another LOB</span>`}</div>`; };
  const bidsOf = {};
  for(const b of bidRows || []) (bidsOf[b.agent_id] ||= []).push(b);
  for(const list of Object.values(bidsOf)) list.sort((a,b)=>a.priority - b.priority);
  const bidCell = r=>{
    const n = (bidsOf[r.id] || []).length;
    if(!n) return `<span class="muted">Not yet</span>`;
    const need = picksNeeded(lobShells.length), full = need && n >= need;
    // Picks of shells outside this LOB (for example from before an agent moved LOB) don't count in auto assign.
    const other = lob ? bidsOf[r.id].filter(b=>!shellById[b.shift_id]).length : 0;
    return `<span class="pill ${full && !other ? "ok" : "warn"}">${other ? "Old picks" : full ? "Submitted" : "Partly ranked"}</span>
      ${r.bid_submitted_at ? `<div class="muted bid-count" title="First submitted: ties on rank go to whoever submitted first">${esc(fmtET(r.bid_submitted_at))}</div>` : ""}
      <div class="muted bid-count">${n} of ${need || n} picks <button class="linkish" data-view-bid="${r.id}" type="button">View</button></div>
      ${other ? `<div class="bid-count err-text" title="Auto assign ignores these. Clear the picks so they rank ${esc(lob)}'s shells.">${other === n ? "All" : other} from another LOB</div>` : ""}`;
  };
  const bidders = data.filter(r=>(bidsOf[r.id] || []).length).length;
  const loginOf = r => logins ? (logins.accounts[String(r.email).toLowerCase()] || "none") : "unknown";
  const loginPill = s => s === "active" ? `<span class="pill ok">Active</span>`
    : s === "reset" ? `<span class="pill warn">Reset pending</span>`
    : s === "none" ? `<span class="muted">Not set up</span>` : `<span class="muted">?</span>`;
  const active = data.filter(r=>loginOf(r) === "active").length;
  const accommodated = data.filter(r=>r.accommodation).length;
  const tierCounts = [1, 2, 3, null].map(t=>({ t, n: data.filter(r=>r.accommodation && accomTier(r) === t).length })).filter(x=>x.n);
  const withoutShift = data.filter(noShift).length;
  const me = (currentUser.email||"").toLowerCase();
  box.innerHTML = `
    <div class="roster-summary">
      <span><b>${bidders}</b> of ${data.length} ${data.length===1?"has":"have"} submitted a bid</span>
      ${logins ? `<span><b>${active}</b> of ${data.length} ${data.length===1?"has":"have"} set up a login</span>` : ""}
      ${accommodated ? `<span><b>${accommodated}</b> approved for accommodation (${tierCounts.map(x=>`${x.t ? `Tier ${x.t}` : `<b class="err-text">no tier</b>`}: ${x.n}`).join(", ")})</span>` : ""}
      ${withoutShift ? `<span><b class="err-text">${withoutShift}</b> without a shift${canAssignManually ? `: use <b>Give open seat</b>` : ""}</span>` : ""}
      <label class="inline-label" for="bidFilter">Show</label>
      <select id="bidFilter" class="bid-filter">
        <option value="all">Everyone</option>
        <option value="yes">Bid submitted</option>
        <option value="no">No bid yet</option>
        <option value="accom">Accommodation</option>
        ${hasResults ? `<option value="noshift">No shift yet</option>` : ""}
      </select>
    </div>
    <table><thead><tr>
      <th class="pick"><input type="checkbox" id="pickAll" aria-label="Select everyone shown" /></th>
      ${lob ? "" : "<th>LOB</th>"}<th>Rank</th><th>Name</th><th>Email</th><th>Assembled</th><th>Login</th><th>Bid</th><th></th>
    </tr></thead><tbody>
    ${data.map(r=>`<tr data-agent-row="${r.id}" data-bid="${(bidsOf[r.id] || []).length ? "yes" : "no"}" data-accom="${r.accommodation ? "yes" : "no"}" data-noshift="${noShift(r) ? "yes" : "no"}">
      <td class="pick"><input type="checkbox" class="pick-one" value="${r.id}" aria-label="Select ${esc(r.name)}" /></td>
      ${lob ? "" : `<td>${esc(r.lob)}</td>`}<td>${isCoachLob(lob) && !removed
        ? `<input class="rank-input" type="number" min="1" step="1" inputmode="numeric" data-rank-id="${r.id}" value="${r.rank ?? ""}" placeholder="-" aria-label="Rank for ${esc(r.name)}" />`
        : rankChip(r.rank)}</td>
      <td>${esc(r.name)} ${accomBadge(r)}</td><td>${esc(r.email)}</td>
      <td>${r.assembled_agent_id?`<span class="pill ok">linked</span>`:`<span class="pill warn">no agent id</span>`}</td>
      <td>${loginPill(loginOf(r))}</td>
      <td>${bidCell(r)}${manualCell(r)}${noShift(r) ? `<div class="no-shift"><span class="pill err">No shift yet</span></div>` : ""}</td>
      <td style="text-align:right;white-space:nowrap">
        ${canAssignManually && lob && !removed ? `<button class="small ${noShift(r) ? "" : "ghost"}" data-manual="${r.id}">${noShift(r) ? "Give open seat" : hasResults ? "Move shift" : manual[r.id] ? "Change shift" : "Assign shift"}</button>` : ""}
        ${loginOf(r) === "active" && String(r.email).toLowerCase() !== me
          ? `<button class="small ghost" data-reset="${esc(r.email)}" data-name="${esc(r.name)}">Reset login</button>` : ""}
        ${(bidsOf[r.id] || []).length ? `<button class="small ghost" data-clear-bids="${r.id}" data-name="${esc(r.name)}" type="button">Clear picks</button>` : ""}
        <button class="small ${removed?"ghost":"danger"}" data-id="${r.id}">${removed?"Restore":"Remove"}</button>
      </td>
    </tr>`).join("")}</tbody></table>`;
  // Coach groups are small, so their ranks can be typed in here; each change saves straight away.
  box.querySelectorAll("input[data-rank-id]").forEach(inp=>{
    inp.onchange = async ()=>{
      const raw = inp.value.trim(), rank = raw === "" ? null : Number(raw);
      if(rank !== null && !(Number.isInteger(rank) && rank >= 1)){ inp.classList.add("bad"); inp.title = "Use a whole number from 1, or leave it empty for no rank"; return; }
      inp.classList.remove("bad", "saved"); inp.disabled = true;
      const { data: done, error } = await sb.from("agents").update({ rank }).eq("id", Number(inp.dataset.rankId)).select("id");
      inp.disabled = false;
      if(error || !done?.length){ inp.classList.add("bad"); inp.title = error ? error.message : "Could not save this rank"; return; }
      inp.classList.add("saved"); inp.title = rank === null ? "No rank" : `Saved: rank ${rank}`;
    };
  });
  box.querySelectorAll("button[data-reset]").forEach(b=>{
    b.onclick = ()=> resetLogin(b.dataset.reset, b.dataset.name);
  });
  el("#bidFilter").onchange = e=>{
    const want = e.target.value;
    box.querySelectorAll("tr[data-agent-row]").forEach(tr=>{
      tr.hidden = want === "accom" ? tr.dataset.accom !== "yes" : want === "noshift" ? tr.dataset.noshift !== "yes" : want !== "all" && tr.dataset.bid !== want;
      const view = tr.nextElementSibling;
      if(view && view.classList.contains("bid-view-row")) view.hidden = tr.hidden;
    });
    box.querySelectorAll(".pick-one").forEach(c=>{ if(c.closest("tr").hidden) c.checked = false; });
    updateSelection();
  };
  // Manual assignment (only for manual assigners): pick a shell for this agent under their row.
  box.querySelectorAll("button[data-manual]").forEach(b=>{
    b.onclick = ()=>{
      const tr = b.closest("tr"), id = Number(b.dataset.manual), current = manual[id];
      const open = box.querySelector(`tr.manual-row[data-for="${id}"]`);
      if(open){ open.remove(); return; }
      const agent = data.find(r=>r.id === id), name = agent?.name || "this agent";
      // After auto assign: an agent with no shift gets an open seat, and an agent with a shift can
      // move to one. Either way it is saved to the results now, without re-running Auto assign.
      if(agent && hasResults){
        const moving = !noShift(agent), from = moving ? shellById[shiftOf[id]] : null, pushed = moving && pushedIds.has(id);
        const openShells = [...lobShells].filter(s=>s.id !== shiftOf[id] && s.seats - (seatsTaken[s.id] || 0) > 0)
          .sort((a,c)=>String(a.set_name || "").localeCompare(String(c.set_name || "")) || a.id - c.id);
        const what = moving ? "Move" : "Give";
        tr.insertAdjacentHTML("afterend", `<tr class="manual-row" data-for="${id}"><td colspan="${tr.children.length}"><div class="manual-edit">
          ${moving ? `<p class="seat-now">Now on: <b>${from ? esc(describeShell(from, false)) : "a shell from another LOB"}</b> ${from ? setBadge(from.set_name) : ""}</p>` : ""}
          ${pushed ? `<p class="msg warn">${esc(name)}'s schedule is already in Assembled, and moving or unassigning them here does not change Assembled. Delete their new-schedule shifts in Assembled first, then move them and push them again (or unassign them).</p>
          <label class="check"><input type="checkbox" class="mPushedOk" /> I have deleted ${esc(name)}'s shifts in Assembled</label>` : ""}
          ${openShells.length ? `
          <label for="seatPick${id}">${moving ? `Move ${esc(name)} to a shell with an open seat` : `Give ${esc(name)} an open seat`}</label>
          <select id="seatPick${id}"><option value="">Pick a shell with an open seat</option>${openShells.map(s=>{ const left = s.seats - (seatsTaken[s.id] || 0);
            return `<option value="${s.id}">${esc(describeShell(s, false))}${s.set_name ? ` (${esc(setLabel(s.set_name))})` : ""}, ${left} of ${s.seats} open</option>`; }).join("")}</select>
          <p class="muted">Saved to the ${esc(lob)} results straight away, without re-running Auto assign, so nobody else's shift changes${moving ? " and their current seat opens up for someone else" : ""}. It shows as Manual in Results, and if Auto assign is ever run again they keep this shell.</p>
          <div class="actions"><button class="small mSave" type="button">${moving ? "Move to this shell" : "Give this seat"}</button><button class="small ghost mCancel" type="button">Cancel</button></div>`
          : `<p class="msg warn">${moving ? "No other" : "Every"} ${esc(lob)} shell has an open seat. Add a seat or a shell on the Shift shells tab first.</p>
          <div class="actions"><button class="small ghost mCancel" type="button">Close</button></div>`}
          ${moving ? `<div class="unassign-box">
            <p class="muted">Or take the shift away: ${esc(name)} is left with no shift, their seat opens for someone else, and their manual assignment is cleared, so a later Auto assign treats them like everyone else.</p>
            <div class="actions"><button class="small danger mUnassign" type="button">Unassign shift</button></div></div>` : ""}
          <div class="mMsg"></div></div></td></tr>`);
        const row = tr.nextElementSibling, msg = row.querySelector(".mMsg");
        row.querySelector(".mCancel").onclick = ()=> row.remove();
        if(row.querySelector(".mUnassign")) row.querySelector(".mUnassign").onclick = async ()=>{
          if(pushed && !row.querySelector(".mPushedOk").checked){ msg.innerHTML = `<div class="msg err">Delete their shifts in Assembled first, then tick the box.</div>`; return; }
          if(!confirm(`Unassign ${name}'s shift${from ? ` (${describeShell(from, false)})` : ""}?

They are left with no shift and their seat opens for someone else. Nobody else changes.`)) return;
          const btn = row.querySelector(".mUnassign");
          btn.disabled = true;
          await sb.rpc("expire_closed_trades");   // an unanswered trade from a closed window no longer blocks it
          const { error } = await sb.rpc("unassign_shift", { p_agent_id:id, p_pushed_ok:pushed });
          if(error){
            btn.disabled = false;
            msg.innerHTML = `<div class="msg err">${esc(/unassign_shift/.test(error.message) ? "Run the updated manual-assignments.sql in Supabase first." : error.message)}</div>`; return;
          }
          const pub = await lobPublished(lob);
          await loadAgents();
          el("#bulkMsg").innerHTML = `<div class="msg good">Unassigned ${esc(name)}'s shift. Their seat${from ? ` on ${esc(describeShell(from, false))}` : ""} is open, and they show as <b>No shift yet</b>.
            ${pub ? "Results are published, so they now see no assigned shift." : ""} Give them an open seat any time.</div>`;
        };
        if(row.querySelector(".mSave")) row.querySelector(".mSave").onclick = async ()=>{
          const shift_id = Number(row.querySelector("select").value);
          if(!shift_id){ msg.innerHTML = `<div class="msg err">Pick a shell first.</div>`; return; }
          if(pushed && !row.querySelector(".mPushedOk").checked){ msg.innerHTML = `<div class="msg err">Delete their shifts in Assembled first, then tick the box.</div>`; return; }
          if(moving && !confirm(`${what} ${name} to ${describeShell(shellById[shift_id], false)}?

Their current shell gets an open seat. Nobody else changes.`)) return;
          row.querySelector(".mSave").disabled = true;
          const fn = moving ? "move_to_open_seat" : "assign_open_seat";
          if(moving) await sb.rpc("expire_closed_trades");   // an unanswered trade from a closed window no longer blocks the move
          const { error } = await sb.rpc(fn, moving ? { p_agent_id:id, p_shift_id:shift_id, p_pushed_ok:pushed } : { p_agent_id:id, p_shift_id:shift_id });
          if(error){
            row.querySelector(".mSave").disabled = false;
            msg.innerHTML = `<div class="msg err">${esc(new RegExp(fn).test(error.message) ? "Run the updated manual-assignments.sql in Supabase first." : error.message)}</div>`; return;
          }
          const pub = await lobPublished(lob);
          await loadAgents();
          el("#bulkMsg").innerHTML = `<div class="msg good">${esc(name)} ${moving ? "moved to" : "now has"} ${esc(describeShell(shellById[shift_id], false))}.
            ${pub ? "Results are published, so they can see it now." : pub === null ? "They will see it once you publish the results." : ""}
            ${pushed ? "<b>Push them again</b>: " : "To put it in Assembled, use "}Apply to Assembled with <b>Only the agents I pick</b>.</div>`;
        };
        return;
      }
      const options = [...lobShells].sort((a,c)=>String(a.set_name || "").localeCompare(String(c.set_name || "")) || a.id - c.id).map(s=>{
        const used = (manualUse[s.id] || 0) - (current && current.shift_id === s.id ? 1 : 0), full = used >= s.seats;
        return `<option value="${s.id}" ${current && current.shift_id === s.id ? "selected" : ""} ${full ? "disabled" : ""}>${esc(describeShell(s, false))}${s.set_name ? ` (${esc(setLabel(s.set_name))})` : ""}, ${s.seats} seat${s.seats===1?"":"s"}${used ? `, ${used} manually assigned` : ""}${full ? " (full)" : ""}</option>`;
      }).join("");
      tr.insertAdjacentHTML("afterend", `<tr class="manual-row" data-for="${id}"><td colspan="${tr.children.length}"><div class="manual-edit">
        <label for="manualPick${id}">Assign ${esc(name)} directly to</label>
        <select id="manualPick${id}"><option value="">Pick a shift shell</option>${options}</select>
        <p class="muted">Auto assign places this agent first, ahead of every accommodation tier, and ignores their own picks. The agent's bidding page does not change, and other agents still see this shell as before.</p>
        <div class="actions">
          <button class="small mSave" type="button">${current ? "Save change" : "Assign"}</button>
          ${current ? `<button class="small danger mRemove" type="button">Remove manual assignment</button>` : ""}
          <button class="small ghost mCancel" type="button">Cancel</button>
        </div><div class="mMsg"></div></div></td></tr>`);
      const row = tr.nextElementSibling, msg = row.querySelector(".mMsg");
      row.querySelector(".mCancel").onclick = ()=> row.remove();
      row.querySelector(".mSave").onclick = async ()=>{
        const shift_id = Number(row.querySelector("select").value);
        if(!shift_id){ msg.innerHTML = `<div class="msg err">Pick a shift shell first.</div>`; return; }
        const { error } = await sb.from("manual_assignments").upsert({ agent_id:id, shift_id }, { onConflict:"agent_id" });
        if(error){ msg.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
        await loadAgents();
        el("#bulkMsg").innerHTML = `<div class="msg good">${esc(name)} is manually assigned to ${esc(describeShell(shellById[shift_id], false))}. Auto assign will place them first.</div>`;
      };
      if(row.querySelector(".mRemove")) row.querySelector(".mRemove").onclick = async ()=>{
        const { error } = await sb.from("manual_assignments").delete().eq("agent_id", id);
        if(error){ msg.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
        await loadAgents();
        el("#bulkMsg").innerHTML = `<div class="msg good">Removed ${esc(name)}'s manual assignment. Auto assign will use their picks again.</div>`;
      };
    };
  });
  // Shows one agent's ranking, in order, under their row.
  box.querySelectorAll("button[data-view-bid]").forEach(b=>{
    b.onclick = ()=>{
      const tr = b.closest("tr"), open = tr.nextElementSibling;
      if(open && open.classList.contains("bid-view-row")){ open.remove(); b.textContent = "View"; return; }
      const cols = tr.children.length, list = bidsOf[Number(b.dataset.viewBid)] || [];
      tr.insertAdjacentHTML("afterend", `<tr class="bid-view-row"><td colspan="${cols}"><ol class="bid-view">
        ${list.map(x=>{ const s = shellById[x.shift_id];
          return `<li>${s ? `${esc(describeShell(s, false))} ${setBadge(s.set_name)}` : `<span class="muted">shell from another LOB (#${x.shift_id})</span>`}</li>`; }).join("")}
      </ol></td></tr>`);
      b.textContent = "Hide";
    };
  });
  el("#pickAll").onchange = e=>{
    box.querySelectorAll(".pick-one").forEach(c=>{ c.checked = e.target.checked; });
    updateSelection();
  };
  box.querySelectorAll(".pick-one").forEach(c=>{ c.onchange = updateSelection; });
  box.querySelectorAll("button[data-id]").forEach(b=>{
    b.onclick = ()=> setExcluded([Number(b.dataset.id)], !removed);
  });
  box.querySelectorAll("button[data-clear-bids]").forEach(b=>{
    b.onclick = ()=> clearAgentBids(Number(b.dataset.clearBids), b.dataset.name, (bidsOf[Number(b.dataset.clearBids)] || []).length);
  });
  updateSelection();
}
// Deletes one agent's saved picks and their submit time, so they show as not bid yet and rank again
// (while their LOB's window is open). Their place for shared ranks starts over, like cancelling a window.
async function clearAgentBids(id, name, n){
  if(!confirm(`Clear ${name}'s ${n} saved pick${n===1?"":"s"}?\n\nThey will show as "Not yet" and need to rank their shifts again while the bidding window is open. If they don't, auto assign gives them a random open seat. Their submit time is cleared too, so for a shared rank they go by when they bid again.\n\nThis cannot be undone.`)) return;
  const { data: gone, error } = await sb.from("bids2").delete().eq("agent_id", id).select("id");
  if(error) return alert(`Could not clear the picks: ${error.message}`);
  if(!gone?.length) return alert("No picks were cleared. You may not have the permission to change bids (Bid & trade windows or Shift shells).");
  const { error: e2 } = await sb.from("agents").update({ bid_submitted_at: null }).eq("id", id);
  if(e2) alert(`The picks are cleared, but the submit time could not be: ${e2.message}`);
  loadAgents();
}
function selectedAgentIds(){
  return [...document.querySelectorAll("#agentList .pick-one:checked")].map(c=>Number(c.value));
}
function updateSelection(){
  const n = selectedAgentIds().length, boxes = document.querySelectorAll("#agentList .pick-one"), all = el("#pickAll");
  el("#selCount").textContent = `${n} selected`;
  el("#bulkBtn").disabled = !n;
  const removed = el("#showRemoved")?.checked;
  for(const id of ["#accomOn", "#accomOff"]){ const b = el(id); if(b){ b.disabled = !n; b.hidden = !!removed; } }
  if(el("#accomTier")) el("#accomTier").hidden = !!removed;
  if(all){ all.checked = n>0 && n===boxes.length; all.indeterminate = n>0 && n<boxes.length; }
}
// For forgotten passwords: the old password stops working and the person creates a new one
// the next time they enter their email on the sign-in page.
async function resetLogin(email, name){
  const msg = el("#bulkMsg");
  if(!confirm(`Reset ${name}'s login?\n\nTheir current password stops working right away. Next time they enter ${email} on the sign-in page, they will be asked to create a new password.\n\nTell them to do it soon: until they do, anyone who enters their email can set the password.`)) return;
  try{
    await authedFetch("/api/accounts", { method:"POST", body:JSON.stringify({ emails:[email] }) });
    msg.innerHTML = `<div class="msg good">Reset ${esc(name)}'s login. Tell them to go to ${esc(location.origin)}, enter ${esc(email)}, and create a new password.</div>`;
  }catch(err){ msg.innerHTML = `<div class="msg err">${esc(err.message)}</div>`; }
  loadAgents();
}
// Manual assignments, agent id -> { agent_id, shift_id, assigned_by, assigned_at }. Empty if the
// table is not set up yet. All admins can read them; only manual assigners can change them.
async function loadManual(){
  const { data, error } = await selectAll(()=>sb.from("manual_assignments").select("agent_id,shift_id,assigned_by,assigned_at"), "agent_id");
  return error ? {} : Object.fromEntries((data || []).map(m=>[m.agent_id, m]));
}
// Approved accommodations go before everyone else in auto assign (see assignShifts).
async function setAccommodation(ids, on, tier){
  const msg = el("#bulkMsg");
  if(!ids.length) return;
  if(on && !ACCOM_TIERS.includes(tier)){ msg.innerHTML = `<div class="msg err">Pick Tier 1, 2 or 3 first.</div>`; return; }
  const who = `${ids.length} ${ids.length===1?"person":"people"}`;
  const { data, error } = await sb.from("agents").update({ accommodation: on, accommodation_tier: on ? tier : null }).in("id", ids).select("id");
  if(error){
    msg.innerHTML = `<div class="msg err">${/accommodation/.test(error.message)
      ? "The accommodation tiers are not in the database yet. Run the Accommodation tiers SQL in Supabase first."
      : esc(error.message)}</div>`;
    return;
  }
  msg.innerHTML = `<div class="msg good">${on ? `Approved ${who} for accommodation, Tier ${tier}. In ${esc(currentLob || "their LOB")}, Tier 1 is placed first, then Tier 2, then Tier 3, each in rank order, before everyone else.` : `Cleared the accommodation for ${who}.`}${data && data.length < ids.length ? ` (${ids.length - data.length} could not be changed.)` : ""}</div>`;
  loadAgents();
}
// Removed people stay in the table with excluded = true, so a later sync does not bring them back.
async function setExcluded(ids, excluded){
  const msg = el("#bulkMsg");
  if(!ids.length) return;
  const who = `${ids.length} ${ids.length===1?"person":"people"}`;
  if(excluded && !confirm(`Remove ${who} from shift bidding?\n\nThey stay removed after future syncs from Assembled. You can bring them back with "Show removed people".`)) return;
  el("#bulkBtn").disabled = true;
  const { error } = await sb.from("agents").update({ excluded }).in("id", ids);
  if(error){ msg.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; updateSelection(); return; }
  msg.innerHTML = `<div class="msg good">${excluded?"Removed":"Restored"} ${who}.</div>`;
  loadAgents();
}

// ---- Shift shells tab
async function adminShifts(){
  const lob = esc(currentLob);
  el("#panel").innerHTML = `
    <div class="card layer span-8">
      <h2>Add a ${lob} shift shell</h2>
      <div class="row">
        <div style="max-width:160px"><label for="sSeats">Seats</label><input id="sSeats" type="number" min="1" value="1" /></div>
        <div style="max-width:220px"><label for="sSet">Set (optional)</label>
          <input id="sSet" list="setNames" maxlength="20" placeholder="For example A or B" /><datalist id="setNames"></datalist></div>
      </div>
      <label>Days of the week</label>
      <div class="daypick" id="dayPick">
        ${DAY_NAMES.map((d,i)=>`<label><input type="checkbox" value="${i}" ${i>=1&&i<=5?"checked":""}/> ${d}</label>`).join("")}
      </div>
      <div class="row">
        <div><label>Start time</label><input id="sStart" type="time" value="08:00" /></div>
        <div><label>End time</label><input id="sEnd" type="time" value="17:00" /></div>
        <div><label>Timezone</label><select id="sTz">${TZ_LIST.map(t=>`<option ${t==="America/New_York"?"selected":""}>${t}</option>`).join("")}</select></div>
      </div>
      <div class="actions"><button id="addShift">Add shift shell</button></div>
      <div id="shiftMsg"></div>
    </div>
    <aside class="note span-4 drop">
      <h3>Good to know</h3>
      <p>If the end time is earlier than the start time, the shift is overnight and ends the next day.</p>
      <p>Seats is how many agents can win this shell.</p>
      <p>Times are local to the timezone you pick.</p>
      <p>Only ${lob} agents can see and bid on ${lob} shells.</p>
    </aside>
    <div class="card start-3">
      <h2>Upload ${lob} shift shells from CSV</h2>
      <p class="muted">Columns: <b>days, start, end, timezone, seats</b>, and optionally <b>set</b> (for example A or B), in any order. Days like <b>Mon-Fri</b> or <b>Sat Sun</b>; times like <b>08:00</b> or <b>5:30 PM</b>; timezone like <b>America/New_York</b> or <b>ET</b> (blank means America/New_York); seats blank means 1. A <b>lob</b> column is optional: rows for another LOB are skipped. You will see a preview before anything is saved.</p>
      <input type="file" id="shellCsvFile" accept=".csv,text/csv" />
      <div class="actions"><button class="ghost" id="shellCsvTemplate">Download template</button></div>
      <div id="shellCsvMsg"></div>
      <div id="shellCsvPreview"></div>
      <div class="actions" id="shellCsvSave" hidden><button id="shellCsvAdd">Add shift shells</button></div>
    </div>
    <div class="card"><h2>${lob} shift shells</h2><div id="shiftList" class="muted">Loading</div></div>`;
  el("#addShift").onclick = addShift;
  el("#shellCsvFile").onchange = previewShellCsv;
  el("#shellCsvAdd").onclick = addShellCsv;
  el("#shellCsvTemplate").onclick = ()=> downloadCsv(`${currentLob.replace(/[^a-z0-9]+/gi,"-").toLowerCase()}-shift-shells.csv`, [
    "set,days,start,end,timezone,seats",
    "A,Mon-Fri,08:00,17:00,America/New_York,4",
    "A,Sat Sun,10:00,19:00,America/New_York,2",
    "B,Mon-Thu,22:00,07:00,America/Chicago,3",
  ]);
  loadShellList();
}

// Shift shells read from the uploaded CSV that passed every check, waiting for "Add".
let pendingShells = [];
async function previewShellCsv(){
  const msg = el("#shellCsvMsg"), out = el("#shellCsvPreview"), addBtn = el("#shellCsvAdd"), f = el("#shellCsvFile").files[0];
  pendingShells = []; addBtn.disabled = true; addBtn.textContent = "Add shift shells"; out.innerHTML = ""; msg.innerHTML = "";
  el("#shellCsvSave").hidden = true;
  if(!f) return;
  const rows = parseCsv(await f.text());
  if(rows.length < 2){ msg.innerHTML = `<div class="msg err">The file needs a header row and at least one shift.</div>`; return; }

  const header = rows[0].map(h=>h.trim().toLowerCase());
  const col = {};
  for(const [key, names] of Object.entries(SHELL_COLUMNS)) col[key] = header.findIndex(h=>names.includes(h));
  const missing = ["days","start","end"].filter(k=>col[k] < 0);
  if(missing.length){
    msg.innerHTML = `<div class="msg err">Missing column${missing.length>1?"s":""}: ${missing.join(", ")}. The first row must be headers, e.g. days,start,end,timezone,seats</div>`;
    return;
  }

  const [lobs, existingRes] = await Promise.all([ getLobs(true), sb.from("shift_shells").select("lob,days,start_local,end_local,timezone,set_name").is("archived_at", null) ]);
  const lobByLower = Object.fromEntries(lobs.map(l=>[l.toLowerCase(), l]));
  const keyOf = s => [s.lob, s.days, s.start_local, s.end_local, s.timezone, s.set_name || ""].join("|");
  const seen = new Set((existingRes.data||[]).map(keyOf)), inFile = new Set();
  const cell = (r, k) => col[k] < 0 ? "" : String(r[col[k]] ?? "").trim();

  const checked = rows.slice(1).map((r, i)=>{
    const line = i + 2, problems = [];
    const lobText = cell(r,"lob"), namedLob = lobText ? lobByLower[lobText.toLowerCase()] : currentLob;
    if(!namedLob) problems.push(`Unknown LOB "${lobText}"`);
    else if(namedLob !== currentLob){
      return { line, shell:null, status:"other", problems:[`Belongs to ${namedLob}`], raw:{ lob:lobText, set:cell(r,"set"), days:cell(r,"days"),
        start:cell(r,"start"), end:cell(r,"end"), timezone:cell(r,"timezone"), seats:cell(r,"seats") } };
    }
    const lob = currentLob;
    const days = parseDays(cell(r,"days"));
    if(!days) problems.push(`Can't read days "${cell(r,"days")}"`);
    const start_local = parseTime(cell(r,"start")), end_local = parseTime(cell(r,"end"));
    if(!start_local) problems.push(`Can't read start "${cell(r,"start")}"`);
    if(!end_local) problems.push(`Can't read end "${cell(r,"end")}"`);
    if(start_local && start_local === end_local) problems.push("Start and end are the same");
    const timezone = parseTimezone(cell(r,"timezone"));
    if(!timezone) problems.push(`Unknown timezone "${cell(r,"timezone")}"`);
    const seatsText = cell(r,"seats"), seats = seatsText === "" ? 1 : Number(seatsText);
    if(!Number.isInteger(seats) || seats < 1) problems.push(`Seats must be a whole number of 1 or more`);

    const shell = problems.length ? null : {
      lob, seats, days: days.join(","), start_local, end_local, timezone, set_name: cleanSetName(cell(r,"set")),
      schedule: `${days.map(d=>DAY_NAMES[d]).join(",")} ${start_local} to ${end_local} ${timezone}`,
    };
    let status = problems.length ? "error" : "ready";
    if(shell){
      const k = keyOf(shell);
      if(seen.has(k)) status = "exists";
      else if(inFile.has(k)) status = "duplicate";
      else inFile.add(k);
    }
    return { line, shell, status, problems, raw: { lob: cell(r,"lob"), set: cell(r,"set"), days: cell(r,"days"), start: cell(r,"start"), end: cell(r,"end"), timezone: cell(r,"timezone"), seats: seatsText } };
  });

  pendingShells = checked.filter(c=>c.status === "ready").map(c=>c.shell);
  const count = s => checked.filter(c=>c.status === s).length;
  const nExists = count("exists"), nRepeat = count("duplicate"), nErr = count("error"), nOther = count("other");
  const showLob = col.lob >= 0, showSet = col.set >= 0;
  const statusCell = c => c.status === "ready" ? `<span class="pill ok">Ready</span>`
    : c.status === "exists" ? `<span class="pill warn">Already exists</span>`
    : c.status === "duplicate" ? `<span class="pill warn">Repeated in file</span>`
    : c.status === "other" ? `<span class="pill warn">${esc(c.problems[0])}, skipped</span>`
    : `<span class="pill err">${esc(c.problems.join("; "))}</span>`;
  out.innerHTML = `<table><thead><tr><th>Line</th>${showLob ? "<th>LOB</th>" : ""}${showSet ? "<th>Set</th>" : ""}<th>Days</th><th>Time</th><th>Timezone</th><th>Seats</th><th>Status</th></tr></thead><tbody>
    ${checked.map(c=>{
      const s = c.shell;
      return `<tr><td>${c.line}</td>
        ${showLob ? `<td>${esc(s ? s.lob : c.raw.lob)}</td>` : ""}
        ${showSet ? `<td>${s ? (setBadge(s.set_name) || '<span class="muted">none</span>') : esc(c.raw.set)}</td>` : ""}
        <td>${esc(s ? s.days.split(",").map(d=>DAY_NAMES[+d]).join(", ") : c.raw.days)}</td>
        <td>${esc(s ? `${s.start_local} to ${s.end_local}` : `${c.raw.start} to ${c.raw.end}`)}</td>
        <td>${esc(s ? s.timezone : c.raw.timezone)}</td>
        <td>${esc(s ? s.seats : c.raw.seats)}</td>
        <td>${statusCell(c)}</td></tr>`;
    }).join("")}</tbody></table>`;

  const parts = [`${pendingShells.length} ${esc(currentLob)} shell${pendingShells.length===1?"":"s"} ready to add`];
  if(nOther) parts.push(`${nOther} belong${nOther===1?"s":""} to another LOB and will be skipped`);
  if(nExists) parts.push(`${nExists} already ${nExists===1?"exists":"exist"} and will be skipped`);
  if(nRepeat) parts.push(`${nRepeat} ${nRepeat===1?"is a repeat":"are repeats"} of an earlier line and will be skipped`);
  if(nErr) parts.push(`${nErr} ${nErr===1?"has a problem":"have problems"} and will be skipped`);
  const addLabel = `Add ${pendingShells.length} shift shell${pendingShells.length===1?"":"s"}`;
  msg.innerHTML = `<div class="msg warn"><b>Preview only, nothing is saved yet.</b> ${parts.join(". ")}.${pendingShells.length ? ` Check the list, then click "${addLabel}" below it to save.` : ""}</div>`;
  if(pendingShells.length){
    el("#shellCsvSave").hidden = false;
    addBtn.disabled = false;
    addBtn.textContent = addLabel;
  }
}
async function addShellCsv(){
  const msg = el("#shellCsvMsg"), addBtn = el("#shellCsvAdd");
  if(!pendingShells.length) return;
  addBtn.disabled = true;
  const { error } = await sb.from("shift_shells").insert(pendingShells);
  if(error){ msg.innerHTML = `<div class="msg err">Nothing was added: ${esc(error.message)}</div>`; addBtn.disabled = false; return; }
  msg.innerHTML = `<div class="msg good">Saved ${pendingShells.length} ${esc(currentLob)} shift shell${pendingShells.length===1?"":"s"}. They are in the list below.</div>`;
  pendingShells = []; addBtn.textContent = "Add shift shells";
  el("#shellCsvFile").value = ""; el("#shellCsvPreview").innerHTML = ""; el("#shellCsvSave").hidden = true;
  loadShellList();
}
async function addShift(){
  const msg = el("#shiftMsg");
  const lob = currentLob;
  const seats = parseInt(el("#sSeats").value,10);
  const days = [...document.querySelectorAll("#dayPick input:checked")].map(i=>i.value);
  const start_local = el("#sStart").value, end_local = el("#sEnd").value, timezone = el("#sTz").value;
  if(isNaN(seats) || seats < 1 || !days.length || !start_local || !end_local){
    msg.innerHTML = `<div class="msg err">Pick at least one day, start and end times, and seats.</div>`; return;
  }
  const names = days.map(n=>DAY_NAMES[+n]).join(",");
  const schedule = `${names} ${start_local} to ${end_local} ${timezone}`;
  const set_name = cleanSetName(el("#sSet").value);
  const { error } = await sb.from("shift_shells")
    .insert([{ lob, seats, days: days.join(","), start_local, end_local, timezone, schedule, set_name }]);
  if(error){ msg.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
  msg.innerHTML = `<div class="msg good">Shift shell added${set_name ? ` to ${esc(setLabel(set_name))}` : ""}.</div>`;
  loadShellList();
}
// How the shell list is ordered: as set up, by how many agents picked it, or by #1 picks.
let shellSort = "list", shellShow = "all";
async function loadShellList(){
  const box = el("#shiftList");
  const [{ data, error }, { data: lobAgents }] = await Promise.all([
    sb.from("shift_shells").select("*").eq("lob", currentLob).is("archived_at", null).order("set_name", { ascending:true, nullsFirst:false }).order("id"),
    sb.from("agents").select("id,name,rank").eq("lob", currentLob).eq("excluded", false),
  ]);
  if(error){ box.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
  // Demand: which agents put each shell in their picks, and at what position.
  // Filled: how many of the LOB's agents the saved auto assign results put on each shell.
  const agentById = Object.fromEntries((lobAgents || []).map(a=>[a.id, a]));
  const [{ data: lobBids }, { data: lobAsg }] = lobAgents?.length
    ? await Promise.all([
        selectAll(()=>sb.from("bids2").select("id,agent_id,shift_id,priority").in("agent_id", lobAgents.map(a=>a.id))),
        selectAll(()=>sb.from("assignments").select("id,agent_id,shift_id").in("agent_id", lobAgents.map(a=>a.id))),
      ])
    : [{ data: [] }, { data: [] }];
  const filledBy = {};   // shell id -> agents assigned to it
  for(const a of lobAsg || []) filledBy[a.shift_id] = (filledBy[a.shift_id] || 0) + 1;
  const assigned = (lobAsg || []).length, filled = id => filledBy[id] || 0, open = r => Math.max(0, r.seats - filled(r.id));
  const pickers = {};   // shell id -> [{ agent, priority }]
  for(const b of lobBids || []) if(agentById[b.agent_id]) (pickers[b.shift_id] ||= []).push({ agent: agentById[b.agent_id], priority: b.priority });
  for(const list of Object.values(pickers)) list.sort((x, y)=>x.priority - y.priority || (x.agent.rank ?? Infinity) - (y.agent.rank ?? Infinity));
  const bidders = new Set((lobBids || []).filter(b=>agentById[b.agent_id]).map(b=>b.agent_id)).size;
  const pickedBy = id => (pickers[id] || []).length, firstPicks = id => (pickers[id] || []).filter(p=>p.priority === 1).length;
  if(shellSort === "picked") data.sort((a, b)=>pickedBy(b.id) - pickedBy(a.id) || firstPicks(b.id) - firstPicks(a.id));
  if(shellSort === "first") data.sort((a, b)=>firstPicks(b.id) - firstPicks(a.id) || pickedBy(b.id) - pickedBy(a.id));
  if(shellSort === "open") data.sort((a, b)=>open(b) - open(a) || filled(a.id) - filled(b.id));
  const filledCell = r => { const n = filled(r.id);
    if(!assigned) return `<span class="muted">-</span>`;
    const cls = n > r.seats ? "over" : n === 0 ? "fill-empty" : n < r.seats ? "fill-part" : "fill-full";
    return `<span class="fill ${cls}" title="${n > r.seats ? "More agents than seats" : n < r.seats ? `${r.seats - n} seat${r.seats - n===1?"":"s"} open` : "Every seat is taken"}">${n} of ${r.seats}</span>`; };
  // What the list shows; the summary above it always counts every shell.
  const shown = !assigned || shellShow === "all" ? data : data.filter(r=>shellShow === "empty" ? filled(r.id) === 0 : open(r) > 0);
  const pct = n => bidders ? Math.round(100 * n / bidders) : 0;
  const demandCell = r => { const n = pickedBy(r.id);
    return n ? `<div class="demand"><span class="meter"><span style="width:${pct(n)}%"></span></span><b>${pct(n)}%</b> <span class="muted">${n} agent${n===1?"":"s"}</span></div>` : `<span class="muted">nobody yet</span>`; };
  const firstCell = r => { const n = firstPicks(r.id);
    return n ? `<span class="${n > r.seats ? "over" : ""}" title="${n} agent${n===1?"":"s"} put this first, for ${r.seats} seat${r.seats===1?"":"s"}">${n}</span>` : `<span class="muted">0</span>`; };
  const setNames = [...new Set(data.map(r=>r.set_name).filter(Boolean))].sort();
  if(el("#setNames")) el("#setNames").innerHTML = setNames.map(n=>`<option value="${esc(n)}"></option>`).join("");
  if(!data.length){ box.innerHTML = `No ${esc(currentLob)} shift shells yet.`; return; }
  const seatsOf = rows => rows.reduce((n, r)=>n + (r.seats||0), 0);
  const perSet = setNames.map(n=>{ const rows = data.filter(r=>r.set_name === n);
    return `${setBadge(n)} ${rows.length} shell${rows.length===1?"":"s"}, ${seatsOf(rows)} seats`; });
  const noSet = data.filter(r=>!r.set_name);
  if(setNames.length && noSet.length) perSet.push(`No set: ${noSet.length} shell${noSet.length===1?"":"s"}, ${seatsOf(noSet)} seats`);
  const openSeats = data.reduce((n, r)=>n + open(r), 0), emptyShells = data.filter(r=>filled(r.id) === 0).length;
  box.innerHTML = `<p class="muted">${data.length} shell${data.length===1?"":"s"}, ${seatsOf(data)} seat${seatsOf(data)===1?"":"s"} in total.${assigned
      ? ` Auto assign results: <b>${assigned}</b> filled, <b>${openSeats}</b> open${emptyShells ? ` (${emptyShells} shell${emptyShells===1?"":"s"} nobody got)` : ""}.` : ""}</p>
    ${perSet.length ? `<p class="set-summary">${perSet.join('<span class="sep"></span>')}</p>` : ""}
    <div class="bulkbar">
      <span id="shSel">0 selected</span>
      <label class="inline-label" for="shBulkSet">Set to</label>
      <input id="shBulkSet" class="pick-filter" list="setNames" maxlength="20" placeholder="A or B" style="max-width:110px" />
      <button class="small" id="shBulkApply" type="button" disabled>Apply to selected</button>
      <button class="small ghost" id="shBulkClear" type="button" disabled>Remove set</button>
      <span class="bulk-gap"></span>
      <button class="small ghost" id="shSelAll" type="button">Select all ${shown.length}${shown.length < data.length ? " shown" : ""}</button>
      <button class="small danger" id="shBulkDel" type="button" disabled>Remove selected</button>
    </div>
    <div class="confirm-panel" id="shDelPanel" hidden>
      <p id="shDelText"></p>
      <div id="shDelUsed" hidden>
        <label class="check"><input type="checkbox" id="shDelAlso" /> Also delete the rankings and assignments that use them</label>
        <p class="muted" id="shDelNote"></p>
      </div>
      <div class="actions"><button class="danger" id="shDelGo" type="button">Remove</button><button class="ghost" id="shDelCancel" type="button">Keep them</button></div>
      <div id="shDelMsg"></div>
    </div>
    <div id="shListMsg"></div>
    <div class="demand-head">
      <span>${bidders ? `<b>Picked by</b> is the share of the ${bidders} ${esc(currentLob)} agent${bidders===1?"":"s"} who have bid that put the shell in their picks. <b>As #1</b> is how many put it first; red means more than its seats.`
        : `Nobody in ${esc(currentLob)} has bid yet, so there is no demand to show.`}</span>
      <label class="inline-label" for="shSort">Order</label>
      <select id="shSort" class="bid-filter">
        <option value="list" ${shellSort === "list" ? "selected" : ""}>As set up</option>
        <option value="picked" ${shellSort === "picked" ? "selected" : ""}>Most picked</option>
        <option value="first" ${shellSort === "first" ? "selected" : ""}>Most #1 picks</option>
        ${assigned ? `<option value="open" ${shellSort === "open" ? "selected" : ""}>Most open seats</option>` : ""}
      </select>
      ${assigned ? `<label class="inline-label" for="shShow">Show</label>
      <select id="shShow" class="bid-filter">
        <option value="all" ${shellShow === "all" ? "selected" : ""}>All shells</option>
        <option value="open" ${shellShow === "open" ? "selected" : ""}>With open seats</option>
        <option value="empty" ${shellShow === "empty" ? "selected" : ""}>Nobody got</option>
      </select>` : ""}
    </div>
    ${shown.length ? "" : `<p class="muted">No shells match. Every ${esc(currentLob)} seat is taken.</p>`}
    <table><thead><tr><th class="pick"><input type="checkbox" id="shPickAll" aria-label="Select every shell" /></th>
      <th>Set</th><th>Schedule</th><th>Seats</th><th title="Agents the saved auto assign results put on this shell">Filled</th><th>Picked by</th><th>As #1</th><th></th></tr></thead><tbody>
    ${shown.map(r=>`<tr data-row="${r.id}"><td class="pick"><input type="checkbox" class="sh-pick" value="${r.id}" aria-label="Select shell" /></td>
      <td>${setBadge(r.set_name) || `<span class="muted">none</span>`}</td><td>${esc(describeShell(r, false))}</td><td>${r.seats}</td>
      <td>${filledCell(r)}</td><td>${demandCell(r)}</td><td>${firstCell(r)}</td>
      <td style="text-align:right;white-space:nowrap">${pickedBy(r.id) ? `<button class="small ghost" data-who="${r.id}">Who</button>` : ""}
        <button class="small ghost" data-edit="${r.id}">Edit</button>
        <button class="small danger" data-id="${r.id}">Remove</button></td></tr>`).join("")}
    </tbody></table>`;

  const msg = el("#shListMsg"), picks = ()=> [...box.querySelectorAll(".sh-pick:checked")].map(c=>Number(c.value));
  const updatePicks = ()=>{
    const n = picks().length; el("#shSel").textContent = `${n} selected`;
    el("#shBulkApply").disabled = el("#shBulkClear").disabled = el("#shBulkDel").disabled = !n;
    el("#shBulkDel").textContent = n ? `Remove ${n === data.length ? "all " : ""}${n} selected` : "Remove selected";
    el("#shDelPanel").hidden = true;
    const all = el("#shPickAll"), boxes = box.querySelectorAll(".sh-pick");
    all.checked = n > 0 && n === boxes.length; all.indeterminate = n > 0 && n < boxes.length;
  };
  box.querySelectorAll(".sh-pick").forEach(c=>{ c.onchange = updatePicks; });
  el("#shPickAll").onchange = e=>{ box.querySelectorAll(".sh-pick").forEach(c=>{ c.checked = e.target.checked; }); updatePicks(); };
  const bulkSet = async name=>{
    const ids = picks();
    if(!ids.length) return;
    const { error } = await sb.from("shift_shells").update({ set_name: name }).in("id", ids);
    if(error){ msg.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
    await loadShellList();
    el("#shListMsg").innerHTML = `<div class="msg good">${name ? `Put ${ids.length} shell${ids.length===1?"":"s"} in ${esc(setLabel(name))}.` : `Removed the set from ${ids.length} shell${ids.length===1?"":"s"}.`}</div>`;
  };
  el("#shBulkApply").onclick = ()=>{
    const name = cleanSetName(el("#shBulkSet").value);
    if(!name){ msg.innerHTML = `<div class="msg err">Type a set name first, for example A.</div>`; return; }
    bulkSet(name);
  };
  el("#shBulkClear").onclick = ()=> bulkSet(null);
  el("#shSelAll").onclick = ()=>{ box.querySelectorAll(".sh-pick").forEach(c=>{ c.checked = true; }); updatePicks(); };

  // Removing several shells: shells that agents ranked or were assigned to can only go
  // together with those rankings and assignments, so the admin chooses whether to include them.
  el("#shBulkDel").onclick = async ()=>{
    const ids = picks(), panel = el("#shDelPanel"), go = el("#shDelGo");
    if(!ids.length) return;
    panel.hidden = false; el("#shDelMsg").innerHTML = ""; el("#shDelUsed").hidden = true;
    el("#shDelText").textContent = "Checking which of these shells are in use"; go.disabled = true;
    const [bidRes, asgRes] = await Promise.all([
      selectAll(()=> sb.from("bids2").select("id,agent_id,shift_id").in("shift_id", ids)),
      selectAll(()=> sb.from("assignments").select("id,agent_id,shift_id").in("shift_id", ids)),
    ]);
    if(bidRes.error || asgRes.error){ el("#shDelText").textContent = (bidRes.error || asgRes.error).message; return; }
    // Shells someone is manually assigned to are always kept; remove the manual assignment first.
    const lockedShells = new Set(Object.values(await loadManual()).map(m=>m.shift_id));
    const locked = ids.filter(id=>lockedShells.has(id));
    const used = new Set([...bidRes.data, ...asgRes.data].map(r=>r.shift_id).filter(id=>!lockedShells.has(id)));
    const unused = ids.filter(id=>!used.has(id) && !lockedShells.has(id));
    const bidders = new Set(bidRes.data.map(r=>r.agent_id)).size, assigned = new Set(asgRes.data.map(r=>r.agent_id)).size;
    const plural = (n, one, many) => `${n} ${n===1 ? one : many}`;
    el("#shDelText").innerHTML = `Remove <b>${plural(ids.length, "shift shell", "shift shells")}</b> from ${esc(currentLob)}? This cannot be undone.`;
    const also = el("#shDelAlso");
    also.checked = false;
    const refresh = ()=>{
      const n = also.checked ? ids.length - locked.length : unused.length;
      go.disabled = !n;
      go.textContent = !used.size ? `Remove ${plural(n, "shell", "shells")}`
        : also.checked ? `Remove ${plural(n, "shell", "shells")} and their rankings`
        : n ? `Remove only the ${plural(n, "unused shell", "unused shells")}` : "Nothing unused to remove";
    };
    if(used.size){
      const who = [bidders ? `${plural(bidders, "agent has", "agents have")} ranked them` : "",
                   assigned ? `${plural(assigned, "agent is", "agents are")} assigned to them` : ""].filter(Boolean).join(" and ");
      el("#shDelUsed").hidden = false;
      el("#shDelNote").innerHTML = `${plural(used.size, "of these shells is", "of these shells are")} in use: ${who}.
        Leave this unticked to remove only the ${plural(unused.length, "shell", "shells")} nobody has used.
        If you tick it, agents keep the rest of their ranking${assigned ? ", and you should re-run Auto assign for the agents who lose their assigned shift" : ""}. Shifts already in Assembled are not changed.`;
    }
    if(locked.length){
      el("#shDelText").insertAdjacentHTML("beforeend", ` <span class="muted">${plural(locked.length, "of them has", "of them have")} a manual assignment and will be kept. Remove the manual assignment on the Agents tab first.</span>`);
    }
    also.onchange = refresh; refresh();
  };
  el("#shDelCancel").onclick = ()=>{ el("#shDelPanel").hidden = true; };
  el("#shDelGo").onclick = async ()=>{
    const go = el("#shDelGo"), out = el("#shDelMsg"), ids = picks(), withUsed = el("#shDelAlso").checked;
    go.disabled = true; out.innerHTML = "";
    const fail = e => { out.innerHTML = `<div class="msg err">${esc(e.message)}</div>`; go.disabled = false; };
    const lockedShells = new Set(Object.values(await loadManual()).map(m=>m.shift_id));
    let targets = ids.filter(id=>!lockedShells.has(id));
    if(withUsed && targets.length){
      for(const table of ["bids2", "assignments"]){
        const { error } = await sb.from(table).delete().in("shift_id", targets);
        if(error) return fail(error);
      }
    }else{
      const [b, a] = await Promise.all([
        selectAll(()=> sb.from("bids2").select("id,shift_id").in("shift_id", ids)),
        selectAll(()=> sb.from("assignments").select("id,shift_id").in("shift_id", ids)),
      ]);
      if(b.error || a.error) return fail(b.error || a.error);
      const used = new Set([...b.data, ...a.data].map(r=>r.shift_id));
      targets = targets.filter(id=>!used.has(id));
    }
    if(!targets.length) return fail(new Error("Every selected shell is in use. Tick the box to remove them with their rankings."));
    const { error } = await sb.from("shift_shells").delete().in("id", targets);
    if(error) return fail(error);
    const kept = ids.length - targets.length;
    await loadShellList();
    el("#shListMsg").innerHTML = `<div class="msg good">Removed ${targets.length} shell${targets.length===1?"":"s"}${withUsed ? " and the rankings and assignments that used them" : ""}.${kept ? ` Kept ${kept} that agents have ranked or been assigned to.` : ""}</div>`;
  };

  box.querySelectorAll("button[data-id]").forEach(b=>{
    b.onclick = async ()=>{
      if(!confirm("Remove this shift shell?")) return;
      const { error } = await sb.from("shift_shells").delete().eq("id", b.dataset.id);
      if(error){
        msg.innerHTML = /foreign key|violates/i.test(error.message)
          ? `<div class="msg err">This shell cannot be removed because agents have ranked it or been assigned to it. Use Edit to change it instead, or tick it and use Remove selected, which can delete it together with its rankings.</div>`
          : `<div class="msg err">${esc(error.message)}</div>`;
        return;
      }
      loadShellList();
    };
  });
  box.querySelectorAll("button[data-edit]").forEach(b=>{
    b.onclick = ()=> editShellRow(data.find(r=>r.id === Number(b.dataset.edit)));
  });
  el("#shSort").onchange = e=>{ shellSort = e.target.value; loadShellList(); };
  if(el("#shShow")) el("#shShow").onchange = e=>{ shellShow = e.target.value; loadShellList(); };
  // Who picked a shell, in order of the position they gave it (then rank), under its row.
  box.querySelectorAll("button[data-who]").forEach(b=>{
    b.onclick = ()=>{
      const tr = b.closest("tr"), open = tr.nextElementSibling;
      if(open && open.classList.contains("who-row")){ open.remove(); b.textContent = "Who"; return; }
      const list = pickers[Number(b.dataset.who)] || [];
      tr.insertAdjacentHTML("afterend", `<tr class="who-row"><td colspan="${tr.children.length}">
        <div class="who-head">${list.length} agent${list.length===1?"":"s"} picked this shell</div>
        <ol class="who-list">${list.map(p=>`<li><span class="pos-chip">#${p.priority}</span> ${esc(p.agent.name)} <span class="muted">${p.agent.rank != null ? `rank ${esc(p.agent.rank)}` : "no rank"}</span></li>`).join("")}</ol>
      </td></tr>`);
      b.textContent = "Hide";
    };
  });
}
// Opens a shell for editing in place of its row in the list.
async function editShellRow(shell){
  const row = document.querySelector(`tr[data-row="${shell.id}"]`);
  if(!row || row.nextElementSibling?.classList.contains("edit-row")) return;
  const days = String(shell.days || "").split(",").map(Number);
  const zones = TZ_LIST.includes(shell.timezone) || !shell.timezone ? TZ_LIST : [shell.timezone, ...TZ_LIST];
  row.hidden = true;
  row.insertAdjacentHTML("afterend", `<tr class="edit-row"><td colspan="${row.children.length}">
    <div class="shell-edit">
      <div class="row">
        <div style="max-width:160px"><label for="eSet${shell.id}">Set</label><input id="eSet${shell.id}" list="setNames" maxlength="20" value="${esc(shell.set_name || "")}" placeholder="none" /></div>
        <div style="max-width:120px"><label for="eSeats${shell.id}">Seats</label><input id="eSeats${shell.id}" type="number" min="1" value="${shell.seats}" /></div>
      </div>
      <label>Days of the week</label>
      <div class="daypick" id="eDays${shell.id}">
        ${DAY_NAMES.map((d,i)=>`<label><input type="checkbox" value="${i}" ${days.includes(i)?"checked":""}/> ${d}</label>`).join("")}
      </div>
      <div class="row">
        <div><label for="eStart${shell.id}">Start time</label><input id="eStart${shell.id}" type="time" value="${esc(shell.start_local || "")}" /></div>
        <div><label for="eEnd${shell.id}">End time</label><input id="eEnd${shell.id}" type="time" value="${esc(shell.end_local || "")}" /></div>
        <div><label for="eTz${shell.id}">Timezone</label><select id="eTz${shell.id}">${zones.map(t=>`<option ${t===shell.timezone?"selected":""}>${esc(t)}</option>`).join("")}</select></div>
      </div>
      <div class="eUsage muted">Checking who has ranked this shell</div>
      <div class="actions">
        <button class="eSave" type="button">Save changes</button>
        <button class="ghost eCancel" type="button">Cancel</button>
      </div>
      <div class="eMsg"></div>
    </div></td></tr>`);
  const edit = row.nextElementSibling, q = sel => edit.querySelector(sel);
  q(".eCancel").onclick = ()=>{ edit.remove(); row.hidden = false; };

  const [{ count: ranked }, { count: assigned }, manualAll] = await Promise.all([
    sb.from("bids2").select("id", { count:"exact", head:true }).eq("shift_id", shell.id),
    sb.from("assignments").select("id", { count:"exact", head:true }).eq("shift_id", shell.id),
    loadManual(),
  ]);
  const manualHere = Object.values(manualAll).filter(m=>m.shift_id === shell.id).length;
  q(".eUsage").innerHTML = ranked || assigned
    ? `<div class="msg warn">${ranked ? `${ranked} agent${ranked===1?" has":"s have"} ranked this shell` : ""}${ranked && assigned ? " and " : ""}${assigned ? `${assigned} ${assigned===1?"is":"are"} assigned to it` : ""}. Their rankings and assignments will follow the new days and times. Shifts already pushed to Assembled are not changed.</div>`
    : "Nobody has ranked or been assigned to this shell yet.";

  q(".eSave").onclick = async ()=>{
    const msg = q(".eMsg");
    const seats = parseInt(el(`#eSeats${shell.id}`).value, 10);
    const dayList = [...edit.querySelectorAll(`#eDays${shell.id} input:checked`)].map(i=>i.value);
    const start_local = el(`#eStart${shell.id}`).value, end_local = el(`#eEnd${shell.id}`).value, timezone = el(`#eTz${shell.id}`).value;
    if(isNaN(seats) || seats < 1 || !dayList.length || !start_local || !end_local){
      msg.innerHTML = `<div class="msg err">Pick at least one day, start and end times, and seats.</div>`; return;
    }
    if(start_local === end_local){ msg.innerHTML = `<div class="msg err">Start and end cannot be the same time.</div>`; return; }
    if(assigned && seats < assigned){
      msg.innerHTML = `<div class="msg err">${assigned} agents are already assigned to this shell, so it needs at least ${assigned} seats. Re-run Auto assign after lowering seats.</div>`; return;
    }
    if(manualHere && seats < manualHere){
      msg.innerHTML = `<div class="msg err">${manualHere} agent${manualHere===1?" is":"s are"} manually assigned to this shell, so it needs at least ${manualHere} seat${manualHere===1?"":"s"}.</div>`; return;
    }
    const changes = {
      set_name: cleanSetName(el(`#eSet${shell.id}`).value), seats, days: dayList.join(","), start_local, end_local, timezone,
      schedule: `${dayList.map(n=>DAY_NAMES[+n]).join(",")} ${start_local} to ${end_local} ${timezone}`,
    };
    q(".eSave").disabled = true;
    const { error } = await sb.from("shift_shells").update(changes).eq("id", shell.id);
    q(".eSave").disabled = false;
    if(error){ msg.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
    await loadShellList();
    el("#shListMsg").innerHTML = `<div class="msg good">Saved: ${esc(describeShell(changes))}.</div>`;
  };
}

// ---- Bid window tab
async function adminWindow(){
  const lob = esc(currentLob);
  el("#panel").innerHTML = `
    <div class="card layer span-7">
      <h2>${lob} bidding window</h2>
      <div class="row">
        <div><label>Opens (ET)</label><input id="wOpen" type="datetime-local" /></div>
        <div><label>Closes (ET)</label><input id="wClose" type="datetime-local" /></div>
      </div>
      <label class="check"><input type="checkbox" id="wFull" checked /> Agents must use all ${MAX_PICKS} picks before they can save (or rank every ${lob} shift, if there are ${MAX_PICKS} or fewer)</label>
      <div class="actions">
        <button id="wSave">Save window</button>
        <button class="ghost" id="wCloseNow" hidden>Close ${lob} bidding now</button>
        <button class="danger" id="wCancel" hidden>Cancel ${lob} window</button>
      </div>
      <div class="confirm-panel" id="wCancelPanel" hidden>
        <p><b>Cancel the ${lob} bidding window?</b> ${lob} agents will no longer be able to submit or change bids.</p>
        <label class="check"><input type="checkbox" id="wClearBids" /> Also delete the saved rankings of <span id="wBidCount">0 agents</span></label>
        <p class="muted">Leave this unticked to keep everyone's rankings for when you set a new window. Auto assign results and shifts already in Assembled are not affected.</p>
        <div class="actions">
          <button class="danger solid" id="wCancelYes">Yes, cancel the window</button>
          <button class="ghost" id="wCancelNo">Keep the window</button>
        </div>
      </div>
      <div id="wMsg"></div>
    </div>
    <aside class="note span-5 drop">
      <h3>How windows work</h3>
      <p>${lob} agents can only submit or change bids between these times.</p>
      <p>Each LOB has its own window, so LOBs can bid on different days. Saving replaces ${lob}'s old window.</p>
      <p>Agents pick and rank up to ${MAX_PICKS} ${lob} shifts. With "use all picks" on, they cannot save until they have picked ${MAX_PICKS} (or every shell, if ${lob} has ${MAX_PICKS} or fewer), so you always have their 2nd, 3rd and later choices.</p>
      <p>Close bidding now ends an open window early. Everyone's saved rankings are kept and you can run Auto assign straight away.</p>
      <p>Cancelling a window stops ${lob} bidding straight away. You choose whether to keep agents' saved rankings.</p>
    </aside>
    <div class="card start-3"><h2>All LOB windows</h2><div id="wList" class="muted">Loading</div></div>
    ${isCoachLob(currentLob) ? "" : `
    <div class="card nb-card start-3" id="nbCard">
      <h2>Start a new ${lob} bid</h2>
      <p class="muted nb-lede">For the next shift bid: clears the ${lob} bid you ran last time, while everyone keeps working their current shift (and swapping rest days on it) until the new schedule is pushed to Assembled.</p>
      <div id="nbStatus"><p class="muted">Loading…</p></div>
      <div class="actions"><button class="ghost" id="nbStart" type="button" disabled>Start a new ${lob} bid…</button></div>
      <div class="confirm-panel" id="nbPanel" hidden>
        <p><b>Start a new ${lob} bid?</b> This happens in one step:</p>
        <ul class="nb-list" id="nbWhat"></ul>
        <p class="muted">Not changed: the roster, ranks, removed and accommodation settings, coach groups, rest-day swaps, and everything already in Assembled and Zoho. It cannot be undone.</p>
        <div class="actions">
          <button class="danger solid" id="nbYes" type="button">Yes, start a new ${lob} bid</button>
          <button class="ghost" id="nbNo" type="button">Not now</button>
        </div>
      </div>
      <div id="nbMsg"></div>
    </div>`}`;
  el("#wSave").onclick = async ()=>{
    const lob = currentLob, o = el("#wOpen").value, c = el("#wClose").value, msg = el("#wMsg");
    if(!o||!c){ msg.innerHTML=`<div class="msg err">Fill in both times.</div>`; return; }
    if(fromETInput(o) >= fromETInput(c)){ msg.innerHTML=`<div class="msg err">The close time must be after the open time.</div>`; return; }
    const { error } = await sb.rpc("replace_bid_window", { p_lob:lob, p_opens:fromETInput(o).toISOString(),
      p_closes:fromETInput(c).toISOString(), p_require_full_ranking:el("#wFull").checked });
    if(error){ msg.innerHTML=`<div class="msg err">${esc(error.message)}</div>`; return; }
    msg.innerHTML=`<div class="msg good">Window saved.</div>`; loadWindows();
  };
  el("#wCancel").onclick = showCancelWindow;
  el("#wCloseNow").onclick = ()=> closeWindowNow(currentLob);
  el("#wCancelNo").onclick = ()=>{ el("#wCancelPanel").hidden = true; el("#wCancel").hidden = false; };
  el("#wCancelYes").onclick = cancelWindow;
  if(el("#nbCard")){
    el("#nbStart").onclick = ()=>{ el("#nbPanel").hidden = false; el("#nbStart").hidden = true; el("#nbYes").focus(); };
    el("#nbNo").onclick = ()=>{ el("#nbPanel").hidden = true; el("#nbStart").hidden = false; };
    el("#nbYes").onclick = startNewBid;
    loadNewBid();
  }
  loadWindows();
}

// ---- Start a new bid (supabase/new-bid.sql: start_new_bid) ----
// What a new bid would clear for the current LOB, and whether one is already running.
async function loadNewBid(){
  const lob = currentLob, box = el("#nbStatus");
  if(!box) return;
  const [shellRes, keptRes, startedRes, published, tradeWinRes, tradeRes] = await Promise.all([
    sb.from("shift_shells").select("id").eq("lob", lob).is("archived_at", null),
    sb.from("previous_assignments").select("agent_id, agents!inner(lob)").eq("agents.lob", lob),
    sb.from("app_settings").select("value").eq("key", `new_bid_started:${lob}`).maybeSingle(),
    lobPublished(lob),
    sb.from("swap_windows").select("lob").eq("lob", lob).eq("kind", "trade"),
    sb.from("shift_trades").select("id", { count:"exact", head:true }).eq("lob", lob).in("status", ["pending_partner", "pending_admin"]),
  ]);
  if(lob !== currentLob || !el("#nbStatus")) return;
  const setupErr = shellRes.error || keptRes.error;
  if(setupErr){
    const missing = /archived_at|previous_assignments/.test(setupErr.message);
    box.innerHTML = `<div class="msg ${missing ? "warn" : "err"}">${missing
      ? "Run <b>supabase/new-bid.sql</b> in the Supabase SQL Editor first, then refresh."
      : esc(setupErr.message)}</div>`;
    return;
  }
  const shellIds = (shellRes.data || []).map(s=>s.id);
  const [asgRes, bidRes, manualRes, windowRes] = await Promise.all([
    shellIds.length ? selectAll(()=>sb.from("assignments").select("agent_id,pushed_at").in("shift_id", shellIds)) : { data: [] },
    shellIds.length ? selectAll(()=>sb.from("bids2").select("agent_id").in("shift_id", shellIds)) : { data: [] },
    shellIds.length ? sb.from("manual_assignments").select("agent_id", { count:"exact", head:true }).in("shift_id", shellIds) : { count: 0 },
    sb.from("bid_windows").select("id").eq("lob", lob),
  ]);
  if(lob !== currentLob || !el("#nbStatus")) return;
  const asg = asgRes.data || [], pushed = asg.filter(a=>a.pushed_at).length;
  const p = {
    shells: shellIds.length, pushed, unpushed: asg.length - pushed,
    bidders: new Set((bidRes.data || []).map(b=>b.agent_id)).size, manual: manualRes.count || 0,
    window: !!(windowRes.data || []).length, published: !!published,
    tradeWindow: !!(tradeWinRes.data || []).length, trades: tradeRes.count || 0,
  };
  const kept = (keptRes.data || []).length, started = startedRes.data?.value;
  box.innerHTML = (kept ? `<div class="msg good"><b>New bid running</b>${started ? ` since ${esc(fmtET(started))}` : ""}.
      ${ptoPlural(kept, "agent")} still ${kept === 1 ? "works" : "work"} the shift from before it: rest-day swaps use it until their new shift is pushed on Apply to Assembled.</div>` : "")
    + (shellIds.length ? `<p class="nb-now">Now in the ${esc(lob)} bid: <b>${ptoPlural(p.shells, "shell")}</b> · <b>${asg.length}</b> assigned (${pushed} in Assembled)
        · <b>${ptoPlural(p.bidders, "agent")}</b> ranked · results ${p.published ? "<b>published</b>" : "not published"}</p>`
      : `<p class="muted">No ${esc(lob)} shells yet${kept ? " in the new bid" : ""}. Add them on the Shift shells tab, then set the window above.</p>`);
  el("#nbStart").disabled = !shellIds.length;
  el("#nbStart").title = shellIds.length ? "" : `No ${lob} shells to set aside`;
  const li = [
    `Set aside the <b>${ptoPlural(p.shells, "current shell")}</b>. They leave the Shift shells tab, the agents' bid page and Auto assign, but stay on record for the current schedule and past swaps.`,
    p.pushed ? `Keep the <b>${ptoPlural(p.pushed, "agent")}</b> whose shift is in Assembled on it as their current schedule, so rest-day swaps carry on until their new shift is pushed.` : "",
    p.unpushed ? `Drop <b>${p.unpushed}</b> assigned shift${p.unpushed === 1 ? "" : "s"} that ${p.unpushed === 1 ? "was" : "were"} never pushed to Assembled.` : "",
    p.bidders ? `Delete the saved rankings of <b>${ptoPlural(p.bidders, "agent")}</b>, and everyone's submit time, so ties on rank start fresh.` : "Clear everyone's submit time, so ties on rank start fresh.",
    p.manual ? `Remove <b>${ptoPlural(p.manual, "manual assignment")}</b> made for the old shells.` : "",
    p.window ? `Remove the ${esc(lob)} bid window.` : "",
    p.published ? `Unpublish the ${esc(lob)} results, so agents only see the new results once you publish them.` : "",
    p.tradeWindow || p.trades ? `Remove the ${esc(lob)} trade window${p.trades ? ` and cancel <b>${ptoPlural(p.trades, "trade")}</b> still waiting` : ""}.` : "",
  ].filter(Boolean);
  el("#nbWhat").innerHTML = li.map(x=>`<li>${x}</li>`).join("");
}
async function startNewBid(){
  const lob = currentLob, btn = el("#nbYes"), msg = el("#nbMsg");
  btn.disabled = true;
  const { data, error } = await sb.rpc("start_new_bid", { p_lob: lob });
  btn.disabled = false;
  if(error){
    msg.innerHTML = `<div class="msg err">${esc(/start_new_bid/.test(error.message) && /function|schema cache/i.test(error.message)
      ? "Run supabase/new-bid.sql in the Supabase SQL Editor first." : error.message)}</div>`;
    return;
  }
  el("#nbPanel").hidden = true; el("#nbStart").hidden = false;
  el("#wOpen").value = ""; el("#wClose").value = ""; el("#wFull").checked = true;
  const d = data || {};
  msg.innerHTML = `<div class="msg good"><b>Started a new ${esc(lob)} bid.</b> Set aside ${ptoPlural(d.shells || 0, "shell")} and kept ${ptoPlural(d.kept || 0, "current schedule")}${d.rankings ? `; deleted ${d.rankings} saved ranking${d.rankings === 1 ? "" : "s"}` : ""}${d.trades ? `; cancelled ${ptoPlural(d.trades, "trade")}` : ""}.
    <ol class="nb-next">
      <li>Add the new shells on the <b>Shift shells</b> tab.</li>
      <li>Upload the new ranks on the <b>Agents</b> tab, if they changed.</li>
      <li>Set the bid window above. When it closes, run <b>Auto assign</b>, check and publish on <b>Results</b>, then push on <b>Apply to Assembled</b> with Transition week ticked.</li>
    </ol></div>`;
  loadNewBid();
  loadWindows();
}
// Agent ids in the current LOB and how many of them have a saved ranking.
async function lobBidders(){
  const { data: agents } = await sb.from("agents").select("id").eq("lob", currentLob);
  const ids = (agents||[]).map(a=>a.id);
  if(!ids.length) return { ids, count:0 };
  const { data: bids } = await selectAll(()=>sb.from("bids2").select("id,agent_id").in("agent_id", ids));
  return { ids, count: new Set((bids||[]).map(b=>b.agent_id)).size };
}
async function showCancelWindow(){
  const { count } = await lobBidders();
  el("#wBidCount").textContent = `${count} agent${count===1?"":"s"}`;
  el("#wClearBids").checked = false;
  el("#wClearBids").disabled = !count;
  el("#wCancel").hidden = true;
  el("#wCancelPanel").hidden = false;
}
// Ends an open window early by moving its close time to now. The window and all saved
// rankings stay, so the LOB shows as Closed and Auto assign can run without a warning.
// The earlier of this computer's clock and the server's, so a slow clock cannot leave a window open.
async function serverNow(){
  let now = Date.now();
  try{
    const r = await fetch("/api/config", { cache:"no-store" });
    const server = Date.parse(r.headers.get("date"));
    if(!isNaN(server)) now = Math.min(now, server);
  }catch{}
  return now;
}

async function closeWindowNow(lob){
  const msg = el("#wMsg");
  if(!confirm(`Close ${lob} bidding now?\n\n${lob} agents will no longer be able to submit or change bids. Their saved rankings are kept.`)) return;
  const now = await serverNow();
  const { data: rows, error } = await sb.from("bid_windows").select("id,opens_at,closes_at").eq("lob", lob);
  const w = (rows || [])[0];
  if(error || !w){ msg.innerHTML = `<div class="msg err">${esc(error ? error.message : `${lob} has no window to close.`)}</div>`; return; }
  if(now < Date.parse(w.opens_at)){ msg.innerHTML = `<div class="msg err">${esc(lob)} bidding has not opened yet. Use Cancel to remove the window instead.</div>`; return; }
  if(now > Date.parse(w.closes_at)){ msg.innerHTML = `<div class="msg warn">${esc(lob)} bidding is already closed.</div>`; loadWindows(); return; }
  const closes = new Date(now - 1000).toISOString();
  const { data: done, error: upErr } = await sb.from("bid_windows").update({ closes_at: closes }).eq("id", w.id).select("id");
  if(upErr || !done || !done.length){ msg.innerHTML = `<div class="msg err">${esc(upErr ? upErr.message : "The window could not be closed.")}</div>`; return; }
  if(lob === currentLob && el("#wClose")) el("#wClose").value = "";
  msg.innerHTML = `<div class="msg good">Closed ${esc(lob)} bidding at ${esc(fmtET(closes))}. Saved rankings are kept. You can run Auto assign for ${esc(lob)} now.</div>`;
  loadWindows();
}
async function cancelWindow(){
  const lob = currentLob, msg = el("#wMsg"), clear = el("#wClearBids").checked, btn = el("#wCancelYes");
  btn.disabled = true;
  const { data: gone, error } = await sb.from("bid_windows").delete().eq("lob", lob).select("id");
  if(error || !gone || !gone.length){
    btn.disabled = false;
    msg.innerHTML = `<div class="msg err">${esc(error ? error.message : `${lob} has no window to cancel.`)}</div>`; return;
  }
  let note = `Cancelled the ${esc(lob)} bidding window. ${esc(lob)} agents can no longer bid.`;
  if(clear){
    const { ids, count } = await lobBidders();
    const { error: bidErr } = ids.length ? await sb.from("bids2").delete().in("agent_id", ids) : { error:null };
    // Their rankings are gone, so their place in line for shared ranks starts over too.
    if(!bidErr && ids.length) await sb.from("agents").update({ bid_submitted_at: null }).in("id", ids);
    note += bidErr
      ? ` The window is cancelled, but their rankings could not be deleted: ${esc(bidErr.message)}`
      : ` Deleted the saved rankings of ${count} agent${count===1?"":"s"}.`;
  } else {
    note += " Their saved rankings are kept for when you set a new window.";
  }
  btn.disabled = false;
  el("#wCancelPanel").hidden = true;
  el("#wOpen").value = ""; el("#wClose").value = ""; el("#wFull").checked = true;
  msg.innerHTML = `<div class="msg good">${note}</div>`;
  loadWindows();
}
async function loadWindows(){
  const box = el("#wList");
  const [{ data, error }, { data: people }, { data: bidRows }] = await Promise.all([
    sb.from("bid_windows").select("*").order("lob"),
    sb.from("agents").select("id,lob").eq("excluded", false),
    selectAll(()=>sb.from("bids2").select("id,agent_id")),
  ]);
  const lobOfAgent = Object.fromEntries((people || []).map(a=>[a.id, a.lob]));
  const biddersIn = lob => new Set((bidRows || []).map(b=>b.agent_id).filter(id=>lobOfAgent[id] === lob)).size;
  const agentsIn = lob => (people || []).filter(a=>a.lob === lob).length;
  if(error){ box.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
  const mine = data.find(w=>w.lob===currentLob);
  el("#wCancel").hidden = !mine || !el("#wCancelPanel").hidden;
  const fmt = fmtET, now = Date.now();
  el("#wCloseNow").hidden = !mine || now < Date.parse(mine.opens_at) || now > Date.parse(mine.closes_at);
  if(!data.length){ box.innerHTML = `No windows set.`; return; }
  if(mine && el("#wFull")){
    const toInput = toLocalInput;
    el("#wFull").checked = mine.require_full_ranking !== false;
    if(!el("#wOpen").value) el("#wOpen").value = toInput(mine.opens_at);
    if(!el("#wClose").value) el("#wClose").value = toInput(mine.closes_at);
  }
  box.innerHTML = `<table><thead><tr><th>LOB</th><th>Opens</th><th>Closes</th><th>Must use all picks</th><th>Bids in</th><th>Status</th><th></th></tr></thead><tbody>
    ${data.map(w=>{
      const open = now >= Date.parse(w.opens_at) && now <= Date.parse(w.closes_at);
      const upcoming = now < Date.parse(w.opens_at);
      return `<tr><td>${w.lob===currentLob ? `<b>${esc(w.lob)}</b>` : esc(w.lob)}</td><td>${fmt(w.opens_at)}</td><td>${fmt(w.closes_at)}</td>
        <td>${w.require_full_ranking === false ? "No" : "Yes"}</td>
        <td><b>${biddersIn(w.lob)}</b> of ${agentsIn(w.lob)}</td>
        <td>${open?`<span class="pill ok">Open</span>`:`<span class="pill warn">${upcoming?"Upcoming":"Closed"}</span>`}</td>
        <td style="text-align:right;white-space:nowrap">${open ? `<button class="small ghost" data-close-lob="${esc(w.lob)}">Close now</button> ` : ""}<button class="small danger" data-cancel-lob="${esc(w.lob)}">Cancel</button></td></tr>`;
    }).join("")}</tbody></table>`;
  box.querySelectorAll("button[data-close-lob]").forEach(b=>{ b.onclick = ()=> closeWindowNow(b.dataset.closeLob); });
  // Cancelling works on the LOB you are working on, so switch to the row's LOB first.
  box.querySelectorAll("button[data-cancel-lob]").forEach(b=>{
    b.onclick = async ()=>{
      const lob = b.dataset.cancelLob;
      if(lob !== currentLob){
        if(!leaveUnsavedOk()) return;
        currentLob = lob;
        try{ localStorage.setItem(LOB_KEY, currentLob); }catch{}
        await renderAdmin();
      }
      showCancelWindow();
      el("#wCancelPanel").scrollIntoView({ block:"center", behavior:"smooth" });
    };
  });
}

// ---- Auto assign tab
async function adminAssign(){
  const lob = esc(currentLob);
  el("#panel").innerHTML = `
    <div class="card layer span-8">
      <h2>Run auto assign for ${lob}</h2>
      <p class="muted">Uses ${lob} ranks, ${lob} shift shells and ${lob} bids only.</p>
      <div class="actions"><button id="runBtn">Run auto assign for ${lob}</button></div>
      <div id="result" style="margin-top:16px"></div>
    </div>
    <aside class="note span-4 drop">
      <h3>How it works</h3>
      <ol>
        <li>Agents with a manual assignment get that shift first, before anyone else, whatever they picked.</li>
        <li>Agents approved for accommodation go before everyone else: Tier 1 first, then Tier 2, then Tier 3 (any approved without a tier come after Tier 3). Within a tier they go in rank order, and any without a rank follow in random order. Their picks are used even if they have no rank.</li>
        <li>Then ranked agents who bid: ${lob} rank 1 gets their top pick that still has a seat, then rank 2, and so on. Each agent picks up to ${MAX_PICKS} shells.</li>
        <li>Agents who share a rank are placed by who submitted their bid first. Changing a bid later keeps their place.</li>
        <li>If every shell an agent picked was already taken by someone ranked higher, they get a random open seat from the ${lob} shells left once all picks have been placed. They go first among the random seats, in rank order, followed by ranked agents who did not bid.</li>
        <li>Agents with no rank go last and always get a random open seat, even if they bid.</li>
        <li>If seats run out, the last people get none.</li>
        <li>Running it again replaces ${lob}'s previous results with a fresh draw. Other LOBs are not touched.</li>
      </ol>
    </aside>`;
  el("#runBtn").onclick = runAssign;
}

const ASSIGN_HOW = { manual:"Manual", full:"Random: all picks taken", nobid:"Random: did not bid", norank:"Random: no rank", none:"No seats left" };
const cryptoRandom = () => crypto.getRandomValues(new Uint32Array(1))[0] / 2**32;

// Hands out one LOB's seats. Returns [{ agent, shift, how }] in the order they were decided.
//  0. Manual assignments (manual: agent id -> shell id) take their seat first.
//  1. Agents approved for accommodation go first, by tier (1, 2, 3, then no tier). Within a tier,
//     ranked ones by rank, then unranked ones in random order. Each gets their highest pick (of up
//     to MAX_PICKS) that still has a seat.
//  2. Then ranked agents who bid, best rank first, the same way.
//  3. Everyone else gets a random open seat (each remaining seat equally likely), in the order
//     above: first bidders whose picks were all taken, then those who did not bid, then unranked
//     agents (not accommodated) in random order. Unranked agents' bids are not used.
function assignShifts(agents, shells, bids, random = cryptoRandom, manual = {}){
  const left = {}, shellById = {}, choices = {};
  for(const s of shells){ left[s.id] = s.seats; shellById[s.id] = s; }
  const out = [], placed = new Set();
  for(const a of agents){
    const s = shellById[manual[a.id]];
    if(s && left[s.id] > 0){ left[s.id]--; placed.add(a.id); out.push({ agent:a, shift:s, how:ASSIGN_HOW.manual }); }
  }
  agents = agents.filter(a=>!placed.has(a.id));
  for(const b of [...bids].sort((x,y)=>x.priority - y.priority)) (choices[b.agent_id] ||= []).push(b);
  for(const id in choices) choices[id] = choices[id].slice(0, MAX_PICKS);   // older saves may hold more

  const shuffle = list => {
    for(let i = list.length - 1; i > 0; i--){
      const j = Math.floor(random() * (i + 1)); [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
  };
  // Same rank: whoever submitted their bid first goes first. Exact ties (for example neither
  // bid) stay in the random order from the shuffle, because sort keeps equal items in place.
  const submitted = a => a.bid_submitted_at ? Date.parse(a.bid_submitted_at) : Infinity;
  const byRankList = list => shuffle([...list]).sort((a,b)=>a.rank - b.rank || (submitted(a) === submitted(b) ? 0 : submitted(a) - submitted(b)));
  const accommodated = [1, 2, 3, 4].flatMap(order => {
    const tier = agents.filter(a=>a.accommodation && accomOrder(a) === order);
    return [...byRankList(tier.filter(a=>a.rank != null)), ...shuffle(tier.filter(a=>a.rank == null))];
  });
  const ranked = byRankList(agents.filter(a=>!a.accommodation && a.rank != null));
  const unranked = shuffle(agents.filter(a=>!a.accommodation && a.rank == null));

  const allFull = [], noBid = [];
  for(const a of [...accommodated, ...ranked]){
    const mine = choices[a.id] || [];
    if(!mine.length){ noBid.push(a); continue; }
    const pick = mine.find(b=>left[b.shift_id] > 0);
    if(!pick){ allFull.push(a); continue; }
    left[pick.shift_id]--;
    out.push({ agent:a, shift:shellById[pick.shift_id], how:`Bid choice #${mine.indexOf(pick) + 1}` });
  }

  const randomSeat = () => {
    const open = shells.filter(s=>left[s.id] > 0), total = open.reduce((n,s)=>n + left[s.id], 0);
    if(!total) return null;
    let n = Math.floor(random() * total);
    for(const s of open){ if(n < left[s.id]){ left[s.id]--; return s; } n -= left[s.id]; }
    return null;
  };
  for(const [group, how] of [[allFull, ASSIGN_HOW.full], [noBid, ASSIGN_HOW.nobid], [unranked, ASSIGN_HOW.norank]]){
    for(const a of group){
      const s = randomSeat();
      out.push({ agent:a, shift:s, how: s ? how : ASSIGN_HOW.none });
    }
  }
  return out;
}
// How a saved assignment came about, worked out from the rules above.
function assignedHow(agent, agentBids, shiftId, manualShift){
  if(manualShift != null && manualShift === shiftId) return ASSIGN_HOW.manual;
  if(agent.rank == null && !agent.accommodation) return ASSIGN_HOW.norank;
  if(!agentBids.length) return ASSIGN_HOW.nobid;
  const mine = [...agentBids].sort((x,y)=>x.priority - y.priority).slice(0, MAX_PICKS);
  const i = mine.findIndex(b=>b.shift_id === shiftId);
  return i >= 0 ? `Bid choice #${i + 1}` : ASSIGN_HOW.full;
}
const howPill = how => `<span class="pill ${how === ASSIGN_HOW.manual ? "manual" : how.startsWith("Bid") || how.startsWith("Traded") ? "ok" : how === ASSIGN_HOW.none ? "err" : "warn"}">${esc(how)}</span>`;

async function runAssign(){
  const out = el("#result"), lob = currentLob;

  const { data: win } = await sb.from("bid_windows").select("*").eq("lob", lob).maybeSingle();
  const now = Date.now();
  if(!win && !confirm(`No bid window is set for ${lob}, so nobody could bid.\n\nEveryone will get a random shift. Run anyway?`)) return;
  if(win && now < Date.parse(win.closes_at) &&
     !confirm(`Bidding for ${lob} is still open until ${fmtET(win.closes_at)}.\n\nAgents who have not bid yet will get a random shift. Run anyway?`)) return;
  out.innerHTML = `<span class="muted">Working</span>`;

  const [agRes, shRes] = await Promise.all([
    sb.from("agents").select("*").eq("lob", lob).eq("excluded", false),
    sb.from("shift_shells").select("*").eq("lob", lob).is("archived_at", null),
  ]);
  if(agRes.error||shRes.error){ out.innerHTML=`<div class="msg err">${esc((agRes.error||shRes.error).message)}</div>`; return; }
  const agents = agRes.data, shells = shRes.data;
  if(!agents.length||!shells.length){ out.innerHTML=`<div class="msg warn">${esc(lob)} needs at least one agent and one shift shell.</div>`; return; }

  const ids = agents.map(a=>a.id);
  const [{ data: bids, error: bErr }, manualRows] = await Promise.all([
    selectAll(()=>sb.from("bids2").select("*").in("agent_id", ids)),
    loadManual(),
  ]);
  if(bErr){ out.innerHTML=`<div class="msg err">${esc(bErr.message)}</div>`; return; }
  const manual = Object.fromEntries(Object.values(manualRows).map(m=>[m.agent_id, m.shift_id]));

  // Approved shift trades live only in the saved results, so a fresh run would undo them.
  const { data: tradesDone } = await sb.from("shift_trades").select("id").eq("lob", lob).eq("status", "approved");
  if(tradesDone?.length && !confirm(`${tradesDone.length} approved shift trade${tradesDone.length===1?"":"s"} in ${lob} will be undone: everyone gets a fresh result from their bids.\n\nRun auto assign anyway?`)){
    out.innerHTML = ""; return;
  }

  const published = await lobPublished(lob);
  if(published && !confirm(`${lob} results are published, so ${lob} agents will see the new results as soon as this run saves.\n\nTo check them first, Unpublish on the Results tab, then run.\n\nRun auto assign now?`)){
    out.innerHTML = ""; return;
  }

  const results = assignShifts(agents, shells, bids || [], cryptoRandom, manual);
  const rows = results.filter(r=>r.shift).map(r=>({ agent_id:r.agent.id, shift_id:r.shift.id }));
  const { error: saveErr } = await sb.rpc("replace_assignments", { p_agent_ids:ids, p_rows:rows });
  if(saveErr){ out.innerHTML=`<div class="msg err">Save failed: ${esc(saveErr.message)}</div>`; return; }

  const count = test => results.filter(test).length;
  const rankUses = {}; for(const a of agents) if(a.rank != null) rankUses[a.rank] = (rankUses[a.rank] || 0) + 1;
  const sharedRank = new Set(Object.keys(rankUses).filter(r=>rankUses[r] > 1).map(Number));
  const byBid = count(r=>r.how.startsWith("Bid")), byHand = count(r=>r.how === ASSIGN_HOW.manual);
  const random = count(r=>r.shift && !r.how.startsWith("Bid") && r.how !== ASSIGN_HOW.manual);
  const none = count(r=>!r.shift), seats = shells.reduce((n,s)=>n + s.seats, 0);
  out.innerHTML = `
    <div class="msg good">Done. ${esc(lob)} results saved: ${byHand ? `${byHand} manual, ` : ""}${byBid} from bids, ${random} random. Review them in Results, then push with Apply to Assembled.</div>
    ${published ? `<div class="msg warn">${esc(lob)} results are published: agents see these new results now.</div>`
      : published === null ? `<div class="msg warn">${esc(lob)} agents cannot see these results yet. Publish them on the Results tab when you are ready to announce them.</div>` : ""}
    ${none ? `<div class="msg warn">${none} agent${none===1?"":"s"} got no shift: ${esc(lob)} has ${seats} seats for ${agents.length} agents. Add shift shells or seats and run again.</div>` : ""}
    <table><thead><tr><th>Order</th><th>Rank</th><th>Agent</th><th>Assigned shift</th><th>How</th></tr></thead><tbody>
    ${results.map((r,i)=>`<tr><td>${i+1}</td><td>${rankChip(r.agent.rank)}${r.agent.rank != null && sharedRank.has(r.agent.rank)
        ? `<div class="muted bid-count">shared${r.agent.bid_submitted_at ? `, bid ${esc(fmtET(r.agent.bid_submitted_at))}` : ", no bid"}</div>` : ""}</td><td>${esc(r.agent.name)} ${accomBadge(r.agent)}</td>
      <td>${r.shift ? `${esc(describeShell(r.shift, false))} ${setBadge(r.shift.set_name)}` : `<span class="muted">none</span>`}</td><td>${howPill(r.how)}</td></tr>`).join("")}
    </tbody></table>`;
}

// ---- Results tab
let lastResults = [];
async function adminResults(){
  el("#panel").innerHTML = `
    <div class="card layer">
      <h2>${esc(currentLob)} results</h2>
      <div id="pubBox" class="pub-box"></div>
      <div class="actions" style="margin-top:0;margin-bottom:10px"><span id="pubAction" class="pub-action"></span><button class="ghost" id="csvOut">Download ${esc(currentLob)} CSV</button></div>
      <div id="rList" class="muted">Loading</div>
    </div>`;
  el("#csvOut").onclick = exportResults;
  if(currentLob === RTA_LOB && can("rta")){
    el("#csvOut").insertAdjacentHTML("beforebegin", `<button class="ghost" id="rtaUse" type="button">Use these results on the RTA Schedule</button>`);
    el("#rList").insertAdjacentHTML("beforebegin", `<div id="rtaUseMsg"></div>`);
    el("#rtaUse").onclick = useResultsOnRtaSchedule;
  }
  loadResults();
  loadPublished();
}
// Makes each RTA's assigned shell the one the RTA Schedule shows (rta_people.shift_id), keeping their
// role and row order. Until this is clicked again, a new RTA bid does not change the schedule.
const rtaPeopleCount = n => `${n} ${n === 1 ? "person" : "people"}`;
async function useResultsOnRtaSchedule(){
  const msg = el("#rtaUseMsg");
  const rows = lastResults.filter(r=>r.agents && r.agents.lob === RTA_LOB).map(r=>({ agent_id:r.agents.id, shift_id:r.shift_id, updated_at:new Date().toISOString() }));
  if(!rows.length){ msg.innerHTML = `<div class="msg err">There are no saved RTA results yet. Run Auto assign first.</div>`; return; }
  if(!confirm(`Show these shells on the RTA Schedule for ${rtaPeopleCount(rows.length)}?\n\nDay changes you already set stay as they are.`)) return;
  const { error } = await sb.from("rta_people").upsert(rows, { onConflict:"agent_id" });
  msg.innerHTML = error ? `<div class="msg err">${esc(error.message)}</div>`
    : `<div class="msg good">RTA Schedule updated for ${rtaPeopleCount(rows.length)}.</div>`;
}
// The LOB's row in published_results: null when not published, undefined when the database
// has no published_results yet (agents then see results straight away, as before).
async function lobPublished(lob){
  const { data, error } = await sb.from("published_results").select("lob,published_at,published_by").eq("lob", lob).maybeSingle();
  return error ? undefined : data;
}
// Publish or unpublish: whether this LOB's agents can see their assigned shift and colleagues' shifts.
async function loadPublished(){
  const box = el("#pubBox"), lob = currentLob;
  if(!box) return;
  const pub = await lobPublished(lob);
  if(lob !== currentLob || !el("#pubBox")) return;
  if(pub === undefined){
    box.innerHTML = `<div class="msg warn">${esc(lob)} agents can see these results as soon as they are saved. To choose when they see them, run the updated swaps.sql and shift-trades.sql in Supabase.</div>`;
    return;
  }
  box.innerHTML = pub
    ? `<div class="msg good"><b>Published</b> ${esc(fmtET(pub.published_at))}${pub.published_by ? ` by ${esc(pub.published_by)}` : ""}. ${esc(lob)} agents can see their assigned shift and their colleagues' shifts, and ask for trades and day swaps.</div>`
    : `<div class="msg warn"><b>Not published.</b> ${esc(lob)} agents cannot see these results yet: not their own shift, not anyone else's. Publish when you are ready to announce them.</div>`;
  el("#pubAction").innerHTML = pub ? `<button class="ghost" id="unpubBtn" type="button">Unpublish ${esc(lob)} results</button>`
    : `<button id="pubBtn" type="button">Publish ${esc(lob)} results to agents</button>`;
  const msg = text => box.insertAdjacentHTML("beforeend", `<div class="msg err">${esc(text)}</div>`);
  if(el("#pubBtn")) el("#pubBtn").onclick = async ()=>{
    if(!lastResults.length && !confirm(`${lob} has no saved results yet. Publish anyway?\n\nAgents will see their shift as soon as Auto assign saves results.`)) return;
    if(lastResults.length && !confirm(`Publish ${lob} results?\n\n${lob} agents will see their assigned shift and their colleagues' shifts the next time they open or refresh the app.`)) return;
    const { error } = await sb.from("published_results").insert({ lob });
    if(error) return msg(error.message);
    loadPublished();
  };
  if(el("#unpubBtn")) el("#unpubBtn").onclick = async ()=>{
    if(!confirm(`Unpublish ${lob} results?\n\n${lob} agents will no longer see their shift or anyone else's, and cannot ask for or accept trades and day swaps until you publish again. Requests already made are kept.`)) return;
    const { data: gone, error } = await sb.from("published_results").delete().eq("lob", lob).select("lob");
    if(error || !gone?.length) return msg(error ? error.message : "The results could not be unpublished.");
    loadPublished();
  };
}
async function loadResults(){
  const box = el("#rList"), lob = currentLob;
  const { data, error } = await sb.from("assignments")
    .select("id, shift_id, pushed_at, agents(*), shift_shells(schedule,days,start_local,end_local,timezone,set_name)");
  if(error){ box.innerHTML=`<div class="msg err">${esc(error.message)}</div>`; return; }
  const rows = (data||[]).filter(r=>r.agents && r.shift_shells && !r.agents.excluded && r.agents.lob===lob)
    .sort((a,b)=>accomOrder(a.agents) - accomOrder(b.agents) || (a.agents.rank ?? Infinity) - (b.agents.rank ?? Infinity)
      || String(a.agents.bid_submitted_at || "~").localeCompare(String(b.agents.bid_submitted_at || "~")));
  if(!rows.length){ lastResults = []; box.innerHTML = `No saved ${esc(lob)} results yet. Run auto assign for ${esc(lob)} first.`; return; }
  const [{ data: bids }, manual] = await Promise.all([
    selectAll(()=>sb.from("bids2").select("id,agent_id,shift_id,priority").in("agent_id", rows.map(r=>r.agents.id))),
    loadManual(),
  ]);
  const bidsBy = {}; for(const b of bids||[]) (bidsBy[b.agent_id] ||= []).push(b);
  for(const r of rows) r.how = assignedHow(r.agents, bidsBy[r.agents.id] || [], r.shift_id, manual[r.agents.id]?.shift_id);
  // Shifts that came from an approved trade: the agent now holds the shell they traded for.
  const { data: tradeRows } = await sb.from("shift_trades").select("requester_id,partner_id,requester_shift_id,partner_shift_id,created_at,requester:agents!shift_trades_requester_id_fkey(name),partner:agents!shift_trades_partner_id_fkey(name)")
    .eq("lob", lob).eq("status", "approved").order("created_at");
  for(const t of tradeRows || []){
    for(const [me, got, other] of [[t.requester_id, t.partner_shift_id, t.partner?.name], [t.partner_id, t.requester_shift_id, t.requester?.name]]){
      const row = rows.find(r=>r.agents.id === me && r.shift_id === got);
      if(row) row.how = `Traded with ${other || "a colleague"}`;
    }
  }
  rows.sort((a,b)=>(b.how === ASSIGN_HOW.manual) - (a.how === ASSIGN_HOW.manual));
  lastResults = rows;
  box.innerHTML = `<table><thead><tr><th>Rank</th><th>Agent</th><th>Assigned shift</th><th>How</th><th>In Assembled</th></tr></thead><tbody>
    ${rows.map(r=>`<tr><td>${rankChip(r.agents.rank)}</td>
      <td>${esc(r.agents.name)} ${accomBadge(r.agents)}</td><td>${esc(describeShell(r.shift_shells, false))} ${setBadge(r.shift_shells.set_name)}</td><td>${howPill(r.how)}</td>
      <td>${r.pushed_at?`<span class="pill ok">pushed</span>`:`<span class="pill warn">not yet</span>`}</td></tr>`).join("")}
    </tbody></table>`;
}
function exportResults(){
  if(!lastResults.length){ alert("Nothing to export yet."); return; }
  const c = v => `"${String(v??"").replace(/"/g,'""')}"`;
  const lines = ["lob,rank,accommodation,name,email,schedule,set,how"];
  for(const r of lastResults){
    lines.push([c(r.agents.lob),c(r.agents.rank),c(accomTier(r.agents) === undefined ? "" : accomTier(r.agents) ? `tier ${accomTier(r.agents)}` : "yes, no tier"),c(r.agents.name),c(r.agents.email),c(describeShell(r.shift_shells, false)),c(setLabel(r.shift_shells.set_name)),c(r.how)].join(","));
  }
  downloadCsv(`${currentLob.replace(/[^a-z0-9]+/gi,"-").toLowerCase()}-shift-bid-results.csv`, lines);
}

// ---- Coaches tab: coach groups (supabase/coaching.sql, api/coaching.js)
// The groups being looked at or edited: { lob, rows: [{ agent_id, coach_id }], overlap: { agentId: { coachId: minutes } }, changed }.
let coachDraft = null;
// Coach bids: a LOB's coaches bid in their own bid group, "<LOB> Coaches", which works like any LOB.
const COACH_SUFFIX = " Coaches";
const isCoachLob = lob => String(lob || "").endsWith(COACH_SUFFIX);
const coachLobOf = lob => `${lob}${COACH_SUFFIX}`, baseLobOf = lob => String(lob).slice(0, -COACH_SUFFIX.length);
// Set when coach schedules change, so the next view shows a fresh split instead of the saved one.
let coachForceFresh = false;
const coachGroupCache = {};   // LOB -> its coach group teams in Assembled
const hrs = mins => String(Math.round(mins / 6) / 10);
const coachApi = (action, extra) => authedFetch("/api/coaching", { method:"POST", body: JSON.stringify({ action, lob: currentLob, ...extra }) });
// The LOBs coached together with the current one (lib/teamLead.js): Escalations and Escalations US coach with
// Service Recovery. { setting, host, pool, lead }, refreshed each time the Coaches tab opens.
let coaching = null;
const coachPool = ()=> coaching && coaching.host === currentLob && coaching.pool?.length ? coaching.pool : [currentLob];
async function adminCoaches(){
  const lob = esc(currentLob);
  coachDraft = null;
  if(!isCoachLob(currentLob)){
    const asked = currentLob;
    try{ coaching = await coachApi("settings"); }
    catch(e){
      coaching = null;
      if(asked !== currentLob) return;
      el("#panel").innerHTML = `<div class="card layer span-8"><h2>${lob} coaches</h2><div class="msg err">Could not load the coaching settings: ${esc(e.message)}</div>
        <p class="muted">Nothing is shown so that coach groups can't be saved against the wrong LOBs. Try again in a minute.</p>
        <div class="actions"><button id="coachRetry" type="button">Try again</button></div></div>`;
      el("#coachRetry").onclick = ()=> adminCoaches();
      return;
    }
    if(asked !== currentLob) return;
    if(coaching.host !== currentLob){
      el("#panel").innerHTML = `<div class="card layer span-8"><h2>${lob} coaches with ${esc(coaching.host)}</h2>
        <p>The ${lob} agents share ${esc(coaching.host)}'s team lead and coaches. Their coach groups are made, saved and published on ${esc(coaching.host)}'s Coaches tab, together with ${esc(coaching.pool.filter(l=>l !== coaching.host).join(" and "))}.</p>
        <div class="actions"><button id="goHost" type="button">Open ${esc(coaching.host)} coaches</button></div></div>`;
      el("#goHost").onclick = async ()=>{
        if(!leaveUnsavedOk()) return;
        currentLob = coaching.host;
        try{ localStorage.setItem(LOB_KEY, currentLob); }catch{}
        await renderAdmin();
      };
      return;
    }
  }
  if(isCoachLob(currentLob)){
    el("#panel").innerHTML = `<div class="card layer span-8"><h2>${lob} is a coach bid group</h2>
      <p>The ${esc(baseLobOf(currentLob))} coaches bid here on coach shells, like agents do in a LOB. Use the other tabs as usual: <b>Agents</b> to add coaches and upload their ranks, <b>Shift shells</b>, <b>Bid window</b>, <b>Auto assign</b> and <b>Results</b>.</p>
      <p class="muted" style="margin-top:8px">When the results are in, switch to ${esc(baseLobOf(currentLob))} and open Coaches: the <b>Coach bid results</b> card turns each coach's won shift into their coach schedule.</p></div>`;
    return;
  }
  el("#panel").innerHTML = `
    <div class="card layer span-12" id="leadCard"><h2>${lob} team lead</h2><div class="muted">Loading</div></div>
    <div class="card layer" id="coachSuggest">
      <h2>${lob} coach schedules</h2>
      <p class="muted">The app works out the best coach schedules from the ${lob} shift shells and the agents' assigned shifts: the set where agents share the most hours with their own coach once they are shared out evenly.</p>
      <div class="row" style="align-items:end">
        <div style="max-width:220px"><label for="csCount">Number of ${lob} coaches</label><input id="csCount" type="number" min="1" max="50" /></div>
        <div class="actions" style="margin-top:0"><button class="ghost" id="csRun" type="button">Smart Scheduling</button></div>
      </div>
      <div id="csOut" class="muted">Loading</div>
    </div>
    <div class="card layer" id="coachBid"><h2>${lob} coach bid</h2><div class="muted">Loading</div></div>
    <div class="card layer span-8" id="coachForm">
      <h2 id="cfTitle">Add a ${lob} coach</h2>
      <div class="row">
        <div style="max-width:200px"><label for="cfLob">LOB</label><select id="cfLob">${[...new Set([currentLob, ...adminLobs.filter(l=>!NON_BID_LOBS.includes(l))])].map(l=>`<option ${l===currentLob?"selected":""}>${esc(l)}</option>`).join("")}</select></div>
        <div><label for="cfGroup">Coach group in Assembled</label><select id="cfGroup"><option value="">Loading</option></select></div>
        <div><label for="cfName">Name</label><input id="cfName" maxlength="60" placeholder="For example Sam Rivera" /></div>
      </div>
      <label>Days they work</label>
      <div class="daypick" id="cfDays">${DAY_NAMES.map((d,i)=>`<label><input type="checkbox" value="${i}" ${i>=1&&i<=5?"checked":""}/> ${d}</label>`).join("")}</div>
      <div class="row">
        <div><label for="cfStart">Start time</label><input id="cfStart" type="time" value="08:00" /></div>
        <div><label for="cfEnd">End time</label><input id="cfEnd" type="time" value="17:00" /></div>
        <div><label for="cfTz">Timezone</label><select id="cfTz">${TZ_LIST.map(t=>`<option ${t==="America/New_York"?"selected":""}>${t}</option>`).join("")}</select></div>
      </div>
      <div class="actions"><button id="cfSave" type="button">Add coach</button><button class="ghost" id="cfCancel" type="button" hidden>Cancel</button></div>
      <div id="cfMsg"></div>
    </div>
    <aside class="note span-4 drop">
      <h3>How it works</h3>
      <p>Add each ${lob} coach with their usual schedule and their coach group in Assembled.</p>
      <p>As soon as coaches are added or changed, the app shares the agents out: every coach gets about the same number (within one), and inside that, agents whose shifts overlap their coach's schedule the most. Only agents with an assigned shift are included.</p>
      <p>Check the groups, move anyone by hand, and save. Then <b>Update Assembled</b> moves each agent into their coach's group there. Their other teams stay as they are.</p>
    </aside>
    <div class="card"><h2>${lob} coaches</h2><div id="coachList" class="muted">Loading</div></div>
    <div class="card"><h2>${lob} coach groups</h2><div id="coachGroups" class="muted">Loading</div></div>
    <div class="card"><h2>Update coach groups in Assembled</h2><div id="coachTeams"></div></div>`;
  let editing = null, autoName = true;
  // The coach group list for a LOB, from Assembled (cached). keepId stays selectable even when it
  // is not under that LOB's coach groups, so a coach moved to another LOB keeps their group link.
  const groupsFor = lob => coachGroupCache[lob] ? Promise.resolve({ groups: coachGroupCache[lob] })
    : coachApi("groups", { lob }).then(r=>{ coachGroupCache[lob] = r.groups || []; return r; });
  const fillGroups = async (lob, keepId) => {
    const g = el("#cfGroup"); if(!g) return;
    let r; try{ r = await groupsFor(lob); }catch(e){ r = { groups: [], note: `Could not load groups: ${e.message}` }; }
    const list = r.groups || [], keep = keepId === undefined ? g.value : keepId || "";
    g.innerHTML = `<option value="">${list.length ? "Pick their coach group" : esc(r.note || "No coach groups found")}</option>` +
      list.map(x=>`<option value="${esc(x.id)}">${esc(x.name)} (${x.members} in Assembled)</option>`).join("") +
      (keep && !list.some(x=>x.id === keep) ? `<option value="${esc(keep)}">Their current group (not under ${esc(lob)} Coaches in Assembled)</option>` : "");
    g.value = keep;
  };
  fillGroups(currentLob).then(()=>loadCoaches());
  el("#cfLob").onchange = ()=> fillGroups(el("#cfLob").value);
  el("#cfName").oninput = ()=>{ autoName = !el("#cfName").value.trim(); };
  el("#cfGroup").onchange = ()=>{
    const g = (coachGroupCache[el("#cfLob").value] || []).find(x=>x.id === el("#cfGroup").value);
    if(g && (autoName || !el("#cfName").value.trim())){ el("#cfName").value = g.name.replace(/^(Coach|Lead|Team)\s+/i, ""); autoName = true; }
  };
  const resetForm = ()=>{
    editing = null; autoName = true;
    el("#cfTitle").textContent = `Add a ${currentLob} coach`; el("#cfSave").textContent = "Add coach"; el("#cfCancel").hidden = true;
    el("#cfLob").value = currentLob; fillGroups(currentLob, "");
    el("#cfName").value = ""; el("#cfStart").value = "08:00"; el("#cfEnd").value = "17:00"; el("#cfTz").value = "America/New_York";
    el("#cfDays").querySelectorAll("input").forEach(c=>{ c.checked = +c.value >= 1 && +c.value <= 5; });
  };
  el("#cfCancel").onclick = ()=>{ resetForm(); el("#cfMsg").innerHTML = ""; };
  el("#cfSave").onclick = async ()=>{
    const msg = el("#cfMsg"), name = el("#cfName").value.trim();
    const days = [...el("#cfDays").querySelectorAll("input:checked")].map(c=>c.value);
    const start_local = el("#cfStart").value, end_local = el("#cfEnd").value, timezone = el("#cfTz").value, assembled_team_id = el("#cfGroup").value || null;
    if(!name || !days.length || !start_local || !end_local){ msg.innerHTML = `<div class="msg err">Give the coach a name, at least one day, and start and end times.</div>`; return; }
    if(start_local === end_local){ msg.innerHTML = `<div class="msg err">Start and end cannot be the same time.</div>`; return; }
    const lob = el("#cfLob").value || currentLob, moving = editing && lob !== currentLob;
    const row = { lob, name, assembled_team_id, days: days.join(","), start_local, end_local, timezone };
    const { data: taken } = assembled_team_id ? await sb.from("coaches").select("id,name").eq("lob", lob).eq("assembled_team_id", assembled_team_id) : { data: [] };
    if((taken || []).some(c=>c.id !== editing)){ msg.innerHTML = `<div class="msg err">${esc(taken.find(c=>c.id !== editing).name)} already has that coach group.</div>`; return; }
    if(moving){
      if(!confirm(`Move ${name} from ${currentLob} to ${lob}?\n\nTheir ${currentLob} agents will be shared out between the other ${currentLob} coaches. Nothing changes in Assembled.`)) return;
      const { error: clearErr } = await sb.from("coach_assignments").delete().eq("coach_id", editing);
      if(clearErr){ msg.innerHTML = `<div class="msg err">${esc(clearErr.message)}</div>`; return; }
    }
    const { error } = editing ? await sb.from("coaches").update(row).eq("id", editing) : await sb.from("coaches").insert(row);
    if(error){ msg.innerHTML = `<div class="msg err">${esc(/coaches/.test(error.message) && /exist|schema/.test(error.message) ? "Run supabase/coaching.sql in Supabase first." : error.message)}</div>`; return; }
    coachForceFresh = true;
    msg.innerHTML = `<div class="msg good">${moving ? `Moved ${esc(name)} to ${esc(lob)}.` : `${editing ? "Saved" : "Added"} ${esc(name)}${lob !== currentLob ? ` to ${esc(lob)}` : ""}: ${esc(describeShell(row, false))}.`}</div>`;
    resetForm(); loadCoaches();
  };

  async function loadCoaches(){
    const box = el("#coachList"); if(!box) return;
    const { data: coaches, error } = await sb.from("coaches").select("*").eq("lob", currentLob).order("name");
    if(error){ box.innerHTML = `<div class="msg err">${esc(/coaches/.test(error.message) ? "Coach groups are not in the database yet. Run supabase/coaching.sql in Supabase first." : error.message)}</div>`; el("#coachGroups").innerHTML = ""; return; }
    const { data: saved } = coaches.length ? await sb.from("coach_assignments").select("agent_id,coach_id,overlap_minutes,synced_at").in("coach_id", coaches.map(c=>c.id)) : { data: [] };
    const groupName = id => (coachGroupCache[currentLob] || []).find(g=>g.id === id)?.name;
    const count = id => (saved || []).filter(s=>s.coach_id === id).length;
    box.classList.remove("muted");
    box.innerHTML = !coaches.length ? `No ${esc(currentLob)} coaches yet. Add them above.` : `<table><thead><tr><th>Coach</th><th>Schedule</th><th>Coach group in Assembled</th><th>Agents</th><th></th></tr></thead><tbody>
      ${coaches.map(c=>`<tr><td><b>${esc(c.name)}</b></td><td>${esc(describeShell(c, false))}</td>
        <td>${!c.assembled_team_id ? `<span class="pill warn">not set</span>` : !coachGroupCache[currentLob] ? `<span class="muted">checking</span>`
          : groupName(c.assembled_team_id) ? esc(groupName(c.assembled_team_id)) : `<span class="pill warn">not under ${esc(currentLob)} Coaches</span>`}</td>
        <td>${count(c.id)}</td>
        <td style="text-align:right;white-space:nowrap"><button class="small ghost" data-coach-edit="${c.id}" type="button">Edit</button>
          <button class="small danger" data-coach-del="${c.id}" type="button">Remove</button></td></tr>`).join("")}</tbody></table>`;
    box.querySelectorAll("[data-coach-edit]").forEach(b=>{ b.onclick = ()=>{
      const c = coaches.find(x=>x.id === Number(b.dataset.coachEdit)); if(!c) return;
      editing = c.id; autoName = false;
      el("#cfTitle").textContent = `Edit ${c.name}`; el("#cfSave").textContent = "Save coach"; el("#cfCancel").hidden = false;
      el("#cfLob").value = c.lob; fillGroups(c.lob, c.assembled_team_id || "");
      el("#cfName").value = c.name; el("#cfStart").value = c.start_local; el("#cfEnd").value = c.end_local; el("#cfTz").value = c.timezone;
      const days = String(c.days).split(",");
      el("#cfDays").querySelectorAll("input").forEach(x=>{ x.checked = days.includes(x.value); });
      el("#coachForm").scrollIntoView({ block:"start", behavior:"smooth" });
    }; });
    box.querySelectorAll("[data-coach-del]").forEach(b=>{ b.onclick = async ()=>{
      const c = coaches.find(x=>x.id === Number(b.dataset.coachDel)); if(!c) return;
      if(!confirm(`Remove ${c.name}?\n\n${count(c.id) ? `Their ${count(c.id)} agents will have no coach in the app until you share agents out again. ` : ""}Nothing changes in Assembled.`)) return;
      const { error } = await sb.from("coaches").delete().eq("id", c.id);
      if(error){ el("#cfMsg").innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
      if(editing === c.id) resetForm();
      loadCoaches();
    }; });
    loadCoachGroups(coaches, saved || []);
  }
  loadCoaches();
  renderCoachTeams();
  setupCoachSuggest(groupsFor);
  renderCoachBid();
  renderLeadCard();
}

// Clears the LOB's saved coach groups, for every LOB in its pool: { error }.
async function clearCoachGroups(lob){
  if(coachPool().length > 1){ try{ await coachApi("save", { rows: [] }); return { error: null }; }catch(e){ return { error: e }; } }
  return sb.rpc("replace_coach_assignments", { p_lob: lob, p_rows: [] });
}

// The LOB's team lead (sees every coach and agent in the LOB, view only) and the LOBs that share
// its lead and coaches. Saved in app_settings "lob_coaching" through api/coaching.js.
async function renderLeadCard(note){
  const box = el("#leadCard"); if(!box || !coaching) return;
  const lob = currentLob, entry = coaching.setting?.[lob] || {};
  let pending = coaching.lead || "";
  const hostedElsewhere = l => Object.entries(coaching.setting || {}).some(([h, v])=>h !== lob && (v?.with || []).includes(l));
  const hostsOthers = l => ((coaching.setting || {})[l]?.with || []).length > 0;
  const options = adminLobs.filter(l=>l !== lob && !isCoachLob(l) && !NON_BID_LOBS.includes(l) && !hostedElsewhere(l) && !hostsOthers(l));
  const [{ data: who }, { data: coachRows }] = await Promise.all([
    pending ? sb.from("agents").select("name,lob,excluded").eq("email", pending).maybeSingle() : Promise.resolve({ data: null }),
    sb.from("coaches").select("lob"),
  ]);
  if(lob !== currentLob || !el("#leadCard")) return;
  const ownCoaches = new Set((coachRows || []).map(c=>c.lob));
  const offered = options.filter(l=>!ownCoaches.has(l));
  const leadText = email => !email ? `<span class="muted">No team lead yet.</span>`
    : `<b>${esc(email === coaching.lead && who ? who.name : email)}</b> <span class="muted">${esc(email)}</span>${email === coaching.lead && who?.excluded ? ` <span class="pill">not bidding</span>` : ""}`;
  box.innerHTML = `<h2>${esc(lob)} team lead</h2>
    ${coaching.error ? `<div class="msg err">${esc(coaching.error)}</div>` : ""}
    ${note ? `<div class="msg good">${note}</div>` : ""}
    <p class="muted">The team lead signs in like an agent and sees every ${esc(coachPool().join(", "))} coach with their agents and shifts. View only: no ranks, bids or admin screens. Leads don't bid, so they can sign in even when they're not bidding.</p>
    <div class="lead-now" id="leadNow">${leadText(pending)}</div>
    <div class="row" style="align-items:end">
      <div style="max-width:340px"><label for="leadFind">Find the team lead by name or email</label>
        <input id="leadFind" type="search" autocomplete="off" data-lpignore="true" data-1p-ignore placeholder="For example Victor Hale" /></div>
    </div>
    <div id="leadList"></div>
    ${offered.length || (entry.with || []).length ? `<label style="margin-top:12px">LOBs that share ${esc(lob)}'s team lead and coaches</label>
      <div class="daypick" id="leadWith">${[...new Set([...(entry.with || []), ...offered])].map(l=>`<label><input type="checkbox" value="${esc(l)}" ${(entry.with || []).includes(l) ? "checked" : ""}/> ${esc(l)}</label>`).join("")}</div>
      <p class="muted">Their agents are shared out between the ${esc(lob)} coaches together with the ${esc(lob)} agents, and the team lead sees them too. Only LOBs with no coaches of their own are listed.</p>` : ""}
    <div class="actions">
      <button id="leadSave" type="button">Save</button>
      <button class="ghost" id="leadClear" type="button" ${coaching.lead ? "" : "disabled"}>Clear team lead</button>
      <button class="ghost" id="leadPreview" type="button" ${coaching.lead ? "" : "disabled"}>Preview lead page</button>
    </div>
    <div id="leadMsg"></div><div id="leadPreviewOut"></div>`;
  let timer = null;
  el("#leadFind").oninput = ()=>{
    clearTimeout(timer);
    const q = el("#leadFind").value.trim().replace(/[%,()*]/g, "");
    if(q.length < 2){ el("#leadList").innerHTML = ""; return; }
    timer = setTimeout(async ()=>{
      const { data, error } = await sb.from("agents").select("id,name,email,lob,excluded").or(`name.ilike.%${q}%,email.ilike.%${q}%`).order("name").limit(8);
      if(!el("#leadList")) return;
      if(error){ el("#leadList").innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
      el("#leadList").innerHTML = !data.length ? `<p class="muted">Nobody found.</p>` : `<table><tbody>${data.map(a=>`<tr><td><b>${esc(a.name)}</b> <span class="muted">${esc(a.email || "no email")}</span></td>
        <td class="muted">${esc(a.lob || "")}${a.excluded ? " (not bidding)" : ""}</td>
        <td style="text-align:right">${a.email ? `<button class="small" data-lead-pick="${esc(a.email)}" type="button">Pick</button>` : ""}</td></tr>`).join("")}</tbody></table>`;
      el("#leadList").querySelectorAll("[data-lead-pick]").forEach(b=>{ b.onclick = ()=>{
        pending = b.dataset.leadPick;
        el("#leadNow").innerHTML = `${leadText(pending)} <span class="pill warn">not saved yet</span>`;
        el("#leadList").innerHTML = ""; el("#leadFind").value = "";
      }; });
    }, 250);
  };
  const save = async lead => {
    const withLobs = [...document.querySelectorAll("#leadWith input:checked")].map(x=>x.value);
    const added = withLobs.filter(l=>!(entry.with || []).includes(l));
    if(added.length && !confirm(`${added.join(" and ")} will share ${lob}'s team lead and coaches.\n\nTheir agents join the ${lob} coach groups, and their Coaches tab will point here. Continue?`)) return;
    el("#leadSave").disabled = true;
    try{ await coachApi("set-lead", { lead, with: withLobs }); }
    catch(e){ el("#leadSave").disabled = false; el("#leadMsg").innerHTML = `<div class="msg err">${esc(e.message)}</div>`; return; }
    await adminCoaches();
    renderLeadCard(lead ? `Saved. ${esc(lead)} is the ${esc(lob)} team lead${withLobs.length ? `, also for ${esc(withLobs.join(" and "))}` : ""}.` : "Saved. No team lead now.");
  };
  el("#leadSave").onclick = ()=> save(pending || null);
  el("#leadClear").onclick = ()=>{ if(confirm(`Clear the ${lob} team lead?

They will no longer see the ${lob} coaches and agents.`)) save(null); };
  el("#leadPreview").onclick = async ()=>{
    const out = el("#leadPreviewOut");
    out.innerHTML = `<p class="muted">Loading the lead page</p>`;
    let d; try{ d = await authedFetch("/api/workforce", { method:"POST", body: JSON.stringify({ report:"lead", action:"preview", lob }) }); }
    catch(e){ out.innerHTML = `<div class="msg err">${esc(e.message)}</div>`; return; }
    out.innerHTML = `<div class="lead-preview"><div class="msg warn">Preview: what ${esc(d.leadEmail || "the team lead")} sees.</div>${leadPageHtml(d)}</div>`;
  };
}

// The suggested coach schedules for the LOB, and picking a coach for each.
async function setupCoachSuggest(groupsFor){
  const lob = currentLob, out = el("#csOut"), countBox = el("#csCount");
  if(!out) return;
  const [{ data: coaches }, setting, groupsRes, bidShells] = await Promise.all([
    sb.from("coaches").select("*").eq("lob", lob).order("name"),
    sb.from("coach_lob_settings").select("coach_count").eq("lob", lob).maybeSingle(),
    groupsFor(lob).catch(()=>({ groups: [] })),
    sb.from("shift_shells").select("id", { count:"exact", head:true }).eq("lob", coachLobOf(lob)),
  ]);
  // With a coach bid set up, the coaches bid on these schedules, so nobody is picked for them here.
  const coachBidOn = (bidShells.count || 0) > 0;
  if(lob !== currentLob || !el("#csOut")) return;
  const groups = groupsRes.groups || [];
  const savedCount = setting.error ? null : setting.data?.coach_count;
  countBox.value = savedCount || (coaches || []).length || groups.filter(g=>g.members > 0).length || 1;
  let result = null;
  // The schedule being edited by hand (its row index), and the coach picked for each row, kept
  // while the table is drawn again.
  let editingRow = null, picks = [];
  const pct = (a, b) => b ? Math.round(100 * a / b) : 0;
  const keepPicks = ()=>{ out.querySelectorAll("tr[data-cs]").forEach(tr=>{
    const sel = tr.querySelector(".cs-coach"); if(!sel) return;
    picks[Number(tr.dataset.cs)] = { coach: sel.value, name: tr.querySelector(".cs-name").value, group: tr.querySelector(".cs-group").value };
  }); };
  function render(){
    if(!result){ out.innerHTML = ""; return; }
    if(result.note){ out.innerHTML = `<div class="msg warn">${esc(result.note)}</div>`; return; }
    keepPicks();
    const coachOpts = sel => `<option value="">Pick a coach</option>${(coaches || []).map(c=>`<option value="${c.id}" ${String(c.id) === sel ? "selected" : ""}>${esc(c.name)}</option>`).join("")}<option value="new" ${sel === "new" ? "selected" : ""}>+ New coach</option>`;
    const groupOpts = sel => `<option value="">Coach group in Assembled (optional)</option>${groups.map(g=>`<option value="${esc(g.id)}" ${g.id === sel ? "selected" : ""}>${esc(g.name)}</option>`).join("")}`;
    const cols = coachBidOn ? 3 : 4;
    const editor = (sh, i) => `<tr class="cs-editor" data-cs-edit="${i}"><td colspan="${cols}">
      <label>Days they work</label>
      <div class="daypick">${DAY_NAMES.map((d, n)=>`<label><input type="checkbox" value="${n}" ${String(sh.days).split(",").includes(String(n)) ? "checked" : ""}/> ${d}</label>`).join("")}</div>
      <div class="row">
        <div><label>Start time</label><input class="cse-start" type="time" value="${esc(String(sh.start_local).slice(0, 5))}" /></div>
        <div><label>End time</label><input class="cse-end" type="time" value="${esc(String(sh.end_local).slice(0, 5))}" /></div>
        <div><label>Timezone</label><select class="cse-tz">${[...new Set([sh.timezone, ...TZ_LIST])].map(t=>`<option ${t === sh.timezone ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></div>
      </div>
      <div class="actions"><button class="small cse-save" type="button">Save schedule</button><button class="small ghost cse-cancel" type="button">Cancel</button></div>
      <div class="cse-msg"></div></td></tr>`;
    const cur = result.currentFit;
    out.classList.remove("muted");
    out.innerHTML = `
      <p>With these ${result.schedules.length} schedules, agents share <b>${pct(result.together, result.hours)}%</b> of their hours with their own coach, and <b>${pct(result.covered, result.hours)}%</b> of their hours have at least one coach on.
        ${cur ? `<span class="muted">The coach schedules set now: ${pct(cur.together, cur.hours)}% and ${pct(cur.covered, cur.hours)}%.</span>` : ""}</p>
      <table><thead><tr><th>Coach schedule</th><th>Agents</th><th>Hours together</th>${coachBidOn ? "" : "<th>Coach</th>"}</tr></thead><tbody>
        ${result.schedules.map((x, i)=>{ const p = picks[i] || {}; return `<tr data-cs="${i}"><td><b>${esc(describeShell(x.shell, false))}</b>
            ${x.edited ? `<span class="pill" title="Changed by hand from the Smart Scheduling pick">edited</span>` : ""}
            ${editingRow === i ? "" : `<button class="small ghost cs-edit" data-i="${i}" type="button" aria-label="Edit this coach schedule">Edit</button>`}</td>
          <td>${x.agents}</td><td>${pct(x.together, x.hours)}%</td>
          ${coachBidOn ? "" : `<td><select class="cs-coach" aria-label="Coach for this schedule">${coachOpts(p.coach)}</select>
            <div class="cs-new" ${p.coach === "new" ? "" : "hidden"}><input class="cs-name" maxlength="60" placeholder="Coach name" value="${esc(p.name || "")}" /><select class="cs-group">${groupOpts(p.group)}</select></div></td>`}</tr>
          ${editingRow === i ? editor(x.shell, i) : ""}`; }).join("")}
      </tbody></table>
      <p class="muted">Click Edit on a schedule to change its days or times. The agents and hours together are worked out again for the schedules as edited.</p>
      ${coachBidOn ? `<p class="muted">The ${esc(lob)} coaches bid on the coach shifts in the coach bid below, so nobody is picked here. If you change the number of coaches, replace the coach shifts in its step 1.</p>`
        : `<div id="csUnused"></div>
      <p class="muted">To skip a coach bid, pick a coach for each schedule and click Use these schedules. To let the coaches bid instead, use the coach bid below.</p>
      <div class="actions"><button id="csApply" type="button">Use these schedules</button></div>`}
      <div id="csMsg"></div>`;
    const unused = ()=>{
      const chosen = new Set([...out.querySelectorAll(".cs-coach")].map(x=>Number(x.value)).filter(Boolean));
      const left = (coaches || []).filter(c=>!chosen.has(c.id));
      el("#csUnused").innerHTML = left.length ? `<p class="muted">Not given one of these schedules: ${esc(left.map(c=>c.name).join(", "))}. They keep their current schedule and still get agents. Remove them below if they are not coaching ${esc(lob)}.</p>` : "";
    };
    if(!coachBidOn){
      out.querySelectorAll(".cs-coach").forEach(sel=>{ sel.onchange = ()=>{ sel.closest("td").querySelector(".cs-new").hidden = sel.value !== "new"; unused(); }; });
      unused();
      el("#csApply").onclick = applyPicks;
    }
    out.querySelectorAll(".cs-edit").forEach(b=>{ b.onclick = ()=>{ editingRow = Number(b.dataset.i); render(); }; });
    const ed = out.querySelector("tr.cs-editor");
    if(ed){
      ed.querySelector(".cse-cancel").onclick = ()=>{ editingRow = null; render(); };
      ed.querySelector(".cse-save").onclick = ()=> saveEdit(ed);
    }
    coachSuggestion = result.schedules?.length ? { lob, schedules: result.schedules } : null;
    if(el("#cbS1")) renderCoachBid();
  }
  // A schedule changed by hand: the whole set is scored again, so each row's agents and hours
  // together, and the totals, match the schedules as edited.
  async function saveEdit(ed){
    const i = Number(ed.dataset.csEdit), msg = ed.querySelector(".cse-msg");
    const days = [...ed.querySelectorAll(".daypick input:checked")].map(c=>c.value);
    const shell = { ...result.schedules[i].shell, days: days.join(","), start_local: ed.querySelector(".cse-start").value, end_local: ed.querySelector(".cse-end").value, timezone: ed.querySelector(".cse-tz").value };
    if(!days.length || !shell.start_local || !shell.end_local){ msg.innerHTML = `<div class="msg err">Pick at least one day, and start and end times.</div>`; return; }
    if(shell.start_local === shell.end_local){ msg.innerHTML = `<div class="msg err">Start and end cannot be the same time.</div>`; return; }
    ed.querySelector(".cse-save").disabled = true; msg.innerHTML = `<p class="muted">Working out the agents and hours together</p>`;
    const shells = result.schedules.map((x, j)=> j === i ? shell : x.shell);
    let next;
    try{ next = await coachApi("suggest", { schedules: shells }); }catch(e){ ed.querySelector(".cse-save").disabled = false; msg.innerHTML = `<div class="msg err">${esc(e.message)}</div>`; return; }
    if(lob !== currentLob || !el("#csOut")) return;
    if(next.note){ ed.querySelector(".cse-save").disabled = false; msg.innerHTML = `<div class="msg warn">${esc(next.note)}</div>`; return; }
    const edited = result.schedules.map((x, j)=> x.edited || j === i);
    keepPicks();
    result = { ...next, currentFit: next.currentFit || result.currentFit, schedules: next.schedules.map((x, j)=>({ ...x, edited: edited[j] })) };
    editingRow = null; render();
  }
  // Running Smart Scheduling again replaces the schedules, so edits made by hand are lost.
  const okToRerun = ()=> !result?.schedules?.some(x=>x.edited) || confirm("Run Smart Scheduling again?\n\nThis replaces the coach schedules shown, including the ones you edited.");
  async function applyPicks(){
    const msg = el("#csMsg"), rows = [...out.querySelectorAll("tr[data-cs]")].map(tr=>{
      const x = result.schedules[Number(tr.dataset.cs)], v = tr.querySelector(".cs-coach").value;
      return { shell: x.shell, coach: v === "new" ? null : Number(v) || undefined, name: tr.querySelector(".cs-name").value.trim(), group: tr.querySelector(".cs-group").value || null, isNew: v === "new" };
    });
    if(rows.some(r=>r.coach === undefined && !r.isNew)){ msg.innerHTML = `<div class="msg err">Pick a coach (or + New coach) for every schedule.</div>`; return; }
    if(rows.some(r=>r.isNew && !r.name)){ msg.innerHTML = `<div class="msg err">Give each new coach a name.</div>`; return; }
    const ids = rows.filter(r=>r.coach).map(r=>r.coach);
    if(new Set(ids).size !== ids.length){ msg.innerHTML = `<div class="msg err">Each coach can only take one schedule.</div>`; return; }
    const groupsUsed = rows.filter(r=>r.isNew && r.group).map(r=>r.group);
    if(new Set(groupsUsed).size !== groupsUsed.length || groupsUsed.some(g=>(coaches || []).some(c=>c.assembled_team_id === g))){ msg.innerHTML = `<div class="msg err">Two coaches cannot share a coach group.</div>`; return; }
    if(!confirm(`Set ${rows.length} ${lob} coach schedules?\n\nEach coach gets the schedule picked for them, and the ${lob} agents are shared out again between the coaches. Nothing changes in Assembled.`)) return;
    el("#csApply").disabled = true;
    const sched = sh => ({ days: sh.days, start_local: sh.start_local, end_local: sh.end_local, timezone: sh.timezone });
    for(const r of rows){
      const { error } = r.isNew
        ? await sb.from("coaches").insert({ lob, name: r.name, assembled_team_id: r.group, ...sched(r.shell) })
        : await sb.from("coaches").update(sched(r.shell)).eq("id", r.coach);
      if(error){ el("#csApply").disabled = false; msg.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
    }
    coachForceFresh = true; coachDraft = null;
    await adminCoaches();
    el("#cfMsg").innerHTML = `<div class="msg good">Set ${rows.length} coach schedules. The ${esc(lob)} agents have been shared out between the coaches below: check the groups and click <b>Save coach groups</b>.</div>`;
  }
  async function run(){
    const k = Math.round(Number(countBox.value));
    if(!(k >= 1 && k <= 50)){ out.innerHTML = `<div class="msg err">Enter a number of coaches from 1 to 50.</div>`; return; }
    out.classList.add("muted"); out.innerHTML = "Working out the best coach schedules";
    try{ result = await coachApi("suggest", { count:k }); }catch(e){ out.innerHTML = `<div class="msg err">${esc(e.message)}</div>`; return; }
    if(lob !== currentLob || !el("#csOut")) return;
    editingRow = null; picks = [];
    render();
  }
  el("#csRun").onclick = ()=>{ if(okToRerun()) run(); };
  countBox.onchange = async ()=>{
    if(!okToRerun()) return;
    const k = Math.round(Number(countBox.value));
    if(k >= 1 && k <= 50) await sb.from("coach_lob_settings").upsert({ lob, coach_count:k, updated_at:new Date().toISOString() }, { onConflict:"lob" });
    run();
  };
  run();
}

// The coach groups: saved ones, or a fresh share-out, which can be adjusted by hand and saved.
async function loadCoachGroups(coaches, saved){
  const box = el("#coachGroups"); if(!box) return;
  box.classList.remove("muted");
  if(!coaches.length){ box.innerHTML = `Add the ${esc(currentLob)} coaches first.`; return; }
  const lob = currentLob;
  const [{ data: agents }, plan, pubRes, resultsPub] = await Promise.all([
    sb.from("agents").select("id,name,email,lob").in("lob", coachPool()).eq("excluded", false),
    coachApi("plan").catch(e=>({ error: e.message })),
    sb.from("coach_lob_settings").select("coaches_published_at,coaches_published_by").eq("lob", lob).maybeSingle(),
    lobPublished(lob),
  ]);
  // Whether agents may see their coach: null before coaching.sql has the publish columns.
  const coachPub = pubRes.error ? null : { at: pubRes.data?.coaches_published_at || null, by: pubRes.data?.coaches_published_by || "" };
  if(lob !== currentLob || !el("#coachGroups")) return;
  if(plan.error){ box.innerHTML = `<div class="msg err">${esc(plan.error)}</div>`; return; }
  const ids = (agents || []).map(a=>a.id);
  const { data: asg } = ids.length ? await selectAll(()=>sb.from("assignments").select("id,agent_id,shift_shells(days,start_local,end_local,timezone,set_name)").in("agent_id", ids)) : { data: [] };
  const agentById = Object.fromEntries((agents || []).map(a=>[a.id, a])), shiftOf = Object.fromEntries((asg || []).map(a=>[a.agent_id, a.shift_shells]));
  const minutesOf = Object.fromEntries((plan.rows || []).map(r=>[r.agent_id, r.agentMinutes]));
  // Saved groups first; agents with a shift who are not in them show as "No coach".
  // The saved groups, while they still match the coaches. Otherwise (none saved yet, or a coach
  // was added or removed since) a fresh split from the coaches' schedules is shown straight away,
  // to check and save. Moves made by hand are kept until saved or shared out again.
  if(!coachDraft || coachDraft.lob !== lob || !coachDraft.manual){
    const coachIds = new Set(coaches.map(c=>c.id)), savedBy = Object.fromEntries(saved.map(s=>[s.agent_id, s.coach_id]));
    const savedFits = !coachForceFresh && saved.length > 0 && saved.every(s=>coachIds.has(s.coach_id)) && coaches.every(c=>saved.some(s=>s.coach_id === c.id));
    coachForceFresh = false;
    coachDraft = savedFits
      ? { lob, changed:false, manual:false, rows: (plan.rows || []).map(r=>({ agent_id:r.agent_id, coach_id: savedBy[r.agent_id] ?? null })) }
      : { lob, changed: (plan.rows || []).length > 0, manual:false, auto: saved.length ? "changed" : "new",
          rows: (plan.rows || []).map(r=>({ agent_id:r.agent_id, coach_id:r.coach_id })) };
  }
  coachDraft.overlap = plan.overlap || {};
  coachDraft.fresh = plan.rows || [];
  const draft = coachDraft;
  const pool = coachPool(), pooled = pool.length > 1, lobTag = a => pooled && a.lob ? ` <span class="pill">${esc(a.lob)}</span>` : "";
  const render = ()=>{
    const coachById = Object.fromEntries(coaches.map(c=>[c.id, c]));
    const ov = (a, c) => draft.overlap[a]?.[c] ?? 0;
    const blocks = [...coaches.map(c=>({ c, rows: draft.rows.filter(r=>r.coach_id === c.id) })), { c:null, rows: draft.rows.filter(r=>!coachById[r.coach_id]) }]
      .filter(b=>b.c || b.rows.length);
    const sizes = coaches.map(c=>draft.rows.filter(r=>r.coach_id === c.id).length);
    const noCoach = draft.rows.filter(r=>!coachById[r.coach_id]).length, hasCoach = draft.rows.length - noCoach;
    box.innerHTML = `
      ${coachPub === null ? `<div class="msg warn">To let agents see their coach, run the updated supabase/coaching.sql in Supabase.</div>`
      : coachPub.at ? `<div class="msg good"><b>Published</b> ${esc(fmtET(coachPub.at))}${coachPub.by ? ` by ${esc(coachPub.by)}` : ""}. ${resultsPub === null
          ? `${esc(lob)} agents will see their coach's name once the ${esc(lob)} results are published too (Results tab).`
          : `${esc(lob)} agents can see their coach's name at the top of their page.`}</div>
        <div class="actions" style="margin-top:0;margin-bottom:12px"><button class="ghost" id="cgUnpub" type="button">Unpublish coach groups</button></div>`
      : `<div class="msg warn"><b>Not published.</b> ${esc(lob)} agents cannot see who their coach is. Publish when the groups are final.${!saved.length || draft.changed ? " Save the coach groups first." : ""}</div>
        <div class="actions" style="margin-top:0;margin-bottom:12px"><button id="cgPub" type="button" ${saved.length && !draft.changed ? "" : "disabled"}>Publish coach groups to agents</button></div>`}
      <div class="actions" style="margin-top:0">
        <button class="${noCoach ? "" : "ghost"}" id="ctPlan" type="button" ${draft.rows.length ? "" : "disabled"}>Share agents out again${noCoach && hasCoach ? ` (${noCoach} without a coach)` : ""}</button>
        <button class="ghost" id="ctShuffle" type="button" ${draft.rows.length && coaches.length > 1 ? "" : "disabled"} title="Shares the agents out at random, about the same number each, with as many as possible on a different coach">Reshuffle</button>
        <button id="ctSave" type="button" ${draft.changed ? "" : "disabled"}>Save coach groups</button>
        <button class="ghost" id="ctCsv" type="button" ${draft.rows.length ? "" : "disabled"}>Download CSV</button>
      </div>
      <div id="ctMsg"></div>
      ${!draft.changed ? "" : draft.manual && draft.auto !== "placed"
        ? `<div class="msg warn">Not saved yet. Check the groups, move anyone you need to, then click <b>Save coach groups</b>.</div>`
        : draft.auto === "placed" ? `<div class="msg warn">Placed ${draft.placedCount} agent${draft.placedCount===1?"":"s"} who had no coach: each went to a coach with fewer agents and the closest schedule. Everyone else kept their coach. Not saved yet: click <b>Save coach groups</b> to keep it.</div>`
        : draft.auto === "shuffle" ? `<div class="msg warn">Reshuffled at random: ${draft.moved} of ${draft.rows.length} agents have a different coach, still about the same number each. This ignores schedules, so check the hours together. <b>Share agents out again</b> goes back to the best fit by schedule. Not saved yet: click <b>Save coach groups</b> to keep it.</div>`
        : `<div class="msg warn">${draft.auto === "changed" ? "The coaches changed since the groups were saved, so this is a new split" : "Worked out automatically from each coach's schedule"}: about the same number of agents each, matched to their hours. Not saved yet. Check it, move anyone you need to, then click <b>Save coach groups</b>.</div>`}
      ${pooled ? `<p class="muted">Shared out together: ${esc(pool.join(", "))} agents, about the same number for each coach.${coachPub?.at ? ` Until the database update that goes live with this feature, only ${esc(lob)} agents see their coach's name.` : ""}</p>` : ""}
      ${plan.noShift?.length ? `<p class="muted">Not included (no assigned shift yet): ${esc(plan.noShift.join(", "))}.</p>` : ""}
      ${!draft.rows.length ? `<p class="muted">No ${esc(pool.join(", "))} agents have an assigned shift yet, so there is nobody to share out.</p>`
      : `<p class="muted">Week used for times: ${esc(plan.weekStart || "")}. "Together" is how many of the agent's hours a week their coach is also working.</p>
      ${blocks.map(b=>{
        const total = b.rows.reduce((n, r)=>n + (minutesOf[r.agent_id] || 0), 0), together = b.rows.reduce((n, r)=>n + (b.c ? ov(r.agent_id, b.c.id) : 0), 0);
        return `<div class="coach-block">
          <div class="coach-head"><b>${b.c ? esc(b.c.name) : "No coach"}</b>
            ${b.c ? `<span class="muted">${esc(describeShell(b.c, false))}</span>` : ""}
            <span class="pill ${b.c ? "ok" : "warn"}">${b.rows.length} agent${b.rows.length===1?"":"s"}</span>
            ${b.c && total ? `<span class="muted">${Math.round(100 * together / total)}% of their hours together</span>` : ""}</div>
          <table><tbody>${b.rows.map(r=>{
            const a = agentById[r.agent_id] || { name:`Agent ${r.agent_id}` }, mine = minutesOf[r.agent_id] || 0, o = b.c ? ov(r.agent_id, b.c.id) : 0;
            const low = b.c && mine && o < mine / 2;
            return `<tr><td>${esc(a.name)}${lobTag(a)}</td><td class="muted">${shiftOf[r.agent_id] ? esc(describeShell(shiftOf[r.agent_id], false)) : ""}</td>
              <td>${b.c ? `<span class="${low ? "pill warn" : ""}" title="Hours a week both are working">${hrs(o)} of ${hrs(mine)} h together</span>` : ""}</td>
              <td style="text-align:right"><select class="ct-move" data-agent="${r.agent_id}" aria-label="Coach for ${esc(a.name)}">
                <option value="" ${b.c ? "" : "selected"}>No coach</option>
                ${coaches.map(c=>`<option value="${c.id}" ${c.id === r.coach_id ? "selected" : ""}>${esc(c.name)} (${hrs(ov(r.agent_id, c.id))} h)</option>`).join("")}
              </select></td></tr>`; }).join("")}</tbody></table></div>`; }).join("")}`}`;
    box.querySelectorAll("select.ct-move").forEach(s=>{ s.onchange = ()=>{
      // "No coach" leaves the agent unassigned; saving drops them from the coach groups.
      const r = draft.rows.find(x=>x.agent_id === Number(s.dataset.agent)); if(!r) return;
      r.coach_id = s.value ? Number(s.value) : null; draft.changed = true; draft.manual = true; draft.auto = "hand"; render();
    }; });
    el("#ctShuffle").onclick = async ()=>{
      if(draft.manual && !confirm("Reshuffle at random?\n\nThis replaces the groups shown, including your moves made by hand. Nothing is saved until you click Save.")) return;
      const current = Object.fromEntries(draft.rows.map(r=>[r.agent_id, r.coach_id]));
      el("#ctShuffle").disabled = true;
      let x; try{ x = await coachApi("plan", { shuffle:true, current }); }catch(e){ el("#ctShuffle").disabled = false; el("#ctMsg").innerHTML = `<div class="msg err">${esc(e.message)}</div>`; return; }
      if(coachDraft !== draft) return;
      draft.rows = (x.rows || []).map(r=>({ agent_id:r.agent_id, coach_id:r.coach_id }));
      draft.moved = draft.rows.filter(r=>current[r.agent_id] !== r.coach_id).length;
      draft.changed = true; draft.manual = false; draft.auto = "shuffle"; render();
    };
    // With coach groups in place, only agents without a coach are placed and nobody else moves.
    // Starting from scratch is only for when everyone already has a coach (or nobody does).
    el("#ctPlan").onclick = async ()=>{
      const keep = Object.fromEntries(draft.rows.filter(r=>coachById[r.coach_id]).map(r=>[r.agent_id, r.coach_id]));
      const kept = Object.keys(keep).length, missing = draft.rows.length - kept;
      if(kept && missing){
        el("#ctPlan").disabled = true;
        let x; try{ x = await coachApi("plan", { keep }); }catch(e){ el("#ctPlan").disabled = false; el("#ctMsg").innerHTML = `<div class="msg err">${esc(e.message)}</div>`; return; }
        if(coachDraft !== draft) return;
        const placed = new Map((x.rows || []).map(r=>[r.agent_id, r.coach_id]));
        draft.rows = draft.rows.map(r=>coachById[r.coach_id] ? r : { agent_id:r.agent_id, coach_id: placed.get(r.agent_id) ?? null });
        draft.placedCount = draft.rows.filter(r=>!keep[r.agent_id] && coachById[r.coach_id]).length;
        draft.changed = true; draft.manual = true; draft.auto = "placed"; render();
        return;
      }
      if(kept && !confirm("Everyone already has a coach.\n\nShare all the agents out again from scratch? This can move agents to a different coach. Nothing is saved until you click Save.")) return;
      draft.rows = draft.fresh.map(r=>({ agent_id:r.agent_id, coach_id:r.coach_id })); draft.changed = true; draft.manual = false; draft.auto = "new"; render();
    };
    if(el("#cgPub")) el("#cgPub").onclick = async ()=>{
      if(!confirm(`Publish the ${lob} coach groups?\n\n${lob} agents will see their coach's name at the top of their page the next time they open or refresh the app${resultsPub === null ? `, once the ${lob} results are published` : ""}.`)) return;
      const { error } = await sb.from("coach_lob_settings").upsert({ lob, coaches_published_at: new Date().toISOString(), coaches_published_by: String(currentUser.email || "").toLowerCase() }, { onConflict:"lob" });
      if(error){ el("#ctMsg").innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
      await sb.from("published_results").upsert({ lob: coachLobOf(lob) }, { onConflict:"lob" });   // coaches see their won shift too
      coachDraft = null; adminCoaches();
    };
    if(el("#cgUnpub")) el("#cgUnpub").onclick = async ()=>{
      if(!confirm(`Unpublish the ${lob} coach groups?\n\n${lob} agents will no longer see who their coach is until you publish again.`)) return;
      const { error } = await sb.from("coach_lob_settings").update({ coaches_published_at: null, coaches_published_by: null }).eq("lob", lob);
      if(error){ el("#ctMsg").innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
      await sb.from("published_results").delete().eq("lob", coachLobOf(lob));
      coachDraft = null; adminCoaches();
    };
    el("#ctSave").onclick = async ()=>{
      if(coachPub?.at && !confirm(`The ${lob} coach groups are published, so agents will see the new coaches as soon as you save.\n\nTo check them first, click Cancel, then Unpublish coach groups.\n\nSave now?`)) return;
      const missing = draft.rows.filter(r=>!coachById[r.coach_id]).length;
      if(missing && !confirm(`${missing} agent${missing===1?" has":"s have"} no coach and will be saved without one. Save anyway?`)) return;
      const rows = draft.rows.filter(r=>coachById[r.coach_id]).map(r=>({ agent_id:r.agent_id, coach_id:r.coach_id, overlap_minutes: ov(r.agent_id, r.coach_id) }));
      el("#ctSave").disabled = true;
      // A LOB coached together with others saves through the server (the RPC only takes one LOB).
      let error = null;
      if(pooled){ try{ await coachApi("save", { rows }); }catch(e){ error = e; } }
      else ({ error } = await sb.rpc("replace_coach_assignments", { p_lob: lob, p_rows: rows }));
      if(error){ el("#ctSave").disabled = false; el("#ctMsg").innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
      draft.changed = false;
      coachDraft = null; await adminCoaches();
      el("#coachTeams").insertAdjacentHTML("afterbegin", `<div class="msg good">Saved ${rows.length} agents into ${coaches.length} coach groups. Preview the Assembled changes below.</div>`);
    };
    el("#ctCsv").onclick = ()=>{
      const c = v => `"${String(v ?? "").replace(/"/g,'""')}"`;
      downloadCsv(`${lob.replace(/[^a-z0-9]+/gi,"-").toLowerCase()}-coach-groups.csv`, ["coach,agent,email,shift,hours_together,hours_a_week",
        ...draft.rows.map(r=>[c(coachById[r.coach_id]?.name || ""), c(agentById[r.agent_id]?.name), c(agentById[r.agent_id]?.email), c(shiftOf[r.agent_id] ? describeShell(shiftOf[r.agent_id], false) : ""),
          c(coachById[r.coach_id] ? hrs(ov(r.agent_id, r.coach_id)) : ""), c(hrs(minutesOf[r.agent_id] || 0))].join(","))]);
    };
  };
  render();
}

// Preview, then make, the moves into each agent's coach group in Assembled.
function renderCoachTeams(){
  const box = el("#coachTeams"); if(!box) return;
  box.innerHTML = `<p class="muted">Moves each agent into their saved coach's group in Assembled (under ${esc(currentLob)} Coaches). Their other teams stay as they are. Preview first: nothing changes until you confirm.</p>
    <div class="actions" style="margin-top:0"><button class="ghost" id="ctTeams" type="button">Preview Assembled changes</button></div><div id="ctTeamsOut"></div>`;
  el("#ctTeams").onclick = async ()=>{
    const out = el("#ctTeamsOut");
    if(coachDraft?.changed){ out.innerHTML = `<div class="msg warn">Save the coach groups first. The preview uses the saved groups.</div>`; return; }
    out.innerHTML = `<p class="muted">Checking Assembled</p>`;
    let r; try{ r = await coachApi("teams"); }catch(e){ out.innerHTML = `<div class="msg err">${esc(e.message)}</div>`; return; }
    if(r.note){ out.innerHTML = `<div class="msg warn">${esc(r.note)}</div>`; return; }
    out.innerHTML = `
      <p><b>${r.changes.length}</b> to move, ${r.unchanged} already in the right group${r.skipped.length ? `, ${r.skipped.length} skipped` : ""}.</p>
      ${r.skipped.length ? `<ul class="conflict-list">${r.skipped.map(s=>`<li>${esc(s.name)}: ${esc(s.reason)}</li>`).join("")}</ul>` : ""}
      ${r.changes.length ? `<table><thead><tr><th>Agent</th><th>Now in</th><th>Moves to</th></tr></thead><tbody>
        ${r.changes.map(c=>`<tr><td>${esc(c.name)}</td><td>${c.from.length ? esc(c.from.join(", ")) : `<span class="muted">no coach group</span>`}</td><td><b>${esc(c.to)}</b></td></tr>`).join("")}</tbody></table>
      <div class="row" style="align-items:end">
        <div style="max-width:320px"><label for="ctWho">Who to update</label><select id="ctWho"><option value="">Everyone listed (${r.changes.length})</option>
          ${r.changes.map(c=>`<option value="${c.agent_id}">Only ${esc(c.name)} (to test)</option>`).join("")}</select></div>
        <div class="actions"><button id="ctApply" type="button">Update Assembled</button></div>
      </div><div id="ctApplyOut"></div>` : ""}`;
    if(!el("#ctApply")) return;
    el("#ctApply").onclick = async ()=>{
      const one = el("#ctWho").value, n = one ? 1 : r.changes.length, res = el("#ctApplyOut");
      if(!confirm(`Move ${one ? r.changes.find(c=>String(c.agent_id) === one).name : `${n} people`} into their coach group in Assembled?\n\nOnly their ${currentLob} coach group changes; their other teams stay.`)) return;
      el("#ctApply").disabled = true;
      const updated = [], failed = [];
      for(let round = 0; round < 10; round++){
        res.innerHTML = `<p class="muted">Updating Assembled: ${updated.length} done</p>`;
        let x; try{ x = await coachApi("apply", one ? { agentIds:[Number(one)] } : {}); }catch(e){ failed.push({ name:"", error:e.message }); break; }
        updated.push(...x.updated); failed.push(...x.failed);
        if(!x.remaining || !x.updated.length) break;
      }
      res.innerHTML = `${updated.length ? `<div class="msg good">Moved ${updated.length} in Assembled.</div>` : ""}
        ${failed.length ? `<div class="msg err">${failed.length} could not be moved:<ul>${failed.map(f=>`<li>${esc(f.name)} ${esc(f.error)}</li>`).join("")}</ul></div>` : ""}`;
      el("#ctApply").disabled = false;
    };
  };
}

// Coach bid: the suggested schedules become the shells of the "<LOB> Coaches" bid group, 1 seat each.
async function openCoachBid(lob, schedules, msg){
  const group = coachLobOf(lob);
  if(!schedules?.length) return;
  const { data: old, error } = await sb.from("shift_shells").select("id").eq("lob", group);
  if(error){ msg.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
  const oldIds = (old || []).map(x=>x.id);
  if(oldIds.length){
    const { count: assigned } = await sb.from("assignments").select("id", { count:"exact", head:true }).in("shift_id", oldIds);
    if(assigned){ msg.innerHTML = `<div class="msg err">The coaches already have their shifts assigned, so the coach shells cannot be replaced now.</div>`; return; }
    if(!confirm(`Replace the ${oldIds.length} coach shells with these ${schedules.length}?\n\nCoaches' saved rankings of the old shells are deleted.`)) return;
    const { error: e1 } = await sb.from("bids2").delete().in("shift_id", oldIds);
    const { error: e2 } = e1 ? { error: e1 } : await sb.from("shift_shells").delete().in("id", oldIds);
    if(e2){ msg.innerHTML = `<div class="msg err">${esc(e2.message)}</div>`; return; }
  }else if(!confirm(`Create ${schedules.length} coach shells for the ${lob} coach bid?\n\nEach is one of the Smart Scheduling schedules, with 1 seat. The ${lob} coaches then rank them.`)) return;
  const rows = schedules.map(x=>({ lob: group, seats: 1, days: x.shell.days, start_local: x.shell.start_local, end_local: x.shell.end_local,
    timezone: x.shell.timezone, schedule: describeShell(x.shell, false) }));
  const { error: insErr } = await sb.from("shift_shells").insert(rows);
  if(insErr){ msg.innerHTML = `<div class="msg err">${esc(insErr.message)}</div>`; return; }
  renderCoachBid(`Created ${rows.length} coach shells.`);
}

// The coach bid, all on the LOB's Coaches tab: seven steps, each Done, Next or Not yet. It runs in
// the "<LOB> Coaches" bid group behind the scenes, so nobody has to switch "Working on".
let coachSuggestion = null;   // { lob, schedules } from the Smart Scheduling card
async function renderCoachBid(note){
  const box = el("#coachBid"), lob = currentLob, group = coachLobOf(lob);
  if(!box || isCoachLob(lob)) return;
  const [shRes, pplRes, winRes, setRes, coachRes] = await Promise.all([
    sb.from("shift_shells").select("id,days,start_local,end_local,timezone").eq("lob", group).order("id"),
    sb.from("agents").select("id,name,email,rank,excluded").eq("lob", group).eq("excluded", false).order("rank", { ascending:true, nullsFirst:false }).order("name"),
    sb.from("bid_windows").select("*").eq("lob", group).maybeSingle(),
    sb.from("coach_lob_settings").select("coaches_published_at").eq("lob", lob).maybeSingle(),
    sb.from("coaches").select("id,name,agent_id,assembled_team_id,days,start_local,end_local,timezone").eq("lob", lob),
  ]);
  if(lob !== currentLob || !el("#coachBid")) return;
  const shells = shRes.data || [], people = pplRes.data || [], win = winRes.data, coaches = coachRes.data || [], ids = people.map(x=>x.id);
  const [{ data: bids }, { data: won }, { data: saved }] = await Promise.all([
    ids.length ? selectAll(()=>sb.from("bids2").select("id,agent_id").in("agent_id", ids)) : Promise.resolve({ data: [] }),
    ids.length ? sb.from("assignments").select("agent_id,shift_id,shift_shells(days,start_local,end_local,timezone)").in("agent_id", ids) : Promise.resolve({ data: [] }),
    coaches.length ? sb.from("coach_assignments").select("agent_id").in("coach_id", coaches.map(c=>c.id)) : Promise.resolve({ data: [] }),
  ]);
  if(lob !== currentLob || !el("#coachBid")) return;
  const now = Date.now(), byId = Object.fromEntries(people.map(x=>[x.id, x]));
  const winState = !win ? "none" : now < Date.parse(win.opens_at) ? "upcoming" : now <= Date.parse(win.closes_at) ? "open" : "closed";
  const bidders = new Set((bids || []).map(b=>b.agent_id));
  const rows = (won || []).filter(w=>w.shift_shells && byId[w.agent_id]).map(w=>({ person: byId[w.agent_id], shell: w.shift_shells }))
    .sort((a, b)=>a.person.name.localeCompare(b.person.name));
  const match = matchCoaches(coaches, rows);
  // Step 5 shows each coach's group in Assembled, so have the LOB's coach groups ready.
  if(rows.length && !coachGroupCache[lob]){
    coachGroupCache[lob] = await coachApi("groups").then(r=>r.groups || []).catch(()=>[]);
    if(lob !== currentLob || !el("#coachBid")) return;
  }
  const sameSched = (c, sh) => c && String(c.days) === String(sh.days) && c.start_local === sh.start_local && c.end_local === sh.end_local && c.timezone === sh.timezone;
  const done = [
    shells.length > 0,
    people.length > 0 && people.every(x=>x.rank != null),
    winState === "closed",
    rows.length > 0,
    rows.length > 0 && rows.every(r=>{ const c = match.get(r); return c && c.agent_id === r.person.id && sameSched(c, r.shell); }),
    (saved || []).length > 0,
    !!setRes.data?.coaches_published_at,
  ];
  const nextIdx = done.indexOf(false);
  // A step already under way (for example a bid window that is open while ranks are still being
  // typed) shows what is happening instead of "Not yet", with its details visible.
  const live = [null, null, winState === "open" ? "Open" : winState === "upcoming" ? "Scheduled" : null, null, null, null, null];
  const state = i => done[i] ? "done" : i === nextIdx ? "next" : live[i] ? "next" : "later";
  const pill = i => done[i] ? `<span class="pill ok">Done</span>`
    : live[i] ? `<span class="pill next-pill">${live[i]}</span>`
    : i === nextIdx ? `<span class="pill next-pill">Next</span>` : `<span class="pill later-pill">Not yet</span>`;
  const step = (i, title, body) => `<li class="cb-step ${state(i)}" id="cbS${i + 1}"><div class="cb-head"><span class="cb-num">${i + 1}</span><b>${title}</b>${pill(i)}</div><div class="cb-body">${body}</div></li>`;
  const sugg = coachSuggestion && coachSuggestion.lob === lob ? coachSuggestion.schedules : null;
  const groupNameOf = id => (coachGroupCache[lob] || []).find(g=>g.id === id)?.name;
  const winText = winState === "none" ? "No coach bid window yet."
    : winState === "upcoming" ? `Opens ${esc(fmtET(win.opens_at))}, closes ${esc(fmtET(win.closes_at))}.`
    : winState === "open" ? `<b>Open</b> until ${esc(fmtET(win.closes_at))}.` : `Closed ${esc(fmtET(win.closes_at))}.`;
  const defOpen = win ? toLocalInput(win.opens_at) : toLocalInput(now), defClose = win ? toLocalInput(win.closes_at) : toLocalInput(now + 3 * 86400e3);

  box.innerHTML = `<div class="cb-title"><h2>${esc(lob)} coach bid</h2>
      <button class="small danger" id="cbReset" type="button" title="Clear the coach bid for the next cycle and start again at the number of coaches">Reset</button></div>
    <p class="muted">The ${esc(lob)} coaches bid on coach shifts by their rank, like agents do. Everything happens here, step by step.</p>
    ${note ? `<div class="msg good">${esc(note)}</div>` : ""}
    <ol class="cb-steps">
    ${step(0, "Coach shifts", shells.length
      ? `<p>${shells.length} coach shift${shells.length===1?"":"s"}, 1 coach each: ${shells.map(x=>esc(describeShell(x, false))).join("; ")}.</p>
         ${sugg && !rows.length && sugg.length !== shells.length ? `<p class="msg warn">The Smart Scheduling card above now has ${sugg.length} schedules, but the coach bid has ${shells.length} coach shift${shells.length===1?"":"s"}. Replace them so there is one per coach.</p>` : ""}
         ${sugg && !rows.length ? `<div class="actions"><button class="small${sugg.length !== shells.length ? "" : " ghost"}" id="cbCreate" type="button">Replace with the ${sugg.length} Smart Scheduling schedules above</button></div>` : ""}`
      : sugg ? `<p>Uses the ${sugg.length} Smart Scheduling schedules above, one per coach.</p><div class="actions"><button class="small" id="cbCreate" type="button">Create ${sugg.length} coach shifts</button></div>`
      : `<p class="muted">Set the number of coaches in the Smart Scheduling card above first.</p>`)}
    ${step(1, "Coaches and their ranks", `
      ${people.length ? `<table class="cb-table"><thead><tr><th>Rank</th><th>Coach</th><th>Bid</th><th></th></tr></thead><tbody>
        ${people.map(x=>`<tr><td><input class="rank-input" type="number" min="1" step="1" data-rank-id="${x.id}" value="${x.rank ?? ""}" placeholder="-" aria-label="Rank for ${esc(x.name)}" /></td>
          <td><b>${esc(x.name)}</b><div class="muted">${esc(x.email)}</div></td>
          <td>${bidders.has(x.id) ? `<span class="pill ok">Submitted</span>` : `<span class="muted">Not yet</span>`}</td>
          <td style="text-align:right"><button class="small ghost" data-cb-remove="${x.id}" type="button">Remove</button></td></tr>`).join("")}</tbody></table>`
        : `<p class="muted">No coaches yet. Find each one below and add them.</p>`}
      ${people.some(x=>x.rank == null) && winState !== "none" ? `<p class="msg warn">${people.filter(x=>x.rank == null).length} coach${people.filter(x=>x.rank == null).length===1?" has":"es have"} no rank yet. Type them before you assign the coach shifts (step 4): a coach with no rank gets a random shift, even if they bid.</p>` : ""}
      ${people.length && shells.length && people.length !== shells.length ? `<p class="msg warn">${people.length} coaches for ${shells.length} coach shifts. Each shift takes 1 coach${people.length > shells.length ? ", so some coaches will get none" : ""}. Set the number of coaches in Smart Scheduling to ${people.length} and replace the coach shifts in step 1, or add or remove coaches.</p>` : ""}
      <label for="cbFind">Add a coach: find by name or email</label>
      <input id="cbFind" type="search" name="coach-search" autocomplete="off" data-lpignore="true" data-1p-ignore placeholder="For example Rosa" />
      <div id="cbFindMsg"></div><div id="cbList"></div>`)}
    ${step(2, "Coach bid window", `<p>${winText} ${people.length ? `${[...bidders].filter(id=>byId[id]).length} of ${people.length} coaches have bid.` : ""}</p>
      <div class="row">
        <div><label for="cbwOpen">Opens (ET)</label><input id="cbwOpen" type="datetime-local" value="${defOpen}" /></div>
        <div><label for="cbwCloseAt">Closes (ET)</label><input id="cbwCloseAt" type="datetime-local" value="${defClose}" /></div>
      </div>
      <div class="actions"><button class="small" id="cbwSave" type="button">${win ? "Save window" : "Open the coach bid"}</button>
        ${winState === "open" ? `<button class="small ghost" id="cbwClose" type="button">Close now</button>` : ""}</div>
      <p class="muted">Coaches sign in with their work email, like agents, and rank every coach shift.</p>`)}
    ${step(3, "Assign the coach shifts", `<p>${rows.length ? `Assigned ${rows.length} coach${rows.length===1?"":"es"}.` : "Best rank first, ties go to whoever submitted first, and a random open shift if their picks are taken."}</p>
      <div class="actions"><button class="small${rows.length ? " ghost" : ""}" id="cbAssign" type="button" ${shells.length && people.length ? "" : "disabled"}>${rows.length ? "Assign again" : "Assign coach shifts"}</button></div>`)}
    ${step(4, "Use the results as coach schedules", rows.length ? `
      <table class="cb-table"><thead><tr><th>Coach</th><th>Won shift</th><th>Coaches list</th></tr></thead><tbody>
        ${rows.map(r=>{ const c = match.get(r); return `<tr><td><b>${esc(r.person.name)}</b></td><td>${esc(describeShell(r.shell, false))}</td>
          <td>${c ? `updates <b>${esc(c.name)}</b>` : `<span class="pill warn">added as a new coach</span>`}
            ${c?.assembled_team_id ? ` <span class="muted">(${esc(groupNameOf(c.assembled_team_id) || "group set")})</span>`
              : coachGroupFor(coachGroupCache[lob], r.person.name) ? ` <span class="muted">(gets ${esc(coachGroupFor(coachGroupCache[lob], r.person.name).name)})</span>`
              : ` <span class="pill warn">no coach group found</span>`}</td></tr>`; }).join("")}</tbody></table>
      <div class="actions"><button class="small" id="cbUse" type="button">Use the results</button></div>`
      : `<p class="muted">After step 4, each coach's won shift becomes their coach schedule here, and the ${esc(lob)} agents are shared out between them.</p>`)}
    ${step(5, "Check and save the coach groups", `<p>${(saved || []).length ? `Saved: ${(saved || []).length} agents in coach groups.` : "Check the coach groups further down this page and click Save coach groups."}</p>
      <div class="actions"><button class="small ghost" data-cb-goto="coachGroups" type="button">Go to coach groups</button></div>`)}
    ${step(6, "Publish, then update Assembled", `<p>${done[6] ? "Published: agents see their coach and coaches see their agents." : "Publish the coach groups, then move the agents into their coach's team in Assembled."}</p>
      <div class="actions"><button class="small ghost" data-cb-goto="coachGroups" type="button">Publish coach groups</button><button class="small ghost" data-cb-goto="coachTeams" type="button">Update Assembled</button></div>`)}
    </ol><div id="cbMsg"></div>`;

  const msg = el("#cbMsg");
  const fail = e => { msg.innerHTML = `<div class="msg err">${esc(e.message || e)}</div>`; };
  if(el("#cbCreate")) el("#cbCreate").onclick = ()=> openCoachBid(lob, sugg, msg);
  // ranks, typed in; each saves straight away
  box.querySelectorAll("input[data-rank-id]").forEach(inp=>{
    inp.onchange = async ()=>{
      const raw = inp.value.trim(), rank = raw === "" ? null : Number(raw);
      if(rank !== null && !(Number.isInteger(rank) && rank >= 1)){ inp.classList.add("bad"); inp.title = "Use a whole number from 1, or leave it empty for no rank"; return; }
      inp.disabled = true;
      const { data: ok, error } = await sb.from("agents").update({ rank }).eq("id", Number(inp.dataset.rankId)).select("id");
      inp.disabled = false;
      if(error || !ok?.length){ inp.classList.add("bad"); inp.title = error ? error.message : "Could not save this rank"; return; }
      renderCoachBid();
    };
  });
  box.querySelectorAll("[data-cb-remove]").forEach(b=>{ b.onclick = async ()=>{
    const x = byId[Number(b.dataset.cbRemove)];
    if(!confirm(`Remove ${x.name} from the ${lob} coach bid?\n\nTheir ranking of the coach shifts is kept in case you add them back.`)) return;
    const { error } = await sb.from("agents").update({ excluded: true }).eq("id", x.id);
    if(error) return fail(error);
    renderCoachBid(`Removed ${x.name} from the coach bid.`);
  }; });
  coachAddSearch(group, el("#cbFind"), el("#cbList"), el("#cbFindMsg"), name=> renderCoachBid(`Added ${name}. Type their rank in the list.`));
  // bid window
  el("#cbwSave").onclick = async ()=>{
    const o = el("#cbwOpen").value, c = el("#cbwCloseAt").value;
    if(!o || !c) return fail("Fill in both times.");
    if(fromETInput(o) >= fromETInput(c)) return fail("The close time must be after the open time.");
    const { error } = await sb.rpc("replace_bid_window", { p_lob: group, p_opens: fromETInput(o).toISOString(), p_closes: fromETInput(c).toISOString(), p_require_full_ranking: true });
    if(error) return fail(error);
    renderCoachBid(win ? "Saved the coach bid window." : "The coach bid window is set.");
  };
  if(el("#cbwClose")) el("#cbwClose").onclick = async ()=>{
    if(!confirm(`Close the ${lob} coach bid now?\n\nCoaches can no longer change their rankings. Saved rankings are kept.`)) return;
    const at = new Date((await serverNow()) - 1000).toISOString();
    const { error } = await sb.from("bid_windows").update({ closes_at: at }).eq("id", win.id);
    if(error) return fail(error);
    renderCoachBid("Closed the coach bid.");
  };
  // assign
  el("#cbAssign").onclick = async ()=>{
    if(winState === "open" && !confirm("The coach bid is still open. Coaches who have not bid yet will get a random shift.\n\nAssign now?")) return;
    if(rows.length && !confirm("Assign the coach shifts again from scratch?\n\nThis replaces the current coach results.")) return;
    el("#cbAssign").disabled = true;
    const [{ data: agents, error: aErr }, { data: shellRows, error: sErr }] = await Promise.all([
      sb.from("agents").select("*").eq("lob", group).eq("excluded", false),
      sb.from("shift_shells").select("*").eq("lob", group),
    ]);
    if(aErr || sErr) return fail(aErr || sErr);
    const { data: allBids, error: bErr } = await selectAll(()=>sb.from("bids2").select("*").in("agent_id", agents.map(x=>x.id)));
    if(bErr) return fail(bErr);
    const manualRows = await loadManual();
    const manual = Object.fromEntries(Object.values(manualRows).filter(m=>agents.some(x=>x.id === m.agent_id)).map(m=>[m.agent_id, m.shift_id]));
    const results = assignShifts(agents, shellRows, allBids || [], cryptoRandom, manual);
    const { error } = await sb.rpc("replace_assignments", { p_agent_ids: agents.map(x=>x.id), p_rows: results.filter(r=>r.shift).map(r=>({ agent_id: r.agent.id, shift_id: r.shift.id })) });
    if(error) return fail(error);
    const none = results.filter(r=>!r.shift).length;
    renderCoachBid(`Assigned ${results.length - none} coach shifts${none ? `; ${none} coach${none===1?"":"es"} got none (more coaches than shifts)` : ""}.`);
  };
  // use the results
  if(el("#cbUse")) el("#cbUse").onclick = async ()=>{
    if(!confirm(`Set ${rows.length} ${lob} coach schedules from the coach bid?\n\nEach coach gets the shift they won. The saved coach groups were split for the old schedules, so they are cleared and the ${lob} agents are shared out again for you to check and save. Nothing changes in Assembled.`)) return;
    el("#cbUse").disabled = true;
    if(!coachGroupCache[lob]) coachGroupCache[lob] = await coachApi("groups").then(r=>r.groups || []).catch(()=>[]);
    const sched = sh => ({ days: sh.days, start_local: sh.start_local, end_local: sh.end_local, timezone: sh.timezone });
    let added = 0;
    const noGroup = [];
    for(const r of rows){
      const c = match.get(r), g = c?.assembled_team_id ? null : coachGroupFor(coachGroupCache[lob], r.person.name);
      if(!c?.assembled_team_id && !g) noGroup.push(r.person.name);
      const { error: e } = c
        ? await sb.from("coaches").update({ ...sched(r.shell), agent_id: r.person.id, ...(g ? { assembled_team_id: g.id } : {}) }).eq("id", c.id)
        : await sb.from("coaches").insert({ lob, name: r.person.name, agent_id: r.person.id, assembled_team_id: g ? g.id : null, ...sched(r.shell) });
      if(e) return fail(e);
      if(!c) added++;
    }
    const { error: clearErr } = await clearCoachGroups(lob);
    if(clearErr) return fail(clearErr);
    coachForceFresh = true; coachDraft = null;
    await adminCoaches();
    el("#cfMsg").innerHTML = `<div class="msg good">Set ${rows.length} coach schedules from the coach bid${added ? ` and added ${added} coach${added===1?"":"es"}` : ""}. The ${esc(lob)} agents have been shared out again: check the coach groups and click <b>Save coach groups</b>.</div>
      ${noGroup.length ? `<div class="msg warn">No coach group in Assembled was found for ${esc(noGroup.join(", "))}. Use Edit on ${noGroup.length===1?"that coach":"those coaches"} to pick one, or Update Assembled will skip their agents.</div>` : ""}`;
  };
  el("#cbReset").onclick = async ()=>{
    const people_too = false;   // coaches stay in the coach bid; take one out with Remove in step 2
    if(!confirm(`Reset the ${lob} coach bid?\n\nThis clears the coaches' ranks, their bids, the coach shifts, the bid window, the coach results and the saved coach groups, and unpublishes them${people_too ? ". The coaches are also taken out of the coach bid" : ". The coaches stay in the coach bid"}. It cannot be undone.\n\nYour coaches list stays. Nothing changes in Assembled.`)) return;
    el("#cbReset").disabled = true;
    const { data: all, error: pe } = await sb.from("agents").select("id").eq("lob", group);
    if(pe) return fail(pe);
    const everyone = (all || []).map(x=>x.id);
    const shellIds = shells.map(x=>x.id);
    const steps = [];
    if(everyone.length){
      steps.push(["coach results", ()=> sb.rpc("replace_assignments", { p_agent_ids: everyone, p_rows: [] })]);
      steps.push(["manual coach assignments", ()=> sb.from("manual_assignments").delete().in("agent_id", everyone)]);
      steps.push(["coach rankings", ()=> sb.from("bids2").delete().in("agent_id", everyone)]);
    }
    if(shellIds.length) steps.push(["rankings of the coach shifts", ()=> sb.from("bids2").delete().in("shift_id", shellIds)]);
    steps.push(["coach bid window", ()=> sb.from("bid_windows").delete().eq("lob", group)]);
    if(shellIds.length) steps.push(["coach shifts", ()=> sb.from("shift_shells").delete().in("id", shellIds)]);
    steps.push(["saved coach groups", ()=> clearCoachGroups(lob)]);
    steps.push(["publishing", ()=> sb.from("coach_lob_settings").update({ coaches_published_at: null, coaches_published_by: null }).eq("lob", lob)]);
    steps.push(["coaches' results publishing", ()=> sb.from("published_results").delete().eq("lob", group)]);
    if(everyone.length) steps.push(["coach ranks", ()=> sb.from("agents").update({ rank: null }).in("id", everyone)]);
    if(people_too && everyone.length) steps.push(["coaches", ()=> sb.from("agents").update({ excluded: true, lob_locked: false }).in("id", everyone)]);
    for(const [what, run] of steps){
      const { error } = await run();
      if(error){ el("#cbReset").disabled = false; return fail(new Error(`Could not clear the ${what}: ${error.message}`)); }
    }
    coachDraft = null; coachForceFresh = true;
    await adminCoaches();
    el("#cfMsg").innerHTML = `<div class="msg good">Reset the ${esc(lob)} coach bid. The coaches are still in it, without ranks. Start again with the number of coaches.</div>`;
    el("#coachSuggest")?.scrollIntoView({ behavior:"smooth", block:"start" });
    setTimeout(()=> el("#csCount")?.focus(), 400);
  };
  box.querySelectorAll("[data-cb-goto]").forEach(b=>{ b.onclick = ()=> el("#" + b.dataset.cbGoto)?.closest(".card")?.scrollIntoView({ behavior:"smooth", block:"start" }); });
}

function coachGroupFor(groups, personName){
  const first = String(personName || "").trim().toLowerCase().split(/\s+/)[0];
  if(!first) return null;
  const hits = (groups || []).filter(g=>String(g.name).replace(/^(coach|lead|team)\s+/i, "").trim().toLowerCase().split(/\s+/)[0] === first);
  return hits.length === 1 ? hits[0] : null;
}
// Which existing coach a coach bid result belongs to: the one already linked to that person, else
// the same full name, else a coach named by first name only ("Rosa" for Rosa Diaz) when only one
// coach has that first name. Each coach is matched once. null means the result adds a new coach.
function matchCoaches(coaches, rows){
  const norm = t => String(t || "").trim().toLowerCase().replace(/\s+/g, " ");
  const taken = new Set(), out = new Map();
  const pick = (r, test) => {
    const hits = coaches.filter(c => !taken.has(c.id) && test(c));
    if(hits.length !== 1) return false;
    taken.add(hits[0].id); out.set(r, hits[0]); return true;
  };
  for(const r of rows) pick(r, c => c.agent_id === r.person.id);
  for(const r of rows) if(!out.has(r)) pick(r, c => !c.agent_id && norm(c.name) === norm(r.person.name));
  for(const r of rows) if(!out.has(r)) {
    const first = norm(r.person.name).split(" ")[0];
    pick(r, c => !c.agent_id && !norm(c.name).includes(" ") && norm(c.name) === first);
  }
  return out;
}
// Agents tab on a coach bid group: find people (synced from Assembled, including removed ones) and add them.
function setupCoachAdd(){
  coachAddSearch(currentLob, el("#caFind"), el("#caList"), el("#caMsg"), ()=> loadAgents());
}
// Search everyone synced from Assembled (including people removed from bidding) and add them to a coach bid group.
function coachAddSearch(group, input, box, msgEl, onAdded){
  if(!box || !input) return;
  let timer = null;
  const clean = ()=> input.value.trim().replace(/[,()*]/g, " ").trim();
  const search = async ()=>{
    const q = clean();
    if(q.length < 2){ box.innerHTML = ""; return; }
    // Everyone except people already active in this group: someone removed from it can be added back.
    const { data: found, error } = await sb.from("agents").select("id,name,email,lob,excluded")
      .or(`name.ilike.*${q}*,email.ilike.*${q}*`).order("name").limit(30);
    if(clean() !== q) return;
    if(error){ box.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
    const data = found.filter(x=>!(x.lob === group && !x.excluded)).slice(0, 15);
    box.innerHTML = !data.length ? `<p class="muted">Nobody found. People appear here after a sync from Assembled.</p>`
      : `<table><tbody>${data.map(x=>`<tr><td><b>${esc(x.name)}</b><div class="muted">${esc(x.email)}</div></td>
          <td class="muted">${x.lob === group ? "removed from this coach bid" : `now in ${esc(isCoachLob(x.lob) ? "the " + baseLobOf(x.lob) + " coach bid" : x.lob || "no LOB")}${x.excluded ? " (removed from bidding)" : ""}`}</td>
          <td style="text-align:right"><button class="small" data-coach-add="${x.id}" type="button">${x.lob === group ? "Add back" : "Add"}</button></td></tr>`).join("")}</tbody></table>`;
    box.querySelectorAll("[data-coach-add]").forEach(b=>{ b.onclick = async ()=>{
      const person = data.find(x=>x.id === Number(b.dataset.coachAdd));
      const { count } = await sb.from("assignments").select("id", { count:"exact", head:true }).eq("agent_id", person.id);
      if(count){ msgEl.innerHTML = `<div class="msg err">${esc(person.name)} has an assigned shift in ${esc(person.lob)}, so they are bidding there. Remove that first if they should bid as a coach.</div>`; return; }
      // Someone added back to the same group keeps their rank; anyone else starts without one.
      const change = person.lob === group ? { excluded: false, lob_locked: true } : { lob: group, excluded: false, lob_locked: true, rank: null, accommodation: false, accommodation_tier: null };
      const { error: e } = await sb.from("agents").update(change).eq("id", person.id);
      if(e){ msgEl.innerHTML = `<div class="msg err">${esc(/lob_locked/.test(e.message) ? "Run the updated supabase/coaching.sql in Supabase first." : e.message)}</div>`; return; }
      input.value = ""; box.innerHTML = "";
      onAdded(person.name);
    }; });
  };
  input.oninput = ()=>{ clearTimeout(timer); timer = setTimeout(search, 250); };
}

// ---- Apply to Assembled tab
async function adminPush(){
  el("#panel").innerHTML = `
    <div class="card layer span-8">
      <h2>Apply ${esc(currentLob)} schedules to Assembled</h2>
      <div class="row">
        <div><label>Activity type in Assembled</label><select id="pType"><option>Loading</option></select></div>
      </div>
      <div class="row">
        <div><label>From date</label><input id="pStart" type="date" /></div>
        <div><label>To date</label><input id="pEnd" type="date" /></div>
      </div>
      <div class="transition-box">
        <label class="check" for="pTransition"><input type="checkbox" id="pTransition" />
          <span><b>Transition week</b>: in the first Monday-to-Sunday week, keep every shift but move any that would make someone work too many days in a row.</span></label>
        <div class="transition-limits">
          <span>4-day schedules: at most <input type="number" id="pMax4" class="inline-num" value="5" min="1" max="13" aria-label="Most days in a row for 4-day schedules" /> days in a row</span>
          <span>5-day schedules: at most <input type="number" id="pMax5" class="inline-num" value="6" min="1" max="13" aria-label="Most days in a row for 5-day schedules" /> days in a row</span>
        </div>
        <p class="muted">Use this on the first push of a new schedule. From must be a Monday, and the push must cover at least that whole week. It counts the days each agent is already working in Assembled right before From, and a day with PTO counts as a working day. A shift that would break the limit moves to one of that agent's free days off in the same week (never onto a day with PTO or anything else in Assembled), at the same hours, so everyone keeps their full weekly hours. A PTO day that week counts as one of their working days, so it can stand in for a shift. From the second week on, the new schedule applies as it is. The preview lists every move.</p>
      </div>
      <fieldset class="who-box">
        <legend>Who to update</legend>
        <label class="check" for="pWhoAll"><input type="radio" name="pWho" id="pWhoAll" value="all" checked />
          <span>Everyone in ${esc(currentLob)} with an assigned shift <span class="muted" id="pAllCount"></span></span></label>
        <label class="check" for="pWhoSome"><input type="radio" name="pWho" id="pWhoSome" value="some" />
          <span>Only the agents I pick <span class="muted">(for testing, or a few people)</span></span></label>
        <div id="pPickBox" hidden>
          <p class="muted" style="margin:0 0 6px">To push one set with its own event type, use Select only Set A (or B), pick that set's event type above, preview, then push. Then do the next set.</p>
          <div class="bulkbar">
            <span id="pPickCount">0 selected</span>
            <button class="small ghost" id="pPickAll" type="button">Select all shown</button>
            <button class="small ghost" id="pPickNone" type="button">Clear</button>
            <input id="pPickFilter" class="pick-filter" placeholder="Search names" aria-label="Search names" />
            <span id="pPickSets"></span>
          </div>
          <div id="pPickList" class="pick-list muted">Loading</div>
        </div>
      </fieldset>
      <div class="actions">
        <button class="ghost" id="previewBtn">Preview</button>
        <button id="pushBtn">Apply to Assembled</button>
      </div>
      <div id="pMsg"></div>
    </div>
    <aside class="note caution span-4 drop">
      <h3>Before you apply</h3>
      <p>This creates real events on the Assembled staffing timeline for every assigned agent, on every matching day in the range. Always preview first.</p>
      <p>Shifts already in Assembled with the same agent, activity type, start and end are skipped, so re-running a range is safe.</p>
      <p>Any day where an agent already has something in Assembled at the shift's time (time off, a training, a change made by hand, or an old schedule not deleted yet) is skipped too, and the preview lists those days.</p>
    </aside>
    ${breaksCardHTML(currentLob)}`;
  el("#previewBtn").onclick = ()=> doPush(true);
  el("#pushBtn").onclick = ()=> doPush(false);
  document.querySelectorAll('input[name="pWho"]').forEach(r=>{
    r.onchange = ()=>{ el("#pPickBox").hidden = !el("#pWhoSome").checked; el("#pMsg").innerHTML = ""; };
  });
  loadPushPicker();
  setupBreaks();
  try{
    const b = await authedFetch("/api/activity-types");
    const list = b.activity_types || [];
    el("#pType").innerHTML = list.length
      ? list.map(t=>`<option value="${esc(t.id)}" ${/shift/i.test(t.name)?"selected":""}>${esc(t.name)}</option>`).join("")
      : `<option value="">No activity types found</option>`;
  }catch(err){
    el("#pType").innerHTML = `<option value="">Could not load</option>`;
    el("#pMsg").innerHTML = `<div class="msg err">${esc(err.message)}</div>`;
  }
}
// The LOB's agents who have an assigned shift, as a checklist for "Only the agents I pick".
async function loadPushPicker(){
  const list = el("#pPickList");
  const { data, error } = await sb.from("assignments")
    .select("agent_id, agents(id,name,lob,excluded,assembled_agent_id), shift_shells(*)");
  if(error){ list.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
  const people = (data||[]).filter(r=>r.agents && r.shift_shells && r.agents.lob === currentLob && !r.agents.excluded)
    .sort((a,b)=>String(a.agents.name).localeCompare(String(b.agents.name)));
  el("#pAllCount").textContent = `(${people.length} ${people.length===1?"person":"people"})`;
  if(!people.length){ list.innerHTML = `Nobody in ${esc(currentLob)} has an assigned shift yet. Run Auto assign first.`; return; }
  list.classList.remove("muted");
  list.innerHTML = people.map(r=>`
    <label class="check pick-row" data-name="${esc(String(r.agents.name).toLowerCase())}" data-set="${esc(r.shift_shells.set_name || "")}">
      <input type="checkbox" class="push-pick" value="${r.agent_id}" />
      <span><b>${esc(r.agents.name)}</b> <span class="muted">${esc(describeShell(r.shift_shells, false))}</span>
        ${setBadge(r.shift_shells.set_name)}${r.agents.assembled_agent_id ? "" : ` <span class="pill warn">no Assembled id</span>`}</span>
    </label>`).join("");
  const update = ()=>{ const n = document.querySelectorAll(".push-pick:checked").length; el("#pPickCount").textContent = `${n} selected`; };
  list.querySelectorAll(".push-pick").forEach(c=>{ c.onchange = update; });
  const shown = ()=> [...list.querySelectorAll(".pick-row")].filter(r=>!r.hidden).map(r=>r.querySelector("input"));
  el("#pPickAll").onclick = ()=>{ shown().forEach(c=>{ c.checked = true; }); update(); };
  el("#pPickNone").onclick = ()=>{ list.querySelectorAll(".push-pick").forEach(c=>{ c.checked = false; }); update(); };
  // One button per set: ticks exactly that set's agents and nobody else.
  const sets = [...new Set(people.map(r=>r.shift_shells.set_name || ""))].sort();
  el("#pPickSets").innerHTML = sets.length > 1 || sets[0] ? sets.map(n=>{
    const count = people.filter(r=>(r.shift_shells.set_name || "") === n).length;
    return `<button class="small" type="button" data-pick-set="${esc(n)}">Select only ${n ? esc(setLabel(n)) : "no set"} (${count})</button>`;
  }).join(" ") : "";
  el("#pPickSets").querySelectorAll("button[data-pick-set]").forEach(b=>{
    b.onclick = ()=>{
      list.querySelectorAll(".pick-row").forEach(r=>{ r.querySelector("input").checked = r.dataset.set === b.dataset.pickSet; });
      update();
    };
  });
  el("#pPickFilter").oninput = e=>{
    const q = e.target.value.trim().toLowerCase();
    list.querySelectorAll(".pick-row").forEach(r=>{ r.hidden = !!q && !r.dataset.name.includes(q); });
  };
}
async function doPush(dryRun){
  const msg = el("#pMsg");
  const lob = currentLob, typeId = el("#pType").value;
  const startDate = el("#pStart").value, endDate = el("#pEnd").value;
  if(!lob || !typeId || !startDate || !endDate){
    msg.innerHTML = `<div class="msg err">Pick an LOB, an activity type, and both dates.</div>`; return;
  }
  const picked = el("#pWhoSome").checked ? [...document.querySelectorAll(".push-pick:checked")].map(c=>Number(c.value)) : null;
  if(picked && !picked.length){ msg.innerHTML = `<div class="msg err">Tick at least one agent, or choose "Everyone in ${esc(lob)}".</div>`; return; }
  const useTransition = el("#pTransition").checked;
  if(useTransition){
    const sunday = new Date(`${startDate}T00:00:00Z`); sunday.setUTCDate(sunday.getUTCDate() + 6);
    if(new Date(`${startDate}T00:00:00Z`).getUTCDay() !== 1){
      msg.innerHTML = `<div class="msg err">With the transition week on, From must be a Monday: the first day of the new work week.</div>`; return;
    }
    if(endDate < sunday.toISOString().slice(0,10)){
      msg.innerHTML = `<div class="msg err">With the transition week on, push at least the whole first week: set To to ${esc(fmtDate(sunday.toISOString().slice(0,10)))} or later.</div>`; return;
    }
  }
  const who = picked ? `${picked.length} selected agent${picked.length===1?"":"s"}` : `everyone in ${lob}`;
  if(!dryRun && !confirm(`This will create real events in Assembled for ${who}. Continue?`)) return;

  el("#previewBtn").disabled = true; el("#pushBtn").disabled = true;
  msg.innerHTML = `<div class="msg warn">${dryRun?"Previewing":"Sending to Assembled"}</div>`;
  try{
    const b = await authedFetch("/api/apply-schedules", {
      method:"POST",
      body: JSON.stringify({ lob, startDate, endDate, typeId, dryRun, agentIds: picked,
        transition: useTransition ? { limits: { 4: parseInt(el("#pMax4").value, 10), 5: parseInt(el("#pMax5").value, 10) } } : null }),
    });
    if(b.error){ msg.innerHTML = `<div class="msg warn">${esc(b.error)}</div>`; el("#previewBtn").disabled = false; el("#pushBtn").disabled = false; return; }
    let html = picked ? `<div class="msg warn">Only ${esc(who)}. Nobody else in ${esc(lob)} is touched.</div>` : "";
    const existingNote = b.alreadyInAssembled ? ` ${b.alreadyInAssembled} already in Assembled will be skipped.` : "";
    if(b.dryRun){
      html += `<div class="msg good">Preview only. This would create ${b.wouldCreate} events.${existingNote}</div>`;
      if(b.preview?.length){
        html += `<table><thead><tr><th>Agent</th><th>Starts</th><th>Ends</th></tr></thead><tbody>
          ${b.preview.map(p=>`<tr><td>${esc(p.name || p.agent_id)}</td><td>${fmtET(p.start)}</td>
            <td>${fmtET(p.end)}</td></tr>`).join("")}</tbody></table>
          <p class="muted">Showing the first few only.</p>`;
      }
    } else {
      html += `<div class="msg ${b.errors?.length?"warn":"good"}">Created ${b.created} events in Assembled.${b.alreadyInAssembled?` Skipped ${b.alreadyInAssembled} that were already there.`:""}</div>`;
      if(b.errors?.length) html += `<div class="msg err">${b.errors.map(esc).join("<br>")}</div>`;
    }
    if(useTransition){
      const moves = b.transitionMoves || [], short = b.transitionShort || [];
      html += moves.length
        ? `<div class="msg warn">Transition week: ${moves.length} shift${moves.length===1?"":"s"} ${dryRun ? "will move" : "moved"} to a day off in the same week, at the same hours, so nobody works too many days in a row and everyone keeps their full hours.</div>
           <table><thead><tr><th>Agent</th><th>Shift moves from</th><th>To</th><th>Why</th></tr></thead><tbody>
           ${moves.map(m=>`<tr><td>${esc(m.name)}</td><td>${esc(fmtDate(m.from))}</td><td><b>${esc(fmtDate(m.to))}</b></td>
             <td class="muted">would have been ${m.inARow} days in a row (limit ${m.limit})</td></tr>`).join("")}</tbody></table>`
        : `<div class="msg good">Transition week: nobody would work too many days in a row, so no shifts move.</div>`;
      const covered = b.transitionCovered || [];
      if(covered.length) html += `<div class="msg">Transition week: ${covered.length} shift${covered.length===1?" is":"s are"} covered by PTO already in Assembled. A PTO day counts as one of the agent's working days, so ${covered.length===1?"that shift is":"those shifts are"} not added:
        ${covered.map(c=>`${esc(c.name)}'s ${esc(fmtDate(c.date))} shift (PTO on ${esc(fmtDate(c.pto))})`).join("; ")}.</div>`;
      if(short.length) html += `<div class="msg err">Transition week: no free day off could take ${short.length} shift${short.length===1?"":"s"} without breaking the limit, so ${dryRun ? "they will be" : "they were"} left out. Fix these agents' hours by hand in Assembled:
        ${short.map(s=>`${esc(s.name)} on ${esc(fmtDate(s.date))}`).join("; ")}.</div>`;
    }
    if(b.swapDaysSkipped) html += `<div class="msg warn">Left ${b.swapDaysSkipped} agent-day${b.swapDaysSkipped===1?"":"s"} alone because of approved day swaps: those days are already in Assembled as Shift Swap.</div>`;
    const conflicts = b.conflicts || [];
    if(conflicts.length) html += `<div class="msg warn">${conflicts.length} shift${conflicts.length===1?"":"s"} ${b.dryRun ? "will be" : "were"} skipped because the agent already has something in Assembled at that time (for example time off, a training, or a change made by hand). Nothing is added on top of it.</div>
      <details class="conflict-list"${conflicts.length <= 15 ? " open" : ""}><summary>Show the ${conflicts.length} skipped day${conflicts.length===1?"":"s"}</summary>
      <table><thead><tr><th>Agent</th><th>Day</th><th>Already in Assembled</th></tr></thead><tbody>
      ${conflicts.map(c=>`<tr><td>${esc(c.name)}</td><td>${esc(fmtDate(c.date))}</td><td>${esc(c.found)}</td></tr>`).join("")}</tbody></table></details>`;
    const inactive = b.inactive || [];
    if(inactive.length) html += `<div class="msg warn">${inactive.length} agent${inactive.length===1?" is":"s are"} no longer active in Assembled, so ${b.dryRun ? "their shifts will be" : "their shifts were"} left out (Assembled refuses them). Mark them as not bidding on the Agents tab:
      ${inactive.map(x=>`${esc(x.name)} (${x.reason === "deleted" ? "deleted in Assembled" : x.reason === "ended" ? `ended ${esc(fmtDate(x.endDate))}` : `starts ${esc(fmtDate(x.startDate))}`}, ${x.shifts} shift${x.shifts===1?"":"s"})`).join("; ")}.</div>`;
    if(b.skipped?.length) html += `<div class="msg warn">Skipped: ${b.skipped.map(esc).join("<br>")}</div>`;
    if(b.note) html += `<div class="msg warn">${esc(b.note)}</div>`;
    msg.innerHTML = html;
  }catch(err){ msg.innerHTML = `<div class="msg err">${esc(err.message)}</div>`; }
  el("#previewBtn").disabled = false; el("#pushBtn").disabled = false;
}

// ---- Breaks and lunch (api/breaks.js, lib/breaks.js, supabase/breaks.sql)
// Uses the dates and "Who to update" from the card above. Add breaks and lunch: days with none yet get
// Break, Lunch, Break, spread out so agents are not all off at once. Optimize breaks: every day's breaks
// and lunch move to the intervals with the best net staffing (forecast with Erlang C, minus required).
const BR_CHANNELS = ["phone", "chat", "email", "sms", "social"];
const etTime = t => new Date(t * 1000).toLocaleTimeString("en-US", { timeZone:APP_TZ, hour:"numeric", minute:"2-digit" });
let breaksPreview = null;
function breaksCardHTML(lob){
  return `<div class="card layer span-8" id="breaksCard">
      <h2>Breaks and lunch</h2>
      <p class="muted" style="margin-top:0">For ${esc(lob)}, using the dates and <b>Who to update</b> above. Each day gets Break, Lunch, Break: 15 minutes, 1 hour, 15 minutes. Always previews first; nothing changes in Assembled until you apply.</p>
      <div class="actions">
        <button class="ghost" id="brAdd" type="button">Add breaks and lunch</button>
        <button class="ghost" id="brOpt" type="button">Optimize breaks</button>
      </div>
      <details class="br-settings" id="brSettings">
        <summary>Net staffing settings for ${esc(lob)}</summary>
        <div id="brSetBody" class="muted">Loading</div>
      </details>
      <div id="brMsg"></div>
    </div>
    <aside class="note span-4 drop">
      <h3>Break rules</h3>
      <ol>
        <li><b>1st break</b> starts 1 to 3 hours after the shift starts.</li>
        <li><b>Lunch</b> starts 1 to 3.5 hours after the 1st break ends.</li>
        <li><b>2nd break</b> starts 1 to 3.5 hours after lunch ends, and ends 1 to 3 hours before the shift ends.</li>
        <li>Breaks and lunch only go on working time, never on a meeting, training, 1 on 1 or time off.</li>
      </ol>
      <p><b>Add breaks and lunch</b> fills in days that have none yet, spread out so agents are not all off at the same time.</p>
      <p><b>Optimize breaks</b> moves every break and lunch to where net staffing is best: it works out the staff each 15 minutes needs from the Assembled forecast (Erlang C, with the settings on the left) and takes breaks where you are least short.</p>
    </aside>`;
}
function setupBreaks(){
  if(!el("#breaksCard")) return;
  el("#brAdd").onclick = ()=> previewBreaks("add");
  el("#brOpt").onclick = ()=> previewBreaks("optimize");
  el("#brSettings").addEventListener("toggle", ()=>{ if(el("#brSettings").open && !el("#brSettings").dataset.loaded) loadBreakSettings(); });
}
let brQueues = null;
async function loadBreakSettings(){
  const box = el("#brSetBody"), lob = currentLob;
  el("#brSettings").dataset.loaded = "1";
  const [{ data: row, error }, q] = await Promise.all([
    sb.from("break_settings").select("*").eq("lob", lob).maybeSingle(),
    brQueues ? Promise.resolve({ queues: brQueues }) : authedFetch("/api/breaks", { method:"POST", body: JSON.stringify({ action:"queues", lob }) }).catch(e=>({ error: e.message })),
  ]);
  if(error){ box.innerHTML = `<div class="msg warn">${/break_settings/.test(error.message) || ["42P01","PGRST205"].includes(error.code) ? "Run supabase/breaks.sql in Supabase first, to save these settings. Until then Optimize breaks uses a phone queue named like the LOB, 6 minute handle time, 80% in 60 seconds." : esc(error.message)}</div>`; return; }
  if(q.error){ box.innerHTML = `<div class="msg err">${esc(q.error)}</div>`; return; }
  brQueues = q.queues || [];
  const own = brQueues.find(x=>x.name === lob);
  const channels = row && Array.isArray(row.channels) && row.channels.length ? row.channels : [{ channel:"phone", queue_id: own ? own.id : "", aht_seconds: 360, concurrency: 1 }];
  const rowHTML = c => `<div class="br-row">
      <select class="brCh" aria-label="Channel">${BR_CHANNELS.map(x=>`<option ${x===c.channel?"selected":""}>${x}</option>`).join("")}</select>
      <select class="brQ" aria-label="Queue">${brQueues.map(x=>`<option value="${esc(x.id)}" ${x.id===c.queue_id?"selected":""}>${esc(x.name)}</option>`).join("")}</select>
      <label>Handle time <input type="number" class="inline-num brAht" min="10" max="7200" value="${Math.round(c.aht_seconds || 360)}" aria-label="Average handle time in seconds" /> s</label>
      <label title="Chats one agent handles at the same time">At once <input type="number" class="inline-num brConc" min="1" max="10" value="${c.concurrency || 1}" aria-label="Contacts at once" /></label>
      <button class="small ghost brDel" type="button" aria-label="Remove this forecast">&times;</button>
    </div>`;
  box.classList.remove("muted");
  box.innerHTML = `
    <p class="muted" style="margin:6px 0 10px">The Assembled forecasts that make up ${esc(lob)}'s workload. Required staff per 15 minutes is worked out for each with Erlang C and added up; net staffing is the agents on working time minus that. ${row ? `Saved ${esc(fmtET(row.updated_at))}${row.updated_by ? ` by ${esc(row.updated_by)}` : ""}.` : "Not saved yet: these are the defaults."}</p>
    <div id="brRows">${channels.map(rowHTML).join("")}</div>
    <div class="actions" style="margin-top:6px"><button class="small ghost" id="brAddRow" type="button">Add a forecast</button></div>
    <div class="row">
      <div><label for="brSl">Service level target (%)</label><input id="brSl" type="number" min="1" max="99" value="${Math.round((row ? Number(row.sl_target) : 0.8) * 100)}" /></div>
      <div><label for="brSlSec">Answered within (seconds)</label><input id="brSlSec" type="number" min="1" max="3600" value="${row ? row.sl_seconds : 60}" /></div>
    </div>
    <div class="actions"><button id="brSave" type="button">Save settings</button></div>
    <div id="brSetMsg"></div>`;
  const wire = ()=> box.querySelectorAll(".brDel").forEach(b=>{ b.onclick = ()=>{ if(box.querySelectorAll(".br-row").length > 1) b.closest(".br-row").remove(); }; });
  wire();
  el("#brAddRow").onclick = ()=>{ el("#brRows").insertAdjacentHTML("beforeend", rowHTML({ channel:"chat", queue_id: own ? own.id : "", aht_seconds: 600, concurrency: 2 })); wire(); };
  el("#brSave").onclick = async ()=>{
    const list = [...box.querySelectorAll(".br-row")].map(r=>({ channel: r.querySelector(".brCh").value, queue_id: r.querySelector(".brQ").value,
      aht_seconds: Number(r.querySelector(".brAht").value), concurrency: Number(r.querySelector(".brConc").value) || 1 }));
    const sl = Number(el("#brSl").value), slSec = Number(el("#brSlSec").value), msg = el("#brSetMsg");
    if(list.some(c=>!c.queue_id || !(c.aht_seconds >= 10))){ msg.innerHTML = `<div class="msg err">Every forecast needs a queue and a handle time of at least 10 seconds.</div>`; return; }
    if(!(sl >= 1 && sl <= 99) || !(slSec >= 1)){ msg.innerHTML = `<div class="msg err">Set the service level as a percent (1 to 99) and seconds.</div>`; return; }
    const { error } = await sb.from("break_settings").upsert({ lob, channels: list, sl_target: sl / 100, sl_seconds: slSec, updated_at: new Date().toISOString(),
      updated_by: String(currentUser.email || "").toLowerCase() }, { onConflict:"lob" });
    msg.innerHTML = error ? `<div class="msg err">${esc(error.message)}</div>` : `<div class="msg good">Saved. Optimize breaks uses these for ${esc(lob)}.</div>`;
  };
}
async function previewBreaks(mode){
  const msg = el("#brMsg"), lob = currentLob;
  const startDate = el("#pStart").value, endDate = el("#pEnd").value;
  if(!startDate || !endDate){ msg.innerHTML = `<div class="msg err">Pick the From and To dates above first.</div>`; return; }
  const picked = el("#pWhoSome").checked ? [...document.querySelectorAll(".push-pick:checked")].map(c=>Number(c.value)) : null;
  if(picked && !picked.length){ msg.innerHTML = `<div class="msg err">Tick at least one agent above, or choose "Everyone in ${esc(lob)}".</div>`; return; }
  el("#brAdd").disabled = el("#brOpt").disabled = true;
  msg.innerHTML = `<div class="msg warn">Reading ${esc(lob)}'s schedules${mode === "optimize" ? " and forecasts" : ""} from Assembled</div>`;
  let b;
  try{ b = await authedFetch("/api/breaks", { method:"POST", body: JSON.stringify({ action:"preview", lob, mode, startDate, endDate, agentIds: picked }) }); }
  catch(err){ msg.innerHTML = `<div class="msg err">${esc(err.message)}</div>`; el("#brAdd").disabled = el("#brOpt").disabled = false; return; }
  el("#brAdd").disabled = el("#brOpt").disabled = false;
  if(b.error){ msg.innerHTML = `<div class="msg warn">${esc(b.error)}</div>`; return; }
  breaksPreview = b;
  renderBreaksPreview(picked);
}
function renderBreaksPreview(picked){
  const b = breaksPreview, msg = el("#brMsg"), opt = b.mode === "optimize";
  const typeName = i => b.types[i].name;
  const range = `${fmtDate(b.startDate)} to ${fmtDate(b.endDate)}`;
  const triple = list => list.length ? list.map(e=>`${typeName(e[0])} ${etTime(e[1])}`).join(", ") : `<span class="muted">none</span>`;
  let html = picked ? `<div class="msg warn">Only ${picked.length} selected agent${picked.length===1?"":"s"}. Nobody else in ${esc(b.lob)} is touched.</div>` : "";
  html += b.items.length
    ? `<div class="msg good">Preview only. ${opt ? "Optimize breaks" : "Add breaks and lunch"} for ${esc(b.lob)}, ${esc(range)}: <b>${b.items.length}</b> day${b.items.length===1?"":"s"} ${opt ? "get new break and lunch times" : "get Break, Lunch, Break"}.${b.unchanged ? ` ${b.unchanged} already have the best times and stay as they are.` : ""}${b.alreadyHave ? ` ${b.alreadyHave} already have breaks and are left alone (use Optimize breaks to move them).` : ""}</div>`
    : `<div class="msg warn">Nothing to change for ${esc(b.lob)}, ${esc(range)}.${b.alreadyHave ? ` All ${b.alreadyHave} days already have breaks; use Optimize breaks to move them.` : ""}${b.unchanged ? ` ${b.unchanged} days already have the best times.` : ""}</div>`;
  if(opt && b.defaulted) html += `<div class="msg warn">Using default net staffing settings (one phone forecast, 6 minute handle time, 80% in 60 seconds). Set the real ones under Net staffing settings for a better result.</div>`;
  if(b.items.length) html += `<div class="actions"><button id="brApply" type="button">Apply ${b.items.length} change${b.items.length===1?"":"s"} to Assembled</button></div><div id="brApplyMsg"></div>`;
  if(b.summary?.length){
    const cell = (x, y, better) => `${x} &rarr; <b class="${better ? "br-better" : y === x ? "" : "br-worse"}">${y}</b>`;
    html += `<h3 class="br-h">${opt ? "Net staffing" : "Agents on working time"} per day</h3>
      <table><thead><tr><th>Day</th><th>${opt ? "Lowest net" : "Fewest working"}</th><th>15 min intervals short</th><th>Agents short, added up</th></tr></thead><tbody>
      ${b.summary.map(s=>`<tr><td>${esc(fmtDate(s.date))}</td>
        <td>${cell(s.before.worst, s.after.worst, s.after.worst > s.before.worst)} <span class="muted">at ${esc(etTime(s.after.worstAt))}</span></td>
        <td>${opt ? cell(s.before.negative, s.after.negative, s.after.negative < s.before.negative) : `<span class="muted">n/a</span>`}</td>
        <td>${opt ? cell(s.before.short, s.after.short, s.after.short < s.before.short) : `<span class="muted">n/a</span>`}</td></tr>`).join("")}
      </tbody></table>
      <p class="muted">Before is the schedule as it is in Assembled now; after is with these ${opt ? "new times" : "breaks"}. ${opt ? "Short means net staffing below zero: fewer agents working than the forecast needs." : "Breaks go where the most agents are working, so nobody's break leaves the floor empty."}</p>`;
  }
  if(b.items.length){
    const shown = b.items.slice(0, 300);
    html += `<details class="conflict-list"${b.items.length <= 20 ? " open" : ""}><summary>The ${b.items.length} day${b.items.length===1?"":"s"}${b.items.length > shown.length ? ` (first ${shown.length} shown)` : ""}</summary>
      <table><thead><tr><th>Day</th><th>Agent</th><th>Shift</th>${opt ? "<th>Now</th>" : ""}<th>${opt ? "New" : "Breaks"}</th></tr></thead><tbody>
      ${shown.map(it=>`<tr><td>${esc(fmtDate(it.date))}</td><td>${esc(it.name)}</td><td class="muted">${esc(etTime(it.shift[0]))}&ndash;${esc(etTime(it.shift[1]))}</td>
        ${opt ? `<td class="muted">${triple(it.had)}</td>` : ""}<td>Break ${esc(etTime(it.placed[0]))}, Lunch ${esc(etTime(it.placed[1]))}, Break ${esc(etTime(it.placed[2]))}</td></tr>`).join("")}
      </tbody></table></details><p class="muted">Times are in ET.</p>`;
  }
  if(b.skipped?.length) html += `<details class="conflict-list"><summary>${b.skipped.length} day${b.skipped.length===1?"":"s"} skipped</summary>
    <table><thead><tr><th>Day</th><th>Agent</th><th>Why</th></tr></thead><tbody>
    ${b.skipped.map(x=>`<tr><td>${esc(fmtDate(x.date))}</td><td>${esc(x.name)}</td><td class="muted">${esc(x.reason)}</td></tr>`).join("")}</tbody></table></details>`;
  if(b.noAsm?.length) html += `<div class="msg warn">No Assembled id, so left out: ${b.noAsm.map(esc).join(", ")}. Run the sync on the Agents tab.</div>`;
  msg.innerHTML = html;
  if(el("#brApply")) el("#brApply").onclick = applyBreaks;
}
async function applyBreaks(){
  const b = breaksPreview, out = el("#brApplyMsg"), btn = el("#brApply");
  if(!b || !b.items.length) return;
  const opt = b.mode === "optimize";
  if(!confirm(`${opt ? "Move the breaks and lunch" : "Add Break, Lunch, Break"} for ${b.items.length} day${b.items.length===1?"":"s"} in Assembled (${b.lob})?${opt ? "\n\nEach day is rewritten as it was, with the breaks and lunch at their new times. Meetings, training and the like stay as they are." : "\n\nNothing else in those days changes."}`)) return;
  btn.disabled = el("#brAdd").disabled = el("#brOpt").disabled = true;
  const full = it => ({ ...it, had: undefined, before: it.before.map(([i, s, e])=>[b.types[i].id, s, e]), after: undefined });
  const done = [], skipped = [], failed = [];
  for(let i = 0; i < b.items.length; i += 40){
    out.innerHTML = `<div class="msg warn">Sending to Assembled: ${Math.min(i, b.items.length)} of ${b.items.length} days done</div>`;
    try{
      const r = await authedFetch("/api/breaks", { method:"POST", body: JSON.stringify({ action:"apply", lob: b.lob, items: b.items.slice(i, i + 40).map(full) }) });
      if(r.error){ failed.push({ name:"", date:"", error:r.error }); break; }
      done.push(...r.done); skipped.push(...r.skipped); failed.push(...r.failed);
    }catch(err){ failed.push({ name:"", date:"", error: err.message }); break; }
  }
  let html = `<div class="msg ${failed.length ? "warn" : "good"}">${opt ? "Moved the breaks and lunch on" : "Added breaks and lunch to"} ${done.length} day${done.length===1?"":"s"} in Assembled.</div>`;
  if(skipped.length) html += `<div class="msg warn">Left alone: ${skipped.map(x=>`${esc(x.name)} ${x.date ? esc(fmtDate(x.date)) : ""} (${esc(x.reason)})`).join("; ")}.</div>`;
  if(failed.length) html += `<div class="msg err">${failed.map(x=>`${x.name ? `${esc(x.name)} ${esc(fmtDate(x.date))}: ` : ""}${esc(x.error)}`).join("<br>")}</div>`;
  out.innerHTML = html;
  el("#brAdd").disabled = el("#brOpt").disabled = false;
  breaksPreview = null;
}

// ---- Apply to Zoho tab (api/zoho.js, lib/zoho.js, supabase/zoho.sql)
// Each agent's assigned shift becomes a record in Zoho's Employee Schedule Update form. Zoho only knows
// people by name (usually with a middle name), so the app suggests a match and an admin confirms it.
let zohoPreview = null;
const SHORT_DAY = { Sunday:"Sun", Monday:"Mon", Tuesday:"Tue", Wednesday:"Wed", Thursday:"Thu", Friday:"Fri", Saturday:"Sat" };
const zohoApi = payload => authedFetch("/api/zoho", { method:"POST", body: JSON.stringify({ lob: currentLob, ...payload }) });
async function adminZoho(){
  const lob = esc(currentLob);
  el("#panel").innerHTML = `
    <div class="card layer span-8">
      <h2>Apply ${lob} schedules to Zoho</h2>
      <div id="zStatus" class="muted">Checking the Zoho connection</div>
      <div class="row">
        <div><label for="zFrom">From</label><input id="zFrom" type="date" /></div>
        <div><label for="zTo">To</label><input id="zTo" type="date" /></div>
      </div>
      <p class="muted">The dates go on each Zoho record (From and To).</p>
      <fieldset class="who-box">
        <legend>Schedule type</legend>
        <label class="check" for="zKindPerm"><input type="radio" name="zKind" id="zKindPerm" value="permanent" checked />
          <span><b>Permanent</b> <span class="muted">(for example new bid results): their schedule from From onward</span></span></label>
        <label class="check" for="zKindRange"><input type="radio" name="zKind" id="zKindRange" value="range" />
          <span><b>Only for this date range</b> <span class="muted">(a temporary change): their usual schedule applies again after To</span></span></label>
      </fieldset>
      <fieldset class="who-box">
        <legend>Who to send</legend>
        <label class="check" for="zWhoAll"><input type="radio" name="zWho" id="zWhoAll" value="all" checked />
          <span>Everyone in ${lob} with an assigned shift <span class="muted" id="zAllCount"></span></span></label>
        <label class="check" for="zWhoSome"><input type="radio" name="zWho" id="zWhoSome" value="some" />
          <span>Only the agents I pick <span class="muted">(for testing, or a few people)</span></span></label>
        <div id="zPickBox" hidden>
          <div class="bulkbar">
            <span id="zPickCount">0 selected</span>
            <button class="small ghost" id="zPickAll" type="button">Select all shown</button>
            <button class="small ghost" id="zPickNone" type="button">Clear</button>
            <input id="zPickFilter" class="pick-filter" placeholder="Search names" aria-label="Search names" />
            <span id="zPickSets"></span>
          </div>
          <div id="zPickList" class="pick-list muted">Loading</div>
        </div>
      </fieldset>
      <div class="actions">
        <button class="ghost" id="zPreview" type="button">Preview</button>
        <button id="zSend" type="button">Send to Zoho</button>
      </div>
      <div id="zMsg"></div>
    </div>
    <aside class="note span-4 drop">
      <h3>What gets sent</h3>
      <p>One <b>Employee Schedule Update</b> record per agent, in the time tracker:</p>
      <ol>
        <li><b>Employee</b>: their name in Zoho. The app suggests a match; check it once and it is remembered.</li>
        <li><b>Working Hours per Day</b>: paid hours, the shift minus the 1 hour lunch (a 5x9 sends 8, a 4x11 sends 10).</li>
        <li><b>Rest Day</b>: the days their shift does not work.</li>
        <li><b>Schedule Start and End</b>: their shift times in Eastern time.</li>
        <li><b>Only for this range</b>: unticked for a permanent schedule, ticked for a temporary one. <b>Part-Timer</b> stays unticked, and Zoho fills in Site and Account itself.</li>
      </ol>
      <p>Always preview first. Nothing is sent until you click Send to Zoho. Zoho approves the records straight away, under the Zoho account the app is connected with.</p>
    </aside>`;
  el("#zPreview").onclick = previewZoho;
  el("#zSend").onclick = sendZoho;
  el("#zSend").disabled = true;
  document.querySelectorAll('input[name="zWho"]').forEach(r=>{
    r.onchange = ()=>{ el("#zPickBox").hidden = !el("#zWhoSome").checked; zohoPreview = null; el("#zMsg").innerHTML = ""; el("#zSend").disabled = true; };
  });
  // A preview is for one schedule type and one pair of dates: changing them means previewing again.
  for(const sel of ['input[name="zKind"]', "#zFrom", "#zTo"]) document.querySelectorAll(sel).forEach(x=>{
    x.addEventListener("change", ()=>{ if(zohoPreview){ zohoPreview = null; el("#zMsg").innerHTML = `<div class="msg warn">Changed: preview again before sending.</div>`; el("#zSend").disabled = true; } });
  });
  loadZohoPicker();
  try{
    const s = await zohoApi({ action:"status" });
    el("#zStatus").innerHTML = s.connected
      ? (s.sendingOn ? `<div class="msg good">Zoho is connected. Sending is on.</div>` : `<div class="msg warn">Zoho is connected, but sending is turned off (ZOHO_SEND). Preview only.</div>`)
      : `<div class="msg warn">Zoho is not connected yet, so this is preview only. Sending needs Zoho API access for the app.${s.localList ? " Names are matched against a local copy of Zoho's employee list." : " Without it, Zoho names cannot be matched either."}</div>`;
    el("#zSend").dataset.on = s.sendingOn ? "1" : "";
  }catch(err){ el("#zStatus").innerHTML = `<div class="msg err">${esc(err.message)}</div>`; }
}
// The LOB's agents with an assigned shift, as a checklist for "Only the agents I pick".
async function loadZohoPicker(){
  const list = el("#zPickList"), lob = currentLob;
  const { data, error } = await sb.from("assignments").select("agent_id, agents(id,name,lob,excluded), shift_shells(*)");
  if(!el("#zPickList")) return;
  if(error){ list.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
  const people = (data||[]).filter(r=>r.agents && r.shift_shells && r.agents.lob === lob && !r.agents.excluded)
    .sort((a,b)=>String(a.agents.name).localeCompare(String(b.agents.name)));
  el("#zAllCount").textContent = `(${people.length} ${people.length===1?"person":"people"})`;
  if(!people.length){ list.innerHTML = `Nobody in ${esc(lob)} has an assigned shift yet.`; return; }
  list.classList.remove("muted");
  list.innerHTML = people.map(r=>`
    <label class="check pick-row" data-name="${esc(String(r.agents.name).toLowerCase())}" data-set="${esc(r.shift_shells.set_name || "")}">
      <input type="checkbox" class="zohoPick" value="${r.agent_id}" />
      <span><b>${esc(r.agents.name)}</b> <span class="muted">${esc(describeShell(r.shift_shells, false))}</span> ${setBadge(r.shift_shells.set_name)}</span>
    </label>`).join("");
  const update = ()=>{ el("#zPickCount").textContent = `${document.querySelectorAll(".zohoPick:checked").length} selected`; };
  list.querySelectorAll(".zohoPick").forEach(c=>{ c.onchange = update; });
  const shown = ()=> [...list.querySelectorAll(".pick-row")].filter(r=>!r.hidden).map(r=>r.querySelector("input"));
  el("#zPickAll").onclick = ()=>{ shown().forEach(c=>{ c.checked = true; }); update(); };
  el("#zPickNone").onclick = ()=>{ list.querySelectorAll(".zohoPick").forEach(c=>{ c.checked = false; }); update(); };
  const sets = [...new Set(people.map(r=>r.shift_shells.set_name || ""))].sort();
  el("#zPickSets").innerHTML = sets.length > 1 || sets[0] ? sets.map(n=>`<button class="small" type="button" data-zpick-set="${esc(n)}">Select only ${n ? esc(setLabel(n)) : "no set"} (${people.filter(r=>(r.shift_shells.set_name || "") === n).length})</button>`).join(" ") : "";
  el("#zPickSets").querySelectorAll("button[data-zpick-set]").forEach(b=>{
    b.onclick = ()=>{ list.querySelectorAll(".pick-row").forEach(r=>{ r.querySelector("input").checked = r.dataset.set === b.dataset.zpickSet; }); update(); };
  });
  el("#zPickFilter").oninput = e=>{
    const q = e.target.value.trim().toLowerCase();
    list.querySelectorAll(".pick-row").forEach(r=>{ r.hidden = !!q && !r.dataset.name.includes(q); });
  };
}
async function previewZoho(){
  const msg = el("#zMsg"), fromDate = el("#zFrom").value, toDate = el("#zTo").value;
  if(!fromDate || !toDate){ msg.innerHTML = `<div class="msg err">Pick the From and To dates.</div>`; return; }
  const picked = el("#zWhoSome").checked ? [...document.querySelectorAll(".zohoPick:checked")].map(c=>Number(c.value)) : null;
  if(picked && !picked.length){ msg.innerHTML = `<div class="msg err">Tick at least one agent, or choose "Everyone in ${esc(currentLob)}".</div>`; return; }
  el("#zPreview").disabled = true;
  msg.innerHTML = `<div class="msg warn">Building the ${esc(currentLob)} records</div>`;
  const onlyRange = el("#zKindRange").checked;
  try{ zohoPreview = await zohoApi({ action:"preview", fromDate, toDate, onlyRange, agentIds: picked }); if(zohoPreview) zohoPreview.picked = picked; }
  catch(err){ msg.innerHTML = `<div class="msg err">${esc(err.message)}</div>`; el("#zPreview").disabled = false; return; }
  el("#zPreview").disabled = false;
  if(zohoPreview.error){ msg.innerHTML = `<div class="msg warn">${esc(zohoPreview.error)}</div>`; return; }
  renderZohoPreview();
}
function renderZohoPreview(){
  const p = zohoPreview, msg = el("#zMsg"), rows = p.rows, names = new Set(p.employees);
  const ready = rows.filter(r=>!r.problems.length), noName = rows.filter(r=>!r.zohoName), other = rows.filter(r=>r.zohoName && r.problems.length);
  const tag = r => r.how === "saved" ? `<span class="pill ok">confirmed</span>`
    : r.zohoName ? `<span class="pill warn" title="Suggested by name; check it">suggested</span>`
    : r.how === "several" ? `<span class="pill warn">pick one</span>` : `<span class="pill err">not found</span>`;
  const suggested = rows.filter(r=>r.zohoName && r.how !== "saved");
  msg.innerHTML = `
    ${p.picked ? `<div class="msg warn">Only the ${p.picked.length} agent${p.picked.length===1?"":"s"} you picked. Nobody else in ${esc(currentLob)} is sent.</div>` : ""}
    <div class="msg ${ready.length === rows.length ? "good" : "warn"}">Preview only. ${rows.length} ${esc(currentLob)} agent${rows.length===1?"":"s"} with a shift:
      <b>${ready.length}</b> ready${noName.length ? `, <b>${noName.length}</b> need a Zoho name` : ""}${other.length ? `, <b>${other.length}</b> with another problem` : ""}.</div>
    ${!p.employees.length ? `<div class="msg warn">Zoho's employee list is not available, so names cannot be matched yet.</div>` : ""}
    ${p.savedTable ? "" : `<div class="msg warn">Run supabase/zoho.sql in Supabase to remember confirmed Zoho names.</div>`}
    ${suggested.length && p.savedTable ? `<div class="actions"><button class="small ghost" id="zSaveAll" type="button">Confirm all ${suggested.length} suggested names</button></div>` : ""}
    <datalist id="zohoNames">${p.employees.map(n=>`<option value="${esc(n)}"></option>`).join("")}</datalist>
    <table class="z-table"><thead><tr><th><input type="checkbox" id="zAll" checked aria-label="Send everyone ready" /></th><th>Agent</th><th>Zoho employee</th><th>Rest days</th><th>Shift (ET)</th><th>Paid hrs</th><th>Status</th></tr></thead><tbody>
    ${rows.map(r=>`<tr data-agent="${r.agentId}">
      <td><input type="checkbox" class="z-pick" value="${r.agentId}" ${r.problems.length ? "disabled" : "checked"} aria-label="Send ${esc(r.name)}" /></td>
      <td><b>${esc(r.name)}</b> ${setBadge(r.shell.set_name)}</td>
      <td><input class="z-name" list="zohoNames" value="${esc(r.zohoName || "")}" placeholder="Type to find them in Zoho" data-agent="${r.agentId}" aria-label="Zoho employee for ${esc(r.name)}" /> ${tag(r)}
        ${!r.zohoName && r.candidates.length ? `<div class="z-cands">${r.candidates.map(c=>`<button class="small ghost" type="button" data-z-pick="${r.agentId}" data-name="${esc(c)}" title="${esc(JSON.stringify(c))}">${esc(c)}</button>`).join("")}</div>${new Set(r.candidates.map(c=>c.replace(/\s+/g," ").trim())).size < r.candidates.length ? `<div class="muted z-dup">Zoho has this name more than once (differing only by spaces). Ask whoever manages Zoho which record is current.</div>` : ""}` : ""}</td>
      <td>${esc(r.record.Rest_Day.map(d=>SHORT_DAY[d]).join(", "))}</td>
      <td>${esc(r.record.Schedule_Start.slice(0,5))}&ndash;${esc(r.record.Schedule_End.slice(0,5))}</td>
      <td>${esc(r.record.WHPD)}</td>
      <td>${r.problems.length ? `<span class="err-text">${esc(r.problems.join("; "))}</span>` : `<span class="pill ok">ready</span>`}</td></tr>`).join("")}
    </tbody></table>
    <p class="muted">Each record: From ${esc(fmtDate(p.fromDate))}, To ${esc(fmtDate(p.toDate))}, ${p.onlyRange ? "<b>Only for this range ticked</b> (temporary: their usual schedule applies again after To)" : "<b>permanent</b> (Only for this range unticked)"}, Part-Timer unticked.</p>`;
  el("#zSend").disabled = !el("#zSend").dataset.on || !ready.length;
  el("#zAll").onchange = e=>{ document.querySelectorAll(".z-pick:not(:disabled)").forEach(c=>{ c.checked = e.target.checked; }); };
  const choose = async (agentId, name) => {
    const r = rows.find(x=>x.agentId === agentId);
    if(!names.has(name)){ msg.querySelector(`input.z-name[data-agent="${agentId}"]`)?.classList.add("bad"); return; }
    if(p.savedTable){
      const { error } = await sb.from("zoho_names").upsert({ agent_id: agentId, zoho_name: name, saved_at: new Date().toISOString(), saved_by: String(currentUser.email || "").toLowerCase() }, { onConflict:"agent_id" });
      if(error){ alert(error.message); return; }
    }
    r.zohoName = name; r.how = p.savedTable ? "saved" : "picked"; r.record.Employee = [name];
    r.problems = r.problems.filter(x=>!/no Zoho employee picked|saved Zoho name/.test(x));
    renderZohoPreview();
  };
  msg.querySelectorAll("input.z-name").forEach(inp=>{ inp.onchange = ()=> choose(Number(inp.dataset.agent), inp.value.trim()); });
  msg.querySelectorAll("button[data-z-pick]").forEach(b=>{ b.onclick = ()=> choose(Number(b.dataset.zPick), b.dataset.name); });
  if(el("#zSaveAll")) el("#zSaveAll").onclick = async ()=>{
    if(!confirm(`Confirm the ${suggested.length} suggested Zoho names? Check the list first: a wrong name would update the wrong person's schedule in Zoho.`)) return;
    const { error } = await sb.from("zoho_names").upsert(suggested.map(r=>({ agent_id: r.agentId, zoho_name: r.zohoName, saved_at: new Date().toISOString(), saved_by: String(currentUser.email || "").toLowerCase() })), { onConflict:"agent_id" });
    if(error){ alert(error.message); return; }
    suggested.forEach(r=>{ r.how = "saved"; });
    renderZohoPreview();
  };
}
async function sendZoho(){
  const p = zohoPreview;
  if(!p) return;
  const ids = [...document.querySelectorAll(".z-pick:checked")].map(c=>Number(c.value));
  if(!ids.length){ alert("Tick at least one agent who is ready."); return; }
  if(!confirm(`Send ${ids.length} ${p.onlyRange ? "temporary" : "permanent"} schedule${ids.length===1?"":"s"} to Zoho, From ${fmtDate(p.fromDate)} To ${fmtDate(p.toDate)}?${p.onlyRange ? "\n\nOnly for this range is ticked: their usual schedule applies again after To." : "\n\nOnly for this range is unticked: this becomes their schedule."}\n\nZoho approves these straight away.`)) return;
  el("#zSend").disabled = true;
  try{
    const r = await zohoApi({ action:"send", fromDate: p.fromDate, toDate: p.toDate, onlyRange: !!p.onlyRange, agentIds: ids });
    el("#zMsg").insertAdjacentHTML("afterbegin", r.error ? `<div class="msg err">${esc(r.error)}</div>`
      : `<div class="msg ${r.failed.length ? "warn" : "good"}">Sent ${r.done.length} schedule${r.done.length===1?"":"s"} to Zoho.${r.failed.length ? ` ${r.failed.length} failed: ${r.failed.map(f=>`${esc(f.name)} (${esc(f.error)})`).join("; ")}` : ""}</div>`);
  }catch(err){ el("#zMsg").insertAdjacentHTML("afterbegin", `<div class="msg err">${esc(err.message)}</div>`); }
  el("#zSend").disabled = false;
}

// ---------------------------------------------------------------- AGENT
// ---------------------------------------------------------------- COACH: TEAM OT
// A coach an admin listed on the OT Contest page sees their own team's OT (total, by type, the running
// total by day, each agent). The server sends only their team, with no rank or comparison with other
// teams (lib/otContest.js coachView). A coach who also bids on shifts can switch to their bid.
// A LOB's team lead (lib/teamLeadApi.js) sees every coach in the LOB with their agents, view only.
// Someone who is a lead, a contest coach and/or a bidder gets a switch between their pages.
async function renderAgent(){
  const v = el("#view");
  v.innerHTML = `<div class="panel-head"><span class="panel-num">..</span><h1><span>Loading</span></h1></div>`;
  const ask = (report, action = "mine") => authedFetch("/api/workforce", { method:"POST", body: JSON.stringify({ report, action }) });
  // The bid page still works if the contest or the lead page can't be read.
  const [mine, lead, team] = await Promise.all([ask("otcontest").catch(()=>({ coach:false })), ask("lead").catch(()=>({ lead:false })),
    ask("lead", "coach").catch(()=>({ coach:false }))]);
  if(!mine.coach && !lead.lead && !team.coach) return renderAgentBid();
  const { data: agent } = await sb.from("agents").select("id,excluded").eq("email", (currentUser.email||"").toLowerCase()).maybeSingle();
  const canBid = !!agent && !agent.excluded;
  const pages = [lead.lead && ["lead", "Team lead"], team.coach && ["team", "My team"], mine.coach && ["ot", "Team OT"], canBid && ["bid", "My shift bid"]].filter(Boolean);
  const show = which => {
    if(pages.length > 1){
      el("#railLob").innerHTML = `<div class="coach-switch">${pages.map(([k, label])=>`<button type="button" class="${which === k ? "active" : ""}" data-v="${k}">${label}</button>`).join("")}</div>`;
      el("#railLob").querySelectorAll("button").forEach(b => b.onclick = ()=> show(b.dataset.v));
    }
    if(which === "bid") return renderAgentBid();
    el("#railNav").innerHTML = "";
    if(which === "lead") return renderLeadPage(lead);
    if(which === "team") return renderCoachTeamPage(team);
    renderCoachOt(mine);
  };
  show(pages[0][0]);
}

// ---------------------------------------------------------------- TEAM LEAD
const leadPageHtml = d => {
  const pooled = (d.pool || []).length > 1, n = d.coaches.reduce((x, c)=>x + c.agents.length, 0) + d.unassigned.length;
  const people = list => list.length ? `<table><thead><tr><th>Agent</th>${pooled ? "<th>LOB</th>" : ""}<th>Shift they work now</th></tr></thead><tbody>
    ${list.map(a=>`<tr><td><b>${esc(a.name)}</b></td>${pooled ? `<td class="muted">${esc(a.lob)}</td>` : ""}<td>${a.shift ? esc(describeShell(a.shift, false)) : `<span class="muted">no shift yet</span>`}</td></tr>`).join("")}
    </tbody></table>` : `<p class="muted">No agents in this coach's group yet.</p>`;
  return `<div class="lead-grid">
    <p class="muted span-12">${n} agent${n===1?"":"s"} and ${d.coaches.length} coach${d.coaches.length===1?"":"es"}${pooled ? ` across ${esc(d.pool.join(", "))}` : ""}. View only.</p>
    ${d.coaches.map(c=>`<section class="card span-6 lead-coach">
      <h2>${esc(c.name)} <span class="pill ok">${c.agents.length} agent${c.agents.length===1?"":"s"}</span></h2>
      <p class="muted">Coach schedule: ${esc(describeShell(c.schedule, false))}</p>
      ${people(c.agents)}</section>`).join("")}
    ${d.unassigned.length ? `<section class="card span-12 lead-coach"><h2>No coach yet <span class="pill warn">${d.unassigned.length}</span></h2>
      <p class="muted">These agents aren't in a coach's group yet. Your admin shares them out on the Coaches tab.</p>${people(d.unassigned)}</section>` : ""}
    ${!d.coaches.length && !d.unassigned.length ? `<p class="muted span-12">No coaches or agents yet.</p>` : ""}
  </div>`;
};
// A coach's own team: their schedule, and each agent in their group with the shift they work now.
function renderCoachTeamPage(d){
  el("#shell").style.setProperty("--tone", "var(--c-copper)");
  const pooled = (d.pool || []).length > 1;
  el("#view").innerHTML = `
    <div class="panel-head"><span class="panel-num">01</span><h1><span>My team</span></h1>
      <p>${esc(d.name)}'s ${esc(d.lob)} team${pooled ? ` (with ${esc(d.pool.filter(l=>l !== d.lob).join(" and "))})` : ""}: the agents in your coach group and the shift each works now.</p></div>
    <div id="panel">
      <div class="otc-bar"><span class="muted">Your coach schedule: <b>${esc(describeShell(d.schedule, false))}</b></span>
        <button class="ghost small" id="teamReload" type="button">Refresh</button></div>
      <section class="card span-12 lead-coach">
        <h2>Your agents ${d.published ? `<span class="pill ok">${d.agents.length}</span>` : ""}</h2>
        ${!d.published ? `<p class="muted">Your agents will show here once your admin publishes the ${esc(d.lob)} coach groups.</p>`
          : d.agents.length ? `<table><thead><tr><th>Agent</th>${pooled ? "<th>LOB</th>" : ""}<th>Shift they work now</th></tr></thead><tbody>
            ${d.agents.map(a=>`<tr><td><b>${esc(a.name)}</b></td>${pooled ? `<td class="muted">${esc(a.lob)}</td>` : ""}<td>${a.shift ? esc(describeShell(a.shift, false)) : `<span class="muted">no shift yet</span>`}</td></tr>`).join("")}
            </tbody></table>` : `<p class="muted">No agents are in your coach group yet.</p>`}
      </section>
      <p class="muted coach-note">View only. Your admin makes and changes the coach groups.</p>
    </div>`;
  el("#teamReload").onclick = async ()=>{
    el("#teamReload").disabled = true;
    try{ const fresh = await authedFetch("/api/workforce", { method:"POST", body: JSON.stringify({ report:"lead", action:"coach" }) });
      if(fresh.coach) renderCoachTeamPage(fresh); }
    catch(err){ el("#teamReload").disabled = false; el(".otc-bar").insertAdjacentHTML("afterend", `<div class="msg err">${esc(err.message)}</div>`); }
  };
}
function renderLeadPage(d){
  el("#shell").style.setProperty("--tone", "var(--c-copper)");
  el("#view").innerHTML = `
    <div class="panel-head"><span class="panel-num">01</span><h1><span>Team lead</span></h1>
      <p>${esc(d.lob)}${(d.pool || []).length > 1 ? ` with ${esc(d.pool.filter(l=>l !== d.lob).join(" and "))}` : ""}: every coach, their agents, and the shift each agent works now.</p></div>
    <div id="panel">
      <div class="otc-bar"><span class="muted">Updated ${esc(new Date().toLocaleTimeString([], { hour:"numeric", minute:"2-digit" }))}</span>
        <button class="ghost small" id="leadReload" type="button">Refresh</button></div>
      ${leadPageHtml(d)}
    </div>`;
  el("#leadReload").onclick = async ()=>{
    el("#leadReload").disabled = true;
    try{ const fresh = await authedFetch("/api/workforce", { method:"POST", body: JSON.stringify({ report:"lead", action:"mine" }) });
      if(fresh.lead) renderLeadPage(fresh); }
    catch(err){ el("#leadReload").disabled = false; el(".otc-bar").insertAdjacentHTML("afterend", `<div class="msg err">${esc(err.message)}</div>`); }
  };
}

function renderCoachOt(d){
  el("#shell").style.setProperty("--tone", "var(--c-amber)");
  const c = d.contest, t = d.team, total = otcDaysBetween(c.start, c.end) + 1;
  const peak = Math.max(...t.days.map(x => x.runningHours), 0.01);
  el("#view").innerHTML = `
    <div class="panel-head"><span class="panel-num">01</span><h1><span>Team OT</span></h1>
      <p>${esc(t.name)}'s OT in the ${esc(c.name)}: Overtime, Extra Overtime and PTO Coverage logged in Assembled.</p></div>
    <div id="panel">
      <div class="otc-bar">
        <div class="otc-period">${esc(c.name)} · <b>${esc(otcDay(c.start))} – ${esc(otcDay(c.end, { month:"short", day:"numeric", year:"numeric" }))}</b>${d.through
          ? `<span class="otc-day">Day ${d.dates.length} of ${total} · counted through ${esc(otcDay(d.through, { weekday:"short", month:"short", day:"numeric" }))}</span>`
          : `<span class="otc-day">Starts ${esc(otcDay(c.start, { weekday:"short", month:"short", day:"numeric" }))}</span>`}</div>
        <span class="muted">Updated ${esc(new Date().toLocaleTimeString([], { hour:"numeric", minute:"2-digit" }))}</span>
        <button class="ghost small" id="coReload" type="button">Refresh</button>
      </div>
      <section class="card coach-sum">
        <div class="coach-total"><span>Team OT so far</span><b>${otcH(t.otHours)}</b><small>${t.participants} of ${t.headcount} agents have done OT</small></div>
        <div class="coach-types">${d.types.map(x => `<div><span>${esc(x)}</span><b>${otcH(t.byType[x])}</b></div>`).join("")}</div>
      </section>
      <section class="card span-5">
        <h2>Running OT</h2>
        ${t.days.length ? `<table class="coach-days"><thead><tr><th>Day</th><th class="num">That day</th><th>Running total</th></tr></thead><tbody>
          ${t.days.map(x => `<tr><td>${esc(otcDay(x.date, { weekday:"short", month:"short", day:"numeric" }))}</td><td class="num">${otcH(x.otHours)}</td>
            <td><div class="coach-run"><i style="width:${Math.round(x.runningHours / peak * 100)}%"></i><b>${otcH(x.runningHours)}</b></div></td></tr>`).join("")}
        </tbody></table>` : `<p class="muted">The contest hasn't started yet.</p>`}
      </section>
      <section class="card span-7">
        <h2>Your agents</h2>
        <table class="otc-agents"><thead><tr><th>Agent</th><th class="num">Overtime</th><th class="num">Extra OT</th><th class="num">PTO Cov.</th><th class="num">Total OT</th><th class="num">OT days</th></tr></thead>
          <tbody>${t.agents.map(a => `<tr class="${a.otHours ? "" : "otc-none"}"><td>${esc(a.name)}</td>
            <td class="num">${otcH(a.byType["Overtime"])}</td><td class="num">${otcH(a.byType["Extra Overtime"])}</td><td class="num">${otcH(a.byType["PTO Coverage"])}</td>
            <td class="num"><b>${otcH(a.otHours)}</b></td><td class="num">${a.otDays}</td></tr>`).join("")}</tbody></table>
      </section>
      <p class="muted coach-note">Today's numbers are what's scheduled so far and can still change. A shift's OT counts on the day the shift starts. Hours are checked by Ops and the RTAs before the contest results are announced.</p>
    </div>`;
  el("#coReload").onclick = async ()=>{
    el("#coReload").disabled = true;
    try{ const fresh = await authedFetch("/api/workforce", { method:"POST", body: JSON.stringify({ report:"otcontest", action:"mine" }) });
      if(fresh.coach) renderCoachOt(fresh); }
    catch(err){ el("#coReload").disabled = false; el(".otc-bar").insertAdjacentHTML("afterend", `<div class="msg err">${esc(err.message)}</div>`); }
  };
}

async function renderAgentBid(){
  const v = el("#view");
  v.innerHTML = `<div class="panel-head"><span class="panel-num">..</span><h1><span>Loading</span></h1></div>`;

  const { data: agent } = await sb.from("agents").select("id,name,lob,excluded")   // agents are not shown their rank
    .eq("email", (currentUser.email||"").toLowerCase()).maybeSingle();
  myAgent = agent;

  if(myAgent && myAgent.excluded){
    el("#shell").style.setProperty("--tone", "var(--c-amber)");
    v.innerHTML = `
      <div class="panel-head"><span class="panel-num">00</span><h1><span>Hi ${esc(String(myAgent.name||"").split(" ")[0] || "there")}</span></h1></div>
      <div id="panel"><div class="card layer span-8"><h2>Not part of this bid</h2>
        <div class="msg warn">You are not included in the current shift bid. If you think this is a mistake, ask your admin.</div></div></div>`;
    return;
  }
  if(!myAgent){
    el("#shell").style.setProperty("--tone", "var(--c-amber)");
    v.innerHTML = `
      <div class="panel-head"><span class="panel-num">00</span><h1><span>Welcome</span></h1></div>
      <div id="panel"><div class="card layer span-8"><h2>Not linked yet</h2>
        <div class="msg warn">Your login is not linked to an agent record yet. Ask your admin to sync agents from Assembled, and check that your Assembled email matches <b>${esc(currentUser.email)}</b></div></div></div>`;
    return;
  }

  const { data: win } = await sb.from("bid_windows").select("*").eq("lob", myAgent.lob).maybeSingle();
  const now = Date.now();
  const open = win && now >= Date.parse(win.opens_at) && now <= Date.parse(win.closes_at);
  const fmt = fmtET;

  const [shRes, bidRes] = await Promise.all([
    sb.rpc("my_shift_shells"),   // the agent's LOB shells, without admin-only set names
    sb.from("bids2").select("*").eq("agent_id", myAgent.id).order("priority"),
  ]);
  const shells = shRes.data||[], myBids = bidRes.data||[];
  const shellIds = new Set(shells.map(s=>s.id));
  rankState = {
    shells, open: !!open, required: !!win && win.require_full_ranking !== false, need: picksNeeded(shells.length),
    order: myBids.map(b=>b.shift_id).filter(id=>shellIds.has(id)),
  };
  rankState.saved = rankState.order.join(",");

  let note;
  if(!win) note = `<div class="msg warn">No bidding window has been set for your LOB yet.</div>`;
  else if(now < Date.parse(win.opens_at)) note = `<div class="msg warn">Bidding for ${esc(myAgent.lob)} opens ${fmt(win.opens_at)}.</div>`;
  else if(now > Date.parse(win.closes_at)) note = `<div class="msg warn">Bidding for ${esc(myAgent.lob)} closed ${fmt(win.closes_at)}.</div>`;
  else note = `<div class="msg good">Bidding is open until ${fmt(win.closes_at)}.</div>`;

  const upcoming = win && now < Date.parse(win.opens_at);
  el("#shell").style.setProperty("--tone", `var(--c-${open ? "moss" : upcoming ? "amber" : "coral"})`);
  el("#railNav").innerHTML = `<div class="rail-lob"><span>Bidding for</span><strong>${esc(myAgent.lob)}</strong></div>`;
  const firstName = String(myAgent.name||"").split(" ")[0] || "there";

  v.innerHTML = `
    <div class="panel-head">
      <span class="panel-num">01</span>
      <h1><span>Hi ${esc(firstName)}</span></h1>
      <p>${!rankState.required
        ? `Pick up to ${MAX_PICKS} shifts you want and put them in order. #1 is your top choice, #2 is next, and so on.`
        : rankState.need < shells.length
        ? `Pick the ${rankState.need} shifts you want most and put them in order, from #1 (your top choice) to #${rankState.need}. You need all ${rankState.need} picks before you can save.`
        : "Put every shift in order, from the one you want most (#1) to the one you want least. You need to rank all of them before you can save."}
        If your picks are all taken by agents ahead of you, or you do not pick any before bidding closes, you will be given a random shift from the seats left.</p>
    </div>
    <div id="panel">
      <div class="card layer span-8">
        <h2>${esc(myAgent.lob)} shifts</h2>
        ${shells.length ? `
          <div id="rankStatus"></div>
          <div class="list-head"><span>Your picks, in order</span><span class="muted">Up to ${MAX_PICKS}</span></div>
          <ol class="ranklist" id="rankList"></ol>
          <div class="list-head" id="poolHead"><span>Not ranked yet</span>
            ${open ? `<button class="small ghost" id="addAll">Add all remaining</button>` : ""}</div>
          <div class="ranklist" id="poolList"></div>
          ${open ? `<div class="actions"><button id="saveBids">Save my ranking</button></div>` : ""}
          <div id="bidMsg"></div>` : `<p class="muted">No shifts are posted for your LOB yet.</p>`}
      </div>
      <aside class="ticket span-4 drop">
        <span class="ticket-label">LOB</span><strong>${esc(myAgent.lob)}</strong>
        <div class="perf"></div>
        <span class="ticket-label">Bidding</span>
        ${note}
      </aside>
      <div class="card span-12" id="myAgentsCard" hidden></div>
      <div class="card span-12" id="swapCard"><h2>Change your schedule</h2><div id="swapBody" class="muted">Loading</div></div>
    </div>`;

  loadAgentSwaps();
  loadMyCoachAgents();
  if(!shells.length) return;
  if(open){
    el("#saveBids").onclick = saveBids;
    el("#addAll").onclick = ()=>{ rankState.order.push(...unrankedShells().map(s=>s.id)); renderRanking(); };
  }
  renderRanking();
}

// The agent's ranking: rankState.order is shift ids from #1 down. Rendered as an ordered list
// with move buttons, plus a pool of shifts not ranked yet.
let rankState = null;
const unrankedShells = () => rankState.shells.filter(s=>!rankState.order.includes(s.id));
function shellRow(s){
  const days = s.days ? String(s.days).split(",").map(n=>DAY_NAMES[+n]).filter(Boolean).join(", ") : "";
  const time = s.start_local && s.end_local ? `${s.start_local} to ${s.end_local} ${s.timezone||""}` : "";
  return `<div class="grow"><strong>${esc(days || describeShell(s, false))}</strong><span>${esc(time)}</span></div>
    <span class="seats">${s.seats} seat${s.seats===1?"":"s"}</span>`;
}
function renderRanking(){
  const { shells, order, open, required } = rankState;
  const byId = Object.fromEntries(shells.map(s=>[s.id, s])), pool = unrankedShells(), last = order.length - 1;
  const atLimit = order.length >= MAX_PICKS;

  el("#rankList").innerHTML = order.length ? order.map((id, i)=>`
    <li class="bidrow ranked">
      <span class="pos" aria-label="Rank ${i+1}">${i+1}</span>
      ${shellRow(byId[id])}
      ${open ? `<span class="move">
        <button class="small ghost" data-up="${i}" aria-label="Move up" ${i===0?"disabled":""}>&uarr;</button>
        <button class="small ghost" data-down="${i}" aria-label="Move down" ${i===last?"disabled":""}>&darr;</button>
        <button class="small ghost" data-out="${i}" aria-label="Take out of ranking">&times;</button>
      </span>` : ""}
    </li>`).join("")
    : `<li class="ranklist-empty">${open ? "Nothing ranked yet. Add shifts from the list below: the first one you add becomes #1." : "You did not rank any shifts."}</li>`;

  el("#poolHead").hidden = !pool.length;
  el("#poolList").innerHTML = pool.map(s=>`
    <div class="bidrow pool">
      ${shellRow(s)}
      ${open ? `<button class="small" data-add="${s.id}" ${atLimit ? "disabled" : ""}>${atLimit ? `${MAX_PICKS} picked` : `Add as #${order.length + 1}`}</button>` : ""}
    </div>`).join("");

  const done = order.length, total = shells.length, need = rankState.need, most = Math.min(MAX_PICKS, total);
  const over = done - MAX_PICKS, complete = over <= 0 && (!required || done === need);
  el("#rankStatus").innerHTML = over > 0
    ? `<div class="msg err">You can pick at most ${MAX_PICKS} shifts. Take out ${over} to save.</div>`
    : required
    ? `<div class="msg ${complete ? "good" : "warn"}">${complete ? (need === total ? `All ${total} shifts ranked.` : `All ${need} picks made.`)
        : `Picked ${done} of ${need}. ${need === total ? "Rank every shift" : `Pick ${need}`} to save.`}</div>`
    : `<div class="msg ${done ? "good" : "warn"}">Picked ${done} of up to ${most}.${done < most ? " Pick as many as you want." : ""}</div>`;
  if(!open) return;
  if(el("#addAll")) el("#addAll").hidden = !pool.length || pool.length > MAX_PICKS - done;

  const saveBtn = el("#saveBids");
  saveBtn.disabled = !complete;
  saveBtn.textContent = over > 0 ? `Take out ${over} to save` : !complete ? `Pick ${need - done} more to save` : "Save my ranking";
  const msgBox = el("#bidMsg");
  if(order.join(",") !== rankState.saved){ msgBox.innerHTML = `<div class="msg warn">You have unsaved changes.</div>`; msgBox.dataset.state = "unsaved"; }
  else if(msgBox.dataset.state === "unsaved"){ msgBox.innerHTML = ""; msgBox.dataset.state = ""; }

  const swap = (a, b) => { [order[a], order[b]] = [order[b], order[a]]; renderRanking(); };
  document.querySelectorAll("#rankList [data-up]").forEach(b=>{ b.onclick = ()=> swap(+b.dataset.up, +b.dataset.up - 1); });
  document.querySelectorAll("#rankList [data-down]").forEach(b=>{ b.onclick = ()=> swap(+b.dataset.down, +b.dataset.down + 1); });
  document.querySelectorAll("#rankList [data-out]").forEach(b=>{ b.onclick = ()=>{ order.splice(+b.dataset.out, 1); renderRanking(); }; });
  document.querySelectorAll("#poolList [data-add]").forEach(b=>{ b.onclick = ()=>{ if(order.length >= MAX_PICKS) return; order.push(Number(b.dataset.add)); renderRanking(); }; });
}
async function saveBids(){
  const msg = el("#bidMsg"), { order, required, need } = rankState;
  if(order.length > MAX_PICKS){
    msg.innerHTML = `<div class="msg err">You can pick at most ${MAX_PICKS} shifts.</div>`; return;
  }
  if(required && order.length !== need){
    msg.innerHTML = `<div class="msg err">Pick ${need} shifts before saving.</div>`; return;
  }
  el("#saveBids").disabled = true;
  const { error } = await sb.rpc("replace_my_bids", { p_bids: order.map((shift_id, i)=>({ shift_id, priority:i+1 })) });
  el("#saveBids").disabled = false;
  if(error){ msg.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
  rankState.saved = order.join(",");
  msg.dataset.state = "saved";
  msg.innerHTML = `<div class="msg good">Your ranking was saved. You can change it any time while bidding is open.</div>`;
}

// ---------------------------------------------------------------- SHIFT SWAPS
// Agent A asks agent B (same LOB) to swap shifts for one day; B accepts; an admin approves, which
// replaces that day in Assembled for both (as Shift Swap). See supabase/swaps.sql and api/swaps.js.
function swapStatusText(r){
  return ({
    pending_partner: r.mine ? `Waiting for ${r.other_name}` : "Waiting for you",
    pending_admin: "Waiting for admin approval",
    approved: "Approved",
    declined: r.auto_declined ? "Auto declined: the trade window closed" : r.mine ? `Declined by ${r.other_name}` : "You declined",
    cancelled: r.mine ? "You cancelled" : `Cancelled by ${r.other_name}`,
    rejected: "Rejected by admin",
  })[r.status] || r.status;
}
const swapPill = (status, text) =>
  `<span class="pill ${status === "approved" ? "ok" : ["declined","cancelled","rejected"].includes(status) ? "err" : "warn"}">${esc(text)}</span>`;
const fmtDate = d => new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { weekday:"short", month:"short", day:"numeric", timeZone:"UTC" });
const fmtRange = (a, b) => a === b ? fmtDate(a) : `${fmtDate(a)} to ${fmtDate(b)}`;
const shellText = s => s ? describeShell(s) : "(shift no longer exists)";
const localToday = etToday;
const addDays = (date, n) => { const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0,10); };
// Whether a shell works on a date ("YYYY-MM-DD"); its days are weekday numbers, 0 = Sunday.
const shellOnDay = (shell, date) => !!shell && String(shell.days || "").split(",").map(Number).includes(new Date(`${date}T00:00:00Z`).getUTCDay());
// The Mondays of this work week and the next five, for picking a rest-day swap week.
const swapWeeks = () => { const t = etToday(), dow = new Date(`${t}T00:00:00Z`).getUTCDay(); const mon = addDays(t, -((dow + 6) % 7));
  return Array.from({ length:6 }, (_, i)=> addDays(mon, 7 * i)); };
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000) + 1;

// ---- agent side
// For a coach: the agents in their coach group, once the coach groups are published.
async function loadMyCoachAgents(){
  const card = el("#myAgentsCard");
  if(!card) return;
  const { data, error } = await sb.rpc("my_coach_agents");
  if(error || !data || !el("#myAgentsCard")) return;
  card.hidden = false;
  if(!data.published){
    card.innerHTML = `<h2>Your agents</h2><p class="muted">Your ${esc(data.lob)} agents will show here once your admin publishes the coach groups.</p>`;
    return;
  }
  const list = data.agents || [];
  card.innerHTML = `<h2>Your agents <span class="muted" style="font-size:15px">(${list.length})</span></h2>
    ${list.length ? `<table><thead><tr><th>Agent</th><th>Assigned shift</th></tr></thead><tbody>
      ${list.map(a=>`<tr><td><b>${esc(a.name)}</b></td><td>${a.shift ? esc(describeShell(a.shift, false)) : `<span class="muted">no shift yet</span>`}</td></tr>`).join("")}</tbody></table>`
      : `<p class="muted">No ${esc(data.lob)} agents are in your coach group yet.</p>`}`;
}
async function loadAgentSwaps(){
  const box = el("#swapBody");
  if(!box) return;
  const [{ data: board, error }, tradeRes] = await Promise.all([sb.rpc("swap_board"), sb.rpc("trade_board")]);
  if(error){ box.innerHTML = `<p class="muted">Shift swaps are not available right now.</p>`; return; }
  if(!board){ el("#swapCard").hidden = true; return; }
  const { me, colleagues, requests } = board;
  // Two shifts per person, the same one unless a new bid is running (supabase/new-bid.sql):
  // "shift" is the assigned shift in the published results, which permanent trades work on;
  // "current_shift" is the shift they work now, which rest-day swaps work on. Older databases
  // send only "shift".
  const cur = p => p.current_shift || p.shift;
  const newBid = !!board.new_bid, myCur = cur(me);
  // Until an admin publishes this LOB's results, nobody's shift is shown (older databases send no
  // "published"), except during a new bid, when rest-day swaps carry on with the current shifts.
  if(board.published === false && !(newBid && myCur)){
    box.classList.remove("muted");
    box.innerHTML = `<p class="muted">Your assigned shift will show here once your admin publishes the ${esc(me.lob)} results. Trades and day swaps open after that.</p>`;
    return;
  }
  // The result goes at the top of the page too: the trades card is below all the picks.
  el("#yourShift")?.remove();
  if(me.shift) el("#view .panel-head")?.insertAdjacentHTML("beforeend",
    `<div class="msg good your-shift" id="yourShift"><span>${newBid ? "Your new shift" : "Your assigned shift"}</span><strong>${esc(describeShell(me.shift))}</strong>
      <a href="#swapCard">Trade your shift or swap a rest day below</a></div>`);
  if(me.shift) sb.rpc("my_coach").then(({ data })=>{
    const banner = el("#yourShift");
    if(data?.name && banner && !el("#yourCoach")) banner.querySelector("a").insertAdjacentHTML("beforebegin",
      `<div class="your-coach" id="yourCoach"><span class="lbl">Your coach</span><b>${esc(data.name)}</b></div>`);
  });
  // Shift trades (before the push) need shift-trades.sql; without it, only day swaps show, as before.
  const tradeBoard = tradeRes.error ? null : tradeRes.data;
  const pushed = !tradeBoard || tradeBoard.pushed;      // day swaps are for schedules already in Assembled
  const trades = tradeBoard ? tradeBoard.trades : [];
  // Day swaps are always open. Trades follow the LOB's trade window
  // (tradeBoard.window). Databases set up before windows send no "window" key: no check then.
  const gated = "window" in board, win = board.window, swapOpen = !gated || !!(win && win.open);
  const tradeGated = !!tradeBoard && "window" in tradeBoard, tWin = tradeGated ? tradeBoard.window : win;
  const tradeOpen = tradeGated ? !!(tWin && tWin.open) : swapOpen;
  const fmtTime = fmtET;
  const windowNote = (w, isGated, what) => !isGated ? ""
    : !w ? `<div class="msg warn">${what} are not open for ${esc(me.lob)} yet.</div>`
    : w.open ? `<div class="msg good">${what} are open until ${esc(fmtTime(w.closes_at))}.</div>`
    : Date.now() < Date.parse(w.opens_at) ? `<div class="msg warn">${what} open ${esc(fmtTime(w.opens_at))} and close ${esc(fmtTime(w.closes_at))}.</div>`
    : `<div class="msg warn">${what} closed ${esc(fmtTime(w.closes_at))}.</div>`;
  const askedOfMe = requests.filter(r=>!r.mine && r.status === "pending_partner");
  const history = requests.filter(r=>!askedOfMe.includes(r));
  const tradesAsked = trades.filter(t=>!t.mine && t.status === "pending_partner");
  const tradeHistory = trades.filter(t=>!tradesAsked.includes(t));
  const tradeWaiting = trades.some(t=>["pending_partner","pending_admin"].includes(t.status));
  // Trades pair assigned shifts; rest-day swaps pair the shifts people work now.
  const choices = me.shift ? colleagues.filter(c=>c.shift && c.shift.id !== me.shift.id) : [];
  const colleagueOptions = choices.map(c=>`<option value="${c.id}">${esc(c.name)}: ${esc(describeShell(c.shift))}</option>`).join("");
  const swapChoices = myCur ? colleagues.filter(c=>cur(c) && cur(c).id !== myCur.id) : [];
  const swapOptions = swapChoices.map(c=>`<option value="${c.id}">${esc(c.name)}: ${esc(describeShell(cur(c)))}</option>`).join("");
  // Day swaps are approved once the shift they swap on is in Assembled.
  const swapPushed = "current_pushed" in me ? !!me.current_pushed : pushed;
  const today = localToday();
  const showTrades = tradeBoard && me.shift;

  // Two kinds of request, kept visibly apart so nobody mixes them up:
  // a shift trade changes your regular shift for good; a rest-day swap changes one week only.
  const showTradeKind = showTrades || tradesAsked.length || tradeHistory.length;
  const showSwapKind = myCur || askedOfMe.length || history.length;
  const kindHead = (title, badge, blurb) => `
    <div class="kind-head"><h3>${title}</h3><span class="kind-badge">${badge}</span></div>
    <p class="kind-blurb">${blurb}</p>`;
  // A shift trade as two lines: the shift now, and the shift every week after.
  const changeLine = (from, to) => `<span class="change"><span class="change-lbl">Now</span><span>${esc(shellText(from))}</span>
    <span class="change-lbl">Every week after</span><b>${esc(shellText(to))}</b></span>`;
  // The Monday of a date's week, for naming the one week a rest-day swap covers.
  const weekOf = d => addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));

  box.innerHTML = `
    ${newBid && myCur ? `<p>Your current shift: <b>${esc(describeShell(myCur))}</b>${me.shift && me.shift.id !== myCur.id
        ? `<br>Your new shift from the new bid: <b>${esc(describeShell(me.shift))}</b>. You keep your current shift until the new schedule starts.` : ""}</p>
      <p class="muted">A new shift bid is running. Rest-day swaps use your current shift${me.shift ? "; permanent trades are for your new shift" : ""}.</p>`
    : `<p>${me.shift ? `Your regular shift: <b>${esc(describeShell(me.shift))}</b>` : "You can trade or swap once you have an assigned shift."}</p>`}
    ${showTradeKind && showSwapKind ? `<div class="kind-guide">
      <a href="#kindTrade" class="kind-trade"><b>Want a different shift for good?</b>Permanent shift trade</a>
      <a href="#kindSwap" class="kind-swap"><b>Need a different day off in one week?</b>Rest-day swap</a>
    </div>` : ""}
    ${showTradeKind ? `<section class="swapkind kind-trade" id="kindTrade" aria-label="Permanent shift trade">
      ${kindHead("Permanent shift trade", "Permanent",
        `Exchange your whole shift with a colleague <b>for good</b>. Their shift becomes your regular schedule every week, and yours becomes theirs.`)}
      ${tradesAsked.length ? `<div class="list-head"><span>Permanent trades asked of you</span></div>
        <div class="ranklist">${tradesAsked.map(t=>`
          <div class="bidrow swaprow">
            <div class="grow"><strong>${esc(t.other_name)} wants to trade shifts with you permanently</strong>
              ${changeLine(t.my_shift, t.their_shift)}
              ${t.note ? `<span>&ldquo;${esc(t.note)}&rdquo;</span>` : ""}</div>
            <span class="move">${tradeOpen ? `<button class="small" data-accept-trade="${t.id}">Accept trade</button>` : ""}
              <button class="small ghost" data-decline-trade="${t.id}">Decline</button></span>
          </div>`).join("")}</div>` : ""}
      ${showTrades ? `
        ${windowNote(tWin, tradeGated || gated, "Shift trades")}
        ${pushed && tradeOpen ? `<p class="muted">Your schedule is already in Assembled. If the trade is approved, your admin picks the Monday your new shift starts.</p>` : ""}
        ${!tradeOpen ? ""
        : tradeWaiting ? `<p class="muted">You have a trade waiting. Once it is finished or cancelled you can ask for another.</p>`
        : choices.length ? `
          <label for="trWith">Trade with someone in ${esc(me.lob)}</label>
          <select id="trWith">${colleagueOptions}</select>
          <div id="trPreview" class="change-preview"></div>
          <label for="trNote">Note for them and your admin (optional)</label>
          <input id="trNote" maxlength="300" placeholder="For example: I need mornings for school" />
          <p class="muted" style="margin-top:8px">They accept first, then your admin approves it.</p>
          <div class="actions"><button id="trSend">Request permanent trade</button></div>`
          : `<p class="muted">Nobody else in ${esc(me.lob)} has a different shift to trade with yet.</p>`}` : ""}
      <div id="trMsg"></div>
      ${tradeHistory.length ? `<div class="list-head"><span>Your permanent trades</span></div>
        <table><thead><tr><th>With</th><th>Your shift every week after</th><th>Status</th><th></th></tr></thead><tbody>
        ${tradeHistory.map(t=>`<tr><td>${esc(t.other_name)}</td><td>${esc(shellText(t.their_shift))}</td>
          <td>${swapPill(t.status, t.status === "approved" && t.start_date ? `Approved: starts ${fmtDate(t.start_date)}` : swapStatusText(t))}${t.admin_note ? `<div class="muted">${esc(t.admin_note)}</div>` : ""}</td>
          <td style="text-align:right">${t.mine && ["pending_partner","pending_admin"].includes(t.status)
            ? `<button class="small ghost" data-cancel-trade="${t.id}">Cancel</button>` : ""}</td></tr>`).join("")}
        </tbody></table>` : ""}
    </section>` : ""}
    ${showSwapKind ? `<section class="swapkind kind-swap" id="kindSwap" aria-label="Rest-day swap">
      ${kindHead("Rest-day swap", "One week only",
        `Swap one of your days off for one of a colleague's work days, in a single Monday-to-Sunday week. Your regular shift <b>does not change</b>.`)}
      ${askedOfMe.length ? `<div class="list-head"><span>Rest-day swaps asked of you</span></div>
        <div class="ranklist">${askedOfMe.map(r=>`
          <div class="bidrow swaprow">
            <div class="grow">${r.give_date
              ? `<strong>${esc(r.other_name)} wants to swap rest days with you, week of ${esc(fmtDate(weekOf(r.give_date)))} only</strong>
                 <span>You would work <b>${esc(fmtDate(r.give_date))}</b> (starting at their usual start time, for your usual hours) and be off <b>${esc(fmtDate(r.take_date))}</b>. They would do the opposite. Your regular shift stays the same.</span>`
              : `<strong>${esc(r.other_name)} wants to swap: ${esc(fmtRange(r.start_date, r.end_date))}</strong>
                 <span>You would work ${esc(shellText(r.their_shift))} instead of ${esc(shellText(r.my_shift))}.</span>`}
              ${r.note ? `<span>&ldquo;${esc(r.note)}&rdquo;</span>` : ""}</div>
            <span class="move"><button class="small" data-accept="${r.id}">Accept swap</button>
              <button class="small ghost" data-decline="${r.id}">Decline</button></span>
          </div>`).join("")}</div>` : ""}
      ${myCur ? `
        <p class="muted" style="margin:12px 0 8px">On the day you take, you start at their usual start time and work your own usual hours (for example 9 hours if you are on a 5x9), so your hours stay the same.${!swapPushed ? " You can ask now; your admin approves once the new schedule is in Assembled." : ""}</p>
        ${swapChoices.length ? `
          <label for="swWith">Swap with someone in ${esc(me.lob)}</label>
          <select id="swWith">${swapOptions}</select>
          <label for="swWeek">Week</label>
          <select id="swWeek">${swapWeeks().map(m=>`<option value="${m}">Week of ${esc(fmtDate(m))}</option>`).join("")}</select>
          <div class="row">
            <div><label for="swGive">Day you give (you will be off)</label><select id="swGive"></select></div>
            <div><label for="swTake">Day you take (you will work)</label><select id="swTake"></select></div>
          </div>
          <div id="swDaysNote"></div>
          <label for="swNote">Note for them and your admin (optional)</label>
          <input id="swNote" maxlength="300" placeholder="For example: family event on Friday" />
          <p class="muted" style="margin-top:8px">They accept first, then your admin approves it.</p>
          <div class="actions"><button id="swSend">Request rest-day swap</button></div>`
          : `<p class="muted">Nobody else in ${esc(me.lob)} has a different shift to swap with yet.</p>`}` : ""}
      <div id="swMsg"></div>
      ${history.length ? `<div class="list-head"><span>Your rest-day swaps</span></div>
        <table><thead><tr><th>Days</th><th>With</th><th>You would work</th><th>Status</th><th></th></tr></thead><tbody>
        ${history.map(r=>`<tr><td>${r.give_date
            ? esc(r.mine ? `Off ${fmtDate(r.give_date)}, work ${fmtDate(r.take_date)}` : `Work ${fmtDate(r.give_date)}, off ${fmtDate(r.take_date)}`)
            : esc(fmtRange(r.start_date, r.end_date))}</td><td>${esc(r.other_name)}</td>
          <td>${r.give_date ? "Their start time, your usual hours" : esc(shellText(r.their_shift))}</td>
          <td>${swapPill(r.status, swapStatusText(r))}${r.admin_note ? `<div class="muted">${esc(r.admin_note)}</div>` : ""}</td>
          <td style="text-align:right">${r.mine && ["pending_partner","pending_admin"].includes(r.status)
            ? `<button class="small ghost" data-cancel-swap="${r.id}">Cancel</button>` : ""}</td></tr>`).join("")}
        </tbody></table>` : ""}
    </section>` : ""}`;

  // Each kind shows its own messages, under its own form.
  const act = async (fn, args, done, msgId) => {
    const { error } = await sb.rpc(fn, args);
    if(error){ const m = el(msgId); if(m) m.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
    await loadAgentSwaps();
    const m = el(msgId);
    if(m) m.innerHTML = `<div class="msg good">${esc(done)}</div>`;
  };
  box.querySelectorAll("[data-accept]").forEach(b=>{ b.onclick = ()=> act("respond_swap", { p_id:Number(b.dataset.accept), p_accept:true }, "Accepted. The rest-day swap now goes to your admin for approval.", "#swMsg"); });
  box.querySelectorAll("[data-decline]").forEach(b=>{ b.onclick = ()=> act("respond_swap", { p_id:Number(b.dataset.decline), p_accept:false }, "Declined.", "#swMsg"); });
  box.querySelectorAll("[data-cancel-swap]").forEach(b=>{
    b.onclick = ()=>{ if(confirm("Cancel this rest-day swap request?")) act("cancel_swap", { p_id:Number(b.dataset.cancelSwap) }, "Rest-day swap request cancelled.", "#swMsg"); };
  });
  box.querySelectorAll("[data-accept-trade]").forEach(b=>{
    b.onclick = ()=>{
      const t = tradesAsked.find(x=>String(x.id) === b.dataset.acceptTrade);
      if(t && !confirm(`Accept a PERMANENT shift trade with ${t.other_name}?\n\nYour regular shift changes for good, every week:\nNow: ${shellText(t.my_shift)}\nAfter: ${shellText(t.their_shift)}\n\nYour admin approves it next.`)) return;
      act("respond_trade", { p_id:Number(b.dataset.acceptTrade), p_accept:true }, "Accepted. The permanent trade now goes to your admin for approval.", "#trMsg");
    };
  });
  box.querySelectorAll("[data-decline-trade]").forEach(b=>{ b.onclick = ()=> act("respond_trade", { p_id:Number(b.dataset.declineTrade), p_accept:false }, "Declined.", "#trMsg"); });
  box.querySelectorAll("[data-cancel-trade]").forEach(b=>{
    b.onclick = ()=>{ if(confirm("Cancel this permanent trade request?")) act("cancel_trade", { p_id:Number(b.dataset.cancelTrade) }, "Trade request cancelled.", "#trMsg"); };
  });
  const tradePick = ()=> choices.find(c=>String(c.id) === el("#trWith").value);
  if(el("#trWith")){
    const showTradePreview = ()=>{ el("#trPreview").innerHTML = changeLine(me.shift, tradePick().shift); };
    el("#trWith").onchange = showTradePreview; showTradePreview();
  }
  if(el("#trSend")) el("#trSend").onclick = async ()=>{
    const other = tradePick();
    if(!confirm(`Ask ${other.name} for a PERMANENT shift trade?\n\nYour regular shift changes for good, every week:\nNow: ${shellText(me.shift)}\nAfter: ${shellText(other.shift)}\n\n${other.name} accepts first, then your admin approves it${pushed ? " and picks the Monday it starts" : ""}.`)) return;
    el("#trSend").disabled = true;
    await act("request_trade", { p_partner_id:Number(other.id), p_note:el("#trNote").value },
      `Permanent trade request sent to ${other.name}. Once they accept, it goes to your admin for approval.`, "#trMsg");
    if(el("#trSend")) el("#trSend").disabled = false;
  };
  // Rest-day swap: only offer days that work. Give = I work and they are off; take = I am off
  // and they work; both in the chosen week and not in the past.
  const fillSwapDays = ()=>{
    const with_ = el("#swWith"), other = swapChoices.find(c=>String(c.id) === with_.value);
    const week = Array.from({ length:7 }, (_, i)=> addDays(el("#swWeek").value, i)).filter(d=>d >= today);
    const give = week.filter(d=>shellOnDay(myCur, d) && !shellOnDay(cur(other), d));
    const take = week.filter(d=>!shellOnDay(myCur, d) && shellOnDay(cur(other), d));
    const opts = list => list.map(d=>`<option value="${d}">${esc(fmtDate(d))}</option>`).join("");
    el("#swGive").innerHTML = opts(give); el("#swTake").innerHTML = opts(take);
    const ok = give.length && take.length;
    el("#swDaysNote").innerHTML = ok ? "" : `<div class="msg warn">${!give.length
      ? `${esc(other.name)} works every day you work that week, so there is no day to give.`
      : `${esc(other.name)} is off on all of your days off that week, so there is no day to take.`} Try another week or colleague.</div>`;
    el("#swSend").disabled = !ok;
    showSwapPreview();
  };
  // What the swap does, in one line, under the day pickers.
  const showSwapPreview = ()=>{
    const give = el("#swGive").value, take = el("#swTake").value;
    if(!give || !take) return;
    el("#swDaysNote").innerHTML = `<div class="change-preview">Week of ${esc(fmtDate(el("#swWeek").value))} only: you are off <b>${esc(fmtDate(give))}</b> and work <b>${esc(fmtDate(take))}</b>.
      After that week you are back on your regular shift.</div>`;
  };
  if(el("#swWith")){
    el("#swWith").onchange = fillSwapDays; el("#swWeek").onchange = fillSwapDays;
    el("#swGive").onchange = showSwapPreview; el("#swTake").onchange = showSwapPreview;
    fillSwapDays();
  }
  if(el("#swSend")) el("#swSend").onclick = async ()=>{
    const give = el("#swGive").value, take = el("#swTake").value, with_ = el("#swWith");
    if(!give || !take){ el("#swMsg").innerHTML = `<div class="msg err">Pick a day to give and a day to take.</div>`; return; }
    const name = with_.options[with_.selectedIndex].text.split(":")[0];
    if(!confirm(`Ask ${name} for a ONE-WEEK rest-day swap?\n\nWeek of ${fmtDate(el("#swWeek").value)} only: you would be off ${fmtDate(give)} and work ${fmtDate(take)}. ${name} would work ${fmtDate(give)} and be off ${fmtDate(take)}.\n\nYour regular shift does not change.`)) return;
    el("#swSend").disabled = true;
    await act("request_day_swap", { p_partner_id:Number(with_.value), p_give:give, p_take:take, p_note:el("#swNote").value },
      `Rest-day swap request sent to ${name}. Once they accept, it goes to your admin for approval.`, "#swMsg");
    if(el("#swSend")) el("#swSend").disabled = false;
  };
}

// ---- admin side
async function adminSwaps(){
  el("#panel").innerHTML = `
    <div class="card layer span-8"><h2>${esc(currentLob)} shift trades waiting for you</h2><div id="trPending" class="muted">Loading</div></div>
    <aside class="note span-4 drop">
      <h3>Trades and day swaps</h3>
      <ol>
        <li><b>Shift trades</b> are for good: two agents exchange their assigned shifts. Before the push, approving changes Results only; nothing goes to Assembled until you push.</li>
        <li><b>After the push</b>, you pick the Monday the new shifts start and preview the change. Approving rewrites both agents' days in Assembled from then to the end of their pushed schedule (same first-week rule as the push; training, meetings and time off kept), exchanges their shifts in Results, and sends Zoho their new schedules. Add breaks and lunch afterwards with Breaks.</li>
        <li><b>Day swaps</b> swap rest days, after the push, and are always open: in one Monday-to-Sunday week, one agent gives a work day the other has off, and takes a day off the other works. Approving gives each agent the partner's day: they start at the partner's usual start time but work their own length (9 or 11 hours), breaks and lunch, in Assembled as <b>Shift Swap</b>. Daily and weekly hours stay the same.</li>
        <li>An agent asks a colleague in the same LOB, and the colleague accepts before it reaches you. Requests are listed oldest first.</li>
        <li>Shift trades have a <b>trade window</b> (below): agents can only ask for and accept trades while it is open. Declining, cancelling and your decisions work any time.</li>
        <li>Running Auto assign again after approving trades undoes them.</li>
      </ol>
    </aside>
    <div class="card"><h2>${esc(currentLob)} day swaps waiting for you</h2><div id="swPending" class="muted">Loading</div></div>
    ${windowCardHtml("trade")}
    <div class="card span-6"><h2>All LOB trade windows</h2><div id="swwList" class="muted">Loading</div></div>
    <div class="card"><h2>Other ${esc(currentLob)} shift trades</h2><div id="trOther" class="muted">Loading</div></div>
    <div class="card"><h2>Other ${esc(currentLob)} day swaps</h2><div id="swOther" class="muted">Loading</div></div>`;
  for(const kind of Object.keys(WINDOW_KINDS)){
    const id = suffix => `#${WINDOW_KINDS[kind].prefix}${suffix}`;
    el(id("Save")).onclick = ()=> saveSwapWindow(kind);
    el(id("CloseNow")).onclick = ()=> closeSwapWindowNow(kind);
    el(id("Remove")).onclick = ()=> removeSwapWindow(kind);
  }
  loadAdminSwaps();
  loadAdminTrades();
  loadSwapWindows(true);
}
// Shift trades for the current LOB, oldest first: approve (exchanges the two assignments) or reject.
async function loadAdminTrades(){
  const pendingBox = el("#trPending"), otherBox = el("#trOther");
  if(!pendingBox) return;
  await sb.rpc("expire_closed_trades");   // unanswered trades in a closed window become auto declined
  const { data, error } = await selectAll(()=>sb.from("shift_trades").select(
    "*, requester:agents!shift_trades_requester_id_fkey(name), partner:agents!shift_trades_partner_id_fkey(name)," +
    "requester_shift:shift_shells!shift_trades_requester_shift_id_fkey(*), partner_shift:shift_shells!shift_trades_partner_shift_id_fkey(*)")
    .eq("lob", currentLob), "created_at");
  if(error){
    const missing = /shift_trades/.test(error.message) || ["42P01", "PGRST205"].includes(error.code);
    pendingBox.innerHTML = otherBox.innerHTML = `<div class="msg ${missing ? "warn" : "err"}">${missing ? "Shift trades are not in the database yet. Run the Shift trades SQL in Supabase first." : esc(error.message)}</div>`;
    return;
  }
  const pending = data.filter(t=>t.status === "pending_admin"), others = data.filter(t=>t.status !== "pending_admin");
  // Trades whose two agents are both in Assembled already are approved from a start date, with a preview.
  const ids = [...new Set(pending.flatMap(t=>[t.requester_id, t.partner_id]))];
  const pushedRes = ids.length ? await sb.from("assignments").select("agent_id,pushed_at").in("agent_id", ids) : { data:[] };
  const pushedIds = new Set((pushedRes.data || []).filter(r=>r.pushed_at).map(r=>r.agent_id));
  const afterPush = t => pushedIds.has(t.requester_id) && pushedIds.has(t.partner_id);
  const t0 = etToday(), firstMonday = addDays(t0, ((8 - new Date(`${t0}T00:00:00Z`).getUTCDay()) % 7) || 7);
  pendingBox.innerHTML = pending.length ? pending.map((t, i)=>`
    <div class="swap-review" data-trade="${t.id}" data-after-push="${afterPush(t) ? 1 : ""}">
      <div class="swap-order"><b>#${i + 1}</b> <span class="muted">Requested ${esc(fmtET(t.created_at))}</span></div>
      <div class="swap-pair"><b>${esc(t.requester?.name)}</b> <span class="muted">${esc(t.requester_shift ? describeShell(t.requester_shift, false) : shellText(null))} ${setBadge(t.requester_shift?.set_name)}</span>
        <span class="swap-arrow">&harr;</span><b>${esc(t.partner?.name)}</b> <span class="muted">${esc(t.partner_shift ? describeShell(t.partner_shift, false) : shellText(null))} ${setBadge(t.partner_shift?.set_name)}</span></div>
      ${afterPush(t) ? `
        <p class="muted">Trade for good, <b>after the push</b>: both schedules are in Assembled. Approving rewrites both agents' days in Assembled from the start date to the end of their pushed schedule, then exchanges their shifts in Results.${t.note ? ` &ldquo;${esc(t.note)}&rdquo;` : ""}</p>
        <div class="row"><div style="max-width:240px"><label>New shifts start on (a Monday)</label><input type="date" class="trStart" value="${firstMonday}" min="${firstMonday}" step="7" /></div></div>`
      : `<p class="muted">Trade for good: each gets the other's shift as their new schedule.${t.note ? ` &ldquo;${esc(t.note)}&rdquo;` : ""}</p>`}
      <label>Note to the agents (optional)</label><input class="trNote" maxlength="300" />
      <div class="actions">
        ${afterPush(t) ? `<button class="ghost" data-trade-act="preview">Preview changes</button><button data-trade-act="approve" disabled>Approve trade</button>`
          : `<button data-trade-act="approve">Approve trade</button>`}
        <button class="danger" data-trade-act="reject">Reject</button>
      </div>
      <div class="trMsg"></div><div class="swPreview"></div>
    </div>`).join("") : `No ${esc(currentLob)} shift trades are waiting for approval.`;
  pendingBox.querySelectorAll(".swap-review[data-trade]").forEach(card=>{
    const id = Number(card.dataset.trade), msg = card.querySelector(".trMsg"), out = card.querySelector(".swPreview");
    const viaAssembled = !!card.dataset.afterPush, approveBtn = card.querySelector('[data-trade-act="approve"]');
    const start = ()=> card.querySelector(".trStart")?.value;
    let previewed = null;   // the start date the preview was for
    const busy = on => card.querySelectorAll("button").forEach(x=>{ x.disabled = on || (viaAssembled && x === approveBtn && previewed !== start()); });
    card.querySelector(".trStart")?.addEventListener("change", ()=>{ previewed = null; out.innerHTML = ""; msg.innerHTML = ""; busy(false); });
    const done = async text => { await loadAdminTrades(); el("#trPending").insertAdjacentHTML("afterbegin", text); markPendingSwaps(); };
    card.querySelectorAll("button[data-trade-act]").forEach(b=>{
      b.onclick = async ()=>{
        const act = b.dataset.tradeAct, note = card.querySelector(".trNote").value;
        if(act === "preview"){
          if(!start()){ msg.innerHTML = `<div class="msg err">Pick the Monday the new shifts start.</div>`; return; }
          busy(true); msg.innerHTML = `<div class="msg warn">Checking Assembled</div>`;
          const { ok, body } = await swapApi({ trade:true, action:"preview", id, startDate: start() });
          previewed = ok && !body.issues.length ? start() : null;
          busy(false);
          if(!ok){ msg.innerHTML = `<div class="msg err">${esc(body.error)}</div>`; out.innerHTML = ""; return; }
          msg.innerHTML = body.issues.length
            ? `<div class="msg err">This trade cannot be approved from ${esc(fmtDate(body.startDate))} yet:<br>${body.issues.map(esc).join("<br>")}</div>`
            : `<div class="msg good">Preview only, nothing has changed yet. Approving changes both agents' schedules in Assembled as shown below. Check it, then click Approve trade.</div>`;
          out.innerHTML = renderTradePreview(body);
          return;
        }
        if(act === "approve" && viaAssembled){
          if(previewed !== start()) return;
          if(!confirm(`Approve this trade from ${fmtDate(start())}? This rewrites both agents' schedules in Assembled straight away.`)) return;
          busy(true); msg.innerHTML = `<div class="msg warn">Updating Assembled. This can take up to a minute.</div>`;
          const { ok, body } = await swapApi({ trade:true, action:"approve", id, startDate: start(), note });
          busy(false);
          if(!ok){ msg.innerHTML = `<div class="msg err">${esc(body.error)}${(body.issues||[]).length ? "<br>" + body.issues.map(esc).join("<br>") : ""}</div>`; return; }
          const zr = body.zoho && body.zoho.result;
          await done(`<div class="msg good">Trade approved. From ${esc(fmtDate(body.startDate))}, ${body.people.map(p=>`${esc(p.name)} works ${esc(describeShell(p.to, false))}`).join(" and ")} in Assembled, and their shifts are exchanged in Results.
            Add breaks and lunch for both from ${esc(fmtDate(body.startDate))} with Breaks on the Apply to Assembled tab.${zr && zr.every(x=>x.ok) ? " Zoho is updated for both." : ""}</div>
            ${zr && zr.some(x=>!x.ok) ? `<div class="msg warn">Zoho was not updated for ${zr.filter(x=>!x.ok).map(x=>`${esc(x.name)} (${esc(x.error)})`).join("; ")}. Update their schedule in Zoho by hand.</div>` : ""}
            ${!zr ? `<div class="msg warn">Zoho was not updated${body.zoho && body.zoho.off ? `: ${esc(String(body.zoho.off).replace(/.$/, ""))}` : body.zoho && body.zoho.error ? `: ${esc(body.zoho.error)}` : ": sending to Zoho is off"}. Update both schedules in Zoho by hand.</div>` : ""}`);
          return;
        }
        const approve = act === "approve";
        card.querySelectorAll("button").forEach(x=>{ x.disabled = true; });
        const { error } = await sb.rpc("decide_trade", { p_id:id, p_approve:approve, p_note:note });
        if(error){ msg.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; busy(false); return; }
        await done(`<div class="msg good">${approve ? "Trade approved. Their shifts are exchanged in Results and will go to Assembled when you push." : "Trade rejected."}</div>`);
      };
    });
  });
  otherBox.innerHTML = others.length ? `<table><thead><tr><th>Requested</th><th>Agents</th><th>Shifts</th><th>Status</th><th>Decided</th><th>Note</th></tr></thead><tbody>
    ${others.map(t=>`<tr><td>${esc(fmtET(t.created_at))}</td>
      <td>${esc(t.requester?.name)} &harr; ${esc(t.partner?.name)}</td>
      <td class="muted">${esc(shellText(t.requester_shift))} &harr; ${esc(shellText(t.partner_shift))}</td>
      <td>${swapPill(t.status, ({ pending_partner:`Waiting for ${t.partner?.name || "partner"}`, approved: t.start_date ? `Approved, from ${fmtDate(t.start_date)}` : "Approved",
        declined: t.auto_declined ? "Auto declined: window closed" : "Declined by partner",
        cancelled:"Cancelled by requester", rejected:"Rejected" })[t.status] || t.status)}</td>
      <td>${t.decided_at ? `${esc(new Date(t.decided_at).toLocaleDateString("en-US", { timeZone:APP_TZ }))}<div class="muted">${esc(t.decided_by || "")}</div>` : ""}</td>
      <td>${esc(t.admin_note || t.note || "")}${t.result && t.result.added != null ? `<div class="muted">${t.result.removed} old days removed, ${t.result.added} new shifts added in Assembled</div>` : ""}</td></tr>`).join("")}
    </tbody></table>` : "No other shift trades yet.";
}
// What approving a trade after the push changes in Assembled and Zoho, from the preview.
function renderTradePreview(p){
  const time = t => new Date(t * 1000).toLocaleTimeString("en-US", { hour:"numeric", minute:"2-digit", timeZone:APP_TZ });
  const rows = p.people.map(x=>`<tr><td><b>${esc(x.name)}</b></td><td class="muted">${esc(describeShell(x.from, false))}</td><td><b>${esc(describeShell(x.to, false))}</b></td>
    <td>${x.through ? `${esc(fmtDate(p.startDate))} to ${esc(fmtDate(x.through))}<div class="muted">${x.removed.length} old day${x.removed.length === 1 ? "" : "s"} removed, ${x.added.length} new shift${x.added.length === 1 ? "" : "s"} added${x.shiftType ? ` as ${esc(x.shiftType)}` : ""}</div>`
      : `<span class="muted">Nothing in Assembled from ${esc(fmtDate(p.startDate))}</span>`}</td></tr>`).join("");
  const points = [];
  for(const x of p.people){
    for(const m of x.moves) points.push(`${esc(x.name)}: the shift on ${esc(fmtDate(m.from))} moves to ${esc(fmtDate(m.to))} that week, so they don't work too many days in a row.`);
    for(const n of x.notes) points.push(esc(n));
    for(const o of x.outside) points.push(o.timeoff
      ? `${esc(x.name)}'s ${esc(o.type)} on ${esc(fmtDate(o.date))} is kept, but that is now a day off for them. Remove it in Assembled if it's no longer needed.`
      : `${esc(x.name)}'s ${esc(o.type)} on ${esc(fmtDate(o.date))}, ${esc(time(o.start))} to ${esc(time(o.end))}, is kept at the same time, but it is outside their new hours. Move it in Assembled.`);
    for(const c of x.conflicts) points.push(`${esc(x.name)} already has ${esc(c.found)} on ${esc(fmtDate(c.date))} at the new shift's time, so no shift is added that day. Add it in Assembled by hand.`);
  }
  const kept = p.people.reduce((n, x)=>n + x.kept, 0), breaks = p.people.reduce((n, x)=>n + x.droppedBreaks, 0);
  return `<table><thead><tr><th>From ${esc(fmtDate(p.startDate))}</th><th>Now</th><th>New shift</th><th>In Assembled</th></tr></thead><tbody>${rows}</tbody></table>
    ${p.warnings.length ? `<div class="msg warn">${p.warnings.map(esc).join("<br>")}</div>` : ""}
    ${points.length ? `<ul class="preview-list">${points.map(x=>`<li>${x}</li>`).join("")}</ul>` : ""}
    <p class="muted">Times are in ET. ${kept ? `${kept} training, meeting or time-off event${kept === 1 ? " is" : "s are"} kept as ${kept === 1 ? "it is" : "they are"}. ` : ""}${breaks ? "Breaks and lunch are not copied, because the hours change: after approving, add them with Breaks on the Apply to Assembled tab. " : ""}Days before ${esc(fmtDate(p.startDate))} are not changed.</p>
    ${tradeZohoNote(p.zoho)}`;
}
function tradeZohoNote(z){
  if(!z) return "";
  if(z.off) return `<p class="muted">Zoho: not updated. ${esc(z.off)}</p>`;
  if(z.error) return `<div class="msg warn">Zoho could not be checked (${esc(z.error)}). Approving still updates Assembled; update Zoho by hand.</div>`;
  if(!z.sendingOn) return `<p class="muted">Zoho: sending is turned off, so only Assembled is updated.</p>`;
  const ok = z.people.filter(x=>!x.problems.length), bad = z.people.filter(x=>x.problems.length);
  return `<div class="msg ${bad.length ? "warn" : "good"}">Zoho: approving also sends ${ok.length ? ok.map(x=>`<b>${esc(x.zohoName)}</b>`).join(" and ") : "nobody"} their new schedule from the start date (permanent: Only for this range unticked).${bad.length ? ` Not ${bad.map(x=>`${esc(x.name)} (${esc(x.problems.join("; "))})`).join("; ")}: update them in Zoho by hand.` : ""}</div>`;
}
// ---- trade windows (one per LOB): when agents may ask for and accept shift trades, stored in
// swap_windows with kind 'trade'. Day swaps are always open, so they have no window.
const WINDOW_KINDS = {
  trade: { prefix:"tw", title:"trade window", noun:"shift trades", fromBid:true,
    hint:"Agents can ask for and accept shift trades only between these times. Usually it opens when bidding closes and ends before you push." },
};
const windowStatus = (w, now = Date.now()) => now < Date.parse(w.opens_at) ? "Upcoming" : now > Date.parse(w.closes_at) ? "Closed" : "Open";
function windowCardHtml(kind){
  const k = WINDOW_KINDS[kind], p = k.prefix, lob = esc(currentLob);
  return `<div class="card span-6">
      <h2>${lob} ${k.title}</h2>
      <p class="muted">${k.hint} Without a window, ${k.noun} are closed.</p>
      <div id="${p}Status"></div>
      <div class="row">
        <div><label for="${p}Open">Opens (ET)</label><input id="${p}Open" type="datetime-local" /></div>
        <div><label for="${p}Close">Closes (ET)</label><input id="${p}Close" type="datetime-local" /></div>
      </div>
      ${k.fromBid ? `<div class="actions" id="${p}FromBidRow" hidden><button class="small ghost" id="${p}FromBid" type="button">Open when ${lob} bidding closes</button></div>` : ""}
      <div class="actions">
        <button id="${p}Save" type="button">Save ${k.title}</button>
        <button class="ghost" id="${p}CloseNow" type="button" hidden>Close ${k.noun} now</button>
        <button class="danger" id="${p}Remove" type="button" hidden>Remove window</button>
      </div>
      <div id="${p}Msg"></div>
    </div>`;
}
// Rows from before the split have no kind: they are trade windows.
const windowKind = w => w.kind || "trade";
async function loadSwapWindows(fillForm){
  const list = el("#swwList"), lob = currentLob;
  if(!list) return;
  const [{ data, error }, { data: bidWin }] = await Promise.all([
    sb.from("swap_windows").select("*").order("lob"),
    sb.from("bid_windows").select("lob,closes_at").eq("lob", lob).maybeSingle(),
  ]);
  if(error){
    const missing = /swap_windows/.test(error.message) || ["42P01", "PGRST205"].includes(error.code);
    list.innerHTML = `<div class="msg err">${missing ? "Windows are not in the database yet. Run the Swap windows SQL in Supabase first." : esc(error.message)}</div>`;
    for(const k of Object.values(WINDOW_KINDS)) el(`#${k.prefix}Save`).disabled = true;
    return;
  }
  const fmt = fmtET;
  for(const [kind, k] of Object.entries(WINDOW_KINDS)){
    const p = k.prefix, mine = data.find(w=>w.lob === lob && windowKind(w) === kind);
    if(fillForm || !el(`#${p}Open`).value){
      el(`#${p}Open`).value = mine ? toLocalInput(mine.opens_at) : k.fromBid && bidWin ? toLocalInput(bidWin.closes_at) : "";
      el(`#${p}Close`).value = mine ? toLocalInput(mine.closes_at) : "";
    }
    if(k.fromBid){
      el(`#${p}FromBidRow`).hidden = !bidWin;
      el(`#${p}FromBid`).onclick = ()=>{ el(`#${p}Open`).value = toLocalInput(bidWin.closes_at); };
    }
    const state = mine && windowStatus(mine);
    el(`#${p}CloseNow`).hidden = state !== "Open";
    el(`#${p}Remove`).hidden = !mine;
    el(`#${p}Save`).textContent = mine ? "Save changes" : `Save ${k.title}`;
    el(`#${p}Status`).innerHTML = !mine ? `<div class="msg warn">No ${k.title} is set for ${esc(lob)}, so ${esc(lob)} agents cannot ask for ${k.noun}.</div>`
      : state === "Open" ? `<div class="msg good">Open now, until ${esc(fmt(mine.closes_at))}.</div>`
      : state === "Upcoming" ? `<div class="msg warn">Opens ${esc(fmt(mine.opens_at))}.</div>`
      : `<div class="msg warn">Closed ${esc(fmt(mine.closes_at))}. Set new times to open it again.</div>`;
  }
  const pill = s => `<span class="pill ${s === "Open" ? "ok" : "warn"}">${s}</span>`;
  const rows = data.filter(w=>windowKind(w) === "trade").sort((a,b)=>a.lob.localeCompare(b.lob));
  list.innerHTML = rows.length ? `<table><thead><tr><th>LOB</th><th>Opens</th><th>Closes</th><th>Status</th></tr></thead><tbody>
    ${rows.map(w=>`<tr><td>${w.lob === lob ? `<b>${esc(w.lob)}</b>` : esc(w.lob)}</td>
      <td>${esc(fmt(w.opens_at))}</td><td>${esc(fmt(w.closes_at))}</td><td>${pill(windowStatus(w))}</td></tr>`).join("")}
    </tbody></table>` : "No trade windows set.";
}
async function saveSwapWindow(kind){
  const k = WINDOW_KINDS[kind], p = k.prefix, lob = currentLob;
  const o = el(`#${p}Open`).value, c = el(`#${p}Close`).value, msg = el(`#${p}Msg`), btn = el(`#${p}Save`);
  if(!o || !c){ msg.innerHTML = `<div class="msg err">Fill in both times.</div>`; return; }
  if(fromETInput(o) >= fromETInput(c)){ msg.innerHTML = `<div class="msg err">The close time must be after the open time.</div>`; return; }
  btn.disabled = true;
  const { error } = await sb.from("swap_windows").upsert(
    { lob, kind, opens_at: fromETInput(o).toISOString(), closes_at: fromETInput(c).toISOString(), updated_at: new Date().toISOString() }, { onConflict:"lob,kind" });
  btn.disabled = false;
  if(error){ msg.innerHTML = `<div class="msg err">${esc(/kind/.test(error.message) ? "The two windows are not in the database yet. Run the updated swaps SQL in Supabase first." : error.message)}</div>`; return; }
  msg.innerHTML = `<div class="msg good">Saved the ${esc(lob)} ${k.title}.</div>`;
  loadSwapWindows(true);
}
async function closeSwapWindowNow(kind){
  const k = WINDOW_KINDS[kind], lob = currentLob, msg = el(`#${k.prefix}Msg`);
  if(!confirm(`Close ${lob} ${k.noun} now?\n\n${lob} agents will no longer be able to ask for or accept ${k.noun}. Requests already waiting for you stay, and you can still approve or reject them.${kind === "trade" ? "\n\nTrades the other agent has not accepted yet are auto declined." : ""}`)) return;
  const now = await serverNow();
  const { data: rows } = await sb.from("swap_windows").select("opens_at").eq("lob", lob).eq("kind", kind);
  const w = (rows || [])[0];
  if(!w){ loadSwapWindows(true); return; }
  if(now < Date.parse(w.opens_at)){ msg.innerHTML = `<div class="msg err">This window has not opened yet. Use Remove window instead.</div>`; return; }
  const { error } = await sb.from("swap_windows").update({ closes_at: new Date(now - 1000).toISOString(), updated_at: new Date().toISOString() }).eq("lob", lob).eq("kind", kind);
  if(error){ msg.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
  msg.innerHTML = `<div class="msg good">Closed ${esc(lob)} ${k.noun}.</div>`;
  loadSwapWindows(true);
}
async function removeSwapWindow(kind){
  const k = WINDOW_KINDS[kind], p = k.prefix, lob = currentLob, msg = el(`#${p}Msg`);
  if(!confirm(`Remove the ${lob} ${k.title}?\n\n${lob} agents will not be able to ask for or accept ${k.noun} until you set a new one.`)) return;
  const { error } = await sb.from("swap_windows").delete().eq("lob", lob).eq("kind", kind);
  if(error){ msg.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
  el(`#${p}Open`).value = ""; el(`#${p}Close`).value = "";
  msg.innerHTML = `<div class="msg good">Removed the ${esc(lob)} ${k.title}.</div>`;
  loadSwapWindows(true);
}
async function swapApi(payload){
  const { data:{ session } } = await sb.auth.getSession();
  const r = await fetch("/api/swaps", { method:"POST", body:JSON.stringify(payload),
    headers:{ Authorization:`Bearer ${session.access_token}`, "Content-Type":"application/json" } });
  return { ok:r.ok, body: await r.json().catch(()=>({ error:`Request failed (${r.status})` })) };
}
// Swaps waiting for an admin, across every LOB: { lob: count }.
async function pendingSwapCounts(){
  const [{ data }, trades] = await Promise.all([
    sb.from("swap_requests").select("id,lob").eq("status", "pending_admin"),
    sb.from("shift_trades").select("id,lob").eq("status", "pending_admin"),
  ]);
  const counts = {};
  for(const r of [...(data || []), ...(trades.error ? [] : trades.data || [])]) counts[r.lob] = (counts[r.lob] || 0) + 1;
  return counts;
}
// Shows how many swaps are waiting (all LOBs) on the Swaps menu item.
async function markPendingSwaps(){
  const total = Object.values(await pendingSwapCounts()).reduce((a, b)=>a + b, 0);
  const btn = document.querySelector('#railNav button[data-t="swaps"]');
  if(!btn) return;
  btn.querySelector(".tab-badge")?.remove();
  if(total) btn.insertAdjacentHTML("beforeend", `<span class="tab-badge" title="${total} swap${total===1?"":"s"} waiting for approval">${total}</span>`);
}
async function loadAdminSwaps(){
  const pendingBox = el("#swPending"), otherBox = el("#swOther");
  // Oldest request first, so swaps are handled in the order agents asked for them.
  const { data, error } = await selectAll(()=>sb.from("swap_requests").select(
    "*, requester:agents!swap_requests_requester_id_fkey(name), partner:agents!swap_requests_partner_id_fkey(name)," +
    "requester_shift:shift_shells!swap_requests_requester_shift_id_fkey(*), partner_shift:shift_shells!swap_requests_partner_shift_id_fkey(*)")
    .eq("lob", currentLob), "created_at");
  if(error){ pendingBox.innerHTML = otherBox.innerHTML = `<div class="msg err">${esc(error.message)}</div>`; return; }
  const pending = data.filter(r=>r.status === "pending_admin"), others = data.filter(r=>r.status !== "pending_admin");

  pendingBox.innerHTML = pending.length ? pending.map((r, i)=>`
    <div class="swap-review" data-id="${r.id}">
      <div class="swap-order"><b>#${i + 1}</b> <span class="muted">Requested ${esc(fmtET(r.created_at))}</span></div>
      <div class="swap-pair"><b>${esc(r.requester?.name)}</b> <span class="muted">${esc(shellText(r.requester_shift))}</span>
        <span class="swap-arrow">&harr;</span><b>${esc(r.partner?.name)}</b> <span class="muted">${esc(shellText(r.partner_shift))}</span></div>
      ${r.give_date
        ? `<p class="swap-days"><b>Rest-day swap</b> &middot; ${esc(r.requester?.name)}: off ${esc(fmtDate(r.give_date))}, works ${esc(fmtDate(r.take_date))}
            &middot; ${esc(r.partner?.name)}: works ${esc(fmtDate(r.give_date))}, off ${esc(fmtDate(r.take_date))}${r.note ? ` &middot; &ldquo;${esc(r.note)}&rdquo;` : ""}</p>`
        : `<p class="muted">Asked for ${esc(fmtDate(r.start_date))}.${r.note ? ` &ldquo;${esc(r.note)}&rdquo;` : ""}</p>
           <div class="row">
             <div style="max-width:240px"><label>Day</label><input type="date" class="swDate" value="${r.start_date}" /></div>
           </div>`}
      <label>Note to the agents (optional)</label><input class="swNote" maxlength="300" />
      <div class="actions">
        <button class="ghost" data-act="preview">Preview changes</button>
        <button data-act="approve" disabled>Approve swap</button>
        <button class="danger" data-act="reject">Reject</button>
      </div>
      <div class="swMsg"></div><div class="swPreview"></div>
    </div>`).join("") : `No ${esc(currentLob)} day swaps are waiting for approval.<div id="swElsewhere"></div>`;
  if(!pending.length){
    // Swaps are listed per LOB, so point to any other LOB that has some waiting.
    const counts = await pendingSwapCounts(), lobs = Object.keys(counts).filter(l=>l !== currentLob).sort();
    const box = el("#swElsewhere");
    if(box && lobs.length){
      box.innerHTML = `<div class="msg warn" style="margin-top:10px">Waiting in other LOBs: ${lobs.map(l=>
        `<button class="small" data-go-lob="${esc(l)}" type="button">${esc(l)} (${counts[l]})</button>`).join(" ")}</div>`;
      box.querySelectorAll("button[data-go-lob]").forEach(b=>{
        b.onclick = async ()=>{
          if(!leaveUnsavedOk()) return;
          currentLob = b.dataset.goLob;
          try{ localStorage.setItem(LOB_KEY, currentLob); }catch{}
          await renderAdmin();
        };
      });
    }
  }
  markPendingSwaps();

  otherBox.innerHTML = others.length ? `<table><thead><tr><th>Requested</th><th>Dates</th><th>Agents</th><th>Status</th><th>Decided</th><th>Note</th></tr></thead><tbody>
    ${others.map(r=>`<tr><td>${esc(fmtET(r.created_at))}</td><td>${r.give_date ? `${esc(fmtDate(r.give_date))} &harr; ${esc(fmtDate(r.take_date))}` : esc(fmtRange(r.start_date, r.end_date))}</td>
      <td>${esc(r.requester?.name)} &harr; ${esc(r.partner?.name)}</td>
      <td>${swapPill(r.status, ({ pending_partner:`Waiting for ${r.partner?.name || "partner"}`, approved:"Approved", declined:"Declined by partner",
        cancelled:"Cancelled by requester", rejected:"Rejected" })[r.status] || r.status)}</td>
      <td>${r.decided_at ? `${esc(new Date(r.decided_at).toLocaleDateString("en-US", { timeZone:APP_TZ }))}<div class="muted">${esc(r.decided_by || "")}</div>` : ""}</td>
      <td>${esc(r.admin_note || r.note || "")}${r.result && r.result.moved != null ? `<div class="muted">${r.result.moved} events moved in Assembled</div>`
        : r.result && r.result.added != null ? `<div class="muted">${r.result.added} Shift Swap and break events added in Assembled</div>` : ""}${swapZohoStatus(r)}</td></tr>`).join("")}
    </tbody></table>` : "No other swaps yet.";
  otherBox.querySelectorAll("button[data-zoho-send]").forEach(b=>{
    b.onclick = async ()=>{
      if(!confirm("Send this swap to Zoho? Each agent gets a rest day and a work day for just those two dates (Only for this range).")) return;
      const box = b.closest("td").querySelector(".swZohoMsg");
      b.disabled = true; box.innerHTML = `<div class="msg warn">Sending to Zoho</div>`;
      const { ok, body } = await swapApi({ action:"zoho", id: Number(b.dataset.zohoSend) });
      if(!ok){ b.disabled = false; box.innerHTML = `<div class="msg err">${esc(body.error)}</div>`; return; }
      await loadAdminSwaps();
    };
  });

  pendingBox.querySelectorAll(".swap-review").forEach(card=>{
    const id = Number(card.dataset.id), msg = card.querySelector(".swMsg"), out = card.querySelector(".swPreview");
    const approveBtn = card.querySelector('[data-act="approve"]');
    const dates = () => card.querySelector(".swDate") ? { date: card.querySelector(".swDate").value } : {};
    let previewed = null;
    card.querySelectorAll(".swDate").forEach(i=>{ i.onchange = ()=>{ previewed = null; approveBtn.disabled = true; out.innerHTML = ""; msg.innerHTML = ""; }; });
    const busy = on => card.querySelectorAll("button").forEach(b=>{ b.disabled = on || (b === approveBtn && !previewed); });

    card.querySelector('[data-act="preview"]').onclick = async ()=>{
      const d = dates();
      if(card.querySelector(".swDate") && !d.date){ msg.innerHTML = `<div class="msg err">Pick the day to swap.</div>`; return; }
      busy(true); msg.innerHTML = `<div class="msg warn">Checking Assembled</div>`;
      const { ok, body } = await swapApi({ action:"preview", id, ...d });
      previewed = ok && !body.issues.length ? JSON.stringify(d) : null;
      busy(false);
      if(!ok){ msg.innerHTML = `<div class="msg err">${esc(body.error)}</div>`; return; }
      msg.innerHTML = body.issues.length
        ? `<div class="msg err">This swap cannot be approved yet:<br>${body.issues.map(esc).join("<br>")}</div>`
        : `<div class="msg good">Preview only, nothing has changed yet. Approving changes both agents' schedules in Assembled as shown below. Check it, then click Approve swap.</div>`;
      out.innerHTML = renderSwapPreview(body);
    };
    approveBtn.onclick = async ()=>{
      const d = dates();
      if(previewed !== JSON.stringify(d)) return;
      if(!confirm(`Approve this swap? This changes both agents' schedules in Assembled straight away.`)) return;
      busy(true); msg.innerHTML = `<div class="msg warn">Updating Assembled</div>`;
      const { ok, body } = await swapApi({ action:"approve", id, ...d, note: card.querySelector(".swNote").value });
      busy(false);
      if(!ok){ msg.innerHTML = `<div class="msg err">${esc(body.error)}${(body.issues||[]).length ? "<br>" + body.issues.map(esc).join("<br>") : ""}</div>`; return; }
      await loadAdminSwaps();
      const zr = body.zoho && body.zoho.result;
      el("#swPending").insertAdjacentHTML("afterbegin", `<div class="msg good">Approved. ${body.restDay
        ? `Both agents' days are updated in Assembled: ${esc(fmtDate(body.giveDate))} and ${esc(fmtDate(body.takeDate))}, as Shift Swap.`
        : `Both agents' ${esc(fmtDate(body.date))} is updated in Assembled as Shift Swap.`}${zr && zr.every(x=>x.ok) ? " Zoho is updated for both." : ""}</div>
        ${zr && zr.some(x=>!x.ok) ? `<div class="msg warn">Zoho was not updated for ${zr.filter(x=>!x.ok).map(x=>`${esc(x.name)} (${esc(x.error)})`).join("; ")}. Update their schedule in Zoho by hand.</div>` : ""}
        ${body.restDay && !zr ? `<div class="msg warn">Zoho was not updated${body.zoho && body.zoho.off ? `: ${esc(body.zoho.off)}` : body.zoho && body.zoho.error ? `: ${esc(body.zoho.error)}` : body.zoho && !body.zoho.sendingOn ? ": sending to Zoho is off" : ""}. Update both schedules in Zoho by hand.</div>` : ""}`);
    };
    card.querySelector('[data-act="reject"]').onclick = async ()=>{
      if(!confirm("Reject this swap? Nothing changes in Assembled.")) return;
      busy(true);
      const { ok, body } = await swapApi({ action:"reject", id, note: card.querySelector(".swNote").value });
      busy(false);
      if(!ok){ msg.innerHTML = `<div class="msg err">${esc(body.error)}</div>`; return; }
      await loadAdminSwaps();
      el("#swPending").insertAdjacentHTML("afterbegin", `<div class="msg good">Swap rejected.</div>`);
    };
  });
}
// What one day swap does in Assembled: for each agent, the day that is removed and the day
// they get instead (the partner's day, with the work as Shift Swap and breaks and lunch kept).
function renderSwapPreview(p){
  const time = t => new Date(t * 1000).toLocaleTimeString("en-US", { hour:"2-digit", minute:"2-digit", timeZone:APP_TZ });
  const day = events => events.length
    ? `<b>${time(events[0].start)} to ${time(Math.max(...events.map(e=>e.end)))}</b>
       <div class="muted">${events.map(e=>`${esc(e.type)} ${time(e.start)}`).join(" &middot; ")}</div>`
    : `<span class="muted">Day off</span>`;
  const hours = events => { const s = events.filter(e=>!/break|lunch/i.test(e.type)).reduce((n, e)=>n + (e.end - e.start), 0) / 3600; return s ? ` <span class="muted">(${+s.toFixed(2)} h worked)</span>` : ""; };
  const label = (side, which) => p.restDay ? `${which === "removed" ? "Off" : "Works"} ${esc(fmtDate(side[which === "removed" ? "removedDate" : "addedDate"]))}` : "";
  return `<table><thead><tr><th>${p.restDay ? "Rest-day swap" : esc(fmtDate(p.date))}</th><th>Removed from Assembled</th><th>Gets instead</th></tr></thead><tbody>
    ${[[p.requester, p.a], [p.partner, p.b]].map(([who, side])=>`<tr><td><b>${esc(who.name)}</b></td>
      <td>${p.restDay ? `<div class="muted">${label(side, "removed")}</div>` : ""}${day(side.removed)}${hours(side.removed)}</td>
      <td>${p.restDay ? `<div class="muted">${label(side, "added")}</div>` : ""}${day(side.added)}${hours(side.added)}</td></tr>`).join("")}
    </tbody></table><p class="muted">Times are in ET.${p.restDay ? " On the day they pick up, each starts at the partner's usual start time and works their own length, breaks and lunch." : ""}</p>${swapZohoNote(p.zoho)}`;
}
// What approving will do in Zoho (rest-day swaps): who gets their two one-day records, or why not.
// Zoho status for an approved rest-day swap in the list, with a Send to Zoho button when it isn't done.
function swapZohoStatus(r){
  if(r.status !== "approved" || !r.give_date || !r.result) return "";
  // Only swaps where sending to Zoho was tried (older swaps were approved before the Zoho link).
  const z = Array.isArray(r.result.zoho) ? r.result.zoho : [];
  if(!z.length) return "";
  const failed = z.filter(x=>!x.ok);
  if(!failed.length) return `<div class="muted">Zoho updated for ${z.map(x=>esc(x.zohoName || x.name)).join(" and ")}</div>`;
  // Errors saved before Zoho's messages were tidied are raw JSON; show just the form's message.
  const tidy = e => { const m = [...String(e || "").matchAll(/alert_message\\?":\[\\?"([^"\\]+)/g)].map(x=>x[1]); return m.length ? `Zoho: ${[...new Set(m)].join("; ")}` : String(e || ""); };
  return `<div class="msg warn" style="margin-top:6px">Zoho was not updated for ${failed.map(x=>`${esc(x.name)} (${esc(tidy(x.error))})`).join("; ")}.
    <button class="small" type="button" data-zoho-send="${r.id}">Send to Zoho</button></div><div class="swZohoMsg"></div>`;
}
function swapZohoNote(z){
  if(!z) return "";
  if(z.off) return `<p class="muted">Zoho: not updated. ${esc(z.off)}</p>`;
  if(z.error) return `<div class="msg warn">Zoho could not be checked (${esc(z.error)}). Approving still updates Assembled; update Zoho by hand.</div>`;
  if(!z.sendingOn) return `<p class="muted">Zoho: sending is turned off, so only Assembled is updated.</p>`;
  const ok = z.people.filter(x=>!x.problems.length), bad = z.people.filter(x=>x.problems.length);
  return `<div class="msg ${bad.length ? "warn" : "good"}">Zoho: approving also updates ${ok.length ? ok.map(x=>`<b>${esc(x.zohoName)}</b>`).join(" and ") : "nobody"}, with a rest day and a work day for just those two dates (Only for this range).${bad.length ? ` Not ${bad.map(x=>`${esc(x.name)} (${esc(x.problems.join("; "))})`).join("; ")}: update them in Zoho by hand.` : ""}</div>`;
}

boot();
