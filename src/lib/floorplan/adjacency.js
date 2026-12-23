// Category adjacency: user-defined GUIDELINES about what should sit next to what. They score a layout and guide the tools;
// they never block a plan. Rules can name categories or category groups, and exist at several levels (retailer default,
// banner, format, store); the most specific level wins.
import { blockSections } from "./geometry.js";
import { gondolaById, gondolaRuns, gondolaFrame, mergeFloorplanSettings } from "./model.js";

export const STRENGTHS = [
  { id: "strongly_prefer", label: "Strongly prefer next to", score: 2 },
  { id: "prefer", label: "Prefer next to", score: 1 },
  { id: "neutral", label: "Neutral", score: 0 },
  { id: "prefer_apart", label: "Prefer apart", score: -1 },
  { id: "keep_apart", label: "Keep apart", score: -2 },
];
export const SCOPES = [
  { id: "same_run", label: "Same run (next to each other on a gondola)", weight: 1 },
  { id: "facing", label: "Facing across an aisle", weight: 0.75 },
  { id: "same_department", label: "Same department", weight: 0.4 },
  { id: "back_to_back", label: "Back to back (the other side of the same gondola)", weight: 0.75 },
  { id: "same_lineup", label: "Same cooler or freezer lineup", weight: 0.75 },
  { id: "same_door", label: "Same door", weight: 1 },
];
export const LEVELS = ["retailer", "banner", "format", "store"]; // least to most specific
const scoreOf = (strength) => STRENGTHS.find((s) => s.id === strength)?.score ?? 0;
const scopeWeight = (scope) => SCOPES.find((s) => s.id === scope)?.weight ?? 1;

// rule: { id, a, b, strength, scope, level, levelId?, note?, suggested? }; a and b are category names or group ids (prefix "group:").
export function expandRuleSide(side, groups) {
  if (typeof side === "string" && side.startsWith("group:")) return (groups || {})[side.slice(6)] || [];
  return [side];
}

// The rules in force for one store: for the same pair, scope and (a,b) order-free key, the most specific level wins.
export function effectiveRules(rules, { banner, format, storeId } = {}) {
  const applies = (r) => r.level === "retailer" || (r.level === "banner" && r.levelId === banner) || (r.level === "format" && r.levelId === format) || (r.level === "store" && r.levelId === storeId);
  const best = new Map();
  for (const r of (rules || []).filter(applies)) {
    const key = [[r.a, r.b].sort().join("~"), r.scope].join("|");
    const cur = best.get(key);
    if (!cur || LEVELS.indexOf(r.level) > LEVELS.indexOf(cur.level)) best.set(key, r);
  }
  return [...best.values()];
}

export function ruleFor(rules, groups, catA, catB, scope) {
  let found = null;
  for (const r of rules) {
    if (r.scope !== scope) continue;
    const A = expandRuleSide(r.a, groups), B = expandRuleSide(r.b, groups);
    if ((A.includes(catA) && B.includes(catB)) || (A.includes(catB) && B.includes(catA))) {
      // a rule that names the categories directly beats one that goes through a group
      const direct = r.a === catA || r.a === catB;
      if (!found || (direct && !found.direct)) found = { rule: r, direct };
    }
  }
  return found?.rule || null;
}

