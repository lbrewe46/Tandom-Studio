// Floor planning allocation: how much space each category block should get, and which planogram sizes fill it.
// Calculated by plain rules first, so the result is predictable and explainable; the AI agent (later) explains and drafts on top.
// The total is FIXED: it is the combined length of the sections in the selection. Nothing is pulled in from outside.
import { mergeFloorplanSettings } from "./model.js";

const sum = (xs) => xs.reduce((n, x) => n + x, 0);

// Share of sales divided by share of space. Above 1: under-spaced. Below 1: over-spaced.
export const spaceToSalesIndex = (salesShare, spaceShare) => (spaceShare > 0 ? salesShare / spaceShare : null);

// Targets in inches for each category, from a blend of sales share, profit share and growth, kept inside each category's
// minimum and maximum and summing to the fixed total (any flex reserve is held back first).
// categories: [{ id, sales, profit, growth (e.g. 0.05 = +5%), currentIn, minIn, maxIn }]
export function targetSizes({ categories, totalIn, weights = { sales: 0.5, profit: 0.35, growth: 0.15 }, flexPct = 0 }) {
  const cats = categories || [];
  const pool = totalIn * (1 - flexPct);
  const S = sum(cats.map((c) => c.sales || 0)) || 1, P = sum(cats.map((c) => c.profit || 0)) || 1;
  const growthBase = cats.map((c) => Math.max(0, 1 + (c.growth || 0)) * (c.currentIn || 0));
  const G = sum(growthBase) || 1;
  const wsum = (weights.sales || 0) + (weights.profit || 0) + (weights.growth || 0) || 1;
  const raw = cats.map((c, i) => ((weights.sales || 0) * ((c.sales || 0) / S) + (weights.profit || 0) * ((c.profit || 0) / P) + (weights.growth || 0) * (growthBase[i] / G)) / wsum);
  // water-fill: clamp to min and max, share what is left among those still free
  const out = new Array(cats.length).fill(null);
  let free = cats.map((_, i) => i), left = pool, guard = 0;
  while (free.length && guard++ < 50) {
    const share = sum(free.map((i) => raw[i])) || 1;
    let clamped = false;
    for (const i of [...free]) {
      const want = (raw[i] / share) * left;
      const lo = cats[i].minIn ?? 0, hi = cats[i].maxIn ?? Infinity;
      if (want < lo) { out[i] = lo; left -= lo; free = free.filter((x) => x !== i); clamped = true; }
      else if (want > hi) { out[i] = hi; left -= hi; free = free.filter((x) => x !== i); clamped = true; }
    }
    if (!clamped) { for (const i of free) out[i] = (raw[i] / share) * left; free = []; }
  }
  const sizes = cats.map((c, i) => ({ id: c.id, targetIn: Math.round(out[i] * 100) / 100, currentIn: c.currentIn || 0, changeIn: Math.round((out[i] - (c.currentIn || 0)) * 100) / 100 }));
  return { sizes, flexReserveIn: Math.round(totalIn * flexPct * 100) / 100, totalIn, feasible: sum(cats.map((c) => c.minIn ?? 0)) <= pool + 1e-6 };
}

// Planogram size options for a category that cover a target. Existing library sizes are always offered; if none is within a step of
// the target, two NEW sizes (just under and just over, rounded to the step) are proposed and marked "to be drafted".
export function sizeOptionsFor(existing, targetIn, settings) {
  const step = mergeFloorplanSettings(settings).newSizeStepIn;
  const opts = (existing || []).map((o) => ({ id: o.id, widthIn: o.widthIn, name: o.name || "", exists: true, toBeDrafted: false }));
  if (!opts.some((o) => Math.abs(o.widthIn - targetIn) <= step / 2)) {
    const lo = Math.floor(targetIn / step) * step, hi = Math.ceil(targetIn / step) * step;
    for (const w of new Set([lo, hi])) if (w > 0 && !opts.some((o) => Math.abs(o.widthIn - w) < 0.5)) opts.push({ id: `new-${w}`, widthIn: w, name: "", exists: false, toBeDrafted: true });
  }
  return opts;
}

