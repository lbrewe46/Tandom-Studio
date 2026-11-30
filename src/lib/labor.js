// Reset labor: how many hours a planogram reset takes at a store, and which weeks to put that work in so no store is
// overloaded. Pure functions only (no React, no database) so the browser and the Node tests run exactly the same code.
//
// Three steps
//   1. countResetChanges(planogram, predecessor)  what physically changes on the shelf, versus the planogram it replaces
//   2. estimateResetHours(counts, settings, ...)  hours from those counts and the labor standards (minutes per kind of change)
//   3. scheduleResets({ jobs, ... })               spreads the jobs over the weeks before each event date, within each store's
//                                                   weekly capacity, skipping corporate blackout weeks
// The standards ship as PLACEHOLDERS: nothing here knows how long a reset really takes at your stores. Actual hours recorded
// at completion are compared against the estimates (laborCalibration) so the standards can be corrected.

export const LABOR_STANDARD_FIELDS = [
  { id: "setup", label: "Setup per store visit (travel, prep, paperwork)", unit: "min" },
  { id: "perSection", label: "Each section touched (clear, clean, reset)", unit: "min" },
  { id: "newItem", label: "New item (get inventory, tag, place)", unit: "min" },
  { id: "removedItem", label: "Removed item (pull, mark down or return)", unit: "min" },
  { id: "movedItem", label: "Item moved to another spot", unit: "min" },
  { id: "facingChange", label: "Facing, stack or cap change", unit: "min" },
  { id: "fixtureAddRemove", label: "Fixture added or removed", unit: "min" },
  { id: "fixtureMove", label: "Fixture repositioned", unit: "min" },
];
export const DEFAULT_LABOR_STANDARDS = { setup: 30, perSection: 5, newItem: 4, removedItem: 3, movedItem: 2.5, facingChange: 1.5, fixtureAddRemove: 20, fixtureMove: 8 };

export const LABOR_POOLS = [
  { id: "store", label: "Store associates" },
  { id: "crew", label: "Outside reset crew" },
];

// capacity.<pool>: hours per store per week that pool can give to resets. A store's own number wins over its format's.
export const DEFAULT_LABOR_SETTINGS = {
  standards: DEFAULT_LABOR_STANDARDS,
  standardsReviewed: false,          // false until someone confirms (or corrects) the placeholder standards
  categoryFactor: {},                // { [category]: multiplier } for bulky or fiddly categories
  defaultPool: "store",
  poolByCategory: {},                // { [category]: "store" | "crew" }
  capacity: {
    store: { default: 12, byFormat: {}, byStore: {} },
    crew: { default: 16, byFormat: {}, byStore: {} },
  },
};

export function mergeLaborSettings(saved) {
  const s = saved && typeof saved === "object" ? saved : {};
  const cap = (pool) => ({ ...DEFAULT_LABOR_SETTINGS.capacity[pool], ...((s.capacity || {})[pool] || {}) });
  return {
    ...DEFAULT_LABOR_SETTINGS,
    ...s,
    standards: { ...DEFAULT_LABOR_STANDARDS, ...(s.standards || {}) },
    categoryFactor: { ...(s.categoryFactor || {}) },
    poolByCategory: { ...(s.poolByCategory || {}) },
    capacity: { store: cap("store"), crew: cap("crew") },
  };
}

// ---- dates (ISO yyyy-mm-dd strings, UTC so daylight saving never shifts a day) --------------------------------------
const DAY = 86400000;
const toMs = (iso) => { const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number); return Date.UTC(y, (m || 1) - 1, d || 1); };
const fromMs = (ms) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (iso, n) => fromMs(toMs(iso) + n * DAY);
export const daysBetween = (a, b) => Math.round((toMs(b) - toMs(a)) / DAY);
// Monday of the week a date falls in
export const weekStartISO = (iso) => { const dow = new Date(toMs(iso)).getUTCDay(); return addDays(iso, -((dow + 6) % 7)); };

// ---- 1. what changes ------------------------------------------------------------------------------------------------
const round1 = (n) => Math.round((Number(n) || 0) * 2) / 2; // shelf heights match to the nearest half inch
const placementSig = (pl) => [Math.max(1, Math.round(Number(pl.facings) || 1)), Math.max(1, Math.round(Number(pl.high) || 1)), Math.max(1, Math.round(Number(pl.deep) || 1)), pl.cap && Number(pl.cap.count) > 0 ? `${pl.cap.productId || ""}x${Math.round(Number(pl.cap.count))}` : "", pl.orientation || "front", pl.rotation || 0].join("/");

