// Floor planning geometry: block lengths, laying planograms out along a block (including wraps onto the next gondola),
// walking a fixed path, planogram-section versus physical-section matching, and the integrity checks on a plan.
import { gondolaById, gondolaRuns, blockById, gondolaLengthIn, mergeFloorplanSettings } from "./model.js";

const EPS = 1e-6;

// The ordered physical sections a block covers, each with where it starts inside the block.
export function blockSections(plan, block) {
  const out = [];
  let at = 0;
  for (const span of block.spans || []) {
    const g = gondolaById(plan, span.gondolaId);
    if (!g) continue;
    const from = Math.max(0, span.from), to = Math.min(g.sections.length - 1, span.to);
    for (let i = from; i <= to; i++) {
      const s = g.sections[i];
      out.push({ gondolaId: g.id, sectionId: s.id, index: i, widthIn: s.widthIn, startInBlock: at, startInGondola: g.sections.slice(0, i).reduce((n, x) => n + x.widthIn, 0) });
      at += s.widthIn;
    }
  }
  return out;
}
export const blockLengthIn = (plan, block) => blockSections(plan, block).reduce((n, s) => n + s.widthIn, 0);

// Lay a block's planograms end to end in their order. Each placement gets its pieces per gondola: where it starts and ends
// on each gondola, so the editor can draw it as one connected block and mark where it breaks. leftoverIn is unassigned space;
// overflowIn is how far the planograms run past the block (they no longer fit).
export function layoutPlacements(plan, block) {
  const secs = blockSections(plan, block);
  const total = secs.reduce((n, s) => n + s.widthIn, 0);
  const mine = (plan.placements || []).filter((p) => p.blockId === block.id);
  let cursor = 0;
  const placed = mine.map((p) => {
    const start = cursor, end = cursor + p.widthIn;
    cursor = end;
    const pieces = [];
    for (const s of secs) {
      const a = Math.max(start, s.startInBlock), b = Math.min(end, s.startInBlock + s.widthIn);
      if (b - a > EPS) {
        const last = pieces[pieces.length - 1];
        const g0 = s.startInGondola + (a - s.startInBlock), g1 = s.startInGondola + (b - s.startInBlock);
        if (last && last.gondolaId === s.gondolaId && Math.abs(last.toIn - g0) < EPS) last.toIn = g1;
        else pieces.push({ gondolaId: s.gondolaId, fromIn: g0, toIn: g1 });
      }
    }
    return { placementId: p.id, planogramId: p.planogramId, name: p.name, widthIn: p.widthIn, startInBlock: start, endInBlock: end, pieces, wraps: pieces.length > 1 };
  });
  return { blockId: block.id, lengthIn: total, usedIn: cursor, leftoverIn: Math.max(0, total - cursor), overflowIn: Math.max(0, cursor - total), placed, fits: cursor <= total + EPS };
}

// ---- fixed paths (serpentine) ----
export const nextOnPath = (plan, pathId, gondolaId) => {
  const path = (plan.paths || []).find((p) => p.id === pathId);
  if (!path) return null;
  const i = path.gondolaIds.indexOf(gondolaId);
  return i >= 0 && i < path.gondolaIds.length - 1 ? path.gondolaIds[i + 1] : null;
};

// Build a block's spans by walking a path: start at one section and take `sectionCount` sections, continuing on the next gondola of the path.
export function spansAlongPath(plan, pathId, startGondolaId, startIndex, sectionCount) {
  const spans = [];
  let gid = startGondolaId, idx = startIndex, left = sectionCount;
  while (left > 0 && gid) {
    const g = gondolaById(plan, gid);
    if (!g) break;
    const take = Math.min(left, g.sections.length - idx);
    if (take <= 0) break;
    spans.push({ gondolaId: gid, from: idx, to: idx + take - 1 });
    left -= take;
    gid = nextOnPath(plan, pathId, gid); idx = 0;
  }
  return { spans, missing: Math.max(0, left) }; // missing > 0: the path ended before enough sections were found
}

// How many whole sections from a start point does a length of planogram need? (for wrapping a planogram by path)
export function sectionsNeeded(plan, pathId, startGondolaId, startIndex, lengthIn) {
  let gid = startGondolaId, idx = startIndex, got = 0, n = 0;
  while (gid && got < lengthIn - EPS) {
    const g = gondolaById(plan, gid);
    if (!g) break;
    for (; idx < g.sections.length && got < lengthIn - EPS; idx++) { got += g.sections[idx].widthIn; n++; }
    if (got >= lengthIn - EPS) break;
    gid = nextOnPath(plan, pathId, gid); idx = 0;
  }
  return { count: n, coveredIn: got, short: got < lengthIn - EPS };
}

// ---- planogram sections vs physical sections ----
// planogramWidthsIn: the planogram's own section widths in order; physical: the sections it sits on. A mismatch is reported, never blocked.
export function matchSections(planogramWidthsIn, physicalWidthsIn, toleranceIn = 1) {
  const n = Math.max(planogramWidthsIn.length, physicalWidthsIn.length);
  const items = [];
  for (let i = 0; i < n; i++) {
    const a = planogramWidthsIn[i], b = physicalWidthsIn[i];
    if (a == null) items.push({ index: i, status: "unused_section", physicalIn: b });
    else if (b == null) items.push({ index: i, status: "no_section", planogramIn: a });
    else items.push({ index: i, status: Math.abs(a - b) <= toleranceIn ? "match" : "mismatch", planogramIn: a, physicalIn: b, diffIn: Math.round((a - b) * 100) / 100 });
  }
  return { ok: items.every((x) => x.status === "match"), items };
}