// ---- who is next to whom ----
// Same run: blocks that are consecutive along a gondola (or continue onto the next gondola of a block). Facing: blocks on
// parallel gondolas across an aisle whose extents overlap. Gondolas turned the same way are compared in their own direction; gondolas turned differently are not compared.
function gondolaBox(g) {
  const len = g.sections.reduce((n, s) => n + s.widthIn, 0), dep = g.depthIn || 24;
  const f = gondolaFrame(g);
  if (f.axis) {
    const horizontal = f.a === 0 || f.a === 180;
    return horizontal ? { x0: g.x, x1: g.x + len, y0: g.y, y1: g.y + dep, axis: "x", frame: "grid" } : { x0: g.x, x1: g.x + dep, y0: g.y, y1: g.y + len, axis: "y", frame: "grid" };
  }
  // a turned gondola is measured in its own frame: how far along its direction, and how far across it
  const a0 = g.x * f.u[0] + g.y * f.u[1], c0 = g.x * f.v[0] + g.y * f.v[1];
  return { x0: a0, x1: a0 + len, y0: c0, y1: c0 + dep, axis: "x", frame: f.a };
}
const along = (box) => (box.axis === "x" ? [box.x0, box.x1] : [box.y0, box.y1]);
const across = (box) => (box.axis === "x" ? [box.y0, box.y1] : [box.x0, box.x1]);

export function blockNeighbors(plan, settings) {
  const s = mergeFloorplanSettings(settings);
  const pairs = new Map();
  const add = (a, b, scope) => { if (a === b) return; const k = [a, b].sort().join("~") + "|" + scope; if (!pairs.has(k)) pairs.set(k, { a, b, scope }); };
  // same run: walk each gondola's sections in order and note the owner of each
  const owner = new Map();
  for (const b of plan.blocks || []) for (const sec of blockSections(plan, b)) owner.set(sec.sectionId, b.id);
  for (const g of gondolaRuns(plan)) {
    let prev = null;
    for (const sec of g.sections) { const o = owner.get(sec.id) || null; if (prev && o && o !== prev) add(prev, o, "same_run"); if (o) prev = o; }
  }
  // consecutive spans inside one block continue onto the next gondola: neighbors of the last block on a path are not inferred here
  // facing across an aisle
  const boxes = gondolaRuns(plan).map((g) => ({ g, box: gondolaBox(g) })).filter((x) => x.box);
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const A = boxes[i], B = boxes[j];
    if (A.g.kind === "endcap" || B.g.kind === "endcap") continue; // end caps are handled below
    if (A.box.axis !== B.box.axis || A.box.frame !== B.box.frame) continue;
    const [a0, a1] = across(A.box), [b0, b1] = across(B.box);
    const gap = Math.max(b0 - a1, a0 - b1);
    if (gap < 0 || gap > s.facingMaxAisleIn) continue;
    const backToBack = A.g.parentId && A.g.parentId === B.g.parentId; // the two sides of one gondola
    if (!backToBack) { // across an aisle only the side turned toward the other gondola faces it
      const gapTo = (X, Y) => { const [x0, x1] = across(X.box), [y0, y1] = across(Y.box); return Math.max(y0 - x1, x0 - y1); };
      const nearer = (X, Y) => boxes.some((Z) => Z !== X && Z.g.parentId && Z.g.parentId === X.g.parentId && Z.box.axis === Y.box.axis && gapTo(Z, Y) < gapTo(X, Y) - 0.5);
      if (nearer(A, B) || nearer(B, A)) continue;
    }
    // blocks on each gondola, by where they sit along the axis
    const place = (G) => { const list = []; for (const b of plan.blocks || []) for (const sec of blockSections(plan, b)) if (sec.gondolaId === G.g.id) { const base = along(G.box)[0]; list.push({ blockId: b.id, from: base + sec.startInGondola, to: base + sec.startInGondola + sec.widthIn }); } return list; };
    for (const pa of place(A)) for (const pb of place(B)) if (Math.min(pa.to, pb.to) - Math.max(pa.from, pb.from) > 1) add(pa.blockId, pb.blockId, backToBack ? "back_to_back" : "facing");
  }
  // end caps: a cap that touches the end of a run is a neighbour of the block on that end section ("same run")
  const caps = boxes.filter((x) => x.g.kind === "endcap"), runs = boxes.filter((x) => x.g.kind !== "endcap");
  for (const C of caps) {
    const capOwners = new Set(C.g.sections.map((sec) => owner.get(sec.id)).filter(Boolean));
    if (!capOwners.size) continue;
    for (const R of runs) {
      // a cap on a turned gondola is itself turned a quarter: measure it in the gondola's own frame
      let cb = C.box;
      if (C.box.frame !== R.box.frame) {
        const hf = gondolaFrame(R.g);
        if (hf.axis || gondolaFrame(C.g).axis || (((R.g.angle + 90) % 360) !== ((C.g.angle % 360) + 360) % 360)) continue;
        const ao = C.g.x * hf.u[0] + C.g.y * hf.u[1], co = C.g.x * hf.v[0] + C.g.y * hf.v[1], len = C.g.sections.reduce((n, q) => n + q.widthIn, 0), dep = C.g.depthIn || 24;
        cb = { x0: ao - dep, x1: ao, y0: co, y1: co + len, axis: "x", frame: R.box.frame };
      }
      const x = R.box.axis === "x";
      const [runStart, runEnd] = along(R.box);
      const capAlong = x ? [cb.x0, cb.x1] : [cb.y0, cb.y1];
      const capCross = x ? [cb.y0, cb.y1] : [cb.x0, cb.x1], runCross = across(R.box);
      if (Math.min(capCross[1], runCross[1]) - Math.max(capCross[0], runCross[0]) <= 1) continue; // not across the end of this run
      const secs = R.g.sections;
      const endSec = Math.abs(capAlong[0] - runEnd) <= 6 ? secs[secs.length - 1] : Math.abs(capAlong[1] - runStart) <= 6 ? secs[0] : null;
      const endOwner = endSec ? owner.get(endSec.id) : null;
      if (endOwner) for (const co of capOwners) add(endOwner, co, "same_run");
    }
  }
  return [...pairs.values()];
}

