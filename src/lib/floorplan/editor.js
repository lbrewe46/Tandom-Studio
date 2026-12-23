// Floor plan editor operations (pure, no React): draw sections, build category blocks, place planograms, add things up.
// Every function returns a NEW plan; the screen keeps the history for undo. Geometry is in inches; y points up (CAD style).
import { makeBlock, makePlacement, makeGondola, makeFloorPlan, gondolaLengthIn, gondolaById, gondolaRuns, isDoubleSided, runParentId, SIDE_B, blockById, BLOCK_LEVELS } from "./model.js";
import { layoutPlacements, blockLengthIn } from "./geometry.js";
import { parseFixtureLabel } from "./blueprint.js";

const uid = (p) => `${p}_${Math.random().toString(36).slice(2, 9)}`;
export const secKey = (gondolaId, idx) => `${gondolaId}:${idx}`;

// ---------- drawing geometry ----------
// One axis-aligned box per section. Gondola x,y is its lower-left corner; angle 0 runs along x, angle 90 runs along y.
export function sectionRects(g) {
  const out = [];
  let run = 0;
  (g.sections || []).forEach((s, idx) => {
    const along = s.widthIn, across = g.depthIn || 24;
    out.push(g.angle === 90 || g.angle === 270
      ? { idx, id: s.id, x: g.x, y: g.y + run, w: across, h: along }
      : { idx, id: s.id, x: g.x + run, y: g.y, w: along, h: across });
    run += along;
  });
  return out;
}
export function gondolaBox(g) {
  const r = sectionRects(g);
  if (!r.length) return { x0: g.x, y0: g.y, x1: g.x, y1: g.y };
  return { x0: Math.min(...r.map((q) => q.x)), y0: Math.min(...r.map((q) => q.y)), x1: Math.max(...r.map((q) => q.x + q.w)), y1: Math.max(...r.map((q) => q.y + q.h)) };
}
export function planBounds(plan, pad = 24) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const g of plan.gondolas || []) { const b = gondolaBox(g); x0 = Math.min(x0, b.x0); y0 = Math.min(y0, b.y0); x1 = Math.max(x1, b.x1); y1 = Math.max(y1, b.y1); }
  if (!Number.isFinite(x0)) return { x0: 0, y0: 0, x1: 1200, y1: 800 };
  return { x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad };
}

// ---------- who owns which section ----------
export function sectionOwners(plan) {
  const owners = new Map();
  for (const b of plan.blocks || []) for (const sp of b.spans || []) for (let i = sp.from; i <= sp.to; i++) owners.set(secKey(sp.gondolaId, i), b.id);
  return owners;
}

// Turn picked sections ([{gondolaId, idx}]) into spans: runs of neighbouring sections per gondola, in the order of the plan's gondolas.
export function spansFromSections(plan, refs) {
  const order = new Map(gondolaRuns(plan).map((g, i) => [g.id, i]));
  const by = new Map();
  for (const r of refs) { if (!by.has(r.gondolaId)) by.set(r.gondolaId, new Set()); by.get(r.gondolaId).add(r.idx); }
  const spans = [];
  [...by.keys()].filter((id) => order.has(id)).sort((a, b) => order.get(a) - order.get(b)).forEach((gid) => {
    const idxs = [...by.get(gid)].sort((a, b) => a - b);
    let start = idxs[0], prev = idxs[0];
    for (let k = 1; k <= idxs.length; k++) {
      if (k < idxs.length && idxs[k] === prev + 1) { prev = idxs[k]; continue; }
      spans.push({ gondolaId: gid, from: start, to: prev });
      start = idxs[k]; prev = idxs[k];
    }
  });
  return spans;
}
export function sectionsFromSpans(spans) {
  const out = [];
  for (const sp of spans || []) for (let i = sp.from; i <= sp.to; i++) out.push({ gondolaId: sp.gondolaId, idx: i });
  return out;
}

