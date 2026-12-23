// Floor plan editor operations (pure, no React): draw sections, build category blocks, place planograms, add things up.
// Every function returns a NEW plan; the screen keeps the history for undo. Geometry is in inches; y points up (CAD style).
import { makeBlock, makePlacement, makeGondola, makeFloorPlan, gondolaLengthIn, gondolaById, gondolaRuns, gondolaFrame, ANGLES, isDoubleSided, runParentId, SIDE_B, blockById, BLOCK_LEVELS } from "./model.js";
import { layoutPlacements, blockLengthIn } from "./geometry.js";
import { parseFixtureLabel, gondolaFromAngled } from "./blueprint.js";

const uid = (p) => `${p}_${Math.random().toString(36).slice(2, 9)}`;
export const secKey = (gondolaId, idx) => `${gondolaId}:${idx}`;

// ---------- drawing geometry ----------
// One box per section. Gondola x,y is its origin corner; angle 0 runs along x, angle 90 runs along y. At other angles the box is the
// bounding box of the turned section, and `poly` holds its four corners (the drawing and overlap checks use those).
export function sectionRects(g) {
  const out = [];
  const f = gondolaFrame(g); const dep = g.depthIn || 24;
  const P = (a, c) => [g.x + f.u[0] * a + f.v[0] * c, g.y + f.u[1] * a + f.v[1] * c];
  let run = 0;
  (g.sections || []).forEach((s, idx) => {
    const along = s.widthIn;
    if (f.axis) out.push(f.a === 90 || f.a === 270 ? { idx, id: s.id, x: g.x, y: g.y + run, w: dep, h: along } : { idx, id: s.id, x: g.x + run, y: g.y, w: along, h: dep });
    else {
      const poly = [P(run, 0), P(run + along, 0), P(run + along, dep), P(run, dep)];
      const xs = poly.map((q) => q[0]), ys = poly.map((q) => q[1]);
      out.push({ idx, id: s.id, x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys), poly });
    }
    run += along;
  });
  return out;
}
// The footprint of a whole gondola (its length by its full depth) as four corners, optionally longer by extraLen.
export function gondolaFootprint(g, extraLen = 0) {
  const f = gondolaFrame(g); const len = gondolaLengthIn(g) + extraLen, dep = g.depthIn || 24;
  const P = (a, c) => [g.x + f.u[0] * a + f.v[0] * c, g.y + f.u[1] * a + f.v[1] * c];
  return [P(0, 0), P(len, 0), P(len, dep), P(0, dep)];
}
// Do two convex shapes (lists of corners) overlap by more than a hair? Touching edges do not count.
export function polysOverlap(A, B, eps = 0.01) {
  for (const poly of [A, B]) {
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i], q = poly[(i + 1) % poly.length]; const nx = -(q[1] - p[1]), ny = q[0] - p[0];
      const proj = (P) => { const d = P.map((c) => c[0] * nx + c[1] * ny); return [Math.min(...d), Math.max(...d)]; };
      const [a0, a1] = proj(A), [b0, b1] = proj(B); const norm = Math.hypot(nx, ny) || 1;
      if (Math.min(a1, b1) - Math.max(a0, b0) <= eps * norm) return false;
    }
  }
  return true;
}
export const gondolasOverlap = (a, b) => polysOverlap(gondolaFootprint(a), gondolaFootprint(b));
export function gondolaBox(g) {
  const r = sectionRects(g);
  if (!r.length) return { x0: g.x, y0: g.y, x1: g.x, y1: g.y };
  return { x0: Math.min(...r.map((q) => q.x)), y0: Math.min(...r.map((q) => q.y)), x1: Math.max(...r.map((q) => q.x + q.w)), y1: Math.max(...r.map((q) => q.y + q.h)) };
}
export function planBounds(plan, pad = 24) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const g of plan.gondolas || []) { const b = gondolaBox(g); x0 = Math.min(x0, b.x0); y0 = Math.min(y0, b.y0); x1 = Math.max(x1, b.x1); y1 = Math.max(y1, b.y1); }
  const st = plan.store;
  if (st && st.widthIn > 0 && st.depthIn > 0) { x0 = Math.min(x0, st.x); y0 = Math.min(y0, st.y); x1 = Math.max(x1, st.x + st.widthIn); y1 = Math.max(y1, st.y + st.depthIn); }
  if (!Number.isFinite(x0)) return { x0: 0, y0: 0, x1: 1200, y1: 800 };
  return { x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad };
}

