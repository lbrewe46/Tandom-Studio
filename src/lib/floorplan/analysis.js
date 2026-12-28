// Select part of a floor plan and analyze it with the store's product performance.
// Pure functions: the screen, the tests and (later) the overlays and reports share them.
//
// How sales reach a spot on the floor:
//  1. A planogram placed on a block is laid along the block (as drawn on the floor plan). Each planogram section covers a stretch of that block,
//     and a physical section covers a stretch too. Where they overlap, the products in that planogram section sit on that physical section,
//     in proportion to the overlap. When the cuts line up the overlap is whole (1 or 0); when they do not it is a fraction and the figure is an estimate.
//  2. A product's sales for the store are shared across everywhere it sits on this floor plan, in proportion to those weights, so nothing is counted twice
//     and the plan's total equals the sales of the products on it.
//  3. A selection is any set of physical sections; its figures are the sum over those sections.
import { gondolaRuns, gondolaById, runParentId, gondolaFrame } from "./model.js";
import { blockSections, layoutPlacements, blockLengthIn } from "./geometry.js";
import { secKey, sectionRects, gondolaBox, polysOverlap } from "./editor.js";

const DAY = 86400000;
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const addDays = (isoDate, n) => iso(Date.parse(isoDate + "T00:00:00Z") + n * DAY);
const sum = (a) => a.reduce((n, x) => n + x, 0);
const EPS = 0.001;