// Pair each fixture of the new section with the closest same-type fixture of the old one. Fixture instance ids are
// regenerated when a version is copied, so position and type are what identify a shelf from one version to the next.
function pairFixtures(oldFxs, newFxs) {
  const unmatched = new Set(oldFxs);
  const pairs = [], added = [];
  [...newFxs].sort((a, b) => (a.notchY || 0) - (b.notchY || 0)).forEach((n) => {
    let best = null, bestD = Infinity;
    unmatched.forEach((o) => {
      if (o.fixtureId !== n.fixtureId) return;
      const d = Math.abs((o.notchY || 0) - (n.notchY || 0)) + 0.1 * Math.abs((o.xOffset || 0) - (n.xOffset || 0));
      if (d < bestD) { best = o; bestD = d; }
    });
    if (best) { unmatched.delete(best); pairs.push([best, n]); } else added.push(n);
  });
  return { pairs, added, removed: [...unmatched] };
}

// number of items that are out of sequence: everything not in the longest run that kept its relative order
function outOfSequence(oldOrder, newOrder) {
  const pos = new Map(oldOrder.map((id, i) => [id, i]));
  const seq = newOrder.filter((id) => pos.has(id)).map((id) => pos.get(id));
  const tails = [];
  seq.forEach((v) => { let lo = 0, hi = tails.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (tails[mid] < v) lo = mid + 1; else hi = mid; } tails[lo] = v; });
  return seq.length - tails.length;
}

export function countResetChanges(planogram, predecessor) {
  const sections = planogram?.sections || [];
  const firstSet = !predecessor;
  const prevSections = predecessor?.sections || [];
  const touched = new Set();
  const counts = { newItems: 0, removedItems: 0, movedItems: 0, facingChanges: 0, fixturesAdded: 0, fixturesRemoved: 0, fixturesMoved: 0, sectionsTouched: 0, firstSet };

  // item facts per version: first spot of each product, and its facing signature summed over its placements
  const facts = (secs) => {
    const spots = new Map(), sigs = new Map();
    secs.forEach((sec, si) => (sec.fixtures || []).forEach((fx) => (fx.placements || []).forEach((pl) => {
      if (!pl.productId) return;
      if (!spots.has(pl.productId)) spots.set(pl.productId, { si, fxInst: fx.id });
      sigs.set(pl.productId, [...(sigs.get(pl.productId) || []), placementSig(pl)]);
    })));
    sigs.forEach((v, k) => sigs.set(k, v.sort().join("+")));
    return { spots, sigs };
  };
  const now = facts(sections), before = facts(prevSections);

  // fixtures, section by section
  const fxMap = new Map(); // old fixture instance id -> new fixture instance id
  const secCount = Math.max(sections.length, prevSections.length);
  for (let si = 0; si < secCount; si++) {
    const { pairs, added, removed } = pairFixtures(prevSections[si]?.fixtures || [], sections[si]?.fixtures || []);
    pairs.forEach(([o, n]) => {
      fxMap.set(o.id, n.id);
      if (!firstSet && (Math.abs((o.notchY || 0) - (n.notchY || 0)) > 0.5 || Math.abs((o.xOffset || 0) - (n.xOffset || 0)) > 0.5)) { counts.fixturesMoved++; touched.add(si); }
    });
    if (!firstSet) removed.forEach(() => { counts.fixturesRemoved++; touched.add(si); });
    added.forEach(() => { counts.fixturesAdded++; touched.add(si); }); // with no predecessor, every fixture is being set for the first time
    if (firstSet && (sections[si]?.fixtures || []).length) touched.add(si);
    // order on each shelf that kept its fixture
    pairs.forEach(([o, n]) => {
      const oi = (o.placements || []).map((p) => p.productId), ni = (n.placements || []).map((p) => p.productId);
      const common = new Set(oi.filter((id) => ni.includes(id)));
      const oo = outOfSequence(oi.filter((id) => common.has(id)), ni.filter((id) => common.has(id)));
      if (oo > 0 && !firstSet) { counts.movedItems += oo; touched.add(si); }
    });
  }

  // items
  now.spots.forEach((spot, id) => {
    if (!before.spots.has(id)) { counts.newItems++; touched.add(spot.si); return; }
    if (firstSet) return;
    const was = before.spots.get(id);
    if (fxMap.get(was.fxInst) !== spot.fxInst) { counts.movedItems++; touched.add(spot.si); } // a different shelf (or section) than before
    if (before.sigs.get(id) !== now.sigs.get(id)) { counts.facingChanges++; touched.add(spot.si); }
  });
  before.spots.forEach((spot, id) => { if (!now.spots.has(id)) { counts.removedItems++; touched.add(spot.si); } });

  counts.sectionsTouched = touched.size;
  return counts;
}