// Score a layout against the rules. Positive is good. Returns each judged pair so the editor can show why, plus counts.
export function scoreLayout(plan, rules, { groups = {}, categoryOf = (b) => b.name, settings } = {}) {
  const byId = new Map((plan.blocks || []).map((b) => [b.id, b]));
  const judged = [];
  for (const n of blockNeighbors(plan, settings)) {
    const A = byId.get(n.a), B = byId.get(n.b);
    if (!A || !B) continue;
    const r = ruleFor(rules, groups, categoryOf(A), categoryOf(B), n.scope);
    if (!r) continue;
    const raw = scoreOf(r.strength);
    judged.push({ blockA: A.id, blockB: B.id, a: categoryOf(A), b: categoryOf(B), scope: n.scope, strength: r.strength, ruleId: r.id, score: raw * scopeWeight(n.scope), good: raw > 0, against: raw < 0, override: !!n.override });
  }
  const total = judged.reduce((x, j) => x + j.score, 0);
  const best = judged.reduce((x, j) => x + Math.abs(j.score), 0);
  return { total: Math.round(total * 100) / 100, pairs: judged, good: judged.filter((j) => j.good).length, against: judged.filter((j) => j.against).length, neutral: judged.filter((j) => !j.good && !j.against).length, normalized: best ? Math.round(((total + best) / (2 * best)) * 100) : null };
}

// Neighbors gained, kept and lost between two layouts (for the compare view).
export function compareNeighbors(planA, planB, settings) {
  const key = (plan) => { const names = new Map((plan.blocks || []).map((b) => [b.id, b.name])); return new Set(blockNeighbors(plan, settings).map((n) => [names.get(n.a), names.get(n.b)].sort().join(" | ") + " | " + n.scope)); };
  const a = key(planA), b = key(planB);
  return { kept: [...b].filter((x) => a.has(x)), gained: [...b].filter((x) => !a.has(x)), lost: [...a].filter((x) => !b.has(x)) };
}

