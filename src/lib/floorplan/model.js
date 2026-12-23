// Floor planning: the data model and its vocabulary. Pure functions only (no React, no database) so the browser and the
// Node tests run exactly the same code. Everything is stored in INCHES; feet are only for display and typing.
//
// Words (Laurie's terms)
//   gondola        the physical shelving fixture (also used here for coolers, freezers, bins and end caps: `kind`)
//   section        one vertical unit of a gondola (a bay: 4 ft standard, 3 ft and 1 ft exist, other widths are real).
//                  A cooler or freezer door is a section.
//   category block the Floor Planner's assignment of a run of contiguous sections to a category or a department. It can
//                  continue onto the next gondola. Planograms are placed on a block (one or several, side by side).
//   blueprint      the store design team's drawing: gondolas, sections and coolers at fixed sizes and positions.
//   floor plan     what the Floor Planner builds on the blueprint: blocks, and the planograms placed on them.
// A block's length is the sum of its sections' widths. That length is the fixed space planograms must fit in.

export const IN_PER_FT = 12;
export const STANDARD_SECTION_IN = 48;
export const ft = (feet) => Math.round(feet * IN_PER_FT * 1000) / 1000;
export const toFeet = (inches) => Math.round((inches / IN_PER_FT) * 100) / 100;
export const feetLabel = (inches) => {
  const total = Math.round(inches * 10) / 10;
  const f = Math.floor(total / 12 + 1e-9);
  const i = Math.round((total - f * 12) * 10) / 10;
  return i === 0 ? `${f}'` : f === 0 ? `${i}"` : `${f}'-${i}"`;
};

export const GONDOLA_KINDS = [
  { id: "gondola", label: "Gondola", fixedAsset: false },
  { id: "endcap", label: "End cap", fixedAsset: false },
  { id: "wall", label: "Wall run", fixedAsset: false },
  { id: "bin", label: "Bin / table", fixedAsset: false },
  { id: "cooler", label: "Cooler", fixedAsset: true },
  { id: "freezer", label: "Freezer", fixedAsset: true },
  { id: "service", label: "Service case", fixedAsset: true },
];
export const isFixedAsset = (kind) => !!GONDOLA_KINDS.find((k) => k.id === kind)?.fixedAsset;

export const BLOCK_LEVELS = ["category", "department"]; // used interchangeably; a block simply says which it is
export const FLOORPLAN_STATUSES = ["wip", "approved", "pending", "live", "historical"]; // same lifecycle as planograms
export const ZONE_TYPES = ["decompression", "power_wall", "destination", "impulse", "endcap", "flex"];
export const ROLE_TAGS = ["destination", "routine", "impulse", "convenience", "seasonal"];

export const DEFAULT_FLOORPLAN_SETTINGS = {
  pendingLeadDays: 21,        // stores see an Approved plan as Pending this many days before its event date (one setting for the retailer)
  sectionToleranceIn: 1,      // a planogram section this close to its physical section's width is "matched"
  minAisleIn: 42,             // warning only; each retailer sets its own (accessibility minimums vary by location)
  maxSightlineHeightIn: 60,   // center-floor gondolas taller than this are flagged; warning only
  flexZonePct: 0.1,           // share of prime space held back for seasonal and promotional items
  facingMaxAisleIn: 144,      // gondolas this close (and parallel, overlapping) count as "facing across an aisle"
  newSizeStepIn: 12,          // proposed new planogram sizes are rounded to this step
};
export const mergeFloorplanSettings = (s) => ({ ...DEFAULT_FLOORPLAN_SETTINGS, ...(s || {}) });

