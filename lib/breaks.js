// Breaks and lunch: placing Break, Lunch, Break in each working day under the break rules, either
// spread out by headcount ("add") or moved to the intervals with the best net staffing ("optimize").
// Pure functions, no I/O: api/breaks.js reads Assembled and writes the result.
//
// Rules, measured from the shift's start (S) and end (E), on a 15 minute grid from S:
//   1st break (15 min) starts 1 to 3 hours after S.
//   Lunch (60 min) starts 1 to 3.5 hours after the 1st break ends.
//   2nd break (15 min) starts 1 to 3.5 hours after lunch ends, and ends 1 to 3 hours before E.
// Breaks and lunch only go on working time (productive events), never on a meeting, training,
// 1 on 1, time off or anything else in the day.

const SLOT = 900;                          // 15 minutes, the staffing interval
const MIN = 60;
const RULES = { break: 15 * MIN, lunch: 60 * MIN, firstFrom: 60 * MIN, firstTo: 180 * MIN, gap: 60 * MIN, maxGap: 210 * MIN, endGap: 60 * MIN, endMax: 180 * MIN };
// The gap between the 1st break and lunch, and between lunch and the 2nd break, from one's end to the
// next one's start: at least RULES.gap, at most RULES.maxGap.
const gapOk = (prevEnd, nextStart) => nextStart - prevEnd >= RULES.gap && nextStart - prevEnd <= RULES.maxGap;

// ---- required staff from a forecast (Erlang C) ------------------------------------------------
function erlangC(n, a) {
  if (n <= a) return 1;
  let b = 1;                               // Erlang B by recursion, then Erlang C from it
  for (let k = 1; k <= n; k++) b = (a * b) / (k + a * b);
  return (n * b) / (n - a * (1 - b));
}
function serviceLevel(n, a, ahtSec, slSec) {
  if (n <= a) return 0;
  return 1 - erlangC(n, a) * Math.exp((-(n - a) * slSec) / ahtSec);
}
// Agents needed in an interval to answer `contacts` within slSec at slTarget (0-1). For chat,
// concurrency > 1 means one agent handles that many chats at once.
function requiredAgents({ contacts, intervalSec = SLOT, ahtSec, slTarget = 0.8, slSec = 60, concurrency = 1 }) {
  if (!(contacts > 0) || !(ahtSec > 0)) return 0;
  const aht = ahtSec / Math.max(1, concurrency);
  const a = (contacts * aht) / intervalSec;
  let n = Math.max(1, Math.ceil(a));
  while (serviceLevel(n, a, aht, slSec) < slTarget && n < 5000) n++;
  return n;
}
// Forecast rows ({ start_time, end_time, value }) spread evenly over 15 minute slots: slot -> contacts.
function contactsBySlot(rows) {
  const out = new Map();
  for (const r of rows) {
    const len = r.end_time - r.start_time;
    if (!(len > 0) || !(r.value > 0)) continue;
    for (let t = Math.floor(r.start_time / SLOT) * SLOT; t < r.end_time; t += SLOT) {
      const part = Math.min(t + SLOT, r.end_time) - Math.max(t, r.start_time);
      if (part > 0) out.set(t, (out.get(t) || 0) + (r.value * part) / len);
    }
  }
  return out;
}

// ---- working days ------------------------------------------------------------------------------
// An agent's events grouped into working days: chains of back-to-back or overlapping events.
function dayBlocks(events) {
  const sorted = [...events].sort((a, b) => a.start_time - b.start_time || a.end_time - b.end_time);
  const blocks = [];
  for (const e of sorted) {
    const last = blocks[blocks.length - 1];
    if (last && e.start_time <= last.end) { last.events.push(e); last.end = Math.max(last.end, e.end_time); }
    else blocks.push({ start: e.start_time, end: e.end_time, events: [e] });
  }
  return blocks;
}
// Seconds of [a, b) that fall in each 15 minute slot, as [slotStart, fraction of the slot].
function slotParts(a, b) {
  const out = [];
  for (let t = Math.floor(a / SLOT) * SLOT; t < b; t += SLOT) {
    const part = Math.min(t + SLOT, b) - Math.max(t, a);
    if (part > 0) out.push([t, part / SLOT]);
  }
  return out;
}
// Merged [start, end) ranges.
function union(ranges) {
  const out = [];
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b); else out.push([a, b]);
  }
  return out;
}
const inside = (a, b, ranges) => ranges.some(([x, y]) => a >= x && b <= y);

