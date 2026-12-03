// Sample data for the browser demo. Every person, email, team and schedule here is made up.
// Dates are worked out from "now", so the demo is always mid-cycle whenever someone opens it:
//   Support:  a new shift bid is running (Start a new bid): everyone keeps working their current shift
//             from the last bid while they rank the new shells; the bid window is open.
//   Sales:    bidding finished, results published and in (fake) Assembled, day swaps waiting,
//             coach groups published, and the two Sales coaches won their coach shifts.
//   Service Recovery and Escalations: published and in Assembled, coached together (one team lead).
//   Social:   a specialty team that only lives in Assembled (no bid of its own).
//   RTA:      the real-time analysts' own group and weekly RTA Schedule, with requests.
// A fake Assembled holds everyone's schedules from three weeks ago to six weeks ahead, with PTO,
// absences, overtime and PTO coverage, so PTO Capacity, Shrinkage and the OT Contest have numbers.
window.DemoSeed = function seed() {
  const { schedule, coaching } = window.DemoLib;
  const now = Date.now(), H = 3600e3, D = 24 * H;
  const iso = ms => new Date(ms).toISOString();
  const ET = "America/New_York";
  const etDate = ms => new Date(ms).toLocaleDateString("en-CA", { timeZone: ET });
  const addDays = (date, n) => { const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const today = etDate(now);
  const monday = addDays(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7));   // this week's Monday (ET)
  const nextMonday = addDays(monday, 7);
  const day = (w, dow) => addDays(w, (dow + 6) % 7);           // dow 0 = Sunday, weeks start Monday
  const at = (date, hh, mm = 0) => schedule.localToUnix(...date.split("-").map(Number), hh, mm, ET);
  // A small seeded random number generator, so the sample data is the same every time.
  let rs = 20261203;
  const rnd = () => { rs |= 0; rs = rs + 0x6D2B79F5 | 0; let t = Math.imul(rs ^ rs >>> 15, 1 | rs); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };

  const t = {}; const seq = {};
  const add = (table, row) => { (t[table] ||= []).push(row); return row; };
  const id = table => (seq[table] = (seq[table] || 0) + 1);

  // ---- admins ----------------------------------------------------------------
  const ALL = ["roster", "shells", "windows", "assign", "swaps", "push", "manual", "admins", "rta"];
  add("admins", { email: "owner@example.com", permissions: ALL });
  add("admins", { email: "scheduler@example.com", permissions: ["roster", "shells", "windows", "assign", "swaps", "push"] });
  add("admins", { email: "supervisor@example.com", permissions: ["swaps", "windows"] });
  add("admins", { email: "iris.bell@example.com", permissions: [] });        // an RTA: views the admin screens, asks for changes

  // ---- people -----------------------------------------------------------------
  const email = name => name.toLowerCase().replace(/[^a-z ]/g, "").replace(/ /g, ".") + "@example.com";
  const person = (name, lob, extra = {}) => {
    const n = id("agents");
    return add("agents", { id: n, assembled_id: `p-${n}`, assembled_agent_id: `a-${n}`, name, email: email(name), lob, rank: null,
      excluded: false, accommodation: false, accommodation_tier: null, bid_submitted_at: null, lob_locked: false, ...extra });
  };
  const support = ["Alex Kim", "Chris Lee", "Maria Santos", "Dana Cruz", "Ethan Brooks", "Fiona Walsh", "Gabriel Ortiz",
    "Hana Sato", "Ivan Petrov", "Julia Moreno", "Kevin Osei", "Laura Chen", "Noah Patel", "Olivia Grant"]
    .map((name, i) => person(name, "Support", { rank: i + 1 }));
  const by = name => t.agents.find(a => a.name === name);
  Object.assign(by("Fiona Walsh"), { accommodation: true, accommodation_tier: 1 });
  by("Laura Chen").rank = 11;                                    // shares rank 11 with Kevin Osei
  const sales = ["Jordan Reyes", "Priya Nair", "Mei Lin", "Sam Okafor", "Henry Adams", "Diego Alvarez", "Isla Novak",
    "Grace Kim", "Kara Singh", "Jamal Wright"].map((name, i) => person(name, "Sales", { rank: i + 1 }));
  // Coaches: the Support coaches are on the roster but not in the agents' bid; the Sales coaches
  // have their own finished coach bid ("Sales Coaches").
  const supportCoachPeople = ["Lena Ford", "Omar Haddad", "Rosa Diaz"].map(name => person(name, "Support", { excluded: true }));
  const nora = person("Nora Quinn", "Sales Coaches", { rank: 1, lob_locked: true });
  const marco = person("Marco Diaz", "Sales Coaches", { rank: 2, lob_locked: true });
  // Service Recovery, and Escalations, a small LOB of its own (its own bid) coached with Service Recovery.
  const sr = ["Ruby Hart", "Felix Moreau", "Talia Stone", "Owen Park", "Zoe Adler", "Liam Duarte"].map((name, i) => person(name, "Service Recovery", { rank: i + 1 }));
  const esc = ["Erin Shaw", "Mateo Silva", "Nadia Rahman"].map((name, i) => person(name, "Escalations", { rank: i + 1, lob_locked: true }));
  const paula = person("Paula Reed", "Service Recovery", { excluded: true });
  const hugo = person("Hugo Lane", "Service Recovery", { excluded: true });
  const victor = person("Victor Hale", "Service Recovery", { excluded: true });   // the team lead: does not bid
  // Social: a specialty team synced from Assembled, with no bid of its own.
  const social = ["Bianca Ross", "Jonah Pike", "Sofia Lund", "Ravi Menon"].map(name => person(name, "Social"));
  // The RTA group (supabase/rta.sql): its own locked bid group.
  const rtaNames = ["Iris Bell", "Marcus Webb", "Tara Holt", "Ben Okoro", "Lucy Ward", "Dev Raman", "Elena Fox"];
  const rta = rtaNames.map((name, i) => person(name, "RTA", { rank: i + 1, lob_locked: true }));

  // ---- shift shells -------------------------------------------------------------
  const shell = (lob, days, start_local, end_local, seats, set_name = null, extra = {}) => {
    const s = { id: id("shift_shells"), lob, days, start_local, end_local, timezone: ET, seats, set_name, schedule: null, archived_at: null, ...extra };
    s.schedule = `${days.split(",").map(n => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][n]).join(",")} ${start_local} to ${end_local} ${ET}`;
    return add("shift_shells", s);
  };
  // Support's shells from its last bid, set aside by Start a new bid: still the shifts people work now.
  const newBidAt = iso(now - 2 * D - 3 * H);
  const oldSup = [
    shell("Support", "1,2,3,4,5", "08:00", "17:00", 4, null, { archived_at: newBidAt }),
    shell("Support", "1,2,3,4,5", "11:00", "20:00", 3, null, { archived_at: newBidAt }),
    shell("Support", "0,1,2,3,4", "09:00", "18:00", 3, null, { archived_at: newBidAt }),
    shell("Support", "2,3,4,5,6", "12:00", "21:00", 3, null, { archived_at: newBidAt }),
    shell("Support", "0,4,5,6", "10:00", "21:00", 2, null, { archived_at: newBidAt }),
  ];
  // Support's new bid.
  const sup = [
    shell("Support", "1,2,3,4,5", "08:00", "17:00", 3, "A"),
    shell("Support", "1,2,3,4,5", "11:00", "20:00", 3, "A"),
    shell("Support", "0,1,2,3,4", "09:00", "18:00", 3, "B"),
    shell("Support", "2,3,4,5,6", "12:00", "21:00", 3, "B"),
    shell("Support", "3,4,5,6", "07:00", "18:00", 2),
    shell("Support", "0,1,5,6", "14:00", "01:00", 2),
  ];
  const [s11, s12, s13, s14] = [
    shell("Sales", "1,2,3,4,5", "09:00", "18:00", 3),
    shell("Sales", "0,1,2,3,4", "10:00", "19:00", 3),
    shell("Sales", "2,3,4,5,6", "08:00", "17:00", 2),
    shell("Sales", "3,4,5,6", "12:00", "23:00", 3),
  ];
  const c1 = shell("Sales Coaches", "1,2,3,4,5", "09:00", "18:00", 1);
  const c2 = shell("Sales Coaches", "3,4,5,6", "12:00", "23:00", 1);
  const srShells = [
    shell("Service Recovery", "1,2,3,4,5", "07:00", "16:00", 2),
    shell("Service Recovery", "1,2,3,4,5", "12:00", "21:00", 2),
    shell("Service Recovery", "0,1,2,3,4", "10:00", "19:00", 2),
    shell("Service Recovery", "0,4,5,6", "09:00", "20:00", 1),
  ];
  const escShells = [shell("Escalations", "1,2,3,4,5", "08:00", "17:00", 2), shell("Escalations", "0,3,4,5,6", "11:00", "20:00", 1)];
  const rtaShells = [
    shell("RTA", "1,2,3,4,5", "06:00", "15:00", 2), shell("RTA", "1,2,3,4,5", "09:00", "18:00", 2),
    shell("RTA", "0,3,4,5,6", "13:00", "22:00", 2), shell("RTA", "0,1,2,3,4", "22:00", "07:00", 1),
  ];

  // ---- bids ---------------------------------------------------------------------
  const bid = (agent, shellList, when) => {
    shellList.forEach((s, i) => add("bids2", { id: id("bids2"), agent_id: agent.id, shift_id: s.id, priority: i + 1 }));
    agent.bid_submitted_at = iso(when);
  };
  // Support's new bid: everyone but Maria (the demo agent), Kevin and Olivia has ranked all six shells.
  const orders = [[0, 1, 2, 3, 4, 5], [1, 0, 2, 4, 3, 5], [2, 0, 1, 3, 5, 4], [0, 2, 1, 3, 4, 5], [4, 0, 1, 2, 3, 5],
    [1, 2, 0, 3, 4, 5], [3, 1, 0, 2, 4, 5], [0, 1, 4, 2, 3, 5], [5, 3, 2, 1, 0, 4], [2, 3, 0, 1, 4, 5], [1, 0, 3, 2, 5, 4]];
  support.filter(a => !["Maria Santos", "Kevin Osei", "Olivia Grant"].includes(a.name))
    .forEach((a, i) => bid(a, orders[i].map(k => sup[k]), now - (40 - i * 3) * H));
  // Sales: finished. Each got their first pick that still had a seat in rank order.
  const salesPicks = {
    "Jordan Reyes": [s11, s12, s13, s14], "Priya Nair": [s14, s11, s12, s13], "Mei Lin": [s11, s13, s12, s14],
    "Sam Okafor": [s12, s11, s13, s14], "Henry Adams": [s14, s12, s11, s13], "Diego Alvarez": [s13, s11, s12, s14],
    "Isla Novak": [s11, s12, s14, s13], "Grace Kim": [s12, s13, s11, s14], "Kara Singh": [s11, s14, s12, s13],
    "Jamal Wright": [s11, s14, s13, s12],
  };
  sales.forEach((a, i) => bid(a, salesPicks[a.name], now - 13 * D + i * H));
  bid(nora, [c1, c2], now - 9 * D); bid(marco, [c1, c2], now - 9 * D + H);
  const rot = (list, k) => [...list.slice(k), ...list.slice(0, k)];
  sr.forEach((a, i) => bid(a, rot(srShells, i % 4), now - 20 * D + i * H));
  esc.forEach((a, i) => bid(a, rot(escShells, i % 2), now - 20 * D + i * H));
  rta.forEach((a, i) => bid(a, rot(rtaShells, i % 4), now - 25 * D + i * H));

  // ---- windows, results, publishing -------------------------------------------------
  const win = (lob, opens, closes) => add("bid_windows", { id: id("bid_windows"), lob, opens_at: iso(opens), closes_at: iso(closes), require_full_ranking: true });
  win("Support", now - 2 * D, now + 3 * D);
  win("Sales", now - 14 * D, now - 11 * D);
  win("Sales Coaches", now - 10 * D, now - 9 * D);
  win("Service Recovery", now - 22 * D, now - 19 * D);
  win("Escalations", now - 22 * D, now - 19 * D);
  const left = Object.fromEntries(t.shift_shells.map(s => [s.id, s.seats]));
  const assign = (agents, pushedAt) => {
    for (const a of agents) {
      const pick = t.bids2.filter(b => b.agent_id === a.id).sort((x, y) => x.priority - y.priority).find(b => left[b.shift_id] > 0);
      left[pick.shift_id]--;
      add("assignments", { id: id("assignments"), agent_id: a.id, shift_id: pick.shift_id, run_at: iso(now - 10 * D), pushed_at: pushedAt, push_error: null });
    }
  };
  assign(sales, iso(now - 9 * D));
  assign([nora, marco], null);
  assign(sr, iso(now - 18 * D));
  assign(esc, iso(now - 18 * D));
  assign(rta, null);
  for (const [lob, ago] of [["Sales", 10], ["Sales Coaches", 8], ["Service Recovery", 19], ["Escalations", 19], ["RTA", 24]]) {
    add("published_results", { lob, published_at: iso(now - ago * D), published_by: "owner@example.com" });
  }
  // Support's new bid: the shifts from the last bid stay everyone's current schedule until the new one is pushed.
  const oldLeft = Object.fromEntries(oldSup.map(s => [s.id, s.seats]));
  support.forEach((a, i) => {
    const s = oldSup.find((x, k) => oldLeft[x.id] > 0 && k >= i % oldSup.length) || oldSup.find(x => oldLeft[x.id] > 0);
    oldLeft[s.id]--;
    add("previous_assignments", { agent_id: a.id, lob: "Support", shift_id: s.id, pushed_at: iso(now - 60 * D), archived_at: newBidAt });
  });
  // Sales trades reopened after the push: approving one rewrites both schedules in (fake) Assembled from a Monday.
  add("swap_windows", { lob: "Sales", kind: "trade", opens_at: iso(now - 1 * D), closes_at: iso(now + 7 * D), updated_at: iso(now - 1 * D) });

  // ---- coaches ------------------------------------------------------------------------
  const teams = [
    { id: "t-sales", name: "Sales", parent_id: null }, { id: "t-support", name: "Support", parent_id: null },
    { id: "t-sr", name: "Service Recovery", parent_id: null }, { id: "t-esc", name: "Escalations", parent_id: "t-sr" },
    { id: "t-social", name: "Social", parent_id: null }, { id: "t-rta", name: "Real-Time Analysts", parent_id: null },
    { id: "t-sales-coaches", name: "Sales Coaches", parent_id: null }, { id: "t-support-coaches", name: "Support Coaches", parent_id: null },
    { id: "t-sr-coaches", name: "Service Recovery Coaches", parent_id: null }, { id: "t-social-coaches", name: "Social Coaches", parent_id: null },
    { id: "t-coach-nora", name: "Coach Nora", parent_id: "t-sales-coaches" }, { id: "t-coach-marco", name: "Coach Marco", parent_id: "t-sales-coaches" },
    { id: "t-us-sales", name: "Team Harbor (US)", parent_id: "t-sales-coaches" },
    { id: "t-coach-lena", name: "Coach Lena", parent_id: "t-support-coaches" }, { id: "t-coach-omar", name: "Coach Omar", parent_id: "t-support-coaches" },
    { id: "t-coach-rosa", name: "Coach Rosa", parent_id: "t-support-coaches" },
    { id: "t-coach-paula", name: "Coach Paula", parent_id: "t-sr-coaches" }, { id: "t-coach-hugo", name: "Coach Hugo", parent_id: "t-sr-coaches" },
    { id: "t-coach-kai", name: "Coach Kai", parent_id: "t-social-coaches" },
  ];
  const coachRow = (lob, name, team, s, agent = null) => add("coaches", { id: id("coaches"), lob, name, assembled_team_id: team,
    days: s.days, start_local: s.start_local, end_local: s.end_local, timezone: ET, created_at: iso(now - 20 * D), agent_id: agent && agent.id });
  const shellOf = a => { const x = t.assignments.find(r => r.agent_id === a.id) || (t.previous_assignments || []).find(r => r.agent_id === a.id); return x ? t.shift_shells.find(s => s.id === x.shift_id) : null; };
  const noraCoach = coachRow("Sales", "Nora Quinn", "t-coach-nora", shellOf(nora), nora);
  const marcoCoach = coachRow("Sales", "Marco Diaz", "t-coach-marco", shellOf(marco), marco);
  coachRow("Support", "Lena Ford", "t-coach-lena", { days: "1,2,3,4,5", start_local: "08:00", end_local: "17:00" }, supportCoachPeople[0]);
  coachRow("Support", "Omar Haddad", "t-coach-omar", { days: "0,1,2,3,4", start_local: "10:00", end_local: "19:00" }, supportCoachPeople[1]);
  coachRow("Support", "Rosa Diaz", "t-coach-rosa", { days: "2,3,4,5,6", start_local: "12:00", end_local: "21:00" }, supportCoachPeople[2]);
  const paulaCoach = coachRow("Service Recovery", "Paula Reed", "t-coach-paula", { days: "1,2,3,4,5", start_local: "08:00", end_local: "17:00" }, paula);
  const hugoCoach = coachRow("Service Recovery", "Hugo Lane", "t-coach-hugo", { days: "0,3,4,5,6", start_local: "11:00", end_local: "20:00" }, hugo);
  add("coach_lob_settings", { lob: "Sales", coach_count: 2, updated_at: iso(now - 12 * D), coaches_published_at: iso(now - 7 * D), coaches_published_by: "owner@example.com" });
  add("coach_lob_settings", { lob: "Support", coach_count: 3, updated_at: iso(now - 3 * D), coaches_published_at: null, coaches_published_by: null });
  add("coach_lob_settings", { lob: "Service Recovery", coach_count: 2, updated_at: iso(now - 17 * D), coaches_published_at: iso(now - 16 * D), coaches_published_by: "owner@example.com" });
  // Coach groups: the real even split by schedule overlap (lib/coaching.js).
  const split = (agents, coaches) => {
    const { rows } = coaching.distribute({ agents: agents.map(a => ({ id: a.id, shift: shellOf(a) })), coaches, weekStart: monday });
    for (const r of rows) add("coach_assignments", { agent_id: r.agent_id, coach_id: r.coach_id, overlap_minutes: r.overlap,
      saved_at: iso(now - 7 * D), saved_by: "owner@example.com", synced_at: iso(now - 7 * D) });
  };
  split(sales, [noraCoach, marcoCoach]);
  split([...sr, ...esc], [paulaCoach, hugoCoach]);
  // Who leads which LOB, and which LOBs coach together (lib/teamLead.js), the OT contest's coach access,
  // the PTO thresholds, and the new Support bid.
  t.app_settings = [
    { key: "lob_coaching", value: JSON.stringify({ "Service Recovery": { lead: "victor.hale@example.com", with: ["Escalations"], by: "owner@example.com", at: iso(now - 15 * D) } }) },
    { key: "ot_contest_coaches", value: JSON.stringify({ teams: { "t-coach-nora": "nora.quinn@example.com" }, by: "owner@example.com", at: iso(now - 9 * D) }) },
    { key: "pto_threshold:Sales", value: "15" }, { key: "pto_threshold:Support", value: "15" }, { key: "pto_threshold:Service Recovery", value: "20" },
    { key: `new_bid_started:Support`, value: newBidAt },
  ];

  // ---- trades and day swaps (Sales) -----------------------------------------------------
  const shiftOf = a => t.assignments.find(x => x.agent_id === a.id).shift_id;
  const swap = (req, part, give, take, status, extra = {}) => add("swap_requests", {
    id: id("swap_requests"), lob: "Sales", requester_id: req.id, partner_id: part.id, requester_shift_id: shiftOf(req), partner_shift_id: shiftOf(part),
    start_date: give < take ? give : take, end_date: give < take ? take : give, give_date: give, take_date: take, note: null, status,
    created_at: iso(now - 20 * H), partner_responded_at: null, decided_at: null, decided_by: null, admin_note: null, result: null, ...extra });
  const [jordan, priya, mei, sam, , , , grace, kara] = sales;
  const sOf = a => shellOf(a);
  // Jordan gives one of his work days that Priya has off and takes one of her work days he has off.
  const pickDays = (a, b, week) => {
    const days = [0, 1, 2, 3, 4, 5, 6].map(i => addDays(week, i));
    const works = (s, d) => !!schedule.shellWindow(s, d);
    return [days.find(d => works(sOf(a), d) && !works(sOf(b), d)), days.find(d => !works(sOf(a), d) && works(sOf(b), d))];
  };
  const [g1, t1] = pickDays(jordan, priya, nextMonday);
  if (g1 && t1) swap(jordan, priya, g1, t1, "pending_admin", { note: "Family event that day", partner_responded_at: iso(now - 10 * H) });
  const [g2, t2] = pickDays(sam, jordan, addDays(nextMonday, 7));
  if (g2 && t2) swap(sam, jordan, g2, t2, "pending_partner", { note: "Can I have your day off?", created_at: iso(now - 3 * H) });
  const [g3, t3] = pickDays(mei, grace, monday);
  if (g3 && t3) swap(mei, grace, g3, t3, "approved", { created_at: iso(now - 6 * D), partner_responded_at: iso(now - 6 * D + 2 * H), decided_at: iso(now - 5 * D), decided_by: "owner@example.com" });
  add("shift_trades", { id: id("shift_trades"), lob: "Sales", requester_id: kara.id, partner_id: priya.id, requester_shift_id: shiftOf(kara), partner_shift_id: shiftOf(priya),
    note: "Would like weekends off", status: "declined", auto_declined: true, created_at: iso(now - 9 * D - 6 * H), partner_responded_at: iso(now - 9 * D),
    decided_at: null, decided_by: null, admin_note: null, start_date: null, result: null });
  // A permanent trade both agents agreed, waiting for an admin: both are in Assembled, so it starts on a Monday.
  const [isla, henry] = [by("Isla Novak"), by("Henry Adams")];
  add("shift_trades", { id: id("shift_trades"), lob: "Sales", requester_id: isla.id, partner_id: henry.id, requester_shift_id: shiftOf(isla), partner_shift_id: shiftOf(henry),
    note: "I'd like the later shift", status: "pending_admin", auto_declined: false, created_at: iso(now - 30 * H), partner_responded_at: iso(now - 20 * H),
    decided_at: null, decided_by: null, admin_note: null, start_date: null, result: null });

  // ---- RTA Schedule ------------------------------------------------------------------------
  const roles = ["RTA Lead", "RTA", "Senior RTA", "RTA", "RTA", "RTA", "RTA Trainee"];
  rta.forEach((a, i) => add("rta_people", { agent_id: a.id, role: roles[i], sort_order: (i + 1) * 10, shift_id: shiftOf(a), updated_at: iso(now - 20 * D) }));
  const rtaShell = a => t.shift_shells.find(s => s.id === shiftOf(a));
  const workDay = (a, week, from = 0) => [0, 1, 2, 3, 4, 5, 6].map(i => addDays(week, (i + from) % 7)).find(d => schedule.shellWindow(rtaShell(a), d));
  const restDay = (a, week) => [0, 1, 2, 3, 4, 5, 6].map(i => addDays(week, i)).find(d => !schedule.shellWindow(rtaShell(a), d));
  const change = (a, date, kind, extra = {}) => date && add("rta_day_changes", { agent_id: a.id, date, kind, start_local: null, end_local: null, note: null,
    updated_by: "owner@example.com", updated_at: iso(now - 2 * D), ...extra });
  const [iris, marcus, tara, ben, lucy, dev, elena] = rta;
  change(tara, workDay(tara, monday, 2), "VL");
  change(ben, workDay(ben, monday, 0), "A", { note: "Called in sick" });
  change(dev, restDay(dev, monday), "RDOT", { start_local: "10:00", end_local: "16:00", note: "Covering the weekend queue" });
  change(lucy, workDay(lucy, monday, 3), "HOURS", { start_local: "12:00", end_local: "21:00" });
  change(elena, workDay(elena, monday, 1), null, { note: "Training 2-3pm" });
  change(marcus, workDay(marcus, monday, 4), "HDVL", { note: "Dentist in the afternoon" });
  change(iris, workDay(iris, addDays(monday, -7), 2), "VL");
  const request = (a, date, kind, status, extra = {}) => date && add("rta_requests", { id: id("rta_requests"), agent_id: a.id, date, kind, start_local: null, end_local: null,
    note: null, status, requested_by: a.email, requested_at: iso(now - 30 * H), decided_by: null, decided_at: null, decision_note: null, ...extra });
  request(marcus, workDay(marcus, monday, 3), "VL", "pending", { note: "Family trip" });
  request(dev, workDay(dev, addDays(monday, 7), 1), "HOURS", "pending", { start_local: "12:00", end_local: "21:00", note: "Evening class in the morning", requested_at: iso(now - 5 * H) });
  request(iris, workDay(iris, addDays(monday, -7), 2), "VL", "approved", { requested_at: iso(now - 12 * D), decided_by: "owner@example.com", decided_at: iso(now - 11 * D) });
  request(iris, restDay(iris, addDays(monday, -7)), "RDOT", "denied", { requested_at: iso(now - 9 * D), decided_by: "owner@example.com", decided_at: iso(now - 9 * D + 2 * H),
    decision_note: "The weekend is covered already" });

  // ---- fake Assembled -----------------------------------------------------------------------
  const activityTypes = [
    ["et-work", "Work Shift", true, false], ["et-break", "Break", false, false], ["et-lunch", "Lunch", false, false],
    ["et-training", "Training", false, false], ["et-meeting", "Meeting", false, false], ["et-pto", "PTO", false, true],
    ["et-swap", "Shift Swap", true, false], ["et-ot", "Overtime", true, false], ["et-xot", "Extra Overtime", true, false],
    ["et-cov", "PTO Coverage", true, false], ["et-uot", "Unplanned Overtime", true, false], ["et-absent", "Absent", false, true],
    ["et-ncns", "NCNS", false, true], ["et-tardy", "Tardy", false, true], ["et-mia", "MIA", false, true], ["et-under", "Undertime", false, true],
    ["et-covabs", "Coverage Absence", false, true], ["et-sick", "Sick Time", false, true], ["et-loa", "LOA", false, true],
    ["et-otabs", "Overtime Absence", false, true], ["et-xotabs", "Extra Overtime Absence", false, true],
  ].map(([i, name, productive, timeoff]) => ({ id: i, name, productive, timeoff }));
  const teamOf = { Sales: "t-sales", Support: "t-support", "Service Recovery": "t-sr", Escalations: "t-esc", Social: "t-social", RTA: "t-rta", "Sales Coaches": "t-sales-coaches" };
  const people = t.agents.map(a => ({ id: a.assembled_id, agent_id: a.assembled_agent_id, first_name: a.name.split(" ")[0], last_name: a.name.split(" ").slice(1).join(" "),
    email: a.email, deleted: false, start_date: null, end_date: null, site: "Remote",
    teams: [a.excluded ? ({ Support: "t-support-coaches", "Service Recovery": "t-sr-coaches" })[a.lob] || teamOf[a.lob] : teamOf[a.lob]].filter(Boolean) }));
  const personOf = a => people.find(p => p.id === a.assembled_id);
  personOf(victor).teams = ["t-sr"];
  for (const r of t.coach_assignments) personOf(t.agents.find(a => a.id === r.agent_id)).teams.push(t.coaches.find(c => c.id === r.coach_id).assembled_team_id);
  // Support's coach groups in Assembled are still the ones from the last bid.
  support.forEach((a, i) => { const tm = ["t-coach-lena", "t-coach-omar", "t-coach-rosa"][i % 3]; if (!personOf(a).teams.includes(tm)) personOf(a).teams.push(tm); });
  social.forEach(a => personOf(a).teams.push("t-coach-kai"));
  // Olivia Grant left: Assembled deleted her (Sync from Assembled marks her as not bidding).
  personOf(by("Olivia Grant")).deleted = true;
  // Jamal Wright's last day is in three weeks: the push leaves out his shifts after it.
  const jamalEnd = addDays(nextMonday, 13);
  personOf(by("Jamal Wright")).end_date = at(jamalEnd, 23, 59);
  // New hires who are in Assembled but not synced yet: Sync from Assembled brings them in.
  people.push({ id: "p-901", agent_id: "a-901", first_name: "Nina", last_name: "Castro", email: "nina.castro@example.com", deleted: false, start_date: null, end_date: null, site: "Remote", teams: ["t-support"] });
  people.push({ id: "p-902", agent_id: "a-902", first_name: "Leo", last_name: "Mendoza", email: "leo.mendoza@example.com", deleted: false, start_date: null, end_date: null, site: "Remote", teams: ["t-support"] });
  // A US specialist in a Sales coach group: left out of the OT contest.
  people.push({ id: "p-950", agent_id: "a-950", first_name: "Logan", last_name: "Pierce", email: "logan.pierce@example.com", deleted: false, start_date: null, end_date: null, site: "US", teams: ["t-sales", "t-us-sales"] });

  // Schedules, as Assembled holds them: a working day is shift segments with two breaks and a lunch.
  const events = [];
  const ev = (agentId, type, start, end, description) => events.push({ id: `ev-${events.length + 1}`, agent_id: agentId, type_id: type, start_time: start, end_time: end, ...(description ? { description } : {}) });
  const M = 60;
  const segments = (win, breaks = true) => {
    const len = (win.end - win.start) / M;
    if (!breaks) return [[0, len, "et-work"]];
    return [[0, 120, "et-work"], [120, 135, "et-break"], [135, 270, "et-work"], [270, 330, "et-lunch"], [330, len - 90, "et-work"],
      [len - 90, len - 75, "et-break"], [len - 75, len, "et-work"]];
  };
  // Puts an event of `type` over [a, b) minutes of the day, cutting what was there.
  const over = (segs, a, b, type) => {
    const out = [];
    for (const [s, e, ty] of segs) { if (e <= a || s >= b) { out.push([s, e, ty]); continue; } if (s < a) out.push([s, a, ty]); if (e > b) out.push([b, e, ty]); }
    out.push([a, b, type]);
    return out.sort((x, y) => x[0] - y[0]);
  };
  const from = addDays(monday, -21), to = addDays(monday, 41), contestStart = addDays(monday, -7), contestEnd = addDays(contestStart, 13);
  // Planned PTO (approved in Assembled): [person, week offset, preferred weekday 0=Mon]. Moved to their next working day if off.
  const PTO = [["Henry Adams", 0, 0], ["Isla Novak", 0, 2], ["Kara Singh", 0, 2], ["Priya Nair", 1, 4], ["Diego Alvarez", -1, 1], ["Diego Alvarez", 1, 2], ["Sam Okafor", 2, 1],
    ["Alex Kim", 0, 1], ["Fiona Walsh", 0, 1], ["Dana Cruz", 0, 3], ["Gabriel Ortiz", 0, 3], ["Julia Moreno", 0, 3], ["Laura Chen", 1, 0],
    ["Ethan Brooks", 1, 2], ["Noah Patel", 1, 2], ["Kevin Osei", 1, 2], ["Hana Sato", -1, 4], ["Ivan Petrov", 2, 3],
    ["Ruby Hart", 0, 3], ["Owen Park", 1, 1], ["Zoe Adler", -1, 2], ["Sofia Lund", 0, 4]];
  const ptoDays = {};
  for (const [name, wk, dow] of PTO) {
    const a = by(name), s = shellOf(a) || socialShell(a);
    const week = addDays(monday, wk * 7);
    const date = [0, 1, 2, 3, 4, 5, 6].map(i => addDays(week, (dow + i) % 7)).find(d => schedule.shellWindow(s, d));
    if (date) (ptoDays[a.id] ||= new Set()).add(date);
  }
  function socialShell(a) {
    const i = social.indexOf(a);
    return i < 0 ? null : [{ days: "1,2,3,4,5", start_local: "09:00", end_local: "18:00", timezone: ET }, { days: "0,1,2,3,4", start_local: "12:00", end_local: "21:00", timezone: ET },
      { days: "2,3,4,5,6", start_local: "08:00", end_local: "17:00", timezone: ET }, { days: "3,4,5,6", start_local: "10:00", end_local: "21:00", timezone: ET }][i];
  }
  const ABSENCE = [["et-absent", 0.03], ["et-ncns", 0.008], ["et-sick", 0.012], ["et-covabs", 0.006]];
  const nowSec = Math.floor(now / 1000);
  const plan = (a, s, opts = {}) => {
    const asm = a.assembled_agent_id;
    for (const date of schedule.eachDate(from, to)) {
      if (opts.until && date > opts.until) break;
      const w = schedule.shellWindow(s, date);
      const inContest = date >= contestStart && date <= contestEnd && date <= today;
      if (!w) {
        // PTO Coverage on a day off, some days during the contest.
        if (inContest && opts.ot && rnd() < 0.05) ev(asm, "et-cov", at(date, 9), at(date, 13), "Extra coverage for the morning queue");
        continue;
      }
      if (ptoDays[a.id] && ptoDays[a.id].has(date)) { ev(asm, "et-pto", w.start, w.end); continue; }
      let segs = segments(w, !(opts.noBreaksFrom && date >= opts.noBreaksFrom));
      const len = (w.end - w.start) / M;
      const started = w.start <= nowSec;
      if (started && date >= from) {
        const r = rnd();
        let acc = 0, whole = null;
        for (const [type, p] of ABSENCE) { acc += p; if (r < acc) { whole = type; break; } }
        if (whole) { ev(asm, whole, w.start, w.end); continue; }
        if (rnd() < 0.04) segs = over(segs, 0, 15 + Math.floor(rnd() * 4) * 15, "et-tardy");
        if (rnd() < 0.02) segs = over(segs, len - 90, len, "et-under");
        if (rnd() < 0.01) segs = over(segs, 360, 420, "et-mia");
      }
      if (rnd() < 0.08) segs = over(segs, 150, 210, rnd() < 0.5 ? "et-training" : "et-meeting");
      for (const [x, y, type] of segs) if (y > x) ev(asm, type, w.start + x * M, w.start + y * M);
      if (inContest && opts.ot && started) {
        if (rnd() < 0.16) { const h = 1 + Math.floor(rnd() * 2); ev(asm, rnd() < 0.08 ? "et-otabs" : "et-ot", w.end, w.end + h * 3600); }
        if (rnd() < 0.1) { const h = 1 + Math.floor(rnd() * 2); ev(asm, rnd() < 0.05 ? "et-xotabs" : "et-xot", w.start - h * 3600, w.start); }
        if (rnd() < 0.02) ev(asm, "et-uot", w.end, w.end + 1800);
      }
    }
  };
  for (const a of sales) plan(a, shellOf(a), { ot: true, until: a.name === "Jamal Wright" ? jamalEnd : null });
  for (const a of support) if (a.name !== "Olivia Grant") plan(a, shellOf(a), { ot: true });
  for (const a of sr) plan(a, shellOf(a), { ot: true, noBreaksFrom: addDays(monday, 28) });
  for (const a of esc) plan(a, shellOf(a), { ot: true });
  for (const a of social) plan(a, socialShell(a), { ot: true });
  // PTO Coverage: Chris Lee covers Dana Cruz's PTO this week (an extra shift that adds a PTO slot).
  const danaDay = [...(ptoDays[by("Dana Cruz").id] || [])].sort()[0];
  if (danaDay) ev(by("Chris Lee").assembled_agent_id, "et-cov", at(danaDay, 18), at(danaDay, 22), "Covering Dana Cruz's PTO");
  // A training day already in Assembled for a Sales agent.
  const hanaTraining = [1, 2, 3, 4, 5].map(i => addDays(nextMonday, i)).find(d => schedule.shellWindow(shellOf(by("Hana Sato")), d));
  if (hanaTraining) ev(by("Hana Sato").assembled_agent_id, "et-training", at(hanaTraining, 8), at(hanaTraining, 12));

  // PTO requests still pending in Assembled (filed under the person id), for PTO Capacity's pending table.
  const workOn = (a, week, dow, s = shellOf(a) || socialShell(a)) => [0, 1, 2, 3, 4, 5, 6].map(i => addDays(week, (dow + i) % 7)).find(d => schedule.shellWindow(s, d));
  const timeOff = [];
  const req = (a, start, end, reason, filedHoursAgo) => timeOff.push({ id: `tor-${timeOff.length + 1}`, agent_id: a.assembled_id, activity_type_id: "et-pto", status: "pending",
    created_at: Math.floor((now - filedHoursAgo * H) / 1000), start_time: start, end_time: end, description: reason });
  const fullDay = (a, date) => { const w = schedule.shellWindow(shellOf(a) || socialShell(a), date); return w ? [w.start, w.end] : [at(date, 0), at(addDays(date, 1), 0)]; };
  const meiDay = workOn(mei, nextMonday, 2), graceDay = meiDay && schedule.shellWindow(shellOf(grace), meiDay) ? meiDay : workOn(grace, nextMonday, 2);
  if (meiDay) req(mei, ...fullDay(mei, meiDay), "Moving house", 70);
  if (graceDay) req(grace, ...fullDay(grace, graceDay), "Wedding", 50);
  const danaNext = workOn(by("Dana Cruz"), nextMonday, 3);
  if (danaNext) req(by("Dana Cruz"), fullDay(by("Dana Cruz"), danaNext)[0], fullDay(by("Dana Cruz"), addDays(danaNext, 1))[1], "Long weekend away", 40);
  const hanaDay = [1, 2, 3, 4, 5, 6, 7].map(i => addDays(today, i)).find(d => schedule.shellWindow(shellOf(by("Hana Sato")), d));
  if (hanaDay) { const w = schedule.shellWindow(shellOf(by("Hana Sato")), hanaDay); req(by("Hana Sato"), w.end - 4 * 3600, w.end, "Doctor's appointment", 20); }
  const ethanDay = workOn(by("Ethan Brooks"), nextMonday, 3);
  if (ethanDay) req(by("Ethan Brooks"), ...fullDay(by("Ethan Brooks"), ethanDay), "", 30);
  req(by("Jamal Wright"), ...fullDay(by("Jamal Wright"), workOn(by("Jamal Wright"), nextMonday, 0)), "Family visit", 26);
  req(by("Sofia Lund"), ...fullDay(by("Sofia Lund"), workOn(by("Sofia Lund"), nextMonday, 1)), "Concert", 22);
  const felixDay = workOn(by("Felix Moreau"), monday, 4);
  if (felixDay) req(by("Felix Moreau"), fullDay(by("Felix Moreau"), felixDay)[0], at(addDays(felixDay, 2), 0), "Weekend trip", 60);
  const farDay = addDays(today, 44);
  req(by("Owen Park"), at(farDay, 0), at(addDays(farDay, 1), 0), "Holiday booking", 10);

  // Queues and forecast settings for Optimize breaks.
  const queues = [{ id: "q-sales", name: "Sales", parent_id: null }, { id: "q-support", name: "Support", parent_id: null },
    { id: "q-support-chat", name: "Chat", parent_id: "q-support" }, { id: "q-sr", name: "Service Recovery", parent_id: null }, { id: "q-social", name: "Social", parent_id: null }];
  t.break_settings = [{ lob: "Sales", channels: [{ channel: "phone", queue_id: "q-sales", aht_seconds: 420, concurrency: 1 }], sl_target: 0.8, sl_seconds: 60,
    updated_at: iso(now - 8 * D), updated_by: "owner@example.com" }];

  // ---- fake Zoho: the Employee list of the schedule form, and Leave Credits -------------------------
  // Zoho names usually carry a middle name; Kara Singh is in twice (pick one), Jamal Wright is missing.
  const middle = ["Lee", "Anne", "Marie", "Jay", "Rose", "Paul", "Mae", "Grace", "Ray", "Lyn"];
  const zohoNameOf = {};
  [...sales, ...support, ...sr, ...esc, ...social].forEach((a, i) => {
    if (a.name === "Jamal Wright") return;
    const [f, ...rest] = a.name.split(" ");
    zohoNameOf[a.id] = i % 3 === 0 ? a.name : `${f} ${middle[i % middle.length]} ${rest.join(" ")}`;
  });
  const employees = Object.values(zohoNameOf).filter(n => !/^Kara /.test(n)).concat(["Kara Anne Singh", "Kara Mae Singh"]);
  const vl = { "Dana Cruz": 8, "Grace Kim": 12, "Hana Sato": 2, "Ethan Brooks": 24, "Felix Moreau": 6 };
  const credits = Object.entries(zohoNameOf).filter(([, n]) => !/^Kara /.test(n)).map(([aid, n]) => {
    const a = t.agents.find(x => x.id === Number(aid));
    return { Name: n, Remaining_VL_Hrs: String(vl[a.name] ?? 40 + (Number(aid) % 5) * 8), Remaining_SL_Hrs: "40" };
  }).concat([{ Name: "Kara Anne Singh", Remaining_VL_Hrs: "16", Remaining_SL_Hrs: "40" }, { Name: "Kara Mae Singh", Remaining_VL_Hrs: "32", Remaining_SL_Hrs: "24" }]);
  t.zoho_names = [jordan, priya].map(a => ({ agent_id: a.id, zoho_name: zohoNameOf[a.id], saved_at: iso(now - 6 * D), saved_by: "owner@example.com" }));

  // ---- the OT contest roster (lib/bfcm-roster.json), locked at the contest start --------------------
  const contestTeams = [
    ["t-coach-nora", "Coach Nora", "Sales", "Sales"], ["t-coach-marco", "Coach Marco", "Sales", "Sales"],
    ["t-coach-lena", "Coach Lena", "Support", "Support"], ["t-coach-omar", "Coach Omar", "Support", "Support"], ["t-coach-rosa", "Coach Rosa", "Support", "Support"],
    ["t-coach-paula", "Coach Paula", "Service Recovery", "Specialty"], ["t-coach-hugo", "Coach Hugo", "Service Recovery", "Specialty"], ["t-coach-kai", "Coach Kai", "Social", "Specialty"],
  ];
  const agentOfPerson = p => t.agents.find(a => a.assembled_id === p.id);
  const contestRoster = {
    contest: { name: "BFCM Team OT Contest", start: contestStart, end: contestEnd },
    takenAt: new Date(at(contestStart, 9) * 1000).toISOString(),
    excluded: [{ agentId: "a-950", name: "Logan Pierce", reason: "US site", groups: ["Team Harbor (US)"] }],
    teams: contestTeams.map(([teamId, name, lob, category]) => ({ teamId, name, lob, category,
      agents: people.filter(p => !p.deleted && p.site !== "US" && p.teams.includes(teamId) && agentOfPerson(p) && !agentOfPerson(p).excluded)
        .map(p => ({ agentId: p.agent_id, name: `${p.first_name} ${p.last_name}` })) })),
  };

  // Logins: everyone has one except Olivia Grant (never signed in) and Kevin Osei (reset by an admin).
  const logins = {};
  for (const a of t.agents) logins[a.email] = "active";
  for (const ad of t.admins) logins[ad.email] = "active";
  delete logins["olivia.grant@example.com"];
  logins["kevin.osei@example.com"] = "reset";

  for (const table of ["rta_requests", "rta_day_changes", "rta_people", "previous_assignments", "manual_assignments", "shift_trades", "swap_requests"]) t[table] ||= [];
  return { version: 2, seededAt: iso(now), tables: t, seq, user: "owner@example.com", logins, contestRoster,
    assembled: { teams, people, activityTypes, events, nextEvent: events.length + 1, timeOff, queues },
    zoho: { employees, credits, records: [], nextRecord: 1 } };
};