export const BLOCK_COLORS = ["#2563eb", "#16a34a", "#d97706", "#9333ea", "#dc2626", "#0891b2", "#65a30d", "#c026d3", "#ea580c", "#4f46e5", "#0d9488", "#be185d"];
export function colorForName(name, used = []) {
  let h = 0; for (const ch of String(name || "").toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const same = used.find((u) => u.name.toLowerCase() === String(name || "").toLowerCase()); // blocks of one category share a colour
  return same ? same.color : BLOCK_COLORS[h % BLOCK_COLORS.length];
}

// ---------- blocks ----------
// A section can belong to one block only. refs that are already taken come back as conflicts and nothing is changed.
export function createBlock(plan, { name, level = "category", refs, color, roleTag = null, id } = {}) {
  const nm = String(name || "").trim();
  if (!nm) return { ok: false, error: "name_required", plan };
  if (!BLOCK_LEVELS.includes(level)) return { ok: false, error: "bad_level", plan };
  if (!refs || !refs.length) return { ok: false, error: "no_sections", plan };
  const owners = sectionOwners(plan);
  const conflicts = refs.filter((r) => owners.has(secKey(r.gondolaId, r.idx))).map((r) => ({ ...r, blockId: owners.get(secKey(r.gondolaId, r.idx)) }));
  if (conflicts.length) return { ok: false, error: "sections_taken", conflicts, plan };
  const spans = spansFromSections(plan, refs);
  const block = makeBlock({ id: id || uid("blk"), name: nm, level, spans, color: color || colorForName(nm, (plan.blocks || []).map((b) => ({ name: b.name, color: b.color }))) });
  if (roleTag) block.role = roleTag;
  return { ok: true, block, plan: { ...plan, blocks: [...(plan.blocks || []), block] } };
}

export function addSectionsToBlock(plan, blockId, refs) {
  const b = blockById(plan, blockId); if (!b) return { ok: false, error: "unknown_block", plan };
  const owners = sectionOwners(plan);
  const conflicts = refs.filter((r) => owners.has(secKey(r.gondolaId, r.idx)) && owners.get(secKey(r.gondolaId, r.idx)) !== blockId);
  if (conflicts.length) return { ok: false, error: "sections_taken", conflicts, plan };
  const merged = [...sectionsFromSpans(b.spans), ...refs];
  return { ok: true, plan: { ...plan, blocks: plan.blocks.map((x) => x.id === blockId ? { ...x, spans: spansFromSections(plan, merged) } : x) } };
}

export function removeSectionsFromBlock(plan, blockId, refs) {
  const b = blockById(plan, blockId); if (!b) return { ok: false, error: "unknown_block", plan };
  const drop = new Set(refs.map((r) => secKey(r.gondolaId, r.idx)));
  const keep = sectionsFromSpans(b.spans).filter((r) => !drop.has(secKey(r.gondolaId, r.idx)));
  if (!keep.length) return deleteBlock(plan, blockId);
  return { ok: true, plan: { ...plan, blocks: plan.blocks.map((x) => x.id === blockId ? { ...x, spans: spansFromSections(plan, keep) } : x) } };
}

export function updateBlock(plan, blockId, patch) {
  const allowed = {};
  for (const k of ["name", "level", "color", "role", "zone", "note"]) if (k in patch) allowed[k] = patch[k];
  if ("name" in allowed && !String(allowed.name || "").trim()) return { ok: false, error: "name_required", plan };
  if ("level" in allowed && !BLOCK_LEVELS.includes(allowed.level)) return { ok: false, error: "bad_level", plan };
  return { ok: true, plan: { ...plan, blocks: plan.blocks.map((x) => x.id === blockId ? { ...x, ...allowed } : x) } };
}

export function deleteBlock(plan, blockId) {
  return { ok: true, plan: { ...plan, blocks: (plan.blocks || []).filter((b) => b.id !== blockId), placements: (plan.placements || []).filter((p) => p.blockId !== blockId) } };
}

// ---------- placements (planograms on a block) ----------
export function addPlacement(plan, { blockId, planogramId = null, name = "", widthIn, exists = true, id, sectionWidthsIn } = {}) {
  if (!blockById(plan, blockId)) return { ok: false, error: "unknown_block", plan };
  const w = Number(widthIn);
  if (!(w > 0)) return { ok: false, error: "width_required", plan };
  const p = makePlacement({ id: id || uid("pl"), blockId, planogramId, widthIn: w, exists, sectionWidthsIn });
  p.name = name;
  return { ok: true, placement: p, plan: { ...plan, placements: [...(plan.placements || []), p] } };
}
// Point a placement at another planogram from the library (a different size, say), keeping its place in the block.
export function replacePlacementPlanogram(plan, placementId, lib) {
  if (!(plan.placements || []).some((p) => p.id === placementId)) return { ok: false, error: "unknown_placement", plan };
  if (!lib || !(lib.widthIn > 0)) return { ok: false, error: "width_required", plan };
  return { ok: true, plan: { ...plan, placements: plan.placements.map((p) => p.id === placementId ? { ...p, planogramId: lib.id, name: lib.name, widthIn: lib.widthIn, sectionWidthsIn: lib.sectionWidthsIn, exists: true } : p) } };
}
export function removePlacement(plan, placementId) { return { ok: true, plan: { ...plan, placements: (plan.placements || []).filter((p) => p.id !== placementId) } }; }
export function updatePlacement(plan, placementId, patch) {
  const w = "widthIn" in patch ? Number(patch.widthIn) : undefined;
  if (w !== undefined && !(w > 0)) return { ok: false, error: "width_required", plan };
  return { ok: true, plan: { ...plan, placements: plan.placements.map((p) => p.id === placementId ? { ...p, ...(w !== undefined ? { widthIn: w, sectionWidthsIn: patch.sectionWidthsIn } : {}), ...("name" in patch ? { name: patch.name } : {}) } : p) } };
}
// Planograms in a block sit left to right in this order.
export function movePlacement(plan, placementId, dir) {
  const list = plan.placements || [];
  const p = list.find((x) => x.id === placementId); if (!p) return { ok: false, error: "unknown_placement", plan };
  const inBlock = list.filter((x) => x.blockId === p.blockId);
  const i = inBlock.findIndex((x) => x.id === placementId), j = i + (dir < 0 ? -1 : 1);
  if (j < 0 || j >= inBlock.length) return { ok: true, plan };
  const swapped = [...inBlock]; [swapped[i], swapped[j]] = [swapped[j], swapped[i]];
  let k = 0;
  return { ok: true, plan: { ...plan, placements: list.map((x) => (x.blockId === p.blockId ? swapped[k++] : x)) } };
}

// ---------- numbers the planner watches ----------
export function blockStats(plan) {
  return (plan.blocks || []).map((b) => {
    const lay = layoutPlacements(plan, b);
    return { blockId: b.id, name: b.name, level: b.level, color: b.color, lengthIn: lay.lengthIn, sectionCount: sectionsFromSpans(b.spans).length, planogramIn: lay.usedIn, leftoverIn: lay.leftoverIn, overflowIn: lay.overflowIn, fits: lay.fits, wraps: lay.placed.some((q) => q.wraps), planograms: lay.placed.length };
  });
}

// Total feet of the blocks the planner has picked: the fixed space for a group.
export function selectionTotals(plan, blockIds) {
  const set = new Set(blockIds || []);
  const rows = blockStats(plan).filter((r) => set.has(r.blockId));
  const by = {};
  for (const r of rows) { by[r.level] = (by[r.level] || 0) + r.lengthIn; }
  return { count: rows.length, totalIn: rows.reduce((n, r) => n + r.lengthIn, 0), planogramIn: rows.reduce((n, r) => n + r.planogramIn, 0), leftoverIn: rows.reduce((n, r) => n + r.leftoverIn, 0), overflowIn: rows.reduce((n, r) => n + r.overflowIn, 0), byLevel: by, rows };
}

// Feet per category (blocks with the same name add up), cooler/freezer space kept apart from dry floor space.
export function totalsByName(plan) {
  const kindOf = (b) => { const g = gondolaById(plan, b.spans?.[0]?.gondolaId); return g && (g.kind === "cooler" || g.kind === "freezer") ? "cold" : "dry"; };
  const agg = new Map();
  for (const r of blockStats(plan)) {
    const b = blockById(plan, r.blockId); const space = kindOf(b); const key = `${space}|${r.level}|${r.name.toLowerCase()}`;
    const cur = agg.get(key) || { name: r.name, level: r.level, space, lengthIn: 0, blocks: 0, color: r.color };
    cur.lengthIn += r.lengthIn; cur.blocks += 1; agg.set(key, cur);
  }
  const rows = [...agg.values()].sort((a, b) => b.lengthIn - a.lengthIn);
  const owners = sectionOwners(plan);
  let unassignedIn = 0, totalIn = 0;
  for (const g of gondolaRuns(plan)) g.sections.forEach((s, i) => { totalIn += s.widthIn; if (!owners.has(secKey(g.id, i))) unassignedIn += s.widthIn; });
  return { rows, unassignedIn, totalIn };
}

// ---------- gondolas by hand (for stores with no blueprint, or to add what the drawing missed) ----------
export function addGondola(plan, spec) {
  const lengthIn = Number(spec.lengthIn);
  if (!(lengthIn > 0) && !Array.isArray(spec.sections)) return { ok: false, error: "length_required", plan };
  const g = makeGondola({ id: spec.id || uid("g"), label: spec.label || "", kind: spec.kind || "gondola", lengthIn, sections: spec.sections, sectionIn: Number(spec.sectionIn) > 0 ? Number(spec.sectionIn) : undefined, heightIn: spec.heightIn, depthIn: spec.depthIn || 24, x: spec.x || 0, y: spec.y || 0, angle: spec.angle === 90 ? 90 : 0, doubleSided: !!spec.doubleSided });
  if (spec.fixtureId) g.fixtureId = spec.fixtureId;
  return { ok: true, gondola: g, plan: { ...plan, gondolas: [...(plan.gondolas || []), g] } };
}
// A locked gondola keeps its position, direction and size until someone unlocks it. Everything that comes from a blueprint starts locked,
// because the store design team owns where fixtures stand. Names and types can still be edited.
const lockedFail = (plan) => ({ ok: false, error: "gondola_locked", plan });
const gOf = (plan, id) => (plan.gondolas || []).find((g) => g.id === id);
const mapG = (plan, id, fn) => ({ ...plan, gondolas: plan.gondolas.map((g) => (g.id === id ? fn(g) : g)) });
export function snapIn(v, stepIn = 6) { return Math.round(Number(v) / stepIn) * stepIn + 0; }
export function setGondolaLocked(plan, gondolaId, locked) {
  if (!gOf(plan, gondolaId)) return { ok: false, error: "unknown_gondola", plan };
  return { ok: true, plan: mapG(plan, gondolaId, (g) => ({ ...g, locked: !!locked })) };
}
export function updateGondola(plan, gondolaId, patch) {
  const cur = gOf(plan, gondolaId); if (!cur) return { ok: false, error: "unknown_gondola", plan };
  const out = {};
  if ("label" in patch) out.label = String(patch.label || "");
  if ("kind" in patch) out.kind = patch.kind;
  const physical = ["x", "y", "angle", "depthIn", "heightIn"].some((k) => k in patch && String(patch[k]) !== String(cur[k] ?? ""));
  if (cur.locked && physical) return lockedFail(plan);
  for (const k of ["x", "y"]) if (k in patch && Number.isFinite(Number(patch[k]))) out[k] = Number(patch[k]);
  if ("angle" in patch) out.angle = Number(patch.angle) === 90 ? 90 : 0;
  for (const k of ["depthIn", "heightIn"]) if (k in patch) { if (!(Number(patch[k]) > 0)) return { ok: false, error: "width_required", plan }; out[k] = Number(patch[k]); }
  return { ok: true, plan: mapG(plan, gondolaId, (g) => ({ ...g, ...out })) };
}
export function moveGondola(plan, gondolaId, dx, dy) {
  const cur = gOf(plan, gondolaId); if (!cur) return { ok: false, error: "unknown_gondola", plan };
  if (cur.locked) return lockedFail(plan);
  return { ok: true, plan: mapG(plan, gondolaId, (g) => ({ ...g, x: g.x + dx, y: g.y + dy })) };
}
// Turn a gondola a quarter turn about the middle of its footprint, so it stays where it is on the floor.
export function rotateGondola(plan, gondolaId) {
  const cur = gOf(plan, gondolaId); if (!cur) return { ok: false, error: "unknown_gondola", plan };
  if (cur.locked) return lockedFail(plan);
  const b = gondolaBox(cur); const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
  const turned = { ...cur, angle: cur.angle === 90 || cur.angle === 270 ? 0 : 90, x: 0, y: 0 };
  const tb = gondolaBox(turned);
  return { ok: true, plan: mapG(plan, gondolaId, () => ({ ...turned, x: cx - (tb.x1 - tb.x0) / 2, y: cy - (tb.y1 - tb.y0) / 2 })) };
}
// Section edits take a run id: "g1" is side A of g1, "g1~B" is side B (see model.js).
const sectionsKey = (id) => (String(id).endsWith(SIDE_B) ? "sectionsB" : "sections");
export function setSectionWidth(plan, runId, idx, widthIn) {
  const cur = gOf(plan, runParentId(runId)); if (!cur) return { ok: false, error: "unknown_gondola", plan };
  const w = Number(widthIn); if (!(w > 0)) return { ok: false, error: "width_required", plan };
  if (cur.locked) return lockedFail(plan);
  const key = sectionsKey(runId); if (!cur[key]) return { ok: false, error: "unknown_gondola", plan };
  return { ok: true, plan: mapG(plan, cur.id, (g) => ({ ...g, [key]: g[key].map((s, i) => (i === idx ? { ...s, widthIn: w } : s)) })) };
}
const usedBy = (plan, runId, from) => (plan.blocks || []).some((b) => (b.spans || []).some((sp) => sp.gondolaId === runId && sp.to >= from));
// Add sections to the far end of a side (the end away from its x,y corner).
export function addSectionsToGondola(plan, runId, { count = 1, widthIn = 48 } = {}) {
  const cur = gOf(plan, runParentId(runId)); if (!cur) return { ok: false, error: "unknown_gondola", plan };
  const key = sectionsKey(runId), list = cur[key]; if (!list) return { ok: false, error: "unknown_gondola", plan };
  const n = Math.floor(Number(count)), w = Number(widthIn);
  if (!(n >= 1 && n <= 100) || !(w > 0)) return { ok: false, error: "width_required", plan };
  if (cur.locked) return lockedFail(plan);
  const tag = key === "sectionsB" ? "b" : "s";
  let max = 0; for (const s of list) { const m = /-[sb](\d+)$/.exec(s.id || ""); if (m) max = Math.max(max, Number(m[1])); }
  const add = Array.from({ length: n }, (_, i) => ({ id: `${cur.id}-${tag}${Math.max(max, list.length) + i + 1}`, widthIn: w }));
  return { ok: true, plan: mapG(plan, cur.id, (g) => ({ ...g, [key]: [...g[key], ...add] })) };
}
// Remove sections from the far end of a side. Refused while a category block still covers them (take them off the block first).
export function removeSectionsFromGondola(plan, runId, count = 1) {
  const cur = gOf(plan, runParentId(runId)); if (!cur) return { ok: false, error: "unknown_gondola", plan };
  const key = sectionsKey(runId), list = cur[key]; if (!list) return { ok: false, error: "unknown_gondola", plan };
  const n = Math.floor(Number(count));
  if (!(n >= 1) || n >= list.length) return { ok: false, error: "keep_one_section", plan };
  if (cur.locked) return lockedFail(plan);
  if (usedBy(plan, runId, list.length - n)) return { ok: false, error: "sections_in_use", plan };
  return { ok: true, plan: mapG(plan, cur.id, (g) => ({ ...g, [key]: g[key].slice(0, list.length - n) })) };
}
// Make a gondola double-sided (side B starts as a copy of side A's section widths) or single-sided again.
// Going back to one side is refused while a category block sits on side B. Depth stays the whole depth; each side takes half.
export function setGondolaSides(plan, gondolaId, double) {
  const cur = gOf(plan, gondolaId); if (!cur) return { ok: false, error: "unknown_gondola", plan };
  if (cur.locked) return lockedFail(plan);
  if (double) {
    if (isDoubleSided(cur)) return { ok: true, plan };
    return { ok: true, plan: mapG(plan, gondolaId, (g) => ({ ...g, sectionsB: g.sections.map((s, i) => ({ id: `${g.id}-b${i + 1}`, widthIn: s.widthIn })) })) };
  }
  if (!isDoubleSided(cur)) return { ok: true, plan };
  if (usedBy(plan, gondolaId + SIDE_B, 0)) return { ok: false, error: "sections_in_use", plan };
  return { ok: true, plan: mapG(plan, gondolaId, (g) => { const { sectionsB, ...rest } = g; return rest; }) };
}
// An end cap closes one end of a gondola: a small fixture across the end, centred on the gondola's width.
export function addEndCap(plan, gondolaId, { end = "far", widthIn = 48, depthIn = 24, label } = {}) {
  const cur = gOf(plan, gondolaId); if (!cur) return { ok: false, error: "unknown_gondola", plan };
  const b = gondolaBox(cur); const vertical = cur.angle === 90 || cur.angle === 270;
  const g = makeGondola({ id: uid("g"), label: label || `${cur.label || "Gondola"} end cap`, kind: "endcap", lengthIn: widthIn, sectionIn: widthIn, depthIn, heightIn: cur.heightIn, angle: vertical ? 0 : 90 });
  const gb = gondolaBox(g);
  const centreX = (b.x0 + b.x1) / 2, centreY = (b.y0 + b.y1) / 2;
  let x, y;
  if (vertical) { x = centreX - (gb.x1 - gb.x0) / 2; y = end === "far" ? b.y1 : b.y0 - (gb.y1 - gb.y0); }
  else { y = centreY - (gb.y1 - gb.y0) / 2; x = end === "far" ? b.x1 : b.x0 - (gb.x1 - gb.x0); }
  return { ok: true, gondola: { ...g, x, y }, plan: { ...plan, gondolas: [...plan.gondolas, { ...g, x, y }] } };
}
// Make copies of a gondola in a row, one after another, with a gap between them: for laying out a store from scratch.
// direction is right, left, up or down on the plan. Copies keep type, sections (both sides), depth, height, direction and library link;
// they start unlocked, with no category blocks or planograms. Refused as a whole when a copy would land on another fixture.
export function replicateGondola(plan, gondolaId, { copies = 1, direction = "right", gapIn = 48, label } = {}) {
  const cur = gOf(plan, gondolaId); if (!cur) return { ok: false, error: "unknown_gondola", plan };
  const n = Math.floor(Number(copies));
  if (!(n >= 1) || n > 50) return { ok: false, error: "bad_copies", plan };
  const gap = Number(gapIn); if (!(gap >= 0)) return { ok: false, error: "bad_gap", plan };
  const b = gondolaBox(cur); const w = b.x1 - b.x0, h = b.y1 - b.y0;
  const horizontal = direction === "right" || direction === "left";
  if (!horizontal && direction !== "up" && direction !== "down") return { ok: false, error: "bad_direction", plan };
  const sign = direction === "right" || direction === "up" ? 1 : -1;
  const step = (horizontal ? w : h) + gap;
  const base = String(label ?? cur.label ?? "").replace(/\s+\d+$/, "").trim();
  const taken = new Set((plan.gondolas || []).map((g) => g.label));
  let num = 2; const made = [];
  for (let i = 1; i <= n; i++) {
    const id = uid("g");
    const sec = (list, suffix) => list.map((q, k) => ({ id: `${id}${suffix}${k + 1}`, widthIn: q.widthIn, ...(q.shelfCount != null ? { shelfCount: q.shelfCount } : {}) }));
    let name = "";
    if (base) { while (taken.has(`${base} ${num}`)) num++; name = `${base} ${num}`; taken.add(name); num++; }
    const g = { ...cur, id, label: name, locked: undefined, sections: sec(cur.sections, "-s"), x: cur.x + (horizontal ? sign * step * i : 0), y: cur.y + (horizontal ? 0 : sign * step * i) };
    delete g.locked;
    if (cur.sectionsB) g.sectionsB = sec(cur.sectionsB, "-b"); else delete g.sectionsB;
    made.push(g);
  }
  for (const g of made) {
    const gb = gondolaBox(g);
    for (const o of plan.gondolas || []) {
      const ob = gondolaBox(o);
      if (gb.x0 < ob.x1 - 0.01 && gb.x1 > ob.x0 + 0.01 && gb.y0 < ob.y1 - 0.01 && gb.y1 > ob.y0 + 0.01) return { ok: false, error: "copy_overlaps", plan, with: o.label || o.id };
    }
  }
  return { ok: true, gondolas: made, plan: { ...plan, gondolas: [...plan.gondolas, ...made] } };
}
export function removeGondola(plan, gondolaId) {
  if (gOf(plan, gondolaId)?.locked) return lockedFail(plan);
  return { ok: true, plan: { ...plan, gondolas: plan.gondolas.filter((g) => g.id !== gondolaId), blocks: (plan.blocks || []).map((b) => ({ ...b, spans: b.spans.filter((s) => runParentId(s.gondolaId) !== gondolaId) })).filter((b) => b.spans.length), placements: (plan.placements || []).filter((p) => (plan.blocks || []).some((b) => b.id === p.blockId && b.spans.some((s) => runParentId(s.gondolaId) !== gondolaId))) } };
}


// ---------- compact underlay (the drawing under the floor plan) ----------
const SKIP_UNDERLAY = /(grid|dim|anno|text|defpoints|ceil|light|elec|symb|note|bub|tag|title|hatch|furn|plumb|sprink|fire|lndscp|landscape|site)/i;
// segs: [{layer, closed, pts:[[x,y]..]}] in inches. Keeps the layers that show walls, doors and fixtures; rounds to a tenth of an inch;
// if there are too many lines, keeps the longest. Returns {layers:[names], items:[[layerIdx, closed, [x,y,...]]]}.
export function compactUnderlay(segs, { maxSegments = 25000, skip = SKIP_UNDERLAY } = {}) {
  const keep = (segs || []).filter((s) => !skip.test(String(s.layer).split("$").pop()));
  const len = (s) => { let n = 0; for (let i = 1; i < s.pts.length; i++) n += Math.hypot(s.pts[i][0] - s.pts[i - 1][0], s.pts[i][1] - s.pts[i - 1][1]); return n; };
  const ranked = keep.length > maxSegments ? keep.map((s) => [len(s), s]).sort((a, b) => b[0] - a[0]).slice(0, maxSegments).map((x) => x[1]) : keep;
  const layers = [], idx = new Map(), items = [];
  const r = (v) => Math.round(v * 10) / 10;
  for (const s of ranked) {
    const name = String(s.layer).split("$").pop();
    if (!idx.has(name)) { idx.set(name, layers.length); layers.push(name); }
    items.push([idx.get(name), s.closed ? 1 : 0, s.pts.flatMap((p) => [r(p[0]), r(p[1])])]);
  }
  return { layers, items };
}
// One SVG path string per layer, in plan coordinates (the screen flips y).
export function underlayPathData(u) {
  if (!u || !u.items) return [];
  const by = new Map();
  for (const [li, closed, xy] of u.items) {
    let d = `M${xy[0]} ${xy[1]}`; for (let i = 2; i < xy.length; i += 2) d += `L${xy[i]} ${xy[i + 1]}`; if (closed) d += "Z";
    by.set(li, (by.get(li) || "") + d);
  }
  return [...by.entries()].map(([li, d]) => ({ layer: u.layers[li], d }));
}

// ---------- from an import to saved records ----------
// result = readBlueprint(...); include = outlineIds the Floor Planner confirmed; overrides = { outlineId: { label, kind, lengthIn } }
export function blueprintFromImport(result, { id, name, storeId = null, include, overrides = {}, fileName = "" } = {}) {
  const set = include ? new Set(include) : null;
  const gondolas = [];
  for (const f of result.fixtures) {
    if (set && !set.has(f.outlineId)) continue;
    const o = overrides[f.outlineId] || {};
    const g = { ...f.gondola };
    if (o.label !== undefined) g.label = o.label;
    if (o.kind) g.kind = o.kind;
    if (o.lengthIn > 0 && Math.abs(o.lengthIn - gondolaLengthIn(g)) > 0.01) { const re = makeGondola({ id: g.id, label: g.label, kind: g.kind, lengthIn: o.lengthIn, heightIn: g.heightIn, depthIn: g.depthIn, x: g.x, y: g.y, angle: g.angle }); gondolas.push(re); continue; }
    gondolas.push(g);
  }
  // fixtures the Floor Planner chose to keep that had no label come from unmatched outlines
  for (const o of result.unmatchedOutlines || []) {
    if (!set || !set.has(o.id)) continue;
    const ov = overrides[o.id] || {};
    const long = Math.max(o.w, o.h);
    const nearKind = o.nearText ? (parseFixtureLabel(o.nearText) || {}).kind : null;
    gondolas.push(makeGondola({ id: o.id, label: ov.label != null ? ov.label : (o.nearText || ""), kind: ov.kind || nearKind || o.layerKind || "gondola", lengthIn: ov.lengthIn > 0 ? ov.lengthIn : long, depthIn: Math.min(o.w, o.h), x: o.x0, y: o.y0, angle: o.w >= o.h ? 0 : 90 }));
  }
  // fixtures from the design team's drawing start locked: they decide where fixtures stand
  for (let i = 0; i < gondolas.length; i++) gondolas[i] = { ...gondolas[i], locked: true };
  return { id: id || uid("bp"), name: name || fileName || "Blueprint", storeId, fileName, units: result.units.chosen, importedAt: new Date().toISOString(), gondolas, underlay: compactUnderlay(clipToFixtures(result.underlay, gondolas)) };
}

// Drawings often carry the whole sheet: other buildings, title blocks, details far off to the side. Keep what lies near the fixtures.
export function clipToFixtures(segs, gondolas, { marginIn = 480, marginPct = 0.25 } = {}) {
  if (!gondolas || !gondolas.length) return segs;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const g of gondolas) { const b = gondolaBox(g); x0 = Math.min(x0, b.x0); y0 = Math.min(y0, b.y0); x1 = Math.max(x1, b.x1); y1 = Math.max(y1, b.y1); }
  const mx = Math.max(marginIn, (x1 - x0) * marginPct), my = Math.max(marginIn, (y1 - y0) * marginPct);
  x0 -= mx; x1 += mx; y0 -= my; y1 += my;
  return segs.filter((s) => s.pts.some(([x, y]) => x >= x0 && x <= x1 && y >= y0 && y <= y1));
}

export function newFloorPlan({ name, storeId = null, blueprint = null, eventDate = null, id } = {}) {
  const plan = makeFloorPlan({ id: id || uid("fp"), storeId, name: name || "Untitled floor plan", eventDate, gondolas: (blueprint?.gondolas || []).map((g) => ({ ...g, sections: g.sections.map((s) => ({ ...s })) })) });
  plan.blueprintId = blueprint?.id || null;
  plan.entrance = null; plan.flowPath = [];
  return plan;
}

export { blockLengthIn };