let _n = 0;
const uid = (p) => `${p}${(++_n).toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;

// A gondola made of sections. Give `sections` as widths in inches, or `lengthIn` + `sectionIn` to cut it into equal sections
// (a remainder becomes a short last section). x, y are the origin in inches; angle is degrees (0, 90, 180, 270 for facing checks).
export function makeGondola({ id, label = "", kind = "gondola", sections, lengthIn, sectionIn = STANDARD_SECTION_IN, heightIn = 66, depthIn = 24, x = 0, y = 0, angle = 0, doorShelves, locked, doubleSided = false } = {}) {
  let widths = sections;
  if (!widths) {
    widths = [];
    let left = lengthIn || 0;
    while (left > 1e-6) { const w = Math.min(sectionIn, left); widths.push(w); left -= w; }
  }
  const gid = id || uid("g");
  return {
    id: gid, label, kind, heightIn, depthIn, x, y, angle, ...(locked ? { locked: true } : {}),
    ...(doubleSided ? { sectionsB: widths.map((w, i) => ({ id: `${gid}-b${i + 1}`, widthIn: w })) } : {}),
    sections: widths.map((w, i) => ({ id: `${gid}-s${i + 1}`, widthIn: w, shelfCount: Array.isArray(doorShelves) ? doorShelves[i] : undefined })),
  };
}

// spans: ordered [{ gondolaId, from, to }] where from..to are 0-based section indexes, inclusive. A block that wraps has several.
export const makeBlock = ({ id, name, level = "category", spans = [], role, zone, color } = {}) => ({ id: id || uid("b"), name: name || "", level, spans, role: role || undefined, zone: zone || undefined, color: color || undefined });

// A planogram placed on a block, in order along the block. widthIn is the planogram's width. `exists: false` marks a proposed size to be drafted.
export const makePlacement = ({ id, blockId, planogramId, widthIn, name = "", exists = true, sectionWidthsIn } = {}) => ({
  id: id || uid("p"), blockId, planogramId: planogramId || null, widthIn, name, exists, sectionWidthsIn: sectionWidthsIn || undefined,
});

// A fixed path through the store (a serpentine): gondolas in order. A planogram that runs past the end of one gondola continues on the next.
export const makePath = ({ id, name = "", gondolaIds = [] } = {}) => ({ id: id || uid("path"), name, gondolaIds });

export const makeFloorPlan = ({ id, storeId, name = "", status = "wip", eventDate = null, blueprintVersion = null, gondolas = [], blocks = [], placements = [], paths = [] } = {}) => ({
  id: id || uid("fp"), storeId: storeId || null, name, status, eventDate, blueprintVersion, gondolas, blocks, placements, paths,
});

// ---- sides ----
// A gondola has a left and a right side (called side A and side B) and merchandise can go on both. Side A is the sections in `sections`,
// side B is the sections in `sectionsB` (absent on a single-sided gondola or wall run). Each side is a "run": it has its own sections and
// its own category blocks. Blocks point at a run by id: "g1" is side A of g1, "g1~B" is side B. On a double-sided gondola each side
// takes half the depth. Side A is the near edge (bottom, or left when the gondola runs up and down), side B the far edge.
// Directions a gondola can run: the grid (0, 90) and the angles produce and specialty layouts use. 90 and 270 are "up and down".
export const ANGLES = [0, 30, 45, 60, 90, 120, 135, 150];
export const ANGLE_LABEL = { 0: "Left to right", 30: "Angled 30°", 45: "Angled 45°", 60: "Angled 60°", 90: "Up and down", 120: "Angled 120°", 135: "Angled 135°", 150: "Angled 150°" };
// The two directions of a gondola: u runs along its length, v across its depth from the origin corner (x, y). 0 and 90 keep their original
// meaning (90 runs up the page with its depth to the right); other angles turn counter-clockwise about the origin corner.
export function gondolaFrame(g) {
  const a = (((g?.angle || 0) % 360) + 360) % 360;
  if (a === 0 || a === 180) return { u: [1, 0], v: [0, 1], axis: true, a };
  if (a === 90 || a === 270) return { u: [0, 1], v: [1, 0], axis: true, a };
  const r = (a * Math.PI) / 180;
  return { u: [Math.cos(r), Math.sin(r)], v: [-Math.sin(r), Math.cos(r)], axis: false, a };
}
export const SIDE_B = "~B";
export const isDoubleSided = (g) => Array.isArray(g?.sectionsB) && g.sectionsB.length > 0;
export const runParentId = (id) => (String(id).endsWith(SIDE_B) ? String(id).slice(0, -SIDE_B.length) : String(id));
export function sideRun(g, side) {
  if (!isDoubleSided(g)) return side === "B" ? null : g;
  const half = (g.depthIn || 24) / 2;
  const f = gondolaFrame(g);
  if (side === "B") return { ...g, id: g.id + SIDE_B, parentId: g.id, side: "B", sections: g.sectionsB, depthIn: half, x: g.x + f.v[0] * half, y: g.y + f.v[1] * half };
  return { ...g, parentId: g.id, side: "A", depthIn: half };
}
export const gondolaRuns = (plan) => (plan.gondolas || []).flatMap((g) => (isDoubleSided(g) ? [sideRun(g, "A"), sideRun(g, "B")] : [g]));
export const gondolaById = (plan, id) => {
  const g = (plan.gondolas || []).find((x) => x.id === id);
  if (g) return isDoubleSided(g) ? sideRun(g, "A") : g;
  const parent = (plan.gondolas || []).find((x) => x.id + SIDE_B === id);
  return parent && isDoubleSided(parent) ? sideRun(parent, "B") : null;
};
export const blockById = (plan, id) => (plan.blocks || []).find((b) => b.id === id) || null;
export const gondolaLengthIn = (g) => (g?.sections || []).reduce((n, s) => n + s.widthIn, 0);

// ---- lifecycle (mirrors planograms: Approved becomes Pending a set number of days before the event date, Live on the date) ----
export const addDaysISO = (iso, days) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };

export function effectiveFloorplanStatus(plan, today, settings) {
  const lead = mergeFloorplanSettings(settings).pendingLeadDays;
  let status = plan.status || "wip";
  if (status === "approved" && plan.eventDate && today >= addDaysISO(plan.eventDate, -lead)) status = "pending";
  if (status === "pending" && plan.eventDate && today >= plan.eventDate) status = "live";
  return status;
}

// Only one Live floor plan per store: making one Live retires the store's previous Live plan to Historical.
export function promoteToLive(plans, planId) {
  const target = (plans || []).find((p) => p.id === planId);
  if (!target) return plans;
  return plans.map((p) => {
    if (p.id === planId) return { ...p, status: "live" };
    if (p.storeId === target.storeId && p.status === "live") return { ...p, status: "historical" };
    return p;
  });
}
// Effective status of every plan as of `today`, with one Live per store: if several plans have reached their event date, the one with the
// latest event date is Live and the earlier ones show as Historical. Plans are not changed in the database by this; it is how they are shown.
export function resolveStatuses(plans, today, settings) {
  const rows = (plans || []).map((p) => ({ ...p, effectiveStatus: effectiveFloorplanStatus(p, today, settings) }));
  const newest = {};
  for (const p of rows) if (p.effectiveStatus === "live" && p.storeId) { const cur = newest[p.storeId]; if (!cur || (p.eventDate || "") > (cur.eventDate || "")) newest[p.storeId] = p; }
  return rows.map((p) => (p.effectiveStatus === "live" && p.storeId && newest[p.storeId] !== p ? { ...p, effectiveStatus: "historical" } : p));
}
export const liveFloorPlans = (plans) => {
  const seen = {};
  for (const p of plans || []) if (p.status === "live") (seen[p.storeId] = seen[p.storeId] || []).push(p.id);
  return Object.entries(seen).filter(([, ids]) => ids.length > 1).map(([storeId, ids]) => ({ storeId, ids })); // more than one Live per store is a data error
};