// Prepares one working day for planning. kind(type_id) -> "work" | "break" | "lunch" | "timeoff" | "other".
// Returns null when the block has no working time. Otherwise:
//   S, E          the shift (the block without time off at either end)
//   work          working segments [{ type_id, start_time, end_time }], with existing breaks and lunch
//                 filled back in as work (the type of the work just before them, or else just after)
//   fixed         everything else in the day, kept as it is
//   free          merged working time, where breaks and lunch can go
//   hasBreaks     whether the day already has a Break or Lunch
function prepareDay(block, kind) {
  const ev = block.events;
  const works = ev.filter(e => kind(e.type_id) === "work");
  if (!works.length) return null;
  const breaks = ev.filter(e => ["break", "lunch"].includes(kind(e.type_id)));
  const fixed = ev.filter(e => !["work", "break", "lunch"].includes(kind(e.type_id)));
  const onShift = ev.filter(e => kind(e.type_id) !== "timeoff");
  const S = Math.min(...onShift.map(e => e.start_time)), E = Math.max(...onShift.map(e => e.end_time));
  const work = works.map(e => ({ type_id: e.type_id, start_time: e.start_time, end_time: e.end_time }));
  for (const b of breaks) {
    const before = works.filter(w => w.end_time <= b.start_time).sort((x, y) => y.end_time - x.end_time)[0];
    const after = works.filter(w => w.start_time >= b.end_time).sort((x, y) => x.start_time - y.start_time)[0];
    work.push({ type_id: (before || after).type_id, start_time: b.start_time, end_time: b.end_time });
  }
  work.sort((a, b) => a.start_time - b.start_time);
  // Merge touching segments of the same type, so a filled-in break joins the work around it.
  const merged = [];
  for (const w of work) {
    const last = merged[merged.length - 1];
    if (last && last.type_id === w.type_id && w.start_time <= last.end_time) last.end_time = Math.max(last.end_time, w.end_time);
    else merged.push({ ...w });
  }
  return { S, E, work: merged, fixed, free: union(merged.map(w => [w.start_time, w.end_time])), hasBreaks: breaks.length > 0, original: ev };
}

// Every allowed (1st break, lunch, 2nd break) start time for a day, as three lists of start times.
function candidates(day) {
  const { S, E, free } = day;
  const step = SLOT;
  const ok = (t, len) => inside(t, t + len, free);
  const firsts = [], lunches = [], seconds = [];
  for (let t = S + RULES.firstFrom; t <= S + RULES.firstTo; t += step) if (ok(t, RULES.break)) firsts.push(t);
  const lastSecond = E - RULES.endGap - RULES.break;
  for (let t = S + RULES.firstFrom + RULES.break + RULES.gap; t + RULES.lunch <= E; t += step) if (ok(t, RULES.lunch)) lunches.push(t);
  // The 2nd break ends 1 to 3 hours before E: from E - 3h - 15m, on the grid from S.
  const firstSecond = Math.max(S + RULES.firstFrom, S + Math.ceil((E - RULES.endMax - RULES.break - S) / step) * step);
  for (let t = firstSecond; t <= lastSecond; t += step) if (ok(t, RULES.break)) seconds.push(t);
  return { firsts, lunches, seconds };
}
// The shortest day that can hold the pattern: 1h + 15m + 1h + 1h + 1h + 15m + 1h.
const MIN_SHIFT = RULES.firstFrom + RULES.break + RULES.gap + RULES.lunch + RULES.gap + RULES.break + RULES.endGap;