// Choose one size per category so the total never exceeds the fixed length, leftover is small, sizes are close to targets and
// existing planograms are preferred over new ones. Exact search by dynamic programming over the inches used.
// categories: [{ id, targetIn, options: [{ id, widthIn, exists }] }]
export function chooseCombination({ categories, totalIn, newSizePenaltyIn = 6, leftoverWeight = 0.6, unit = 1, top = 3 }) {
  const cats = categories || [];
  const W = Math.floor(totalIn / unit + 1e-9);
  // states[c]: Map(usedUnits -> [{ cost, picks }]) keeping the best few
  let layer = new Map([[0, [{ cost: 0, picks: [] }]]]);
  for (const c of cats) {
    const next = new Map();
    for (const [used, list] of layer) {
      for (const o of c.options) {
        const u = used + Math.round(o.widthIn / unit);
        if (u > W) continue;
        const add = Math.abs(o.widthIn - c.targetIn) + (o.exists ? 0 : newSizePenaltyIn);
        const cur = next.get(u) || [];
        for (const s of list) cur.push({ cost: s.cost + add, picks: [...s.picks, { categoryId: c.id, optionId: o.id, widthIn: o.widthIn, exists: o.exists !== false }] });
        cur.sort((a, b) => a.cost - b.cost);
        next.set(u, cur.slice(0, top * 2));
      }
    }
    layer = next;
    if (!layer.size) return { ok: false, reason: "no_combination_fits", combos: [] };
  }
  const all = [];
  for (const [used, list] of layer) for (const s of list) {
    const leftoverIn = Math.round((totalIn - sum(s.picks.map((p) => p.widthIn))) * 100) / 100;
    all.push({ cost: s.cost + leftoverIn * leftoverWeight, picks: s.picks, usedIn: Math.round((totalIn - leftoverIn) * 100) / 100, leftoverIn, usesNewSizes: s.picks.some((p) => !p.exists) });
  }
  all.sort((a, b) => a.cost - b.cost);
  const seen = new Set(), combos = [];
  for (const a of all) { const k = a.picks.map((p) => p.optionId).join("|"); if (!seen.has(k)) { seen.add(k); combos.push(a); } if (combos.length >= top) break; }
  return { ok: true, combos, best: combos[0] };
}

// Group reallocation in one call: targets, options (existing first, then proposed), and the recommended combinations with a reason per category.
export function reallocateGroup({ categories, totalIn, optionsByCategory = {}, settings, weights, flexPct }) {
  const s = mergeFloorplanSettings(settings);
  const t = targetSizes({ categories, totalIn, weights, flexPct: flexPct ?? 0 });
  const withOptions = t.sizes.map((x) => ({ id: x.id, targetIn: x.targetIn, options: sizeOptionsFor(optionsByCategory[x.id] || [], x.targetIn, s) }));
  const choice = chooseCombination({ categories: withOptions, totalIn: totalIn - t.flexReserveIn });
  const reasons = (choice.best?.picks || []).map((p) => {
    const tg = t.sizes.find((x) => x.id === p.categoryId);
    const dir = p.widthIn > tg.currentIn ? "grows" : p.widthIn < tg.currentIn ? "shrinks" : "stays";
    return { categoryId: p.categoryId, fromIn: tg.currentIn, toIn: p.widthIn, targetIn: tg.targetIn, direction: dir, newSize: !p.exists, reason: `${dir} from ${tg.currentIn} in to ${p.widthIn} in (target ${tg.targetIn} in)${p.exists ? "" : "; new size to be drafted"}` };
  });
  return { targets: t, choice, reasons, toBeDrafted: (choice.best?.picks || []).filter((p) => !p.exists) };
}

// ---- cooler and freezer pools (zero-sum) ----
// pool: { id, doors: [{ id, categoryId, share? }] }. A door can hold one category or be split (shares add to 1).
export const poolShares = (pool) => {
  const out = {};
  for (const d of pool.doors || []) {
    const parts = d.splits?.length ? d.splits : [{ categoryId: d.categoryId, share: 1 }];
    for (const p of parts) out[p.categoryId] = Math.round(((out[p.categoryId] || 0) + p.share) * 1000) / 1000;
  }
  return out;
};
// Move `doors` (a number, fractions allowed) of space from one category to another inside the same pool. The total never changes.
export function moveInPool(pool, fromCategory, toCategory, doors) {
  const shares = poolShares(pool);
  if ((shares[fromCategory] || 0) + 1e-9 < doors) return { ok: false, reason: "donor_has_too_little", have: shares[fromCategory] || 0 };
  const next = { ...shares, [fromCategory]: Math.round(((shares[fromCategory] || 0) - doors) * 1000) / 1000, [toCategory]: Math.round(((shares[toCategory] || 0) + doors) * 1000) / 1000 };
  if (Math.abs(sum(Object.values(next)) - sum(Object.values(shares))) > 1e-6) return { ok: false, reason: "total_changed" };
  return { ok: true, shares: next };
}
// Candidate donors for a growing category: over-spaced categories in the same pool, most over-spaced first.
export function poolDonors(pool, indexByCategory, growingCategory) {
  const shares = poolShares(pool);
  return Object.keys(shares).filter((c) => c !== growingCategory && shares[c] > 0).map((c) => ({ categoryId: c, doors: shares[c], index: indexByCategory?.[c] ?? null }))
    .sort((a, b) => (a.index ?? 1) - (b.index ?? 1));
}