// ---- 2. hours -------------------------------------------------------------------------------------------------------
export function estimateResetHours(counts, settings, category) {
  const st = { ...DEFAULT_LABOR_STANDARDS, ...(settings?.standards || {}) };
  const factor = Number(settings?.categoryFactor?.[category]) > 0 ? Number(settings.categoryFactor[category]) : 1;
  const rows = [
    ["New items", counts.newItems, st.newItem], ["Removed items", counts.removedItems, st.removedItem], ["Items moved", counts.movedItems, st.movedItem],
    ["Facing / stack / cap changes", counts.facingChanges, st.facingChange], ["Fixtures added or removed", counts.fixturesAdded + counts.fixturesRemoved, st.fixtureAddRemove],
    ["Fixtures repositioned", counts.fixturesMoved, st.fixtureMove], ["Sections touched", counts.sectionsTouched, st.perSection],
  ].filter(([, n]) => n > 0).map(([label, count, each]) => ({ label, count, minEach: each, minutes: count * each }));
  const work = rows.reduce((t, r) => t + r.minutes, 0);
  if (work === 0) return { hours: 0, minutes: 0, lines: [], factor, noChanges: true, basis: counts.firstSet ? "full set" : "changes" };
  const lines = [{ label: "Setup per store visit", count: 1, minEach: st.setup, minutes: st.setup }, ...rows];
  const minutes = (work + st.setup) * factor;
  return { hours: Math.round((minutes / 60) * 10) / 10, minutes, lines, factor, noChanges: false, basis: counts.firstSet ? "full set" : "changes" };
}

// ---- 3. scheduling --------------------------------------------------------------------------------------------------
// A blackout is an event whose type id is "blackout" or whose type label says so. Any week it touches is closed.
export function blackoutRanges(events, eventTypes) {
  const isBlackoutType = (t) => t?.id === "blackout" || /blackout/i.test(t?.label || "");
  const ids = new Set((eventTypes || []).filter(isBlackoutType).map((t) => t.id));
  ids.add("blackout");
  return (events || []).filter((e) => ids.has(e.type) && e.startDate).map((e) => ({ id: e.id, name: e.name, start: e.startDate, end: e.endDate || e.startDate }));
}

export function storeCapacityHours(store, pool, settings) {
  const c = settings?.capacity?.[pool] || {};
  const own = Number(c.byStore?.[store?.id]);
  if (Number.isFinite(own) && c.byStore?.[store?.id] !== "" && c.byStore?.[store?.id] != null) return Math.max(0, own);
  const fmt = Number(c.byFormat?.[store?.format]);
  if (Number.isFinite(fmt) && c.byFormat?.[store?.format] !== "" && c.byFormat?.[store?.format] != null) return Math.max(0, fmt);
  return Math.max(0, Number(c.default) || 0);
}

export function poolForPlanogram(planogram, settings) {
  const own = planogram?.laborPool;
  if (own === "store" || own === "crew") return own;
  const byCat = settings?.poolByCategory?.[planogram?.category];
  if (byCat === "store" || byCat === "crew") return byCat;
  return settings?.defaultPool === "crew" ? "crew" : "store";
}

// Turns approved and pending planograms into one job per assigned store.
//   statusOf(p) -> "wip"|"approved"|"pending"|"live"|"historical"   predecessorOf(p) -> the planogram being replaced, or null
export function buildResetJobs({ planograms, stores, settings, today, statusOf, predecessorOf, includeWip = false, leadDays = 21 }) {
  const storeById = new Map((stores || []).map((s) => [s.id, s]));
  const jobs = [], skipped = [], estimates = {};
  (planograms || []).forEach((pg) => {
    const status = statusOf ? statusOf(pg) : pg.status || "wip";
    if (!(status === "approved" || status === "pending" || (includeWip && status === "wip"))) return;
    if (!pg.eventDate) { skipped.push({ planogramId: pg.id, name: pg.name, reason: "no event date" }); return; }
    const known = Array.from(new Set(pg.storeIds || [])).filter((id) => storeById.has(id));
    if (known.length === 0) { skipped.push({ planogramId: pg.id, name: pg.name, reason: "no stores assigned" }); return; }
    const counts = countResetChanges(pg, predecessorOf ? predecessorOf(pg) : null);
    const est = estimateResetHours(counts, settings, pg.category);
    estimates[pg.id] = { counts, estimate: est };
    if (est.noChanges) { skipped.push({ planogramId: pg.id, name: pg.name, reason: "no changes from the version it replaces" }); return; }
    const pool = poolForPlanogram(pg, settings);
    const windowStart = addDays(pg.eventDate, -leadDays);
    known.forEach((storeId) => {
      if (pg.execution?.[storeId]?.status === "completed") return;
      jobs.push({
        id: `${pg.id}::${storeId}`, planogramId: pg.id, planogramName: pg.name, category: pg.category || "", storeId, storeName: storeById.get(storeId).name,
        hours: est.hours, pool, eventDate: pg.eventDate, windowStart: windowStart > today ? windowStart : today, windowEnd: pg.eventDate, overdue: pg.eventDate < today, status,
      });
    });
  });
  return { jobs, skipped, estimates };
}