// Plans breaks for many working days against one net staffing curve.
//   days: [{ key, day (from prepareDay) }]
//   net:  Map slotStart -> net staffing before these days' breaks are taken (agents working minus
//         required). For "add", pass headcount (required 0), so breaks spread where most are on.
// Each day gets the triple with the lowest cost. Taking an agent off a slot costs f(n - 1) - f(n),
// where f(n) = (top - n)^4 (top = the best net staffing in the plan), plus a much steeper extra when n
// is below zero. The fourth power evens net staffing out (three people off at once costs far more than
// two people off twice), so breaks spread instead of stacking; the extra keeps them out of slots that
// are already short. Lunch is nudged a little toward the middle.
// Days are placed one at a time, then each is placed again against everyone else's choices until a
// whole round changes nothing. That runs a few times in different orders, then simulated annealing
// tries random other placements (sometimes accepting a slightly worse one, to get out of dead ends
// where two people would have to move together) and keeps the best plan seen. A fixed seed means the
// same input always gives the same plan.
// Returns { plan: Map key -> { first, lunch, second } or { reason }, net: Map after the breaks }.
function planBreaks(days, net, { passes = 12, restarts = 3, anneal = 400 } = {}) {
  const top = Math.max(1, ...net.values()), steep = 50 * (top + 1) ** 3;
  const penalty = x => (top - x) ** 4 + (x < 0 ? steep * x * x : 0);
  const nudge = 0.01 * (top + 1) ** 2;
  const out = new Map(), cands = new Map();
  for (const { key, day } of days) {
    if (day.E - day.S < MIN_SHIFT) { out.set(key, { reason: `the shift is ${((day.E - day.S) / 3600).toFixed(1)} hours, too short for two breaks and a lunch under the rules` }); continue; }
    const c = candidates(day);
    if (!c.firsts.length || !c.lunches.length || !c.seconds.length || !tripleExists(c)) { out.set(key, { reason: "no working time fits the rules (meetings, training or other events are in the way)" }); continue; }
    cands.set(key, { c, day });
  }
  // Most constrained days first.
  const size = c => c.firsts.length * c.lunches.length * c.seconds.length;
  const base = [...cands.keys()].sort((a, b) => size(cands.get(a).c) - size(cands.get(b).c) || String(a).localeCompare(String(b)));
  let seed = 12345;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const shuffled = list => { const l = [...list]; for (let i = l.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [l[i], l[j]] = [l[j], l[i]]; } return l; };

  function run(order) {
    const n = new Map(net), placed = new Map();
    const get = t => n.get(t) || 0;
    const cost = (a, b) => slotParts(a, b).reduce((c, [t, f]) => { const v = get(t); return c + penalty(v - f) - penalty(v); }, 0);
    const take = (a, b, sign) => { for (const [t, f] of slotParts(a, b)) n.set(t, get(t) - sign * f); };
    const takeAll = (p, sign) => { take(p.first, p.first + RULES.break, sign); take(p.lunch, p.lunch + RULES.lunch, sign); take(p.second, p.second + RULES.break, sign); };
    for (let pass = 0, moved = true; pass < passes && moved; pass++) {
      moved = false;
      for (const key of pass % 2 ? [...order].reverse() : order) {
        const { c, day } = cands.get(key), prev = placed.get(key);
        if (prev) takeAll(prev, -1);
        const mid = (day.S + day.E) / 2;
        const c1 = c.firsts.map(t => [t, cost(t, t + RULES.break)]);
        const cL = c.lunches.map(t => [t, cost(t, t + RULES.lunch) + nudge * Math.abs(t + RULES.lunch / 2 - mid) / SLOT]);
        const c2 = c.seconds.map(t => [t, cost(t, t + RULES.break)]);
        const best = bestTriple(c1, cL, c2);
        takeAll(best, 1);
        if (!prev || prev.first !== best.first || prev.lunch !== best.lunch || prev.second !== best.second) moved = true;
        placed.set(key, best);
      }
    }
    let total = 0;
    for (const [t, v] of n) total += penalty(v) - penalty(net.get(t) || 0);
    for (const [key, p] of placed) { const day = cands.get(key).day; total += nudge * Math.abs(p.lunch + RULES.lunch / 2 - (day.S + day.E) / 2) / SLOT; }
    return { n, placed, total };
  }
  // Annealing from a finished run: move one random day to a random allowed triple at a time.
  function improve(res) {
    const n = res.n, placed = res.placed, keys = [...placed.keys()];
    if (!keys.length) return res;
    const get = t => n.get(t) || 0;
    const take = (a, b, sign) => { for (const [t, f] of slotParts(a, b)) n.set(t, get(t) - sign * f); };
    const parts = p => [[p.first, p.first + RULES.break], [p.lunch, p.lunch + RULES.lunch], [p.second, p.second + RULES.break]];
    const costOf = (p, day) => { let c = 0; for (const [a, b] of parts(p)) for (const [t, f] of slotParts(a, b)) { const v = get(t); c += penalty(v - f) - penalty(v); take(t, t + f * SLOT, 1); }
      for (const [a, b] of parts(p)) take(a, b, -1);                // undo the trial
      return c + nudge * Math.abs(p.lunch + RULES.lunch / 2 - (day.S + day.E) / 2) / SLOT; };
    const pick = l => l[Math.floor(rand() * l.length)];
    let current = res.total, best = { total: current, placed: new Map(placed), n: new Map(n) };
    const steps = anneal * keys.length;
    for (let i = 0; i < steps; i++) {
      const key = pick(keys), { c, day } = cands.get(key), old = placed.get(key);
      const first = pick(c.firsts), lunches = c.lunches.filter(l => gapOk(first + RULES.break, l));
      if (!lunches.length) continue;
      const lunch = pick(lunches), seconds = c.seconds.filter(x => gapOk(lunch + RULES.lunch, x));
      if (!seconds.length) continue;
      const next = { first, lunch, second: pick(seconds) };
      for (const [a, b] of parts(old)) take(a, b, -1);
      const delta = costOf(next, day) - costOf(old, day);
      const temp = Math.max(1e-9, (best.total || 1) * 0.02 * (1 - i / steps));
      if (delta < 0 || rand() < Math.exp(-delta / temp)) {
        for (const [a, b] of parts(next)) take(a, b, 1);
        placed.set(key, next); current += delta;
        if (current < best.total - 1e-9) best = { total: current, placed: new Map(placed), n: new Map(n) };
      } else for (const [a, b] of parts(old)) take(a, b, 1);
    }
    return best;
  }
  let best = null;
  for (let r = 0; r < Math.max(1, restarts) && base.length; r++) {
    const res = improve(run(r === 0 ? base : shuffled(base)));
    if (!best || res.total < best.total - 1e-9) best = res;
  }
  if (best) for (const [key, p] of best.placed) out.set(key, { first: p.first, lunch: p.lunch, second: p.second });
  return { plan: out, net: best ? best.n : new Map(net) };
}
// The cheapest (1st break, lunch, 2nd break) that keeps both gaps, from lists of [start, cost]: the
// best 1st break for each lunch, then the best (1st break, lunch) for each 2nd break. The lists are
// short (a few dozen 15 minute starts each), so checking every allowed pair is quick.
function bestTriple(c1, cL, c2) {
  const pairs = [];
  for (const [l, b] of cL) {
    let bestFirst = null;
    for (const f of c1) if (gapOk(f[0] + RULES.break, l) && (!bestFirst || f[1] < bestFirst[1] - 1e-9)) bestFirst = f;
    if (bestFirst) pairs.push([l, bestFirst[1] + b, bestFirst[0]]);
  }
  let best = null;
  for (const [s, d] of c2) {
    let bestPair = null;
    for (const q of pairs) if (gapOk(q[0] + RULES.lunch, s) && (!bestPair || q[1] < bestPair[1] - 1e-9)) bestPair = q;
    if (bestPair && (!best || bestPair[1] + d < best.total - 1e-9)) best = { total: bestPair[1] + d, first: bestPair[2], lunch: bestPair[0], second: s };
  }
  return best;
}
// Whether at least one (1st break, lunch, 2nd break) combination keeps both gaps.
function tripleExists(c) {
  return !!bestTriple(c.firsts.map(t => [t, 0]), c.lunches.map(t => [t, 0]), c.seconds.map(t => [t, 0]));
}

