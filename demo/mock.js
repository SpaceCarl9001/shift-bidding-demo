// Browser demo backend. Stands in for Supabase (tables, database functions, sign-in), Assembled and
// Zoho, so the real app (public/app.js) and the real server code (api/*.js and lib/*.js, packed into
// demo/lib-bundle.js) run on sample data. Everything lives in this browser's localStorage; nothing is
// sent anywhere.
//   - window.supabase: the Supabase client the app uses, with the row-level security rules, triggers
//     and database functions of supabase/*.sql.
//   - /api/*: the real handlers from api/*.js, given a fetch that answers Supabase's REST API (as the
//     service role), Assembled's API and Zoho's API from the sample data. Only config, setup-account,
//     accounts and keepalive, which manage Supabase logins, are small stand-ins written here.
(function () {
  const KEY = "shiftBiddingDemo.db.v1";
  const VERSION = 2, STALE_MS = 2 * 24 * 3600e3;    // sample data older than two days is made again, so dates stay current
  const lib = window.DemoLib;
  const { schedule, coaching } = lib;
  const clone = x => x == null ? x : JSON.parse(JSON.stringify(x));
  const nowIso = () => new Date().toISOString();
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  let db = null;
  try { db = JSON.parse(localStorage.getItem(KEY) || "null"); } catch { db = null; }
  if (!db || db.version !== VERSION || !(Date.now() - Date.parse(db.seededAt) < STALE_MS)) db = window.DemoSeed();
  let dirty = true;
  const save = () => { if (!dirty) return; dirty = false; try { localStorage.setItem(KEY, JSON.stringify(db)); } catch { /* private window: this visit only */ } };
  save();
  window.DemoDB = { get: () => db, reset() { try { localStorage.removeItem(KEY); } catch {} } };

  // ---- table rules -------------------------------------------------------------------------
  const T = name => (db.tables[name] ||= []);
  const AUTO_ID = ["agents", "shift_shells", "bid_windows", "bids2", "assignments", "swap_requests", "shift_trades", "coaches", "rta_requests"];
  const KEYS = { admins: ["email"], manual_assignments: ["agent_id"], published_results: ["lob"], swap_windows: ["lob", "kind"],
    coach_assignments: ["agent_id"], coach_lob_settings: ["lob"], previous_assignments: ["agent_id"], rta_people: ["agent_id"],
    rta_day_changes: ["agent_id", "date"], app_settings: ["key"], break_settings: ["lob"], zoho_names: ["agent_id"] };
  const UNIQUE = { agents: [["email"]] };
  const keyOf = table => KEYS[table] || ["id"];
  const REL = {
    assignments: { agent_id: "agents", shift_id: "shift_shells" }, bids2: { agent_id: "agents", shift_id: "shift_shells" },
    manual_assignments: { agent_id: "agents", shift_id: "shift_shells" }, previous_assignments: { agent_id: "agents", shift_id: "shift_shells" },
    shift_trades: { requester_id: "agents", partner_id: "agents", requester_shift_id: "shift_shells", partner_shift_id: "shift_shells" },
    swap_requests: { requester_id: "agents", partner_id: "agents", requester_shift_id: "shift_shells", partner_shift_id: "shift_shells" },
    coach_assignments: { agent_id: "agents", coach_id: "coaches" }, coaches: { agent_id: "agents" },
    rta_people: { agent_id: "agents", shift_id: "shift_shells" }, rta_day_changes: { agent_id: "agents" }, rta_requests: { agent_id: "agents" },
    zoho_names: { agent_id: "agents" },
  };
  const ALL_PERMS = ["roster", "shells", "windows", "assign", "swaps", "push", "manual", "admins", "rta"];
  const STANDARD = ["roster", "shells", "windows", "assign", "swaps", "push"];
  const RTA_KINDS = ["RD", "VL", "HDVL", "A", "RDOT", "HDRDOT", "HOURS"];
  const DEFAULTS = {
    agents: () => ({ excluded: false, accommodation: false, accommodation_tier: null, rank: null, lob_locked: false, bid_submitted_at: null, assembled_id: null, assembled_agent_id: null }),
    shift_shells: () => ({ seats: 1, set_name: null, schedule: null, archived_at: null }),
    bid_windows: () => ({ require_full_ranking: true }),
    assignments: () => ({ run_at: nowIso(), pushed_at: null, push_error: null }),
    admins: () => ({ permissions: [...STANDARD] }),
    manual_assignments: () => ({ assigned_by: me(), assigned_at: nowIso() }),
    published_results: () => ({ published_at: nowIso(), published_by: me() }),
    swap_requests: () => ({ status: "pending_partner", created_at: nowIso(), note: null, admin_note: null, partner_responded_at: null, decided_at: null, decided_by: null, result: null, give_date: null, take_date: null }),
    shift_trades: () => ({ status: "pending_partner", created_at: nowIso(), note: null, admin_note: null, partner_responded_at: null, decided_at: null, decided_by: null, auto_declined: false, start_date: null, result: null }),
    swap_windows: () => ({ kind: "trade", updated_at: nowIso() }),
    coaches: () => ({ timezone: "America/New_York", created_at: nowIso(), agent_id: null, assembled_team_id: null }),
    coach_assignments: () => ({ overlap_minutes: null, saved_at: nowIso(), saved_by: me(), synced_at: null }),
    coach_lob_settings: () => ({ coach_count: null, updated_at: nowIso(), coaches_published_at: null, coaches_published_by: null }),
    previous_assignments: () => ({ pushed_at: null, archived_at: nowIso() }),
    rta_people: () => ({ role: null, sort_order: null, shift_id: null, updated_at: nowIso() }),
    rta_day_changes: () => ({ kind: null, start_local: null, end_local: null, note: null, updated_by: me(), updated_at: nowIso() }),
    rta_requests: () => ({ status: "pending", requested_by: me(), requested_at: nowIso(), decided_by: null, decided_at: null, decision_note: null, start_local: null, end_local: null, note: null }),
    break_settings: () => ({ channels: [], sl_target: 0.8, sl_seconds: 60, updated_at: nowIso(), updated_by: me() }),
    zoho_names: () => ({ saved_at: nowIso(), saved_by: me() }),
  };
  // Who may change each table (the row-level security policies in supabase/*.sql). null: nobody
  // writes it directly (only database functions and the server do).
  const WRITE_PERM = { agents: "roster", shift_shells: "shells", bid_windows: "windows", bids2: ["windows", "shells"], assignments: "assign",
    admins: "admins", manual_assignments: "manual", published_results: "assign", swap_requests: "swaps", shift_trades: "swaps",
    swap_windows: "windows", coaches: "roster", coach_assignments: "roster", coach_lob_settings: "roster",
    rta_people: "rta", rta_day_changes: "rta", rta_requests: null, previous_assignments: null, app_settings: "admins",
    break_settings: "push", zoho_names: "push" };
  // Who may read the newer tables (everything else is readable to signed-in users here, as the app only asks for what it may see).
  const READ_RULE = { rta_people: () => isAdmin(), rta_day_changes: () => isAdmin(), previous_assignments: () => isAdmin(), app_settings: () => isAdmin(),
    break_settings: () => isAdmin(), zoho_names: () => isAdmin(), rta_requests: r => isAdmin() || r.requested_by === me() };
  const nextId = table => { db.seq[table] = Math.max(db.seq[table] || 0, ...T(table).map(r => Number(r.id) || 0)) + 1; return db.seq[table]; };

  // ---- who is signed in --------------------------------------------------------------------
  // The server (api/*.js) talks to the database as the service role: no row-level security, and no
  // signed-in email inside the database (auth.jwt() is empty), like Supabase.
  let serviceMode = false;
  const asService = fn => { const was = serviceMode; serviceMode = true; try { return fn(); } finally { serviceMode = was; } };
  const signedIn = () => (db.user || "").toLowerCase() || null;
  const me = () => serviceMode ? null : signedIn();
  const adminRow = () => T("admins").find(a => a.email === me());
  const isAdmin = () => !!adminRow();
  const hasPerm = p => !!adminRow() && (adminRow().permissions || []).includes(p);
  const myAgent = () => T("agents").find(a => a.email === me());
  const myLob = () => { const a = myAgent(); return a && !a.excluded ? a.lob : null; };

  class DbError extends Error { constructor(message, code) { super(message); this.code = code || "P0001"; } }
  const fail = (message, code) => { throw new DbError(message, code); };
  const rls = table => fail(`new row violates row-level security policy for table "${table}"`, "42501");

  // ---- PostgREST-style filters, selects and embedding -----------------------------------------
  const same = (a, b) => a == null || b == null ? a == b : String(a) === String(b);
  const cmp = (a, b) => typeof a === "number" && typeof b === "number" ? a - b : String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
  const likeRe = pattern => new RegExp("^" + String(pattern).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/[*%]/g, ".*") + "$", "i");
  const splitTop = str => {
    const out = []; let depth = 0, cur = "", quoted = false;
    for (const ch of str) {
      if (ch === '"') quoted = !quoted;
      if (!quoted && ch === "(") depth++;
      if (!quoted && ch === ")") depth--;
      if (ch === "," && depth === 0 && !quoted) { out.push(cur.trim()); cur = ""; } else cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  };
  const parseSelect = str => splitTop(String(str || "*")).map(item => {
    const m = item.match(/^(?:(\w+):)?(\w+)(?:!(\w+))?\((.*)\)$/s);
    if (m) return { embed: true, alias: m[1] || m[2], table: m[2], fk: m[3] === "inner" ? undefined : m[3], inner: m[3] === "inner", cols: parseSelect(m[4]) };
    return item === "*" ? { all: true } : { col: item.trim() };
  });
  // The column of `table` that points at `target` (through a named foreign key when given).
  const relCol = (table, target, fk) => {
    const rel = REL[table] || {};
    return fk ? fk.replace(`${table}_`, "").replace(/_fkey$/, "") : Object.keys(rel).find(c => rel[c] === target);
  };
  function project(table, row, items) {
    const out = items.some(i => i.all) ? clone(row) : {};
    for (const it of items) {
      if (it.col) out[it.col] = clone(row[it.col]);
      if (!it.embed) continue;
      const col = relCol(table, it.table, it.fk);
      const target = col && row[col] != null ? T(it.table).find(r => same(r.id, row[col])) : null;
      out[it.alias] = target ? project(it.table, target, it.cols) : null;
    }
    return out;
  }
  const inList = value => Array.isArray(value) ? value : splitTop(String(value).replace(/^\(|\)$/g, "")).map(v => v.replace(/^"(.*)"$/s, "$1"));
  const opTest = (op, value) => {
    switch (op) {
      case "eq": return v => same(v, value);
      case "neq": return v => !same(v, value);
      case "gt": return v => v != null && cmp(v, value) > 0;
      case "gte": return v => v != null && cmp(v, value) >= 0;
      case "lt": return v => v != null && cmp(v, value) < 0;
      case "lte": return v => v != null && cmp(v, value) <= 0;
      case "like": case "ilike": { const re = likeRe(value); return v => v != null && re.test(String(v)); }
      case "is": return v => value === null || value === "null" ? v == null : String(v) === String(value);
      case "in": { const list = inList(value); return v => list.some(x => same(v, x)); }
      default: throw new DbError(`demo database: unsupported filter "${op}"`);
    }
  };

  class Query {
    constructor(table) { Object.assign(this, { table, op: "select", items: parseSelect("*"), filters: [], orders: [], from: 0, to: Infinity, one: null, head: false, count: null, payload: null, opts: {}, returning: null }); }
    select(cols = "*", opts = {}) {
      if (this.op === "select") { this.items = parseSelect(cols); this.head = !!opts.head; this.count = opts.count || null; }
      else this.returning = parseSelect(cols);
      return this;
    }
    insert(rows, opts = {}) { this.op = "insert"; this.payload = rows; this.opts = opts; return this; }
    upsert(rows, opts = {}) { this.op = "upsert"; this.payload = rows; this.opts = opts; return this; }
    update(patch) { this.op = "update"; this.payload = patch; return this; }
    delete() { this.op = "delete"; return this; }
    // A column, or a column of an embedded table ("agents.lob").
    value(row, col) {
      if (!col.includes(".")) return row[col];
      const [rel, sub] = col.split(".");
      const it = this.items.find(i => i.embed && (i.alias === rel || i.table === rel));
      const target = T(it ? it.table : rel), c = relCol(this.table, it ? it.table : rel, it && it.fk);
      const hit = c && row[c] != null ? target.find(r => same(r.id, row[c])) : null;
      return hit ? hit[sub] : undefined;
    }
    filter(col, op, value) { const test = opTest(op, value); this.filters.push(r => test(this.value(r, col))); return this; }
    eq(c, v) { return this.filter(c, "eq", v); } neq(c, v) { return this.filter(c, "neq", v); }
    gt(c, v) { return this.filter(c, "gt", v); } gte(c, v) { return this.filter(c, "gte", v); }
    lt(c, v) { return this.filter(c, "lt", v); } lte(c, v) { return this.filter(c, "lte", v); }
    like(c, v) { return this.filter(c, "like", v); } ilike(c, v) { return this.filter(c, "ilike", v); }
    is(c, v) { return this.filter(c, "is", v); } in(c, v) { return this.filter(c, "in", v); }
    match(obj) { for (const [c, v] of Object.entries(obj)) this.eq(c, v); return this; }
    not(col, op, value) { const test = opTest(op, value); this.filters.push(r => !test(this.value(r, col))); return this; }
    or(expr) {
      const parts = splitTop(String(expr).replace(/^\((.*)\)$/s, "$1")).map(p => { const [col, op, ...rest] = p.split("."); return { col, test: opTest(op, rest.join(".")) }; });
      this.filters.push(r => parts.some(p => p.test(this.value(r, p.col))));
      return this;
    }
    order(col, { ascending = true, nullsFirst } = {}) { this.orders.push({ col, ascending, nullsFirst: nullsFirst ?? !ascending }); return this; }
    range(a, b) { this.from = a; this.to = b; return this; }
    limit(n) { this.to = this.from + n - 1; return this; }
    single() { this.one = "single"; return this; }
    maybeSingle() { this.one = "maybe"; return this; }
    then(resolve, reject) { return run(() => this.exec()).then(resolve, reject); }
    matching() {
      const readable = !serviceMode && READ_RULE[this.table];
      const inner = this.items.filter(i => i.embed && i.inner);
      return T(this.table).filter(r => (!readable || readable(r)) && this.filters.every(f => f(r))
        && inner.every(i => { const c = relCol(this.table, i.table, i.fk); return c && r[c] != null && T(i.table).some(x => same(x.id, r[c])); }));
    }
    exec() {
      const out = rows => {
        let data = rows;
        for (const o of [...this.orders].reverse()) {
          data = [...data].sort((a, b) => {
            const x = a[o.col], y = b[o.col];
            if (x == null || y == null) return x == y ? 0 : (x == null) === o.nullsFirst ? -1 : 1;
            return o.ascending ? cmp(x, y) : cmp(y, x);
          });
        }
        const count = data.length;
        data = data.slice(this.from, this.to + 1);
        if (this.head) return { data: null, count };
        if (this.one) {
          if (data.length > 1 || (this.one === "single" && !data.length)) fail("JSON object requested, multiple (or no) rows returned", "PGRST116");
          return { data: data[0] || null, count };
        }
        return { data, count: this.count ? count : null };
      };
      if (this.op === "select") {
        const rows = this.matching();
        // Sort on the stored rows (an order column may not be selected), then project.
        const sorted = out(rows);
        if (sorted.data == null) return sorted;
        const proj = r => project(this.table, r, this.items);
        return { ...sorted, data: Array.isArray(sorted.data) ? sorted.data.map(proj) : proj(sorted.data) };
      }
      const changed = mutate(this);
      return this.returning ? out(changed.map(r => project(this.table, r, this.returning))) : { data: null, count: null };
    }
  }

  // ---- writes, with the database's triggers and constraints ------------------------------------
  function checkWrite(table) {
    if (serviceMode) return;
    if (!me()) rls(table);
    const p = WRITE_PERM[table];
    if (!p || !(Array.isArray(p) ? p.some(hasPerm) : hasPerm(p))) rls(table);
  }
  function conflict(table, row, ignore) {
    const sets = [keyOf(table), ...(UNIQUE[table] || [])];
    for (const cols of sets) {
      const hit = T(table).find(r => r !== ignore && cols.every(c => same(r[c], row[c])));
      if (hit) fail(`duplicate key value violates unique constraint "${table}_${cols.join("_")}_key"`, "23505");
    }
  }
  const agentById = id => T("agents").find(a => same(a.id, id));
  const shellById = id => T("shift_shells").find(s => same(s.id, id));
  // The RTA group's lock (rta_guard in supabase/rta.sql): rows of the RTA group change only for "rta" admins.
  const RTA_MODE = { agents: "lob", shift_shells: "lob", bid_windows: "lob", published_results: "lob", swap_windows: "lob", break_settings: "lob",
    coaches: "lob", coach_lob_settings: "lob", shift_trades: "lob", swap_requests: "lob", previous_assignments: "lob",
    assignments: "agent_shell", manual_assignments: "agent_shell", bids2: "agent_shell", coach_assignments: "agent" };
  const RTA_LOCKED = "Only admins with the RTA permission can change the RTA group.";
  const rtaWriteOk = () => serviceMode || hasPerm("rta");
  const rtaLobGuard = (...lobs) => { if (lobs.includes("RTA") && !rtaWriteOk()) fail(RTA_LOCKED, "42501"); };
  function rtaGuard(table, op, row, old) {
    const mode = RTA_MODE[table];
    if (!mode || rtaWriteOk()) return;
    const rows = [old, row].filter(Boolean);
    const touch = rows.some(x => mode === "lob" ? x.lob === "RTA"
      : (agentById(x.agent_id) || {}).lob === "RTA" || (mode === "agent_shell" && (shellById(x.shift_id) || {}).lob === "RTA"));
    if (!touch) return;
    if (table === "bids2" && me() && rows.every(x => (agentById(x.agent_id) || {}).email === me())) return;
    if (table === "agents" && op === "update" && me() && old.email === me()) {
      const { bid_submitted_at: _a, ...n } = row, { bid_submitted_at: _b, ...o } = old;
      if (JSON.stringify(n) === JSON.stringify(o)) return;
    }
    fail(RTA_LOCKED, "42501");
  }
  function beforeWrite(table, op, row, old) {
    rtaGuard(table, op, row, old);
    if (table === "admins") {
      if (op !== "delete") {
        row.email = String(row.email || "").trim().toLowerCase();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(row.email)) fail("That is not a valid email address.");
        if ((row.permissions || []).some(p => !ALL_PERMS.includes(p))) fail('new row for relation "admins" violates check constraint "admins_known_permissions"', "23514");
      }
      const had = op !== "insert" && (old.permissions || []).includes("rta"), has = op !== "delete" && (row.permissions || []).includes("rta");
      if ((had !== has || (op === "update" && had && old.email !== row.email)) && !rtaWriteOk()) fail("Only admins with the RTA permission can give or take it.", "42501");
      if (op === "update" && me() && old.email === me() && had && !has) fail("You cannot take away your own RTA permission.");
      if (op === "delete" && old.email === me()) fail("You cannot remove yourself as an admin.");
      if (op === "update" && old.email === me() && !(row.permissions || []).includes("admins")) fail("You cannot take away your own right to manage admins.");
    }
    if (table === "manual_assignments" && op !== "delete") {
      const agent = agentById(row.agent_id), shell = shellById(row.shift_id);
      if (!shell) fail("That shift shell does not exist.");
      if (shell.archived_at) fail("That shell is from an earlier bid. Pick one of the current shells.");
      if ((agent && agent.lob) !== shell.lob) fail(`That shell is in ${shell.lob}, but this agent is in ${agent && agent.lob}.`);
      const used = T("manual_assignments").filter(m => same(m.shift_id, row.shift_id) && !same(m.agent_id, row.agent_id)).length;
      if (used >= shell.seats) fail(`All ${shell.seats} seat(s) on that shell are already manually assigned.`);
      row.assigned_by = me(); row.assigned_at = nowIso();
    }
    if (table === "rta_day_changes" && op !== "delete") {
      if (row.kind != null && !RTA_KINDS.includes(row.kind)) fail('new row for relation "rta_day_changes" violates check constraint "rta_day_changes_kind_check"', "23514");
      if (row.kind == null && !String(row.note || "").trim()) fail('new row for relation "rta_day_changes" violates check constraint "rta_day_changes_kind_or_note"', "23514");
    }
    if (table === "swap_windows" && op !== "insert" && old.kind === "trade") expireClosedTrades();
    if (table === "swap_windows" && op !== "delete" && !(Date.parse(row.closes_at) > Date.parse(row.opens_at))) {
      fail('new row for relation "swap_windows" violates check constraint "swap_window_closes_after_opens"', "23514");
    }
  }
  function onDelete(table, row) {
    if (table === "shift_shells") {
      for (const ref of ["bids2", "assignments", "manual_assignments", "previous_assignments", "rta_people"]) {
        if (T(ref).some(r => same(r.shift_id, row.id))) {
          fail(`update or delete on table "shift_shells" violates foreign key constraint "${ref}_shift_id_fkey" on table "${ref}"`, "23503");
        }
      }
      for (const ref of ["swap_requests", "shift_trades"]) for (const r of T(ref)) {
        if (same(r.requester_shift_id, row.id)) r.requester_shift_id = null;
        if (same(r.partner_shift_id, row.id)) r.partner_shift_id = null;
      }
    }
    if (table === "coaches") db.tables.coach_assignments = T("coach_assignments").filter(r => !same(r.coach_id, row.id));
    if (table === "agents") {
      for (const ref of ["swap_requests", "shift_trades"]) db.tables[ref] = T(ref).filter(r => !same(r.requester_id, row.id) && !same(r.partner_id, row.id));
      for (const ref of ["manual_assignments", "coach_assignments", "previous_assignments", "rta_people", "rta_day_changes", "rta_requests", "zoho_names"]) {
        db.tables[ref] = T(ref).filter(r => !same(r.agent_id, row.id));
      }
      for (const c of T("coaches")) if (same(c.agent_id, row.id)) c.agent_id = null;
    }
  }
  function insertRow(table, given) {
    const row = { ...(DEFAULTS[table] ? DEFAULTS[table]() : {}), ...clone(given) };
    if (AUTO_ID.includes(table) && row.id == null) row.id = nextId(table);
    beforeWrite(table, "insert", row);
    conflict(table, row);
    T(table).push(row);
    dirty = true;
    return row;
  }
  function mutate(q) {
    const table = q.table;
    checkWrite(table);
    dirty = true;
    const list = q.payload == null ? [] : Array.isArray(q.payload) ? q.payload : [q.payload];
    let changed = [];
    if (q.op === "insert") changed = list.map(r => insertRow(table, r));
    if (q.op === "upsert") {
      const cols = q.opts.onConflict ? q.opts.onConflict.split(",").map(s => s.trim()) : keyOf(table);
      for (const given of list) {
        const hit = T(table).find(r => cols.every(c => same(r[c], given[c])));
        if (!hit) { changed.push(insertRow(table, given)); continue; }
        const next = { ...hit, ...clone(given) };
        beforeWrite(table, "update", next, hit);
        conflict(table, next, hit);
        Object.assign(hit, next); changed.push(hit);
      }
    }
    if (q.op === "update") {
      for (const hit of q.matching()) {
        const next = { ...hit, ...clone(q.payload) };
        beforeWrite(table, "update", next, hit);
        conflict(table, next, hit);
        Object.assign(hit, next); changed.push(hit);
      }
    }
    if (q.op === "delete") {
      changed = q.matching();
      for (const row of changed) { beforeWrite(table, "delete", null, row); onDelete(table, row); }
      const gone = new Set(changed);
      db.tables[table] = T(table).filter(r => !gone.has(r));
    }
    if (table === "swap_windows") expireClosedTrades();
    return changed;
  }

  // Every request is all-or-nothing, like a database transaction, and takes a moment like a real one.
  async function run(fn) {
    await sleep(30);
    const before = JSON.stringify(db.tables);
    try { const result = fn(); save(); return { error: null, status: 200, ...result }; }
    catch (err) {
      db.tables = JSON.parse(before);
      if (!(err instanceof DbError)) console.error(err);
      return { data: null, count: null, error: { message: err.message, code: err.code || "500", details: null, hint: null } };
    }
  }

  // ---- database functions (supabase/*.sql) ----------------------------------------------------
  const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const between = (w, t = Date.now()) => !!w && t >= Date.parse(w.opens_at) && t <= Date.parse(w.closes_at);
  const lobPublished = lob => T("published_results").some(p => p.lob === lob);
  const noSet = s => { if (!s) return null; const { set_name: _s, ...rest } = s; return clone(rest); };
  const assignmentOf = agentId => T("assignments").find(x => same(x.agent_id, agentId));
  const window_ = (lob, kind) => T("swap_windows").find(w => w.lob === lob && w.kind === kind);
  const myTradingOpen = () => !!myLob() && between(window_(myLob(), "trade"));
  const shellWorks = (days, date) => String(days || "").replace(/ /g, "").split(",").includes(String(new Date(`${date}T00:00:00Z`).getUTCDay()));
  const fmtDay = date => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "2-digit", timeZone: "UTC" }).replace(",", "");
  const setting = key => { const r = T("app_settings").find(s => s.key === key); try { return r ? JSON.parse(r.value) : null; } catch { return null; } };
  const putSetting = (key, value) => { const r = T("app_settings").find(s => s.key === key); if (r) r.value = value; else T("app_settings").push({ key, value }); };
  // new-bid.sql: the shift an agent works now, and whether it is in Assembled.
  function currentShiftId(agentId) {
    const mine = T("assignments").filter(x => same(x.agent_id, agentId));
    const pushed = mine.filter(x => x.pushed_at).sort((a, b) => cmp(b.pushed_at, a.pushed_at));
    if (pushed.length) return pushed[0].shift_id;
    const kept = T("previous_assignments").find(p => same(p.agent_id, agentId));
    if (kept) return kept.shift_id;
    const first = [...mine].sort((a, b) => a.id - b.id)[0];
    return first ? first.shift_id : null;
  }
  const currentShiftPushed = id => T("assignments").some(x => same(x.agent_id, id) && x.pushed_at) || T("previous_assignments").some(p => same(p.agent_id, id));
  const lobInNewBid = lob => T("previous_assignments").some(p => (agentById(p.agent_id) || {}).lob === lob);
  const daySwapsLive = lob => lobPublished(lob) || lobInNewBid(lob);
  const kept = id => T("previous_assignments").some(p => same(p.agent_id, id));
  // coach-pools.sql: the LOB whose coaches cover a LOB, and its pool.
  const coachHost = lob => { const s = setting("lob_coaching") || {}; const f = Object.entries(s).find(([, v]) => v && Array.isArray(v.with) && v.with.includes(lob)); return f ? f[0] : lob; };
  const coachPool = lob => { const h = coachHost(lob), s = setting("lob_coaching") || {}; const w = s[h] && Array.isArray(s[h].with) ? s[h].with : []; return [h, ...w.filter(l => l !== h)]; };
  const coachesPublished = lob => T("coach_lob_settings").some(s => s.lob === lob && s.coaches_published_at);
  function expireClosedTrades() {
    let n = 0;
    for (const t of T("shift_trades")) {
      if (t.status === "pending_partner" && !between(window_(t.lob, "trade"))) { t.status = "declined"; t.auto_declined = true; t.partner_responded_at = nowIso(); n++; }
    }
    return n;
  }
  const signedInAgent = () => {
    const a = myAgent();
    if (!a) fail("Your login is not linked to an agent record.");
    if (a.excluded) fail("You are not part of this shift bid.");
    return a;
  };
  const needPerm = (p, message) => { if (!hasPerm(p)) fail(message, "42501"); };
  const board = (rows, meId) => rows.map(r => {
    const q = agentById(r.requester_id), p = agentById(r.partner_id), mine = same(r.requester_id, meId);
    const rs = noSet(shellById(r.requester_shift_id)), ps = noSet(shellById(r.partner_shift_id));
    return { ...r, mine, other_name: mine ? p && p.name : q && q.name, my_shift: mine ? rs : ps, their_shift: mine ? ps : rs };
  }).sort((a, b) => cmp(b.created_at, a.created_at));
  const waitingFor = (rows, id) => rows.some(r => ["pending_partner", "pending_admin"].includes(r.status) && (same(r.requester_id, id) || same(r.partner_id, id)));
  const swapStillToCome = id => T("swap_requests").some(r => r.status === "approved" && (same(r.requester_id, id) || same(r.partner_id, id))
    && [r.give_date || r.end_date, r.take_date || r.end_date].sort()[1] >= today());

  const RPC = {
    my_permissions: () => adminRow() ? [...adminRow().permissions] : null,
    can_assign_manually: () => hasPerm("manual"),
    my_shift_shells: () => T("shift_shells").filter(s => s.lob === myLob() && !s.archived_at).sort((a, b) => a.id - b.id).map(noSet),
    replace_assignments({ p_agent_ids, p_rows }) {
      needPerm("assign", "You do not have permission to run auto assign.");
      const ids = new Set((p_agent_ids || []).map(String));
      const touched = [...T("assignments").filter(x => ids.has(String(x.agent_id))), ...(p_rows || [])];
      for (const r of touched) rtaGuard("assignments", "update", r, null);
      db.tables.assignments = T("assignments").filter(x => !ids.has(String(x.agent_id)));
      for (const r of p_rows || []) T("assignments").push({ id: nextId("assignments"), agent_id: Number(r.agent_id), shift_id: Number(r.shift_id), run_at: nowIso(), pushed_at: null, push_error: null });
    },
    replace_bid_window({ p_lob, p_opens, p_closes, p_require_full_ranking }) {
      needPerm("windows", "You do not have permission to change bid windows.");
      rtaLobGuard(p_lob);
      if (Date.parse(p_closes) <= Date.parse(p_opens)) fail("The close time must be after the open time.");
      db.tables.bid_windows = T("bid_windows").filter(w => w.lob !== p_lob);
      T("bid_windows").push({ id: nextId("bid_windows"), lob: p_lob, opens_at: new Date(p_opens).toISOString(), closes_at: new Date(p_closes).toISOString(), require_full_ranking: p_require_full_ranking !== false });
    },
    replace_my_bids({ p_bids }) {
      const a = signedInAgent();
      const w = T("bid_windows").find(x => x.lob === a.lob);
      if (!between(w)) fail("Bidding is closed for your LOB.");
      const bids = p_bids || [], n = bids.length, pr = bids.map(b => Number(b.priority));
      const live = T("shift_shells").filter(s => s.lob === a.lob && !s.archived_at);
      if (new Set(bids.map(b => String(b.shift_id))).size !== n) fail("Each shift can only be ranked once.");
      if (new Set(pr).size !== n) fail("Each rank number can only be used once.");
      if (n && Math.min(...pr) < 1) fail("Rank numbers start at 1.");
      if (n > 20) fail(`You can pick at most 20 shifts: ${n} picked.`);
      if (bids.some(b => !live.some(s => same(s.id, b.shift_id)))) fail("You can only rank shifts in your own LOB.");
      if (w.require_full_ranking) {
        const need = Math.min(20, live.length);
        if (n !== need || (n && (Math.min(...pr) !== 1 || Math.max(...pr) !== n))) fail(`Pick and rank ${need} shifts before saving: ${n} picked.`);
      }
      db.tables.bids2 = T("bids2").filter(b => b.agent_id !== a.id);
      for (const b of bids) T("bids2").push({ id: nextId("bids2"), agent_id: a.id, shift_id: Number(b.shift_id), priority: Number(b.priority) });
      a.bid_submitted_at = n ? a.bid_submitted_at || nowIso() : null;
    },
    // coach-pools.sql: every agent of the LOB's pool, every coach of its host.
    replace_coach_assignments({ p_lob, p_rows }) {
      needPerm("roster", "You do not have permission to change coach groups.");
      const pool = coachPool(p_lob), host = coachHost(p_lob);
      rtaLobGuard(...pool);
      for (const r of p_rows || []) {
        const a = agentById(r.agent_id), c = T("coaches").find(x => same(x.id, r.coach_id));
        if (!a || !c || !pool.includes(a.lob) || c.lob !== host) fail(`Every agent must be in ${pool.join(", ")} and every coach in ${host}.`);
      }
      const inPool = new Set(T("agents").filter(a => pool.includes(a.lob)).map(a => a.id));
      db.tables.coach_assignments = T("coach_assignments").filter(x => !inPool.has(x.agent_id));
      for (const r of p_rows || []) T("coach_assignments").push({ agent_id: Number(r.agent_id), coach_id: Number(r.coach_id), overlap_minutes: r.overlap_minutes ?? null, saved_at: nowIso(), saved_by: me(), synced_at: null });
    },
    my_coach() {
      const a = myAgent();
      if (!a || a.excluded || !lobPublished(a.lob)) return null;
      const host = coachHost(a.lob);
      if (!coachesPublished(host)) return null;
      const x = T("coach_assignments").find(r => r.agent_id === a.id), c = x && T("coaches").find(k => k.id === x.coach_id && k.lob === host);
      return c ? { name: c.name } : null;
    },
    my_coach_agents() {
      const a = myAgent();
      if (!a || a.excluded) return null;
      const c = T("coaches").find(k => same(k.agent_id, a.id));
      if (!c) return null;
      if (!coachesPublished(c.lob)) return { lob: c.lob, published: false, agents: [] };
      const pool = coachPool(c.lob);
      const agents = T("coach_assignments").filter(x => x.coach_id === c.id).map(x => agentById(x.agent_id))
        .filter(p => p && !p.excluded && pool.includes(p.lob)).sort((x, y) => cmp(x.name, y.name)).map(p => {
          const s = shellById(currentShiftId(p.id));
          const shift = s ? (({ set_name: _a, seats: _b, id: _c, lob: _d, ...rest }) => rest)(s) : null;
          return { name: p.name, lob: p.lob, shift };
        });
      return { lob: c.lob, published: true, agents };
    },
    // swaps.sql with new-bid.sql: "shift" is the assigned shift in the published results (trades), and
    // "current_shift" the shift worked now (rest-day swaps).
    swap_board() {
      const a = myAgent();
      if (!a || a.excluded) return null;
      const published = lobPublished(a.lob), newBid = lobInNewBid(a.lob);
      if (!published && !newBid) return { published: false, me: { id: a.id, name: a.name, lob: a.lob, shift: null }, colleagues: [], requests: [] };
      const assigned = id => { const x = T("assignments").filter(r => same(r.agent_id, id)).sort((p, q) => p.id - q.id)[0]; return published && x ? noSet(shellById(x.shift_id)) : null; };
      const current = id => noSet(shellById(currentShiftId(id)));
      const w = window_(a.lob, "swap");
      return { published, new_bid: newBid, window: w ? { opens_at: w.opens_at, closes_at: w.closes_at, open: between(w) } : null,
        me: { id: a.id, name: a.name, lob: a.lob, shift: assigned(a.id), current_shift: current(a.id), current_pushed: currentShiftPushed(a.id) },
        colleagues: T("agents").filter(p => p.lob === a.lob && !p.excluded && p.id !== a.id)
          .map(p => ({ id: p.id, name: p.name, shift: assigned(p.id), current_shift: current(p.id) })).filter(c => c.shift || c.current_shift).sort((x, y) => cmp(x.name, y.name)),
        requests: board(T("swap_requests").filter(r => r.requester_id === a.id || r.partner_id === a.id), a.id) };
    },
    expire_closed_trades: () => expireClosedTrades(),
    trade_board() {
      expireClosedTrades();
      const a = myAgent();
      if (!a || a.excluded) return null;
      if (!lobPublished(a.lob)) return { published: false, window: null, pushed: false, trades: [] };
      const w = window_(a.lob, "trade");
      return { published: true, window: w ? { opens_at: w.opens_at, closes_at: w.closes_at, open: between(w) } : null,
        pushed: !!(assignmentOf(a.id) || {}).pushed_at,
        trades: board(T("shift_trades").filter(t => t.requester_id === a.id || t.partner_id === a.id), a.id) };
    },
    request_trade({ p_partner_id, p_note }) {
      const a = signedInAgent();
      if (!lobPublished(a.lob)) fail(`The ${a.lob} results are not published yet.`);
      if (!myTradingOpen()) fail(`Shift trades are not open for ${a.lob} right now.`);
      const p = agentById(p_partner_id);
      if (p && p.id === a.id) fail("You cannot trade with yourself.");
      if (!p || p.excluded || p.lob !== a.lob) fail("You can only trade with someone in your own LOB.");
      const mine = (assignmentOf(a.id) || {}).shift_id, theirs = (assignmentOf(p.id) || {}).shift_id;
      if (mine == null) fail("You do not have an assigned shift to trade yet.");
      if (theirs == null) fail(`${p.name} does not have an assigned shift yet.`);
      if (mine === theirs) fail(`You and ${p.name} have the same shift, so there is nothing to trade.`);
      if (!!assignmentOf(a.id).pushed_at !== !!assignmentOf(p.id).pushed_at) fail(`Your schedule and ${p.name}'s are not both in Assembled yet, so you cannot trade right now. Ask your admin.`);
      if (T("shift_trades").some(t => ["pending_partner", "pending_admin"].includes(t.status) && [t.requester_id, t.partner_id].some(x => x === a.id || x === p.id))) {
        fail(`You or ${p.name} already have a shift trade waiting. Finish or cancel it first.`);
      }
      return insertRow("shift_trades", { lob: a.lob, requester_id: a.id, partner_id: p.id, requester_shift_id: mine, partner_shift_id: theirs, note: (p_note || "").trim() || null }).id;
    },
    respond_trade({ p_id, p_accept }) {
      const a = T("agents").find(x => x.email === me() && !x.excluded);
      if (p_accept && !lobPublished(myLob())) fail("Your results are not published yet.");
      if (p_accept && !myTradingOpen()) fail("Shift trades are not open right now, so this trade cannot be accepted. You can still decline it.");
      const t = T("shift_trades").find(x => same(x.id, p_id) && a && x.partner_id === a.id && x.status === "pending_partner");
      if (!t) fail("This trade request is no longer waiting for you.");
      t.status = p_accept ? "pending_admin" : "declined"; t.partner_responded_at = nowIso();
    },
    cancel_trade({ p_id }) {
      const a = myAgent(), t = T("shift_trades").find(x => same(x.id, p_id) && a && x.requester_id === a.id && ["pending_partner", "pending_admin"].includes(x.status));
      if (!t) fail("This trade can no longer be cancelled.");
      t.status = "cancelled";
    },
    decide_trade({ p_id, p_approve, p_note }) {
      needPerm("swaps", "You do not have permission to approve or reject trades.");
      const t = T("shift_trades").find(x => same(x.id, p_id));
      if (!t) fail("That trade does not exist.");
      rtaLobGuard(t.lob);
      if (t.status !== "pending_admin") fail("This trade is not waiting for approval any more.");
      if (p_approve) {
        const A = assignmentOf(t.requester_id), B = assignmentOf(t.partner_id);
        if (!A || !B) fail("One of these agents no longer has an assigned shift. Reject this trade.");
        if (A.shift_id !== t.requester_shift_id || B.shift_id !== t.partner_shift_id) {
          fail("Their assigned shifts have changed since they asked (auto assign was re-run or another trade was approved). Reject this trade and ask them to request it again.");
        }
        if (A.pushed_at || B.pushed_at) fail("Their schedules are already in Assembled. Pick the date the new shifts start, then use Preview changes and Approve trade.");
        A.shift_id = t.partner_shift_id; B.shift_id = t.requester_shift_id;
      }
      Object.assign(t, { status: p_approve ? "approved" : "rejected", decided_at: nowIso(), decided_by: me(), admin_note: (p_note || "").trim() || null });
    },
    request_swap: () => fail("Day swaps now swap a work day for a day off. Refresh the page and try again."),
    request_day_swap({ p_partner_id, p_give, p_take, p_note }) {
      const a = signedInAgent();
      if (!daySwapsLive(a.lob)) fail(`The ${a.lob} results are not published yet.`);
      const p = agentById(p_partner_id);
      if (p && p.id === a.id) fail("You cannot swap with yourself.");
      if (!p || p.excluded || p.lob !== a.lob) fail("You can only swap with someone in your own LOB.");
      const mine = currentShiftId(a.id), theirs = currentShiftId(p.id);
      if (mine == null) fail("You do not have an assigned shift to swap yet.");
      if (theirs == null) fail(`${p.name} does not have an assigned shift yet.`);
      if (mine === theirs) fail(`You and ${p.name} have the same shift, so there is nothing to swap.`);
      const myDays = shellById(mine).days, theirDays = shellById(theirs).days;
      if (!p_give || !p_take || p_give === p_take) fail("Pick two different days.");
      const yesterday = (() => { const d = new Date(`${today()}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })();
      if ((p_give < p_take ? p_give : p_take) < yesterday) fail("The swap cannot be in the past.");
      const weekOf = d => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() - (x.getUTCDay() + 6) % 7); return x.toISOString().slice(0, 10); };
      if (weekOf(p_give) !== weekOf(p_take)) fail("Both days must be in the same Monday-to-Sunday week, so your weekly hours stay the same.");
      if (!shellWorks(myDays, p_give)) fail(`You are not scheduled on ${fmtDay(p_give)}. The day you give must be one of your work days.`);
      if (shellWorks(theirDays, p_give)) fail(`${p.name} also works on ${fmtDay(p_give)}, so they cannot take it.`);
      if (shellWorks(myDays, p_take)) fail(`You already work on ${fmtDay(p_take)}. The day you take must be one of your days off.`);
      if (!shellWorks(theirDays, p_take)) fail(`${p.name} is off on ${fmtDay(p_take)} too, so there is no shift to take.`);
      const days = [p_give, p_take];
      if (T("swap_requests").some(r => ["pending_partner", "pending_admin", "approved"].includes(r.status)
        && [r.requester_id, r.partner_id].some(x => x === a.id || x === p.id)
        && (r.give_date ? days.includes(r.give_date) || days.includes(r.take_date) : r.start_date <= days.sort()[1] && r.end_date >= days.sort()[0]))) {
        fail(`You or ${p.name} already have a swap on one of these days.`);
      }
      return insertRow("swap_requests", { lob: a.lob, requester_id: a.id, partner_id: p.id, requester_shift_id: mine, partner_shift_id: theirs,
        start_date: p_give < p_take ? p_give : p_take, end_date: p_give < p_take ? p_take : p_give, give_date: p_give, take_date: p_take, note: (p_note || "").trim() || null }).id;
    },
    respond_swap({ p_id, p_accept }) {
      const a = T("agents").find(x => x.email === me() && !x.excluded);
      if (p_accept && !daySwapsLive(myLob())) fail("Your results are not published yet.");
      const r = T("swap_requests").find(x => same(x.id, p_id) && a && x.partner_id === a.id && x.status === "pending_partner");
      if (!r) fail("This swap request is no longer waiting for you.");
      r.status = p_accept ? "pending_admin" : "declined"; r.partner_responded_at = nowIso();
    },
    cancel_swap({ p_id }) {
      const a = myAgent(), r = T("swap_requests").find(x => same(x.id, p_id) && a && x.requester_id === a.id && ["pending_partner", "pending_admin"].includes(x.status));
      if (!r) fail("This swap can no longer be cancelled.");
      r.status = "cancelled";
    },
    assign_open_seat({ p_agent_id, p_shift_id }) {
      needPerm("manual", "You do not have permission to assign shifts directly.");
      const a = agentById(p_agent_id), s = shellById(p_shift_id);
      if (!a || a.excluded) fail("That agent is not part of the shift bid.");
      if (!s) fail("That shift shell does not exist.");
      if (s.archived_at) fail("That shell is from an earlier bid. Pick one of the current shells.");
      if (s.lob !== a.lob) fail(`That shell is in ${s.lob}, but ${a.name} is in ${a.lob}.`);
      rtaLobGuard(a.lob);
      if (assignmentOf(a.id)) fail(`${a.name} already has an assigned shift.`);
      if (taken(s.id) >= s.seats) fail("That shell has no open seats left. Pick another.");
      T("assignments").push({ id: nextId("assignments"), agent_id: a.id, shift_id: s.id, run_at: nowIso(), pushed_at: null, push_error: null });
      keepManual(a.id, s.id);
    },
    move_to_open_seat({ p_agent_id, p_shift_id, p_pushed_ok }) {
      needPerm("manual", "You do not have permission to assign shifts directly.");
      const a = agentById(p_agent_id), s = shellById(p_shift_id);
      if (!a || a.excluded) fail("That agent is not part of the shift bid.");
      if (!s) fail("That shift shell does not exist.");
      if (s.archived_at) fail("That shell is from an earlier bid. Pick one of the current shells.");
      if (s.lob !== a.lob) fail(`That shell is in ${s.lob}, but ${a.name} is in ${a.lob}.`);
      rtaLobGuard(a.lob);
      const cur = assignmentOf(a.id);
      if (!cur) fail(`${a.name} has no shift yet. Use Give open seat instead.`);
      if (cur.shift_id === s.id) fail(`${a.name} is already on that shell.`);
      if (cur.pushed_at && !p_pushed_ok) fail(`${a.name}'s schedule is already in Assembled. Delete their shifts there first, then move them and push again.`);
      if (waitingFor(T("shift_trades"), a.id) || (waitingFor(T("swap_requests"), a.id) && !kept(a.id))) fail(`${a.name} has a trade or day swap waiting. Reject it or have it cancelled first.`);
      if (swapStillToCome(a.id) && !kept(a.id)) fail(`${a.name} has an approved day swap still to come, set up from their current shift. Move them after it.`);
      if (taken(s.id) >= s.seats) fail("That shell has no open seats left. Pick another.");
      Object.assign(cur, { shift_id: s.id, pushed_at: null, push_error: null });
      keepManual(a.id, s.id);
    },
    // manual-assignments.sql: take an agent's shift away after auto assign.
    unassign_shift({ p_agent_id, p_pushed_ok }) {
      needPerm("manual", "You do not have permission to assign shifts directly.");
      const a = agentById(p_agent_id);
      if (!a) fail("That agent does not exist.");
      rtaLobGuard(a.lob);
      const cur = assignmentOf(a.id);
      if (!cur) fail(`${a.name} has no shift to unassign.`);
      if (cur.pushed_at && !p_pushed_ok) fail(`${a.name}'s schedule is already in Assembled. Delete their shifts there first, then unassign.`);
      if (waitingFor(T("shift_trades"), a.id) || (waitingFor(T("swap_requests"), a.id) && !kept(a.id))) fail(`${a.name} has a trade or day swap waiting. Reject it or have it cancelled first.`);
      if (swapStillToCome(a.id) && !kept(a.id)) fail(`${a.name} has an approved day swap still to come, set up from their current shift. Unassign them after it.`);
      db.tables.assignments = T("assignments").filter(x => !same(x.agent_id, a.id));
      db.tables.manual_assignments = T("manual_assignments").filter(x => !same(x.agent_id, a.id));
    },
    // new-bid.sql: clear the LOB's bid for the next one, keeping the shifts in Assembled as the current schedule.
    start_new_bid({ p_lob }) {
      if (!(hasPerm("shells") && hasPerm("windows") && hasPerm("assign"))) {
        fail("Starting a new bid needs the Shift shells, Bid & trade windows and Auto assign permissions.", "42501");
      }
      if (/ Coaches$/.test(p_lob)) fail("Coach bids start over with Reset on the Coaches tab.");
      rtaLobGuard(p_lob);
      const shells = T("shift_shells").filter(s => s.lob === p_lob && !s.archived_at);
      if (!shells.length) fail(`${p_lob} has no shift shells to set aside. Add the new shells and open a bid window instead.`);
      const ids = new Set(shells.map(s => s.id)), stamp = nowIso();
      let keptCount = 0;
      const seen = new Set();
      for (const x of T("assignments").filter(r => ids.has(r.shift_id) && r.pushed_at).sort((a, b) => cmp(b.pushed_at, a.pushed_at))) {
        if (seen.has(x.agent_id)) continue;
        seen.add(x.agent_id);
        const next = { agent_id: x.agent_id, lob: p_lob, shift_id: x.shift_id, pushed_at: x.pushed_at, archived_at: stamp };
        const row = T("previous_assignments").find(p => same(p.agent_id, x.agent_id));
        if (row) Object.assign(row, next); else T("previous_assignments").push(next);
        keptCount++;
      }
      let trades = 0;
      for (const t of T("shift_trades")) if (t.lob === p_lob && ["pending_partner", "pending_admin"].includes(t.status)) {
        Object.assign(t, { status: "cancelled", decided_at: stamp, admin_note: [t.admin_note, `Cancelled: a new ${p_lob} bid started.`].filter(Boolean).join(" ") });
        trades++;
      }
      db.tables.swap_windows = T("swap_windows").filter(w => !(w.lob === p_lob && w.kind === "trade"));
      const drop = (table, keep) => { const n = T(table).length; db.tables[table] = T(table).filter(keep); return n - T(table).length; };
      const rankings = drop("bids2", b => !ids.has(b.shift_id));
      let submitted = 0;
      for (const a of T("agents")) if (a.lob === p_lob && a.bid_submitted_at) { a.bid_submitted_at = null; submitted++; }
      const manual = drop("manual_assignments", m => !ids.has(m.shift_id));
      const results = drop("assignments", x => !ids.has(x.shift_id));
      drop("bid_windows", w => w.lob !== p_lob);
      drop("published_results", p => p.lob !== p_lob);
      for (const s of shells) s.archived_at = stamp;
      putSetting(`new_bid_started:${p_lob}`, stamp);
      return { lob: p_lob, shells: shells.length, kept: keptCount, rankings, submitted, results, manual, trades };
    },
    // rta.sql: requests from the RTAs, approved or denied by an "rta" admin.
    request_rta_day({ p_date, p_kind, p_start, p_end, p_note }) {
      const a = T("agents").find(x => x.email === me() && x.lob === "RTA" && !x.excluded);
      if (!a) fail("Only people in the RTA group can request a change on the RTA Schedule.", "42501");
      if (!p_date || !p_kind || !RTA_KINDS.includes(p_kind)) fail("Pick a day and what to request.");
      const trim = v => String(v || "").trim() || null;
      if (p_kind === "HOURS" && (!trim(p_start) || !trim(p_end))) fail("Pick a start and an end time.");
      for (const r of T("rta_requests")) if (r.agent_id === a.id && r.date === p_date && r.status === "pending") Object.assign(r, { status: "cancelled", decided_by: me(), decided_at: nowIso() });
      return insertRow("rta_requests", { agent_id: a.id, date: p_date, kind: p_kind, start_local: trim(p_start), end_local: trim(p_end), note: trim(p_note), requested_by: me() }).id;
    },
    cancel_rta_request({ p_id }) {
      const r = T("rta_requests").find(x => same(x.id, p_id) && x.status === "pending" && x.requested_by === me());
      if (!r) fail("That request is not waiting any more.");
      Object.assign(r, { status: "cancelled", decided_by: me(), decided_at: nowIso() });
    },
    decide_rta_request({ p_id, p_approve, p_note }) {
      if (!hasPerm("rta")) fail("Only admins with the RTA permission can approve or deny RTA requests.", "42501");
      const r = T("rta_requests").find(x => same(x.id, p_id));
      if (!r || r.status !== "pending") fail("That request is not waiting any more.");
      if (p_approve) {
        const row = T("rta_day_changes").find(c => c.agent_id === r.agent_id && c.date === r.date);
        const next = { agent_id: r.agent_id, date: r.date, kind: r.kind, start_local: r.start_local, end_local: r.end_local, note: r.note ?? (row && row.note) ?? null, updated_by: me(), updated_at: nowIso() };
        if (row) Object.assign(row, next); else T("rta_day_changes").push(next);
      }
      Object.assign(r, { status: p_approve ? "approved" : "denied", decided_by: me(), decided_at: nowIso(), decision_note: String(p_note || "").trim() || null });
    },
  };
  const taken = shellId => T("assignments").filter(x => x.shift_id === shellId && !(agentById(x.agent_id) || {}).excluded).length;
  const keepManual = (agentId, shellId) => {
    const m = T("manual_assignments").find(x => x.agent_id === agentId);
    if (m) Object.assign(m, { shift_id: shellId, assigned_by: me(), assigned_at: nowIso() });
    else T("manual_assignments").push({ agent_id: agentId, shift_id: shellId, assigned_by: me(), assigned_at: nowIso() });
  };
  // Database functions only the server (service role) may call.
  const SERVICE_RPC = {
    approve_trade_after_push({ p_id, p_start, p_by, p_note, p_result }) {
      const t = T("shift_trades").find(x => same(x.id, p_id));
      if (!t) fail("That trade does not exist.");
      if (t.status !== "pending_admin") fail("This trade is not waiting for approval any more.");
      const A = assignmentOf(t.requester_id), B = assignmentOf(t.partner_id);
      if (!A || !B || A.shift_id !== t.requester_shift_id || B.shift_id !== t.partner_shift_id) fail("Their assigned shifts have changed since they asked.");
      A.shift_id = t.partner_shift_id; B.shift_id = t.requester_shift_id;
      Object.assign(t, { status: "approved", start_date: p_start, result: p_result ?? null, decided_at: nowIso(), decided_by: String(p_by || "").toLowerCase(), admin_note: String(p_note || "").trim() || null });
    },
  };

  // ---- sign-in ---------------------------------------------------------------------------------
  const onRoster = email => T("agents").find(a => a.email === email) || T("admins").find(a => a.email === email);
  const auth = {
    async getUser() { return { data: { user: signedIn() ? { id: signedIn(), email: signedIn() } : null }, error: null }; },
    async getSession() { return { data: { session: signedIn() ? { access_token: "demo-session", user: { email: signedIn() } } : null }, error: null }; },
    async signInWithPassword({ email, password }) {
      await sleep(150);
      email = String(email || "").toLowerCase();
      if (!password || !onRoster(email) || db.logins[email] !== "active") return { data: null, error: { message: "Invalid login credentials" } };
      db.user = email; dirty = true; save();
      return { data: { user: { email } }, error: null };
    },
    async signOut() { db.user = null; dirty = true; save(); return { error: null }; },
    async updateUser() { return { data: { user: { email: signedIn() } }, error: null }; },
  };

  window.supabase = {
    createClient: () => ({
      auth,
      from: table => new Query(table),
      rpc: (fn, args = {}) => run(() => {
        if (!RPC[fn]) fail(`Could not find the function public.${fn} in the schema cache`, "PGRST202");
        if (!me()) fail("Not signed in", "42501");
        dirty = true;
        return { data: clone(RPC[fn](args) ?? null) };
      }),
    }),
  };

  // ==== The server side: what api/*.js and lib/*.js reach over the network ======================
  const SUPABASE_URL = "https://demo.supabase.invalid";
  class FakeResponse {
    constructor(status, data, headers = {}) {
      this.status = status; this.ok = status >= 200 && status < 300;
      this._text = data === undefined || data === null ? "" : typeof data === "string" ? data : JSON.stringify(data);
      const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
      this.headers = { get: name => h[String(name).toLowerCase()] ?? null, has: name => String(name).toLowerCase() in h };
    }
    async json() { return JSON.parse(this._text); }
    async text() { return this._text; }
  }
  const lower = h => Object.fromEntries(Object.entries(h || {}).map(([k, v]) => [k.toLowerCase(), v]));

  // -- Supabase REST (PostgREST) as the service role --------------------------------------------
  const pgStatus = code => ({ 42501: 403, 23505: 409, 23503: 409, 23514: 400, PGRST116: 406, PGRST202: 404 })[code] || 400;
  function restQuery(table, params) {
    const q = new Query(table);
    let limit = null, offset = 0;
    for (const [k, v] of params) {
      if (k === "select") q.items = parseSelect(v);
      else if (k === "order") for (const part of v.split(",")) {
        const [col, ...mods] = part.split(".");
        q.order(col, { ascending: !mods.includes("desc"), nullsFirst: mods.includes("nullsfirst") ? true : mods.includes("nullslast") ? false : undefined });
      }
      else if (k === "limit") limit = Number(v);
      else if (k === "offset") offset = Number(v);
      else if (k === "on_conflict" || k === "columns") continue;
      else if (k === "or") q.or(v);
      else {
        let rest = v, neg = false;
        if (rest.startsWith("not.")) { neg = true; rest = rest.slice(4); }
        const i = rest.indexOf("."), op = rest.slice(0, i), val = rest.slice(i + 1);
        if (neg) q.not(k, op, val); else q.filter(k, op, val);
      }
    }
    q.from = offset; q.to = limit == null ? Infinity : offset + limit - 1;
    return q;
  }
  function rest(method, url, body, headers) {
    const path = url.pathname.replace(/^\/rest\/v1\//, ""), prefer = String(headers.prefer || "");
    const representation = /return=representation/.test(prefer);
    if (path.startsWith("rpc/")) {
      const fn = path.slice(4);
      if (!SERVICE_RPC[fn] && !RPC[fn]) return [404, { code: "PGRST202", message: `Could not find the function public.${fn} in the schema cache` }];
      dirty = true;
      const out = (SERVICE_RPC[fn] || RPC[fn])(body || {});
      return [200, out ?? null];
    }
    const table = path, q = restQuery(table, url.searchParams);
    if (method === "GET" || method === "HEAD") {
      const res = q.exec(), n = q.matching().length;
      return [200, method === "HEAD" ? undefined : res.data, { "content-range": n ? `0-${n - 1}/${n}` : "*/0" }];
    }
    if (method === "POST") {
      const merge = /resolution=merge-duplicates/.test(prefer);
      q.op = merge ? "upsert" : "insert"; q.payload = body;
      q.opts = { onConflict: url.searchParams.get("on_conflict") || undefined };
      if (representation) q.returning = q.items;
      const res = q.exec();
      return [201, representation ? res.data : undefined];
    }
    if (method === "PATCH") { q.op = "update"; q.payload = body; if (representation) q.returning = q.items; const res = q.exec(); return [representation ? 200 : 204, representation ? res.data : undefined]; }
    if (method === "DELETE") { q.op = "delete"; if (representation) q.returning = q.items; const res = q.exec(); return [representation ? 200 : 204, representation ? res.data : undefined]; }
    return [405, { message: "Method not allowed" }];
  }

  // -- Assembled (api.assembledhq.com/v0) ---------------------------------------------------------
  const A = () => db.assembled;
  const keyed = list => Object.fromEntries(list.map(x => [x.id, x]));
  // Assembled layers a day: a new activity covers whatever was under it, which is cut around it.
  function cutOut(agentIds, start, end) {
    const ids = new Set(agentIds.map(String)), out = [];
    for (const e of A().events) {
      if (!ids.has(String(e.agent_id)) || e.end_time <= start || e.start_time >= end) { out.push(e); continue; }
      if (e.start_time < start) out.push({ ...e, end_time: start });
      if (e.end_time > end) out.push({ ...e, start_time: end });
    }
    A().events = out;
  }
  function place(a) {
    if (!a || !a.agent_id || !a.type_id || !(a.end_time > a.start_time)) return false;
    cutOut([a.agent_id], a.start_time, a.end_time);
    A().events.push({ id: `ev-${A().nextEvent++}`, agent_id: a.agent_id, type_id: a.type_id, start_time: a.start_time, end_time: a.end_time, ...(a.description ? { description: a.description } : {}) });
    return true;
  }
  const etHour = (() => { const f = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "numeric", hourCycle: "h23" });
    return unix => { const p = Object.fromEntries(f.formatToParts(new Date(unix * 1000)).map(x => [x.type, x.value])); return Number(p.hour) + Number(p.minute) / 60; }; })();
  const QUEUE_PEAK = { "q-sales": 26, "q-support": 34, "q-support-chat": 16, "q-sr": 12, "q-social": 8 };
  function forecasts(queue, channel, start, end) {
    const rows = [], peak = (QUEUE_PEAK[queue] || 10) * (channel === "phone" ? 1 : 0.6);
    for (let t = Math.floor(start / 1800) * 1800; t < end; t += 1800) {
      const h = etHour(t), curve = h < 7 || h >= 23 ? 0.05 : Math.max(0.1, Math.sin(Math.PI * (h - 7) / 16));
      rows.push({ start_time: t, end_time: t + 1800, value: Math.round(peak * curve * 10) / 10, channel, queue_id: queue });
    }
    return rows;
  }
  function assembled(method, url, body) {
    const p = url.pathname.replace(/^\/v0/, ""), q = url.searchParams;
    if (method === "GET" && p === "/activity_types") return [200, { activity_types: keyed(A().activityTypes) }];
    if (method === "GET" && p === "/teams") return [200, { teams: keyed(A().teams) }];
    if (method === "GET" && p === "/queues") return [200, { queues: keyed(A().queues) }];
    if (method === "GET" && p === "/people") {
      const limit = Number(q.get("limit") || 500), offset = Number(q.get("offset") || 0);
      return [200, { people: A().people.slice(offset, offset + limit), total: A().people.length }];
    }
    const pm = p.match(/^\/people\/([^/]+)$/);
    if (pm) {
      const person = A().people.find(x => String(x.id) === decodeURIComponent(pm[1]));
      if (!person) return [404, { error: "Person not found" }];
      if (method === "GET") return [200, person];
      if (method === "PATCH") { if (Array.isArray((body || {}).teams)) person.teams = [...body.teams]; dirty = true; return [200, person]; }
    }
    if (method === "GET" && p === "/activities") {
      const s = Number(q.get("start_time")), e = Number(q.get("end_time")), ag = q.get("agents") ? new Set(q.get("agents").split(",")) : null;
      return [200, { activities: A().events.filter(x => x.end_time > s && x.start_time < e && (!ag || ag.has(String(x.agent_id)))) }];
    }
    if (method === "POST" && p === "/activities/bulk") {
      const list = (body && body.activities) || [];
      const people = new Map(A().people.filter(x => x.agent_id).map(x => [String(x.agent_id), x]));
      for (const item of list) {
        const a = item.activity || item, person = people.get(String(a.agent_id));
        if (!person) return [400, { error: `agent ${a.agent_id} not found` }];
        const why = lib.require("lib/assembledActive").inactiveReason(person, a);
        if (why) return [400, { error: `activity is outside the agent's active start/end dates (${why})` }];
      }
      let created = 0;
      for (const item of list) if (!item.action || item.action === "create") created += place(item.activity || item) ? 1 : 0;
      dirty = true;
      return [200, { created }];
    }
    if (method === "DELETE" && p === "/activities") {
      const b = body || {};
      cutOut(b.agent_ids || [], Number(b.start_time), Number(b.end_time));
      dirty = true;
      return [200, {}];
    }
    if (method === "GET" && p === "/time_off/requests") {
      const type = q.get("type"), limit = Number(q.get("limit") || 500), offset = Number(q.get("offset") || 0);
      const list = A().timeOff.filter(r => !type || r.status === type);
      return [200, { time_off_requests: keyed(list.slice(offset, offset + limit)), total: list.length }];
    }
    if (method === "GET" && p === "/forecasts") {
      return [200, { forecasts: forecasts(q.get("queue"), q.get("channel"), Number(q.get("start_time")), Number(q.get("end_time"))) }];
    }
    return [404, { error: `The demo's Assembled has no ${method} ${p}` }];
  }

  // -- Zoho (accounts.zoho.com and Zoho Creator) -----------------------------------------------------
  // The schedule form checks the rest days like the real one: 2 for 8 paid hours, 3 for 10.
  const REST_DAYS_FOR = { 8: 2, 10: 3 };
  function zoho(method, url, body) {
    const p = url.pathname;
    if (/\/oauth\/v2\/token$/.test(p)) return [200, { access_token: "demo-zoho-token", expires_in: 3600 }];
    if (method === "GET" && /\/meta\/[^/]+\/[^/]+\/form\/[^/]+\/fields$/.test(p)) {
      return [200, { fields: [{ link_name: "Employee", choices: db.zoho.employees.map(n => ({ display_value: n })) }] }];
    }
    if (method === "POST" && /\/data\/[^/]+\/[^/]+\/form\/[^/]+$/.test(p)) {
      const result = ((body && body.data) || []).map(rec => {
        const need = REST_DAYS_FOR[Number(rec.WHPD)];
        if (need && (rec.Rest_Day || []).length !== need) return { code: 3002, error: [{ task: "alert", alert_message: [`Please select ${need} rest days`] }] };
        if (!Array.isArray(rec.Employee) || !rec.Employee.length || !db.zoho.employees.includes(rec.Employee[0])) return { code: 3001, error: { Employee: "Invalid column value for Employee" } };
        const ID = String(4100000 + db.zoho.nextRecord++);
        db.zoho.records.push({ ID, ...rec, Added_Time: nowIso() });
        return { code: 3000, data: { ID }, message: "Data Added Successfully" };
      });
      dirty = true;
      return [200, { result }];
    }
    if (method === "GET" && /\/data\/[^/]+\/[^/]+\/report\/[^/]+$/.test(p)) return [200, { code: 3000, data: db.zoho.credits }];
    return [404, { code: 9280, message: "No records found" }];
  }

  // The fetch the server code sees.
  async function serverFetch(input, opts = {}) {
    const url = new URL(String(input)), method = String(opts.method || "GET").toUpperCase(), headers = lower(opts.headers);
    let body = null;
    if (opts.body != null) { try { body = JSON.parse(opts.body); } catch { body = opts.body; } }
    let out;
    const before = JSON.stringify(db.tables);
    try {
      if (url.origin === SUPABASE_URL) {
        if (url.pathname === "/auth/v1/user") {
          out = String(headers.authorization || "").replace("Bearer ", "") === "demo-session" && signedIn()
            ? [200, { id: signedIn(), email: signedIn(), role: "authenticated" }] : [401, { msg: "Invalid JWT" }];
        } else if (url.pathname.startsWith("/rest/v1/")) out = asService(() => rest(method, url, body, headers));
        else out = [404, { message: "Not found" }];
      }
      else if (url.hostname === "api.assembledhq.com") out = assembled(method, url, body);
      else if (/(^|\.)zoho(apis)?\.com$/.test(url.hostname)) out = zoho(method, url, body);
      else out = [503, { error: "The demo does not connect to anything outside this page." }];
    } catch (err) {
      db.tables = JSON.parse(before);
      if (!(err instanceof DbError)) console.error(err);
      out = [err instanceof DbError ? pgStatus(err.code) : 500, { code: err.code || "500", message: err.message, details: null, hint: null }];
    }
    save();
    const [status, data, hdrs] = out;
    return new FakeResponse(status, data === undefined ? null : clone(data), hdrs);
  }
  lib.setHost({ fetch: serverFetch, env: {
    SUPABASE_URL, SUPABASE_ANON_KEY: "demo-anon-key", SUPABASE_SERVICE_KEY: "demo-service-key", ASSEMBLED_API_KEY: "demo-assembled-key",
    ADMIN_EMAILS: "", ZOHO_CLIENT_ID: "demo", ZOHO_CLIENT_SECRET: "demo", ZOHO_REFRESH_TOKEN: "demo", ZOHO_SEND: "on",
  } });

  // ---- /api/* ---------------------------------------------------------------------------------------
  // The real handlers (api/*.js), run with a request and response like Vercel's.
  const REAL = ["workforce", "coaching", "breaks", "zoho", "apply-schedules", "swaps", "sync-assembled", "activity-types"];
  async function runHandler(name, method, body, authorization) {
    const handler = lib.require(`api/${name}`);
    let status = 200, out = null;
    const res = { status(n) { status = n; return res; }, json(o) { out = o; return res; }, send(o) { out = o; return res; }, setHeader() { return res; }, end() { return res; } };
    await handler({ method, headers: { authorization: authorization || "" }, body, query: {} }, res);
    return [status, out];
  }
  // Small stand-ins for the handlers that manage Supabase logins (api/config.js, setup-account.js, accounts.js).
  const HAND = {
    "config": () => ({ url: SUPABASE_URL, anonKey: "demo-anon-key", adminEmails: T("admins").map(a => a.email) }),
    async "setup-account"({ email, password, action }) {
      email = String(email || "").trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return [400, { error: "Enter a valid email address." }];
      const agent = T("agents").find(a => a.email === email), admin = T("admins").some(a => a.email === email);
      // An OT contest coach, a team lead or a coach may sign in without bidding (api/setup-account.js).
      const isCoach = !admin && (!agent || agent.excluded) && await lib.require("lib/otContest").isContestCoachEmail(email).catch(() => false);
      const api = lib.require("lib/teamLeadApi");
      const isLead = !admin && !isCoach && !!agent && agent.excluded &&
        (await api.isLeadEmail(email).catch(() => false) || await api.isCoachRecordEmail(email).catch(() => false));
      if (!agent && !admin && !isCoach) return { status: "not_found" };
      if (agent && agent.excluded && !admin && !isCoach && !isLead) return { status: "removed" };
      const login = db.logins[email];
      if (action === "check") return login === "active" ? { status: "has_account" } : { status: "can_setup", reason: login === "reset" ? "reset" : "new" };
      if (action !== "setup") return [400, { error: "Unknown action." }];
      if (login === "active") return [409, { error: "You already have an account. Sign in with your password, or ask your admin to reset it." }];
      if (String(password || "").length < 8) return [400, { error: "Your password must be at least 8 characters." }];
      db.logins[email] = "active"; dirty = true;
      return { ok: true };
    },
    "accounts"(body, method) {
      if (!isAdmin()) return [403, { error: "Admins only" }];
      if (method === "GET") return { accounts: clone(db.logins) };
      if (!hasPerm("roster")) return [403, { error: "You do not have permission to reset logins." }];
      const emails = [...new Set(((body && body.emails) || []).map(e => String(e).trim().toLowerCase()).filter(Boolean))];
      if (emails.includes(me())) return [400, { error: "You cannot reset your own login here. Use Change password instead." }];
      let reset = 0; const noLogin = [];
      for (const e of emails) { if (db.logins[e]) { db.logins[e] = "reset"; reset++; } else noLogin.push(e); }
      dirty = true;
      return { reset, noLogin };
    },
    "keepalive": () => ({ ok: true }),
  };

  const realFetch = window.fetch ? window.fetch.bind(window) : null;
  window.fetch = async (input, opts = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url, location.href);
    const m = url.pathname.match(/\/api\/([a-z-]+)$/);
    if (!m) { if (realFetch) return realFetch(input, opts); throw new TypeError("Failed to fetch"); }
    const name = m[1];
    await sleep(name === "config" ? 0 : 120);
    const method = (opts.method || "GET").toUpperCase(), headers = lower(opts.headers);
    let body = {}; try { body = opts.body ? JSON.parse(opts.body) : {}; } catch { body = {}; }
    let status = 200, out;
    try {
      if (HAND[name]) {
        if (name !== "config" && name !== "setup-account" && !signedIn()) [status, out] = [401, { error: "Not signed in" }];
        else {
          const before = JSON.stringify(db);
          out = await HAND[name](body, method);
          if (Array.isArray(out)) [status, out] = out;
          if (status >= 400) db = JSON.parse(before);
        }
      } else if (REAL.includes(name)) [status, out] = await runHandler(name, method, body, headers.authorization);
      else [status, out] = [404, { error: "Not found" }];
    } catch (err) {
      console.error(err); [status, out] = [500, { error: String(err.message || err) }];
    }
    save();
    return new FakeResponse(status, out ?? {}, { "Content-Type": "application/json", date: new Date().toUTCString() });
  };
})();