// ---------- periods ----------
// The most recent week with any sales for this store.
export function latestWeek(perf, storeId) {
  let best = "";
  for (const recs of Object.values(perf || {})) for (const r of recs || []) if (r.storeId === storeId && r.weekEnding > best) best = r.weekEnding;
  return best || null;
}
// `weeks` weeks ending on `endISO` (default: the latest week with data), and the same number of weeks just before.
export function periodWindows(perf, storeId, { weeks = 13, endISO } = {}) {
  const end = endISO || latestWeek(perf, storeId); if (!end) return null;
  const span = weeks * 7 - 1;
  const cur = { start: addDays(end, -span), end };
  const pEnd = addDays(cur.start, -1);
  return { weeks, cur, prior: { start: addDays(pEnd, -span), end: pEnd } };
}
// A planogram counts from its event date: the first week that starts on or after it (a week is named for the day it ends). Returns how many of the
// current window's weeks fall on or after that, so a block whose planogram went in last month is not judged on weeks it was not on the shelf.
export function settledWeeks(win, eventDate) {
  if (!eventDate || !win) return win ? win.weeks : 0;
  const from = addDays(eventDate, 6);
  if (from <= win.cur.start) return win.weeks;
  if (from > win.cur.end) return 0;
  return Math.min(win.weeks, Math.floor((Date.parse(win.cur.end + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / (7 * DAY)) + 1);
}
export const MIN_SETTLED_WEEKS = 4;
const blank = () => ({ units: 0, sales: 0, cost: 0 });
// One pass over the performance data for one store: per product and for the whole store, current and prior window.
export function perfIndex(perf, storeId, win, fromByProduct = null) {
  const byProduct = new Map(); const store = { cur: blank(), prior: blank() };
  for (const [pid, recs] of Object.entries(perf || {})) {
    for (const r of recs || []) {
      if (r.storeId !== storeId) continue;
      const w = r.weekEnding >= win.cur.start && r.weekEnding <= win.cur.end ? "cur" : r.weekEnding >= win.prior.start && r.weekEnding <= win.prior.end ? "prior" : null;
      if (!w) continue;
      if (w === "cur" && fromByProduct && fromByProduct.has(pid) && r.weekEnding < addDays(fromByProduct.get(pid), 6)) continue; // before its planogram went in
      const u = Number(r.units) || 0, s = u * (Number(r.price) || 0), c = u * (Number(r.unitCost) || 0);
      let e = byProduct.get(pid); if (!e) { e = { cur: blank(), prior: blank() }; byProduct.set(pid, e); }
      e[w].units += u; e[w].sales += s; e[w].cost += c;
      store[w].units += u; store[w].sales += s; store[w].cost += c;
    }
  }
  return { byProduct, store };
}

// ---------- attribution ----------
// Products in each section of a planogram (each product once per section).
export function planogramSectionProducts(pg) {
  return (pg?.sections || []).map((s) => [...new Set((s.fixtures || []).flatMap((f) => (f.placements || []).map((p) => p.productId)).filter(Boolean))]);
}
const overlap = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

// Every (physical section, product, placement) with its weight, for the whole floor plan.
export function attribute(plan, planograms) {
  const pgById = new Map((planograms || []).map((p) => [p.id, p]));
  const cells = []; const placementInfo = new Map(); const missing = [];
  for (const block of plan.blocks || []) {
    const secs = blockSections(plan, block); if (!secs.length) continue;
    const laid = layoutPlacements(plan, block);
    for (const pl of laid.placed) {
      const pg = pl.planogramId ? pgById.get(pl.planogramId) : null;
      const info = { placementId: pl.placementId, blockId: block.id, blockName: block.name, name: pl.name, planogramId: pl.planogramId, category: pg?.category || "", widthIn: pl.widthIn, estimate: false, known: !!pg, eventDate: pg?.eventDate || null };
      placementInfo.set(pl.placementId, info);
      if (!pg) { missing.push({ placementId: pl.placementId, name: pl.name, reason: pl.planogramId ? "planogram_missing" : "not_in_library" }); continue; }
      const widths = (pg.sections || []).map((s) => Number(s.width) || 0);
      const total = sum(widths); if (!(total > 0)) { info.estimate = true; continue; }
      const scale = pl.widthIn / total; if (Math.abs(pl.widthIn - total) > 1) info.estimate = true;
      const prods = planogramSectionProducts(pg);
      let at = pl.startInBlock;
      widths.forEach((w, j) => {
        const a = at, b = at + w * scale; at = b;
        if (!(w > 0) || !prods[j].length) return;
        for (const s of secs) {
          const o = overlap(a, b, s.startInBlock, s.startInBlock + s.widthIn); if (o < EPS) continue;
          const weight = o / (b - a);
          if (weight < 0.98) info.estimate = true;
          for (const pid of prods[j]) cells.push({ key: secKey(s.gondolaId, s.index), pid, placementId: pl.placementId, weight, overlapIn: o });
        }
      });
    }
  }
  const productWeight = new Map(), productFrom = new Map();
  for (const c of cells) {
    productWeight.set(c.pid, (productWeight.get(c.pid) || 0) + c.weight);
    const d = placementInfo.get(c.placementId)?.eventDate; if (d && (!productFrom.has(c.pid) || d > productFrom.get(c.pid))) productFrom.set(c.pid, d);
  }
  return { cells, placementInfo, productWeight, productFrom, missing };
}

// ---------- the analysis ----------
const pct = (cur, prior) => (prior > 0 ? ((cur - prior) / prior) * 100 : null);
const metrics = (cur, prior, feet) => {
  const profit = cur.sales - cur.cost;
  return { sales: cur.sales, units: cur.units, profit, marginPct: cur.sales > 0 ? (profit / cur.sales) * 100 : 0, feet, salesPerFt: feet > 0 ? cur.sales / feet : 0, profitPerFt: feet > 0 ? profit / feet : 0, priorSales: prior.sales, trendPct: pct(cur.sales, prior.sales) };
};
export const sectionLabel = (plan, key) => { const i = key.lastIndexOf(":"); const g = gondolaById(plan, key.slice(0, i)); return g ? { label: g.label || "Gondola", side: g.side || null, idx: Number(key.slice(i + 1)), widthIn: g.sections[Number(key.slice(i + 1))]?.widthIn || 0 } : null; };

// refs: [{gondolaId (a run id), idx}]. Returns null when the plan has no store.
export function analyzeSelection(plan, { planograms, perf, productNames = new Map(), refs, weeks = 13, endISO, settle = true, minSettled = MIN_SETTLED_WEEKS } = {}) {
  const storeId = plan.storeId; if (!storeId) return { ok: false, error: "no_store" };
  const win = periodWindows(perf, storeId, { weeks, endISO }); if (!win) return { ok: false, error: "no_performance" };
  const at = attribute(plan, planograms);
  // Only weeks since each product's planogram went in count. A product that has been in for fewer weeks than the window is scaled to the window's length,
  // so blocks stay comparable; a placement with too few weeks is flagged too new instead of being judged.
  const idx = perfIndex(perf, storeId, win, settle ? at.productFrom : null);
  if (settle) for (const [pid, e] of idx.byProduct) {
    const from = at.productFrom.get(pid); if (!from) continue;
    const n = settledWeeks(win, from); if (n <= 0 || n >= win.weeks) continue;
    const k = win.weeks / n; e.cur.units *= k; e.cur.sales *= k; e.cur.cost *= k;
  }
  const sel = new Set(refs.map((r) => secKey(r.gondolaId, r.idx)));
  const allKeys = []; for (const g of gondolaRuns(plan)) g.sections.forEach((s, i) => allKeys.push({ key: secKey(g.id, i), widthIn: s.widthIn }));
  const planFeet = sum(allKeys.map((k) => k.widthIn)) / 12;
  const selSecs = allKeys.filter((k) => sel.has(k.key));
  const selFeet = sum(selSecs.map((k) => k.widthIn)) / 12;

  const share = (pid, w, which) => { const e = idx.byProduct.get(pid); const W = at.productWeight.get(pid); if (!e || !W) return blank(); const f = w / W; const m = e[which]; return { units: m.units * f, sales: m.sales * f, cost: m.cost * f }; };
  const addTo = (acc, m) => { acc.units += m.units; acc.sales += m.sales; acc.cost += m.cost; };
  const tot = { cur: blank(), prior: blank() };
  const bySection = new Map(), byPlacement = new Map(), byProduct = new Map();
  for (const k of selSecs) bySection.set(k.key, { cur: blank(), prior: blank() });
  // the whole plan's attributed sales: the sales of the products that sit on it
  const planTot = { cur: blank(), prior: blank() };
  for (const [pid] of at.productWeight) { const e = idx.byProduct.get(pid); if (!e) continue; addTo(planTot.cur, e.cur); addTo(planTot.prior, e.prior); }
  for (const c of at.cells) {
    if (!sel.has(c.key)) continue;
    const cur = share(c.pid, c.weight, "cur"), prior = share(c.pid, c.weight, "prior");
    addTo(tot.cur, cur); addTo(tot.prior, prior);
    addTo(bySection.get(c.key).cur, cur); addTo(bySection.get(c.key).prior, prior);
    let p = byPlacement.get(c.placementId); if (!p) { p = { cur: blank(), prior: blank(), inIn: new Map() }; byPlacement.set(c.placementId, p); }
    addTo(p.cur, cur); addTo(p.prior, prior);
    let pr = byProduct.get(c.pid); if (!pr) { pr = { cur: blank(), prior: blank() }; byProduct.set(c.pid, pr); }
    addTo(pr.cur, cur); addTo(pr.prior, prior);
  }
  // feet each placement has inside the selection
  const feetIn = new Map();
  for (const block of plan.blocks || []) {
    const secs = blockSections(plan, block); const laid = layoutPlacements(plan, block);
    for (const pl of laid.placed) {
      let inch = 0;
      for (const s of secs) if (sel.has(secKey(s.gondolaId, s.index))) inch += overlap(pl.startInBlock, pl.endInBlock, s.startInBlock, s.startInBlock + s.widthIn);
      if (inch > EPS) feetIn.set(pl.placementId, inch / 12);
    }
  }
  const totals = metrics(tot.cur, tot.prior, selFeet);
  const shareSales = planTot.cur.sales > 0 ? tot.cur.sales / planTot.cur.sales : 0, shareSpace = planFeet > 0 ? selFeet / planFeet : 0;
  totals.shareOfSales = shareSales; totals.shareOfSpace = shareSpace; totals.index = shareSpace > 0 ? shareSales / shareSpace : null;
  const planPerFt = planFeet > 0 ? planTot.cur.sales / planFeet : 0;

  const placements = [...feetIn.entries()].map(([id, ft]) => {
    const info = at.placementInfo.get(id); const p = byPlacement.get(id) || { cur: blank(), prior: blank() };
    const m = metrics(p.cur, p.prior, ft);
    const wos = settle ? settledWeeks(win, info.eventDate) : win.weeks;
    return { placementId: id, blockName: info.blockName, name: info.name, category: info.category, estimate: info.estimate, known: info.known, eventDate: info.eventDate, weeksOnShelf: wos, partial: wos < win.weeks, tooNew: wos < Math.min(minSettled, win.weeks), ...m, index: planPerFt > 0 ? m.salesPerFt / planPerFt : null };
  }).sort((a, b) => b.sales - a.sales);
  const sections = selSecs.map((k) => { const s = bySection.get(k.key); const info = sectionLabel(plan, k.key); const m = metrics(s.cur, s.prior, k.widthIn / 12); return { key: k.key, ...info, ...m, index: planPerFt > 0 ? m.salesPerFt / planPerFt : null }; });
  const products = [...byProduct.entries()].map(([pid, v]) => ({ productId: pid, name: productNames.get(pid) || pid, units: v.cur.units, sales: v.cur.sales, profit: v.cur.sales - v.cur.cost, priorSales: v.prior.sales }));
  const sold = products.filter((p) => p.sales > 0).sort((a, b) => b.sales - a.sales);
  const noSales = products.filter((p) => !(p.sales > 0));
  return {
    ok: true, window: win, storeId, totals, planFeet, planSalesPerFt: planPerFt, planSales: planTot.cur.sales,
    placements, sections, best: sold.slice(0, 5), worst: sold.slice(-5).reverse().filter((p) => !sold.slice(0, 5).includes(p)), noSales,
    estimate: placements.some((p) => p.estimate), unknownPlacements: placements.filter((p) => !p.known).length, productsInSelection: products.length,
    emptyFeet: sum(selSecs.filter((k) => !at.cells.some((c) => c.key === k.key)).map((k) => k.widthIn)) / 12,
  };
}

// ---------- ways to select ----------
// All the sections of a gondola: both sides, or one side ("A" | "B").
export function refsForGondola(plan, gondolaId, side = "both") {
  const out = [];
  for (const g of gondolaRuns(plan)) {
    if (runParentId(g.id) !== gondolaId) continue;
    if (side !== "both" && (g.side || "A") !== side) continue;
    g.sections.forEach((_, i) => out.push({ gondolaId: g.id, idx: i }));
  }
  return out;
}
export function refsForKind(plan, kind) {
  const out = [];
  for (const g of gondolaRuns(plan)) if (g.kind === kind) g.sections.forEach((_, i) => out.push({ gondolaId: g.id, idx: i }));
  return out;
}
export function refsForBlock(plan, blockId) {
  const b = (plan.blocks || []).find((x) => x.id === blockId); if (!b) return [];
  return blockSections(plan, b).map((s) => ({ gondolaId: s.gondolaId, idx: s.index }));
}
export const refsForRange = (plan, gondolaId, a, b) => { const g = gondolaById(plan, gondolaId); if (!g) return []; const [x, y] = [a, b].sort((p, q) => p - q); const out = []; for (let i = x; i <= y && i < g.sections.length; i++) out.push({ gondolaId, idx: i }); return out; };
// Everything whose footprint touches a box (floor coordinates in inches).
export function refsInBox(plan, box) {
  const x0 = Math.min(box.x0, box.x1), x1 = Math.max(box.x0, box.x1), y0 = Math.min(box.y0, box.y1), y1 = Math.max(box.y0, box.y1);
  const out = [];
  for (const g of gondolaRuns(plan)) {
    const rects = sectionRectsOfRun(plan, g);
    rects.forEach((r, i) => { const hit = r.poly ? polysOverlap(r.poly, [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) : r.x < x1 && r.x + r.w > x0 && r.y < y1 && r.y + r.h > y0; if (hit) out.push({ gondolaId: g.id, idx: i }); });
  }
  return out;
}
function sectionRectsOfRun(plan, run) { return sectionRects(run); }

// ---------- table export ----------
const csvCell = (v) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export function analysisToCsv(a) {
  if (!a?.ok) return "";
  const r2 = (x) => (x == null || !Number.isFinite(x) ? "" : Math.round(x * 100) / 100);
  const head = ["Planogram", "Block", "Category", "Feet in selection", "Sales", "Units", "Profit", "Margin %", "Sales per foot", "Profit per foot", "Index", "Prior sales", "Trend %", "Estimate"];
  const rows = a.placements.map((p) => [p.name, p.blockName, p.category, r2(p.feet), r2(p.sales), r2(p.units), r2(p.profit), r2(p.marginPct), r2(p.salesPerFt), r2(p.profitPerFt), r2(p.index), r2(p.priorSales), r2(p.trendPct), p.estimate ? "yes" : ""]);
  const t = a.totals;
  rows.push(["Selection total", "", "", r2(t.feet), r2(t.sales), r2(t.units), r2(t.profit), r2(t.marginPct), r2(t.salesPerFt), r2(t.profitPerFt), r2(t.index), r2(t.priorSales), r2(t.trendPct), a.estimate ? "yes" : ""]);
  return [`Weeks ending ${a.window.cur.start} to ${a.window.cur.end} (compared with ${a.window.prior.start} to ${a.window.prior.end})`, head, ...rows].map((r) => (Array.isArray(r) ? r.map(csvCell).join(",") : csvCell(r))).join("\n");
}

// ---------- colouring the floor ----------
export const HEAT_MEASURES = [
  { id: "salesPerFt", label: "Sales per foot", kind: "sequential", fmt: "money" },
  { id: "profitPerFt", label: "Profit per foot", kind: "sequential", fmt: "money" },
  { id: "marginPct", label: "Margin %", kind: "sequential", fmt: "pct" },
  { id: "index", label: "Index (100 = plan average)", kind: "diverging", centre: 1, fmt: "index" },
  { id: "trendPct", label: "Trend vs the weeks before", kind: "diverging", centre: 0, fmt: "trend" },
];
const hex = (n) => Math.round(n).toString(16).padStart(2, "0");
const mix = (a, b, t) => { const p = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)); const x = p(a), y = p(b); return "#" + x.map((v, i) => hex(v + (y[i] - v) * Math.max(0, Math.min(1, t)))).join(""); };
// Colour for every section of the whole plan by one measure. Sequential measures run light to dark blue; the diverging ones (index, trend) run
// red below the centre, near white at the centre, green above. Sections with nothing on them (or no data for the measure) get no colour.
export function heatMap(plan, a, measureId) {
  const m = HEAT_MEASURES.find((x) => x.id === measureId); if (!m || !a?.ok) return null;
  const vals = a.sections.map((s) => ({ key: s.key, v: s[measureId] })).filter((x) => x.v != null && Number.isFinite(x.v));
  if (!vals.length) return { measure: m, cells: new Map(), min: 0, max: 0 };
  const min = Math.min(...vals.map((x) => x.v)), max = Math.max(...vals.map((x) => x.v));
  const cells = new Map();
  if (m.kind === "sequential") { for (const x of vals) cells.set(x.key, { value: x.v, color: mix("#e0f2fe", "#0c4a6e", max > min ? (x.v - min) / (max - min) : 0.5) }); }
  else {
    const c = m.centre, span = Math.max(Math.abs(max - c), Math.abs(min - c)) || 1;
    for (const x of vals) { const t = (x.v - c) / span; cells.set(x.key, { value: x.v, color: t >= 0 ? mix("#f1f5f9", "#15803d", t) : mix("#f1f5f9", "#b91c1c", -t) }); }
  }
  return { measure: m, cells, min, max, centre: m.centre };
}
// Nearest parallel gondola across the aisle on each side, within `maxAisleIn`, that overlaps along its length: the ones that face this gondola.
export function facingGondolas(plan, gondolaId, maxAisleIn = 120) {
  const g = (plan.gondolas || []).find((x) => x.id === gondolaId); if (!g || !gondolaFrame(g).axis) return [];
  const vertical = g.angle === 90 || g.angle === 270; const b = gondolaBox(g);
  const along = (q) => (vertical ? [q.y0, q.y1] : [q.x0, q.x1]); const across = (q) => (vertical ? [q.x0, q.x1] : [q.y0, q.y1]);
  const [a0, a1] = along(b), [c0, c1] = across(b);
  const best = { before: null, after: null };
  for (const o of plan.gondolas || []) {
    if (o.id === gondolaId || !gondolaFrame(o).axis || (o.angle === 90 || o.angle === 270) !== vertical || o.kind === "endcap") continue;
    const ob = gondolaBox(o); const [o0, o1] = along(ob), [p0, p1] = across(ob);
    if (Math.min(a1, o1) - Math.max(a0, o0) < 0.5 * Math.min(a1 - a0, o1 - o0)) continue;
    const gapAfter = p0 - c1, gapBefore = c0 - p1;
    if (gapAfter >= 0 && gapAfter <= maxAisleIn && (!best.after || gapAfter < best.after.gap)) best.after = { id: o.id, gap: gapAfter };
    if (gapBefore >= 0 && gapBefore <= maxAisleIn && (!best.before || gapBefore < best.before.gap)) best.before = { id: o.id, gap: gapBefore };
  }
  return [best.before, best.after].filter(Boolean).map((x) => x.id);
}
export function refsForAisle(plan, gondolaId, maxAisleIn) {
  return [gondolaId, ...facingGondolas(plan, gondolaId, maxAisleIn)].flatMap((id) => refsForGondola(plan, id, "both"));
}

// ---------- report: space against sales, by category block ----------
// a = analyzeSelection(...) over the whole plan. One row per block name (two blocks called "Cereal" are one row). The index compares a block's share of
// sales with its share of space: above 115 it earns more than the space it has, below 85 it holds more space than it earns.
export const REPORT_LIMITS = { under: 115, over: 85 };
export function spaceReport(plan, a, { limits = REPORT_LIMITS } = {}) {
  if (!a?.ok) return a;
  const by = new Map();
  for (const b of plan.blocks || []) {
    const key = (b.name || "(unnamed)").trim();
    const r = by.get(key) || { name: key, level: b.level || "category", blocks: 0, feet: 0, sales: 0, units: 0, profit: 0, priorSales: 0, planograms: 0, estimate: false, tooNew: false, partial: false };
    r.blocks++; r.feet += blockLengthIn(plan, b) / 12; by.set(key, r);
  }
  for (const p of a.placements) {
    const r = by.get((p.blockName || "(unnamed)").trim()); if (!r) continue;
    r.sales += p.sales; r.units += p.units; r.profit += p.profit; r.priorSales += p.priorSales || 0; r.planograms++; r.estimate = r.estimate || !!p.estimate; r.tooNew = r.tooNew || !!p.tooNew; r.partial = r.partial || !!p.partial; r.newestDate = p.eventDate && (!r.newestDate || p.eventDate > r.newestDate) ? p.eventDate : r.newestDate; r.weeksOnShelf = r.weeksOnShelf == null ? p.weeksOnShelf : Math.min(r.weeksOnShelf, p.weeksOnShelf);
  }
  const rows = [...by.values()];
  const totalFeet = sum(rows.map((r) => r.feet)), totalSales = sum(rows.map((r) => r.sales)), totalProfit = sum(rows.map((r) => r.profit));
  for (const r of rows) {
    r.shareSpace = totalFeet > 0 ? r.feet / totalFeet : 0; r.shareSales = totalSales > 0 ? r.sales / totalSales : 0;
    r.shareProfit = totalProfit > 0 ? r.profit / totalProfit : 0;
    r.index = r.shareSpace > 0 && r.planograms > 0 ? (r.shareSales / r.shareSpace) * 100 : null;
    r.salesPerFt = r.feet > 0 ? r.sales / r.feet : 0; r.profitPerFt = r.feet > 0 ? r.profit / r.feet : 0;
    r.marginPct = r.sales > 0 ? (r.profit / r.sales) * 100 : 0;
    r.trendPct = r.priorSales > 0 ? ((r.sales - r.priorSales) / r.priorSales) * 100 : null;
    r.call = r.index == null ? "no_data" : r.tooNew ? "too_new" : r.index >= limits.under ? "under" : r.index <= limits.over ? "over" : "ok";
    // the feet this block would hold if space followed sales (a guide, not a plan: the total stays the same)
    r.balanceFt = r.index == null || r.tooNew ? null : Math.round((r.shareSales * totalFeet - r.feet) * 10) / 10;
  }
  rows.sort((x, y) => y.sales - x.sales);
  return { ok: true, window: a.window, rows, totalFeet, totalSales, totalProfit, underspaced: rows.filter((r) => r.call === "under").sort((x, y) => y.balanceFt - x.balanceFt), overspaced: rows.filter((r) => r.call === "over").sort((x, y) => x.balanceFt - y.balanceFt), limits };
}
export function spaceReportToCsv(rep) {
  if (!rep?.ok) return "";
  const r2 = (x) => (x == null || !Number.isFinite(x) ? "" : Math.round(x * 100) / 100);
  const head = ["Category block", "Level", "Feet", "% of space", "Sales", "% of sales", "Index", "Call", "Feet to match sales", "Sales per foot", "Profit", "Margin %", "Trend %", "Planograms", "Estimate"];
  const CALL = { under: "Under-spaced", over: "Over-spaced", ok: "In balance", no_data: "No planogram", too_new: "Too new to judge" };
  const rows = rep.rows.map((r) => [r.name, r.level, r2(r.feet), r2(r.shareSpace * 100), r2(r.sales), r2(r.shareSales * 100), r2(r.index), CALL[r.call], r2(r.balanceFt), r2(r.salesPerFt), r2(r.profit), r2(r.marginPct), r2(r.trendPct), r.planograms, r.estimate ? "yes" : ""]);
  return [`Weeks ending ${rep.window.cur.start} to ${rep.window.cur.end} (compared with ${rep.window.prior.start} to ${rep.window.prior.end})`, head, ...rows].map((r) => (Array.isArray(r) ? r.map(csvCell).join(",") : csvCell(r))).join("\n");
}

// ---------- report: this store against stores of the same format ----------
// One pass over the performance data: sales by store and category inside the window, for just the stores asked about.
export function salesByStoreCategory(perf, storeIds, win, categoryOf) {
  const out = new Map(); const ids = new Set(storeIds);
  for (const [pid, recs] of Object.entries(perf || {})) {
    const cat = categoryOf(pid); if (!cat) continue;
    for (const r of recs || []) {
      if (!ids.has(r.storeId) || r.weekEnding < win.cur.start || r.weekEnding > win.cur.end) continue;
      let m = out.get(r.storeId); if (!m) { m = new Map(); out.set(r.storeId, m); }
      m.set(cat, (m.get(cat) || 0) + (Number(r.units) || 0) * (Number(r.price) || 0));
    }
  }
  return out;
}
// stores: the store library ({ id, name, format, retailer }). categoryOf(productId) -> category name. Peers are the other stores with the same format
// that have sales in the window (the same retailer only when sameRetailer is true). spaceRows: rows of spaceReport, to show space beside sales.
export function formatCompare(plan, { stores = [], perf, win, categoryOf, spaceRows = [], sameRetailer = false, minPeers = 3 } = {}) {
  const me = stores.find((s) => s.id === plan.storeId); if (!me) return { ok: false, error: "no_store" };
  if (!me.format) return { ok: false, error: "no_format", store: me };
  const peers = stores.filter((s) => s.id !== me.id && String(s.format || "").toLowerCase() === String(me.format).toLowerCase() && (!sameRetailer || s.retailer === me.retailer));
  const sales = salesByStoreCategory(perf, [me.id, ...peers.map((s) => s.id)], win, categoryOf);
  const mine = sales.get(me.id); if (!mine) return { ok: false, error: "no_performance", store: me };
  const total = (m) => sum([...m.values()]);
  const live = peers.filter((s) => sales.get(s.id) && total(sales.get(s.id)) > 0);
  if (live.length < minPeers) return { ok: false, error: "few_peers", store: me, peers: live.length, minPeers };
  const cats = new Set([...mine.keys()]); for (const s of live) for (const c of sales.get(s.id).keys()) cats.add(c);
  const space = new Map(spaceRows.map((r) => [r.name.toLowerCase(), r]));
  const myTotal = total(mine);
  const rows = [...cats].map((c) => {
    const my = (mine.get(c) || 0) / myTotal;
    const shares = live.map((s) => { const m = sales.get(s.id); return (m.get(c) || 0) / total(m); }).sort((a, b) => a - b);
    const avg = sum(shares) / shares.length, med = shares[Math.floor(shares.length / 2)];
    const sp = space.get(c.toLowerCase()) || null;
    return { category: c, sales: mine.get(c) || 0, shareSales: my, formatShare: avg, formatMedian: med, diffPts: (my - avg) * 100, relative: avg > 0 ? my / avg : null, shareSpace: sp ? sp.shareSpace : null, feet: sp ? sp.feet : null };
  }).sort((a, b) => b.sales - a.sales);
  return { ok: true, store: me, format: me.format, peers: live.length, rows, scope: sameRetailer ? "retailer" : "all" };
}
export function formatCompareToCsv(c) {
  if (!c?.ok) return "";
  const r2 = (x) => (x == null || !Number.isFinite(x) ? "" : Math.round(x * 100) / 100);
  const head = ["Category", "Sales", "% of this store's sales", `% of sales, average of ${c.peers} ${c.format} stores`, "Difference (points)", "% of space (this plan)", "Feet"];
  return [head, ...c.rows.map((r) => [r.category, r2(r.sales), r2(r.shareSales * 100), r2(r.formatShare * 100), r2(r.diffPts), r2(r.shareSpace == null ? null : r.shareSpace * 100), r2(r.feet)])].map((r) => r.map(csvCell).join(",")).join("\n");
}