// A starter set for GROCERY, offered as suggestions to review (every rule is marked suggested until a user accepts it).
export const GROCERY_STARTER_GROUPS = {
  breakfast: ["Cereal", "Hot Cereal", "Granola", "Breakfast Bars", "Pancake Mix", "Syrup"],
  baking: ["Flour", "Sugar", "Baking Mix", "Spices", "Baking Chips", "Cake Mix", "Frosting"],
  pasta_meals: ["Pasta", "Pasta Sauce", "Canned Tomatoes", "Rice", "Dry Beans"],
  snacks: ["Chips", "Crackers", "Cookies", "Popcorn", "Nuts", "Candy"],
  beverages: ["Soda", "Water", "Juice", "Sports Drinks", "Energy Drinks"],
  hot_beverages: ["Coffee", "Tea", "Creamer"],
  cleaning: ["Laundry", "Cleaning Supplies", "Dish Soap", "Pest Control"],
  fresh_food: ["Produce", "Meat", "Seafood", "Deli", "Bakery", "Dairy", "Eggs"],
  baby: ["Baby Food", "Diapers", "Baby Formula"],
  pet: ["Pet Food", "Cat Litter", "Pet Treats"],
};
const R = (a, b, strength, scope, note) => ({ id: `starter-${a}-${b}-${scope}`.replace(/[^a-z0-9-]/gi, "").toLowerCase(), a, b, strength, scope, level: "retailer", note, suggested: true });
export const GROCERY_STARTER_RULES = [
  R("Cereal", "Dairy", "prefer", "same_department", "Cereal and milk are bought together"),
  R("Cereal", "Hot Cereal", "strongly_prefer", "same_run", "Breakfast cereals shop as one set"),
  R("Cereal", "Granola", "strongly_prefer", "same_run"),
  R("Cereal", "Breakfast Bars", "prefer", "same_run"),
  R("Pancake Mix", "Syrup", "strongly_prefer", "same_run", "Always bought together"),
  R("Pasta", "Pasta Sauce", "strongly_prefer", "same_run", "Always bought together"),
  R("Pasta Sauce", "Canned Tomatoes", "prefer", "same_run"),
  R("Rice", "Dry Beans", "prefer", "same_run"),
  R("Flour", "Sugar", "strongly_prefer", "same_run", "Baking set"),
  R("Flour", "Baking Mix", "prefer", "same_run"),
  R("Baking Chips", "Cake Mix", "prefer", "same_run"),
  R("Cake Mix", "Frosting", "strongly_prefer", "same_run"),
  R("Spices", "Flour", "prefer", "same_department"),
  R("Chips", "Soda", "prefer", "same_department", "Snack and drink occasion"),
  R("Chips", "Crackers", "prefer", "same_run", "Snack comparison"),
  R("Cookies", "Crackers", "prefer", "same_run"),
  R("Coffee", "Creamer", "strongly_prefer", "same_run"),
  R("Coffee", "Tea", "prefer", "same_run"),
  R("Soda", "Water", "prefer", "same_run"),
  R("Soda", "Juice", "prefer", "same_department"),
  R("Sports Drinks", "Energy Drinks", "prefer", "same_run"),
  R("Baby Food", "Diapers", "prefer", "same_department", "Baby needs shop as one trip"),
  R("Diapers", "Baby Formula", "prefer", "same_department"),
  R("Pet Food", "Cat Litter", "prefer", "same_run"),
  R("Pet Food", "Pet Treats", "strongly_prefer", "same_run"),
  R("Produce", "Meat", "prefer_apart", "same_run", "Fresh sections kept apart for look and cross-contamination"),
  R("Cleaning Supplies", "Produce", "keep_apart", "same_department", "Chemicals away from fresh food"),
  R("Cleaning Supplies", "Baby Food", "keep_apart", "same_run", "Chemicals away from food"),
  R("Pest Control", "Pet Food", "keep_apart", "same_run"),
  R("Pest Control", "Baby Food", "keep_apart", "same_run"),
  R("Laundry", "Dish Soap", "prefer", "same_run"),
  R("Laundry", "Cleaning Supplies", "prefer", "same_run"),
];