// Spread the jobs over weeks. Capacity is per store, per labor pool, per week. Jobs with the smallest window go first; each
// takes the week that leaves it least loaded (earlier on ties), is split across weeks when no single week can hold it, and
// when the window simply doesn't have the hours the shortfall is laid across the window so the grid shows the overload.
export function scheduleResets({ jobs, stores, settings, blackouts = [], today }) {
  const storeById = new Map((stores || []).map((s) => [s.id, s]));
  const closed = (weekStart) => blackouts.some((b) => b.start <= addDays(weekStart, 6) && b.end >= weekStart);
  const findings = [];
  const out = jobs.map((j) => ({ ...j, assigned: [], shortfall: 0 }));
  const load = {}; // load[storeId][pool][weekStart] = hours
  const cap = {};  // cap[storeId][pool][weekStart] = usable hours (0 when closed)
  const weeksSeen = new Set();

  const groups = new Map();
  out.forEach((j) => { const k = j.storeId + "|" + j.pool; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(j); });

  groups.forEach((list) => {
    const store = storeById.get(list[0].storeId);
    const full = storeCapacityHours(store, list[0].pool, settings);
    const weeklyCap = (j) => {
      const res = [];
      const first = weekStartISO(j.overdue ? today : j.windowStart), last = weekStartISO(j.overdue ? today : j.windowEnd);
      for (let w = first; w <= last; w = addDays(w, 7)) {
        const from = j.windowStart > w ? j.windowStart : w;
        const toDay = addDays(w, 6);
        const to = !j.overdue && j.windowEnd < toDay ? j.windowEnd : toDay; // an overdue job gets what is left of this week
        const days = Math.max(0, daysBetween(from, to) + 1);
        const blocked = closed(w);
        res.push({ weekStart: w, capacity: blocked ? 0 : (full * Math.min(7, days)) / 7, blocked });
      }
      return res;
    };
    const used = new Map();     // weekStart -> hours placed (this store and pool)
    const capacity = new Map(); // weekStart -> best-known capacity for that week
    list.forEach((j) => { j._weeks = weeklyCap(j); j._weeks.forEach((w) => { capacity.set(w.weekStart, Math.max(capacity.get(w.weekStart) || 0, w.capacity)); weeksSeen.add(w.weekStart); }); });
    list.sort((a, b) => a._weeks.filter((w) => w.capacity > 0).length - b._weeks.filter((w) => w.capacity > 0).length || (a.windowEnd < b.windowEnd ? -1 : a.windowEnd > b.windowEnd ? 1 : 0) || b.hours - a.hours);

    list.forEach((j) => {
      const open = j._weeks.filter((w) => w.capacity > 0);
      const room = (w) => Math.max(0, capacity.get(w.weekStart) - (used.get(w.weekStart) || 0));
      const put = (w, h) => { if (h <= 0) return; used.set(w.weekStart, (used.get(w.weekStart) || 0) + h); const e = j.assigned.find((a) => a.weekStart === w.weekStart); if (e) e.hours = Math.round((e.hours + h) * 100) / 100; else j.assigned.push({ weekStart: w.weekStart, hours: Math.round(h * 100) / 100 }); };
      const whole = open.filter((w) => room(w) + 1e-9 >= j.hours);
      if (whole.length) {
        let best = whole[0], bestU = Infinity;
        whole.forEach((w) => { const u = ((used.get(w.weekStart) || 0) + j.hours) / capacity.get(w.weekStart); if (u < bestU - 1e-9) { best = w; bestU = u; } });
        put(best, j.hours);
      } else {
        let left = j.hours;
        [...open].sort((a, b) => room(b) - room(a)).forEach((w) => { const h = Math.min(left, room(w)); put(w, h); left -= h; });
        if (left > 1e-9) {
          j.shortfall = Math.round(left * 10) / 10;
          const spread = open.length ? open : j._weeks.slice(-1);
          spread.forEach((w) => put(w, left / spread.length));
        }
      }
      if (j.shortfall > 0) {
        const have = open.reduce((t, w) => t + w.capacity, 0);
        findings.push({ type: open.length === 0 ? "blackout" : "infeasible", planogramId: j.planogramId, planogramName: j.planogramName, storeId: j.storeId, storeName: j.storeName, pool: j.pool, needHours: j.hours, windowHours: Math.round(have * 10) / 10, shortfall: j.shortfall, overdue: j.overdue });
      } else if (j.overdue) {
        findings.push({ type: "overdue", planogramId: j.planogramId, planogramName: j.planogramName, storeId: j.storeId, storeName: j.storeName, pool: j.pool, needHours: j.hours, windowHours: 0, shortfall: 0, overdue: true });
      }
    });
    used.forEach((h, w) => {
      const sid = list[0].storeId, pool = list[0].pool;
      ((load[sid] = load[sid] || {})[pool] = load[sid][pool] || {})[w] = Math.round(h * 100) / 100;
      ((cap[sid] = cap[sid] || {})[pool] = cap[sid][pool] || {})[w] = Math.round(capacity.get(w) * 100) / 100;
    });
    // closed weeks and empty weeks still belong in the grid
    capacity.forEach((c, w) => { const sid = list[0].storeId, pool = list[0].pool; ((cap[sid] = cap[sid] || {})[pool] = cap[sid][pool] || {})[w] = Math.round(c * 100) / 100; });
  });

  const weeks = [...weeksSeen].sort();
  const rows = [];
  Object.keys(cap).forEach((sid) => Object.keys(cap[sid]).forEach((pool) => {
    const cells = weeks.map((w) => {
      const c = cap[sid][pool][w], h = (load[sid]?.[pool] || {})[w] || 0;
      return { weekStart: w, hours: h, capacity: c == null ? null : c, blocked: closed(w), over: c != null && h > c + 1e-9 };
    });
    const total = cells.reduce((t, c) => t + c.hours, 0);
    rows.push({ storeId: sid, storeName: storeById.get(sid)?.name || sid, pool, cells, totalHours: Math.round(total * 10) / 10, peak: Math.max(0, ...cells.map((c) => (c.capacity > 0 ? c.hours / c.capacity : c.hours > 0 ? 9 : 0))), anyOver: cells.some((c) => c.over) });
  }));
  rows.sort((a, b) => Number(b.anyOver) - Number(a.anyOver) || b.peak - a.peak || a.storeName.localeCompare(b.storeName));
  return { jobs: out, rows, weeks, findings, blackoutWeeks: weeks.filter(closed) };
}