// The day's new events: fixed events as they were, working time cut around the breaks and lunch.
function buildDay(day, placed, breakTypeId, lunchTypeId) {
  const cuts = [[placed.first, placed.first + RULES.break, breakTypeId], [placed.lunch, placed.lunch + RULES.lunch, lunchTypeId], [placed.second, placed.second + RULES.break, breakTypeId]];
  const out = day.fixed.map(e => ({ type_id: e.type_id, start_time: e.start_time, end_time: e.end_time }));
  for (const w of day.work) {
    let pieces = [[w.start_time, w.end_time]];
    for (const [a, b] of cuts) pieces = pieces.flatMap(([x, y]) => (b <= x || a >= y ? [[x, y]] : [[x, a], [b, y]].filter(([p, q]) => q > p)));
    for (const [x, y] of pieces) out.push({ type_id: w.type_id, start_time: x, end_time: y });
  }
  for (const [a, b, type] of cuts) out.push({ type_id: type, start_time: a, end_time: b });
  return out.sort((a, b) => a.start_time - b.start_time || a.end_time - b.end_time);
}
const sameEvents = (a, b) => {
  const k = list => list.map(e => `${e.type_id}|${e.start_time}|${e.end_time}`).sort().join(",");
  return k(a) === k(b);
};
// Checks a planned day against the rules (used by the tests and as a last guard before writing).
function checkRules(day, p) {
  const errs = [];
  const okFree = (a, b) => inside(a, b, day.free);
  if (p.first < day.S + RULES.firstFrom || p.first > day.S + RULES.firstTo) errs.push("1st break must start 1 to 3 hours into the shift");
  if (!gapOk(p.first + RULES.break, p.lunch)) errs.push("lunch must start 1 to 3.5 hours after the 1st break");
  if (!gapOk(p.lunch + RULES.lunch, p.second)) errs.push("2nd break must start 1 to 3.5 hours after lunch");
  if (p.second + RULES.break > day.E - RULES.endGap || p.second + RULES.break < day.E - RULES.endMax) errs.push("2nd break must end 1 to 3 hours before the shift ends");
  if (!okFree(p.first, p.first + RULES.break) || !okFree(p.lunch, p.lunch + RULES.lunch) || !okFree(p.second, p.second + RULES.break)) errs.push("a break or lunch is on top of another event");
  return errs;
}

module.exports = { gapOk, bestTriple, SLOT, RULES, MIN_SHIFT, erlangC, serviceLevel, requiredAgents, contactsBySlot, dayBlocks, slotParts, prepareDay, candidates, planBreaks, buildDay, sameEvents, checkRules };