// ---- integrity checks (warnings the editor shows; none of them stops anything) ----
export function validateFloorPlan(plan, settings) {
  const s = mergeFloorplanSettings(settings);
  const issues = [];
  const used = new Map(); // sectionId -> blockId
  for (const b of plan.blocks || []) {
    for (const span of b.spans || []) {
      const g = gondolaById(plan, span.gondolaId);
      if (!g) { issues.push({ type: "unknown_gondola", blockId: b.id, gondolaId: span.gondolaId }); continue; }
      if (span.from < 0 || span.to >= g.sections.length || span.from > span.to) issues.push({ type: "bad_span", blockId: b.id, gondolaId: g.id, from: span.from, to: span.to });
      for (let i = Math.max(0, span.from); i <= Math.min(g.sections.length - 1, span.to); i++) {
        const sid = g.sections[i].id;
        if (used.has(sid) && used.get(sid) !== b.id) issues.push({ type: "section_in_two_blocks", sectionId: sid, blockIds: [used.get(sid), b.id] });
        used.set(sid, b.id);
      }
    }
    const lay = layoutPlacements(plan, b);
    if (!lay.fits) issues.push({ type: "planograms_exceed_block", blockId: b.id, overflowIn: Math.round(lay.overflowIn * 100) / 100 });
    // physical-section mismatch where the planogram says how its own sections are cut
    const secs = blockSections(plan, b);
    let at = 0;
    for (const p of (plan.placements || []).filter((x) => x.blockId === b.id)) {
      if (p.sectionWidthsIn?.length) {
        const covered = secs.filter((x) => x.startInBlock >= at - EPS && x.startInBlock < at + p.widthIn - EPS).map((x) => x.widthIn);
        const m = matchSections(p.sectionWidthsIn, covered, s.sectionToleranceIn);
        if (!m.ok) issues.push({ type: "section_mismatch", blockId: b.id, placementId: p.id, items: m.items.filter((x) => x.status !== "match") });
      }
      at += p.widthIn;
    }
  }
  for (const p of plan.placements || []) if (!blockById(plan, p.blockId)) issues.push({ type: "placement_without_block", placementId: p.id });
  for (const g of gondolaRuns(plan)) {
    const unassigned = g.sections.filter((x) => !used.has(x.id));
    if (unassigned.length) issues.push({ type: "unassigned_sections", gondolaId: g.id, count: unassigned.length, lengthIn: unassigned.reduce((n, x) => n + x.widthIn, 0) });
  }
  return issues;
}

// Total length of unassigned section space (the "unassigned space left over" in the totals).
export const unassignedLengthIn = (plan) => validateFloorPlan(plan).filter((i) => i.type === "unassigned_sections").reduce((n, i) => n + i.lengthIn, 0);

// ---- blueprint compare (new export vs the previous one): which gondolas were added, removed, moved or resized ----
export function compareBlueprints(oldGondolas, newGondolas, { moveTolIn = 1, lenTolIn = 1 } = {}) {
  const keyOf = (g) => g.label || g.id;
  const oldBy = new Map(oldGondolas.map((g) => [keyOf(g), g])), newBy = new Map(newGondolas.map((g) => [keyOf(g), g]));
  const out = { added: [], removed: [], moved: [], resized: [], unchanged: [] };
  for (const [k, g] of newBy) {
    const o = oldBy.get(k);
    if (!o) { out.added.push(k); continue; }
    const moved = Math.hypot((g.x || 0) - (o.x || 0), (g.y || 0) - (o.y || 0)) > moveTolIn || ((g.angle || 0) - (o.angle || 0) + 360) % 360 !== 0;
    const lo = gondolaLengthIn(o), ln = gondolaLengthIn(g);
    const resized = Math.abs(lo - ln) > lenTolIn || o.sections.length !== g.sections.length;
    if (resized) out.resized.push({ key: k, fromIn: lo, toIn: ln, fromSections: o.sections.length, toSections: g.sections.length });
    if (moved) out.moved.push(k);
    if (!moved && !resized) out.unchanged.push(k);
  }
  for (const k of oldBy.keys()) if (!newBy.has(k)) out.removed.push(k);
  return out;
}

// Which blocks and placements sit on gondolas that changed in a new blueprint (to flag for the Floor Planner).
export function flagAffectedBlocks(plan, diff) {
  const changed = new Set([...diff.removed, ...diff.moved, ...diff.resized.map((r) => r.key)]);
  const keyOf = (id) => { const g = gondolaById(plan, id); return g ? g.label || g.id : id; };
  return (plan.blocks || []).filter((b) => (b.spans || []).some((s) => changed.has(keyOf(s.gondolaId)))).map((b) => ({ blockId: b.id, name: b.name, layout: layoutPlacements(plan, b).fits ? "still fits" : "no longer fits" }));
}