// ---- estimate accuracy ----------------------------------------------------------------------------------------------
// Completed store resets that recorded both the estimate (at completion) and the hours the store reported.
export function laborCalibration(planograms) {
  const per = [];
  (planograms || []).forEach((pg) => {
    const rows = Object.values(pg.execution || {}).filter((e) => e && e.status === "completed" && Number(e.hoursSpent) > 0 && Number(e.estimatedHours) > 0);
    if (!rows.length) return;
    const est = rows.reduce((t, e) => t + Number(e.estimatedHours), 0), act = rows.reduce((t, e) => t + Number(e.hoursSpent), 0);
    per.push({ planogramId: pg.id, name: pg.name, category: pg.category || "", stores: rows.length, estimated: Math.round(est * 10) / 10, actual: Math.round(act * 10) / 10, ratio: act / est });
  });
  const est = per.reduce((t, r) => t + r.estimated, 0), act = per.reduce((t, r) => t + r.actual, 0);
  const stores = per.reduce((t, r) => t + r.stores, 0);
  return { rows: per.sort((a, b) => Math.abs(b.ratio - 1) - Math.abs(a.ratio - 1)), ratio: est > 0 ? act / est : null, stores };
}

// Every time standard multiplied by the same factor (what "your actuals run 1.3x the estimate" means), to the nearest 0.1 minute
export function scaleStandards(standards, factor) {
  const f = Number(factor);
  if (!(f > 0)) return standards;
  const out = {};
  Object.keys({ ...DEFAULT_LABOR_STANDARDS, ...standards }).forEach((k) => { out[k] = Math.round(Number({ ...DEFAULT_LABOR_STANDARDS, ...standards }[k]) * f * 10) / 10; });
  return out;
}