// ---------- the store itself: its outline, its turn, and where shoppers come in ----------
// plan.store = { x, y, widthIn, depthIn } is the outer wall, a rectangle. plan.entrance = { x, y, dir } where dir is the way shoppers walk in.
export const ENTRANCE_DIRS = ["up", "right", "down", "left"];
export const ENTRANCE_LABEL = { up: "Up", right: "Right", down: "Down", left: "Left" };
export function setStoreSize(plan, { widthIn, depthIn, x, y } = {}) {
  if (widthIn == null && depthIn == null) { const { store, ...rest } = plan; return { ok: true, plan: { ...rest, store: null } }; } // remove the outline
  if (!(widthIn >= 120) || !(depthIn >= 120) || widthIn > 120000 || depthIn > 120000) return { ok: false, error: "bad_store" };
  let ox = x, oy = y;
  if (!Number.isFinite(ox) || !Number.isFinite(oy)) {
    if (plan.store) { ox = plan.store.x; oy = plan.store.y; }
    else if ((plan.gondolas || []).length) { const b = planBounds({ gondolas: plan.gondolas }, 0); ox = Math.round(b.x0); oy = Math.round(b.y0); }
    else { ox = 0; oy = 0; }
  }
  return { ok: true, plan: { ...plan, store: { x: ox, y: oy, widthIn: Math.round(widthIn * 100) / 100, depthIn: Math.round(depthIn * 100) / 100 } } };
}
// A click near the outline puts the entrance on the nearest wall facing inward; with no outline it faces the way the Floor Planner chose.
export function placeEntrance(plan, p, dir = "up") {
  const st = plan.store;
  if (!st || !(st.widthIn > 0)) return { x: p.x, y: p.y, dir: ENTRANCE_DIRS.includes(dir) ? dir : "up" };
  const x = Math.min(Math.max(p.x, st.x), st.x + st.widthIn), y = Math.min(Math.max(p.y, st.y), st.y + st.depthIn);
  const d = { down: st.y + st.depthIn - y, up: y - st.y, left: x - st.x, right: st.x + st.widthIn - x }; // distance to the top, bottom, left, right wall
  // the wall at the top of the screen (largest y) is entered going down
  const wall = Object.entries(d).sort((a, b) => a[1] - b[1])[0][0];
  if (wall === "down") return { x, y: st.y + st.depthIn, dir: "down" };
  if (wall === "up") return { x, y: st.y, dir: "up" };
  if (wall === "left") return { x: st.x, y, dir: "right" };
  return { x: st.x + st.widthIn, y, dir: "left" };
}
export function setEntranceDir(plan, dir) {
  if (!plan.entrance || !ENTRANCE_DIRS.includes(dir)) return { ok: false, error: "bad_direction" };
  return { ok: true, plan: { ...plan, entrance: { ...plan.entrance, dir } } };
}
// Turn the whole store a quarter turn at a time (turns > 0 is counter-clockwise on screen), about the plan's origin. Only while nothing is
// placed on it: a category block's sections run in a direction, and turning a store with planograms in it would change what shoppers see.
export function rotateStore(plan, turns = 1) {
  const n = ((Math.round(turns) % 4) + 4) % 4;
  if (n === 0) return { ok: true, plan };
  if ((plan.blocks || []).length || (plan.placements || []).length) return { ok: false, error: "turn_has_content" };
  const r = (x, y) => [-y + 0, x + 0]; // + 0 keeps -0 out of saved numbers
  let gondolas = plan.gondolas || [], store = plan.store || null, entrance = plan.entrance || null, flow = plan.flowPath || [];
  const dirTurn = { up: "left", left: "down", down: "right", right: "up" };
  for (let i = 0; i < n; i++) {
    gondolas = gondolas.map((g) => {
      const a = ((g.angle % 360) + 360) % 360;
      if (a % 90 === 0) { const b = gondolaBox(g); const nx = -b.y1 + 0, ny = b.x0 + 0; return { ...g, x: nx, y: ny, angle: a % 180 === 0 ? 90 : 0 }; }
      const [nx, ny] = r(g.x, g.y); return { ...g, x: Math.round(nx * 100) / 100, y: Math.round(ny * 100) / 100, angle: (a + 90) % 360 };
    });
    if (store) store = { x: -(store.y + store.depthIn) + 0, y: store.x + 0, widthIn: store.depthIn, depthIn: store.widthIn };
    if (entrance) { const [ex, ey] = r(entrance.x, entrance.y); entrance = { ...entrance, x: ex, y: ey, dir: dirTurn[entrance.dir || "up"] }; }
    flow = flow.map((q) => { const [fx, fy] = r(q.x, q.y); return { ...q, x: fx, y: fy }; });
  }
  return { ok: true, plan: { ...plan, gondolas, store, entrance, flowPath: flow, underlayTurns: (((plan.underlayTurns || 0) + n) % 4) } };
}
// The drawing under the plan turns with it (the stored drawing is left alone; the plan remembers how far it was turned).
export function rotateUnderlay(u, turns) {
  const n = ((Math.round(turns || 0) % 4) + 4) % 4;
  if (!u || !u.items || n === 0) return u;
  return { ...u, items: u.items.map(([li, closed, xy]) => { let a = xy; for (let k = 0; k < n; k++) { const b = new Array(a.length); for (let i = 0; i < a.length; i += 2) { b[i] = -a[i + 1] + 0; b[i + 1] = a[i] + 0; } a = b; } return [li, closed, a]; }) };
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
  const g = makeGondola({ id: spec.id || uid("g"), label: spec.label || "", kind: spec.kind || "gondola", lengthIn, sections: spec.sections, sectionIn: Number(spec.sectionIn) > 0 ? Number(spec.sectionIn) : undefined, heightIn: spec.heightIn, depthIn: spec.depthIn || 24, x: spec.x || 0, y: spec.y || 0, angle: ANGLES.includes(Number(spec.angle)) ? Number(spec.angle) : 0, doubleSided: !!spec.doubleSided });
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
  if ("angle" in patch) out.angle = ANGLES.includes(Number(patch.angle)) ? Number(patch.angle) : 0;
  for (const k of ["depthIn", "heightIn"]) if (k in patch) { if (!(Number(patch[k]) > 0)) return { ok: false, error: "width_required", plan }; out[k] = Number(patch[k]); }
  return { ok: true, plan: mapG(plan, gondolaId, (g) => ({ ...g, ...out })) };
}
export function moveGondola(plan, gondolaId, dx, dy) {
  const cur = gOf(plan, gondolaId); if (!cur) return { ok: false, error: "unknown_gondola", plan };
  if (cur.locked) return lockedFail(plan);
  return { ok: true, plan: mapG(plan, gondolaId, (g) => ({ ...g, x: g.x + dx, y: g.y + dy })) };
}
// Set the direction a gondola runs (one of ANGLES), turning it about the middle of its footprint so it stays where it is on the floor.
export function setGondolaAngle(plan, gondolaId, angle) {
  const cur = gOf(plan, gondolaId); if (!cur) return { ok: false, error: "unknown_gondola", plan };
  const a = Number(angle); if (!ANGLES.includes(a)) return { ok: false, error: "bad_angle", plan };
  if (((cur.angle || 0) % 360) === a || (a === 90 && cur.angle === 270)) return { ok: true, plan };
  if (cur.locked) return lockedFail(plan);
  const mid = (g) => { const f = gondolaFootprint(g); return [(f[0][0] + f[2][0]) / 2, (f[0][1] + f[2][1]) / 2]; };
  const [cx, cy] = mid(cur); const turned = { ...cur, angle: a, x: 0, y: 0 }; const [tx, ty] = mid(turned);
  return { ok: true, plan: mapG(plan, gondolaId, () => ({ ...turned, x: cx - tx, y: cy - ty })) };
}
// A quarter turn: left to right and up and down swap, and an angle swaps with the angle 90 degrees from it.
const TURN = { 0: 90, 90: 0, 270: 0, 30: 120, 120: 30, 45: 135, 135: 45, 60: 150, 150: 60 };
export function rotateGondola(plan, gondolaId) {
  const cur = gOf(plan, gondolaId); if (!cur) return { ok: false, error: "unknown_gondola", plan };
  return setGondolaAngle(plan, gondolaId, TURN[cur.angle || 0] ?? 0);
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
// Lengthen or shorten a gondola at its far end by whole sections, by dragging: deltaIn is how far the end was dragged along the gondola,
// worth as many sections of the last section's width as it covers (rounded). Both sides move together. Refused when the gondola is locked,
// when a category block still covers the sections that would go, when a side would be left with none, or when the longer gondola would land on another.
export function resizeGondolaEnd(plan, gondolaId, deltaIn) {
  const cur = gOf(plan, gondolaId); if (!cur) return { ok: false, error: "unknown_gondola", plan };
  if (cur.locked) return lockedFail(plan);
  const unit = cur.sections[cur.sections.length - 1]?.widthIn || 48;
  const n = Math.round(Number(deltaIn) / unit);
  if (!n) return { ok: true, plan, changed: 0 };
  let next = plan;
  for (const rid of isDoubleSided(cur) ? [gondolaId, gondolaId + SIDE_B] : [gondolaId]) {
    const g = gOf(next, gondolaId); const list = rid === gondolaId ? g.sections : g.sectionsB;
    const r = n > 0 ? addSectionsToGondola(next, rid, { count: n, widthIn: list[list.length - 1].widthIn }) : removeSectionsFromGondola(next, rid, -n);
    if (!r.ok) return { ...r, plan };
    next = r.plan;
  }
  if (n > 0) {
    const grown = gOf(next, gondolaId);
    for (const o of next.gondolas) if (o.id !== gondolaId && gondolasOverlap(grown, o)) return { ok: false, error: "would_overlap", plan, with: o.label || o.id };
  }
  return { ok: true, plan: next, changed: n };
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
// An end cap closes one end of a gondola: a small fixture across the end, centred on the gondola's width. end is "far", "near" or "both".
// On a turned gondola the cap is turned with it (a quarter turn from the host), so it still sits square across the end.
export function addEndCap(plan, gondolaId, { end = "far", widthIn = 48, depthIn = 24, label } = {}) {
  const cur = gOf(plan, gondolaId); if (!cur) return { ok: false, error: "unknown_gondola", plan };
  const w = Number(widthIn), d = Number(depthIn);
  if (!(w >= 6) || !(d >= 6) || !["far", "near", "both"].includes(end)) return { ok: false, error: "bad_endcap", plan };
  const ends = end === "both" ? ["near", "far"] : [end];
  const fr = gondolaFrame(cur), host = gondolaBox(cur), vertical = cur.angle === 90 || cur.angle === 270;
  const made = [];
  for (const e of ends) {
    const name = label ? (ends.length > 1 ? `${label} ${e === "far" ? "far" : "near"}` : label) : `${cur.label || "Gondola"} end cap`;
    const base = { id: uid("g"), label: name, kind: "endcap", sectionIn: w, lengthIn: w, depthIn: d, heightIn: cur.heightIn };
    let g;
    if (fr.axis) {
      g = makeGondola({ ...base, angle: vertical ? 0 : 90 });
      const gb = gondolaBox(g), cx = (host.x0 + host.x1) / 2, cy = (host.y0 + host.y1) / 2;
      if (vertical) g = { ...g, x: cx - (gb.x1 - gb.x0) / 2, y: e === "far" ? host.y1 : host.y0 - (gb.y1 - gb.y0) };
      else g = { ...g, y: cy - (gb.y1 - gb.y0) / 2, x: e === "far" ? host.x1 : host.x0 - (gb.x1 - gb.x0) };
    } else {
      // the cap runs across the host (its length along the host's v), its depth reaching away from the host along u
      const L = gondolaLengthIn(cur), D = cur.depthIn || 24, along = e === "far" ? L + d : 0, c = D / 2 - w / 2;
      const r = (v) => Math.round(v * 100) / 100;
      g = { ...makeGondola({ ...base, angle: (cur.angle + 90) % 360 }), x: r(cur.x + along * fr.u[0] + c * fr.v[0]), y: r(cur.y + along * fr.u[1] + c * fr.v[1]) };
    }
    made.push(g);
  }
  for (const g of made) for (const o of plan.gondolas || []) if (gondolasOverlap(g, o)) return { ok: false, error: "endcap_overlaps", plan, with: o.label || o.id };
  return { ok: true, gondola: made[made.length - 1], gondolas: made, plan: { ...plan, gondolas: [...plan.gondolas, ...made] } };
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
  const fr = gondolaFrame(cur);
  // a turned gondola copies along its own length ("right"/"left") or across its depth ("up"/"down"); a grid one along the plan's x or y
  const step = fr.axis ? (horizontal ? w : h) + gap : (horizontal ? gondolaLengthIn(cur) : (cur.depthIn || 24)) + gap;
  const vec = fr.axis ? (horizontal ? [1, 0] : [0, 1]) : (horizontal ? fr.u : fr.v);
  const base = String(label ?? cur.label ?? "").replace(/\s+\d+$/, "").trim();
  const taken = new Set((plan.gondolas || []).map((g) => g.label));
  let num = 2; const made = [];
  for (let i = 1; i <= n; i++) {
    const id = uid("g");
    const sec = (list, suffix) => list.map((q, k) => ({ id: `${id}${suffix}${k + 1}`, widthIn: q.widthIn, ...(q.shelfCount != null ? { shelfCount: q.shelfCount } : {}) }));
    let name = "";
    if (base) { while (taken.has(`${base} ${num}`)) num++; name = `${base} ${num}`; taken.add(name); num++; }
    const g = { ...cur, id, label: name, locked: undefined, sections: sec(cur.sections, "-s"), x: cur.x + vec[0] * sign * step * i, y: cur.y + vec[1] * sign * step * i };
    delete g.locked;
    if (cur.sectionsB) g.sectionsB = sec(cur.sectionsB, "-b"); else delete g.sectionsB;
    made.push(g);
  }
  for (const g of made) for (const o of plan.gondolas || []) if (gondolasOverlap(g, o)) return { ok: false, error: "copy_overlaps", plan, with: o.label || o.id };
  return { ok: true, gondolas: made, plan: { ...plan, gondolas: [...plan.gondolas, ...made] } };
}
// Copy several gondolas together as one set (for example a pair of aisles with their end caps), a whole set-width apart. Grid gondolas only.
export function replicateGondolaSet(plan, ids, { copies = 1, direction = "right", gapIn = 48 } = {}) {
  const set = (ids || []).map((id) => gOf(plan, id)).filter(Boolean);
  if (!set.length) return { ok: false, error: "no_gondolas", plan };
  if (set.some((g) => !gondolaFrame(g).axis)) return { ok: false, error: "set_angled", plan };
  const n = Math.floor(Number(copies)); if (!(n >= 1) || n > 50) return { ok: false, error: "bad_copies", plan };
  const gap = Number(gapIn); if (!(gap >= 0)) return { ok: false, error: "bad_gap", plan };
  if (!["right", "left", "up", "down"].includes(direction)) return { ok: false, error: "bad_direction", plan };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const g of set) { const b = gondolaBox(g); x0 = Math.min(x0, b.x0); y0 = Math.min(y0, b.y0); x1 = Math.max(x1, b.x1); y1 = Math.max(y1, b.y1); }
  const horizontal = direction === "right" || direction === "left", sign = direction === "right" || direction === "up" ? 1 : -1;
  const step = (horizontal ? x1 - x0 : y1 - y0) + gap;
  const taken = new Set((plan.gondolas || []).map((g) => g.label)); const nextNum = new Map();
  const made = [];
  for (let i = 1; i <= n; i++) for (const cur of set) {
    const id = uid("g");
    const sec = (list, suffix) => list.map((q, k) => ({ id: `${id}${suffix}${k + 1}`, widthIn: q.widthIn, ...(q.shelfCount != null ? { shelfCount: q.shelfCount } : {}) }));
    const base = String(cur.label || "").replace(/\s+\d+$/, "").trim(); let name = "";
    if (base) { let num = nextNum.get(base) || 2; while (taken.has(`${base} ${num}`)) num++; name = `${base} ${num}`; taken.add(name); nextNum.set(base, num + 1); }
    const g = { ...cur, id, label: name, sections: sec(cur.sections, "-s"), x: cur.x + (horizontal ? sign * step * i : 0), y: cur.y + (horizontal ? 0 : sign * step * i) };
    delete g.locked; delete g.fixtureLink;
    if (cur.sectionsB) g.sectionsB = sec(cur.sectionsB, "-b"); else delete g.sectionsB;
    made.push(g);
  }
  for (const g of made) for (const o of plan.gondolas || []) if (gondolasOverlap(g, o)) return { ok: false, error: "copy_overlaps", plan, with: o.label || o.id };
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
    if (o.lengthIn > 0 && Math.abs(o.lengthIn - gondolaLengthIn(g)) > 0.01) { const re = makeGondola({ id: g.id, label: g.label, kind: g.kind, lengthIn: o.lengthIn, heightIn: g.heightIn, depthIn: g.depthIn, x: g.x, y: g.y, angle: g.angle, doubleSided: isDoubleSided(g) }); gondolas.push(re); continue; }
    gondolas.push(g);
  }
  // fixtures the Floor Planner chose to keep that had no label come from unmatched outlines
  for (const o of result.unmatchedOutlines || []) {
    if (!set || !set.has(o.id)) continue;
    const ov = overrides[o.id] || {};
    const long = Math.max(o.w, o.h);
    const nearKind = o.nearText ? (parseFixtureLabel(o.nearText) || {}).kind : null;
    if (o.orient) { gondolas.push(gondolaFromAngled(o, { label: ov.label != null ? ov.label : (o.nearText || ""), kind: ov.kind || nearKind || o.layerKind || "gondola" })); continue; }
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
