// Placing a planogram straight onto a fixture: pick a side of a gondola (or click sections), pick a planogram from the library, and the
// category block and the placement are made together. The block covers just enough free sections to hold the planogram's width.
import { gondolaRuns, gondolaById, runParentId } from "./model.js";
import { sectionOwners, secKey, createBlock, addPlacement, deleteBlock, sectionsFromSpans } from "./editor.js";

const EPS = 0.01;
const sum = (a) => a.reduce((n, x) => n + x, 0);
const isCold = (g) => !!g && (g.kind === "cooler" || g.kind === "freezer");

// Runs of free (unassigned) sections on each side of each gondola. { runId, label, kind, from, to, count, widthIn }.
export function freeSpans(plan) {
  const owners = sectionOwners(plan); const out = [];
  for (const g of gondolaRuns(plan)) {
    let start = null;
    const flush = (end) => { if (start !== null) { const secs = g.sections.slice(start, end + 1); out.push({ runId: g.id, parentId: runParentId(g.id), label: g.label || "Gondola", side: g.side || null, kind: g.kind, from: start, to: end, count: secs.length, widthIn: sum(secs.map((s) => s.widthIn)) }); start = null; } };
    g.sections.forEach((s, i) => { if (owners.has(secKey(g.id, i))) flush(i - 1); else if (start === null) start = i; });
    flush(g.sections.length - 1);
  }
  return out;
}

// Which sections would a planogram cover if it started at section `startIdx` of a side? Dry fixtures: as many free sections as it takes to
// reach the planogram's width. Cooler and freezer: one door per planogram section (the doors are the sections).
export function planFit(plan, runId, startIdx, pg, { toleranceIn = 1 } = {}) {
  const g = gondolaById(plan, runId); if (!g) return { ok: false, error: "unknown_gondola" };
  const owners = sectionOwners(plan);
  const need = isCold(g) && pg.doors > 0 ? { doors: pg.doors } : { widthIn: pg.widthIn };
  const idx = []; let covered = 0;
  for (let i = startIdx; i < g.sections.length; i++) {
    if (owners.has(secKey(g.id, i))) break;
    idx.push(i); covered += g.sections[i].widthIn;
    if (need.doors ? idx.length >= need.doors : covered >= pg.widthIn - toleranceIn) break;
  }
  const enough = need.doors ? idx.length >= need.doors : covered >= pg.widthIn - toleranceIn;
  return { ok: true, enough, idx, coveredIn: covered, shortIn: enough ? 0 : Math.max(0, (need.doors ? pg.widthIn : pg.widthIn) - covered), overIn: enough ? Math.max(0, covered - pg.widthIn) : 0, cold: isCold(g) };
}
// The first free stretch on a side that can hold the planogram, or null.
export function firstFit(plan, runId, pg, opts) {
  const g = gondolaById(plan, runId); if (!g) return null;
  const owners = sectionOwners(plan);
  for (let i = 0; i < g.sections.length; i++) { if (owners.has(secKey(g.id, i))) continue; const f = planFit(plan, runId, i, pg, opts); if (f.enough) return { startIdx: i, fit: f }; }
  return null;
}

// Make a block (named after the planogram's category unless given) on free sections and put the planogram on it.
export function placePlanogram(plan, pg, { runId, startIdx = null, blockName, level = "category" } = {}) {
  if (!pg || !(pg.widthIn > 0)) return { ok: false, error: "width_required", plan };
  const g = gondolaById(plan, runId); if (!g) return { ok: false, error: "unknown_gondola", plan };
  const found = startIdx == null ? firstFit(plan, runId, pg) : { startIdx, fit: planFit(plan, runId, startIdx, pg) };
  if (!found) return { ok: false, error: "not_enough_space", plan, needIn: pg.widthIn, freeIn: sum(freeSpans(plan).filter((s) => s.runId === runId).map((s) => s.widthIn)) };
  if (!found.fit.enough) return { ok: false, error: "not_enough_space", plan, needIn: pg.widthIn, freeIn: found.fit.coveredIn };
  const name = String(blockName || pg.category || pg.name || "").trim() || "Planogram";
  const made = createBlock(plan, { name, level, refs: found.fit.idx.map((i) => ({ gondolaId: runId, idx: i })) });
  if (!made.ok) return made;
  const blk = { ...made.block, fromPlanogram: true }; // made by placing a planogram, so removing the planogram can remove the block with it
  let next = { ...made.plan, blocks: made.plan.blocks.map((b) => (b.id === blk.id ? blk : b)) };
  const pl = addPlacement(next, { blockId: blk.id, planogramId: pg.id, name: pg.name, widthIn: pg.widthIn, sectionWidthsIn: pg.sectionWidthsIn });
  if (!pl.ok) return pl;
  return { ok: true, plan: pl.plan, block: blk, placement: pl.placement, fit: found.fit };
}

