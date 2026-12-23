// Blueprint import helpers: read a fixture label from the design team's drawing ("55'-3\" GROCERY SHELVING (66\" HIGH)")
// and match each fixture outline to its nearest label. Pure functions; the DXF reading itself comes with the importer.
import { makeGondola, STANDARD_SECTION_IN } from "./model.js";

// 55'-3"  /  8'  /  22'-6"  /  2'-6" WIDE  /  66"  ->  inches
const FEET_INCH = /(\d+(?:\.\d+)?)\s*'\s*(?:-?\s*(\d+(?:\.\d+)?)\s*(?:"|''))?/;
const INCH_ONLY = /(\d+(?:\.\d+)?)\s*(?:"|'')/;

export function parseLength(text) {
  const m = FEET_INCH.exec(text || "");
  if (m) return Math.round((parseFloat(m[1]) * 12 + (m[2] ? parseFloat(m[2]) : 0)) * 1000) / 1000;
  return null;
}

const KINDS = [
  { re: /FROZEN|FREEZER|ICE MERCH/i, kind: "freezer" },
  { re: /\bREF\b|REFRIG|COOLER|\bM\/D\b|MULTI.?DECK|WALK.?IN|SERVICE|MEAT|SEAFOOD|DAIRY|DELI|EGGS/i, kind: "cooler" },
  { re: /\bEND\b|END ?CAP/i, kind: "endcap" },
  { re: /BIN|TABLE|PALLET|DISPLAY/i, kind: "bin" },
  { re: /SHELV|GONDOLA|CUSTOM SHELF|WALL/i, kind: "gondola" },
];

// Returns { text, lengthIn, kind, heightIn, depthIn, doors, department } with null for anything the label does not say.
export function parseFixtureLabel(text) {
  const t = (text || "").trim();
  if (!t) return null;
  const doors = /(\d+)\s*[- ]?DOORS?\b/i.exec(t);
  const lengthIn = doors ? null : parseLength(t.replace(/\(.*?\)/g, ""));
  const height = /(\d+(?:\.\d+)?)\s*(?:"|'')\s*HIGH/i.exec(t);
  const depth = /(\d+(?:\.\d+)?)\s*(?:"|'')\s*DEEP/i.exec(t);
  const kind = (KINDS.find((k) => k.re.test(t)) || {}).kind || null;
  const dept = /GROCERY|DELI|PRODUCE|MEAT|SEAFOOD|BAKERY|DAIRY|FROZEN|BEVERAGE|HBA|HBC|PET|GENERAL MERCH/i.exec(t);
  return { text: t, lengthIn, kind, heightIn: height ? parseFloat(height[1]) : null, depthIn: depth ? parseFloat(depth[1]) : null, doors: doors ? parseInt(doors[1], 10) : null, department: dept ? dept[0].toUpperCase() : null };
}

// Match fixture outlines (axis-aligned boxes: { id, x0, y0, x1, y1 }) to labels ({ text, x, y }). A label belongs to the nearest outline
// that is no farther than maxDistIn away; an outline with no label is returned unmatched for the Floor Planner. A label is used once.
export function matchLabels(outlines, labels, { maxDistIn = 90, lengthTolerance = 0.15 } = {}) {
  const dist = (o, l) => { const dx = Math.max(o.x0 - l.x, 0, l.x - o.x1), dy = Math.max(o.y0 - l.y, 0, l.y - o.y1); return Math.hypot(dx, dy); };
  const parsedOf = new Map(labels.map((l) => [l, parseFixtureLabel(l.text)]));
  const pairs = [];
  for (const o of outlines) for (const l of labels) {
    const d = dist(o, l); if (d > maxDistIn) continue;
    // a label that states a length belongs to the outline of about that length: prefer those over a nearer piece that is the wrong size
    const want = parsedOf.get(l)?.lengthIn, drawn = Math.max(o.x1 - o.x0, o.y1 - o.y0);
    const off = want && drawn > 0 ? Math.abs(Math.log(want / drawn)) : 0;
    pairs.push({ o, l, d, rank: d + (off > Math.log(1 + lengthTolerance) ? maxDistIn : 0) });
  }
  pairs.sort((a, b) => a.rank - b.rank);
  const usedO = new Set(), usedL = new Set(), matched = [];
  for (const p of pairs) {
    if (usedO.has(p.o.id) || usedL.has(p.l)) continue;
    usedO.add(p.o.id); usedL.add(p.l);
    matched.push({ outlineId: p.o.id, label: p.l.text, parsed: parsedOf.get(p.l), distIn: Math.round(p.d * 10) / 10 });
  }
  return { matched, unmatchedOutlines: outlines.filter((o) => !usedO.has(o.id)).map((o) => o.id), unusedLabels: labels.filter((l) => !usedL.has(l)).map((l) => l.text) };
}

// Turn a recognised fixture into a gondola. The label's length is compared with the drawn outline (a difference is reported, not hidden).
export function gondolaFromOutline(outline, parsed, { sectionIn = STANDARD_SECTION_IN, lengthToleranceIn = 6 } = {}) {
  const w = outline.x1 - outline.x0, h = outline.y1 - outline.y0;
  const long = Math.max(w, h), horizontal = w >= h;
  const lengthIn = parsed?.lengthIn || long;
  const notes = [];
  if (parsed?.lengthIn && Math.abs(parsed.lengthIn - long) > lengthToleranceIn) notes.push({ type: "label_vs_drawing", labelIn: parsed.lengthIn, drawnIn: Math.round(long * 10) / 10 });
  const doors = parsed?.doors;
  if (doors && long / doors < 18) { // the outline is a fragment: use a typical 30 in door and say so
    notes.push({ type: "doors_outline_too_short", doors, drawnIn: Math.round(long * 10) / 10, usedIn: doors * 30 });
    return { gondola: makeGondola({ id: outline.id, label: parsed.text, kind: parsed.kind || "freezer", sections: Array.from({ length: doors }, () => 30), heightIn: parsed.heightIn || 78, depthIn: 36, x: outline.x0, y: outline.y0, angle: horizontal ? 0 : 90 }), notes };
  }
  const g = doors
    ? makeGondola({ id: outline.id, label: parsed.text, kind: parsed.kind || "freezer", sections: Array.from({ length: doors }, () => long / doors), heightIn: parsed.heightIn || 78, depthIn: Math.min(w, h), x: outline.x0, y: outline.y0, angle: horizontal ? 0 : 90 })
    : makeGondola({ id: outline.id, label: parsed?.text || "", kind: parsed?.kind || "gondola", lengthIn, sectionIn, heightIn: parsed?.heightIn || 66, depthIn: parsed?.depthIn || Math.min(w, h), x: outline.x0, y: outline.y0, angle: horizontal ? 0 : 90 });
  return { gondola: g, notes };
}

// A fixture drawn at an angle (the outline's own direction is in outline.orient). The origin corner is the one with the smallest position along
// the length and across it, which is how every angled gondola in the plan is anchored. A pair of side-by-side outlines becomes one two-sided gondola.
export function gondolaFromAngled(outline, { label = "", kind = "gondola", sectionIn = STANDARD_SECTION_IN, doubleSided = false } = {}) {
  const q = outline.orient;
  const x = q.a0 * q.ux + q.c0 * -q.uy, y = q.a0 * q.uy + q.c0 * q.ux;
  const g = makeGondola({ id: outline.id, label, kind, lengthIn: q.len, sectionIn, heightIn: 66, depthIn: Math.round(q.dep * 10) / 10, x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, angle: q.angle, doubleSided });
  return g;
}