// Take a planogram off the floor plan. A block that was made by placing it, and has nothing else on it, goes too (its sections become free).
export function unplacePlanogram(plan, placementId) {
  const pl = (plan.placements || []).find((p) => p.id === placementId); if (!pl) return { ok: false, error: "unknown_placement", plan };
  let next = { ...plan, placements: plan.placements.filter((p) => p.id !== placementId) };
  const blk = (plan.blocks || []).find((b) => b.id === pl.blockId);
  const others = next.placements.some((p) => p.blockId === pl.blockId);
  if (blk && blk.fromPlanogram && !others) { const d = deleteBlock(next, blk.id); if (d.ok) next = d.plan; return { ok: true, plan: next, removedBlock: true }; }
  return { ok: true, plan: next, removedBlock: false };
}

// ---------- copy a category block from another floor plan ----------
// How wide a block is in its own plan, how many sections it covers, and whether it sits on a cooler or freezer.
export function blockSize(plan, block) {
  const refs = sectionsFromSpans(block.spans || []);
  const widths = refs.map((r) => gondolaById(plan, r.gondolaId)?.sections?.[r.idx]?.widthIn || 0);
  const cold = refs.some((r) => isCold(gondolaById(plan, r.gondolaId)));
  return { sections: refs.length, widthIn: sum(widths), widthsIn: widths, cold };
}
// Put a copy of a block (and the planograms placed on it) from another plan onto free sections of this one. Dry fixtures: as many free
// sections as it takes to match the block's width; cooler and freezer: one door per section of the original. The copy keeps name, level,
// colour, role and zone, and the same planogram links, so the Phase 2 checks run on it straight away. The other plan is not changed.
export function copyBlockFromPlan(plan, srcPlan, srcBlockId, { runId, startIdx = null } = {}) {
  const sb = (srcPlan?.blocks || []).find((b) => b.id === srcBlockId); if (!sb) return { ok: false, error: "unknown_block", plan };
  const g = gondolaById(plan, runId); if (!g) return { ok: false, error: "unknown_gondola", plan };
  const size = blockSize(srcPlan, sb); if (!(size.widthIn > 0)) return { ok: false, error: "width_required", plan };
  const need = { widthIn: size.widthIn, doors: isCold(g) ? size.sections : 0 };
  const found = startIdx == null ? firstFit(plan, runId, need) : { startIdx, fit: planFit(plan, runId, startIdx, need) };
  if (!found || !found.fit.enough) return { ok: false, error: "not_enough_space", plan, needIn: size.widthIn, freeIn: found ? found.fit.coveredIn : 0 };
  const made = createBlock(plan, { name: sb.name, level: sb.level || "category", color: sb.color, roleTag: sb.role || null, refs: found.fit.idx.map((i) => ({ gondolaId: runId, idx: i })) });
  if (!made.ok) return made;
  let next = made.plan; let block = made.block;
  if (sb.zone) { block = { ...block, zone: sb.zone }; next = { ...next, blocks: next.blocks.map((b) => (b.id === block.id ? block : b)) }; }
  let count = 0;
  for (const pl of (srcPlan.placements || []).filter((x) => x.blockId === sb.id)) {
    const r = addPlacement(next, { blockId: block.id, planogramId: pl.planogramId, name: pl.name, widthIn: pl.widthIn, exists: pl.exists !== false, sectionWidthsIn: pl.sectionWidthsIn });
    if (r.ok) { next = r.plan; count++; }
  }
  return { ok: true, plan: next, block, placements: count, fit: found.fit, widthDiffIn: found.fit.coveredIn - size.widthIn };
}
