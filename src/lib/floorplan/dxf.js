// Reads an ASCII DXF (what the store design team exports from Revit/AutoCAD) into flat line work and text,
// expanding block references, and turns fixture line work into outlines the importer can match to labels.
// Pure JavaScript: runs in the browser and in Node tests. DWG (binary) is not supported.
import { makeGondola, gondolaFrame, gondolaLengthIn } from "./model.js";
import { matchLabels, parseFixtureLabel, gondolaFromOutline, gondolaFromAngled } from "./blueprint.js";

const num = (v, d = 0) => { const n = parseFloat(v); return Number.isFinite(n) ? n : d; };
const first = (rec, code, d) => { for (const [c, v] of rec) if (c === code) return v; return d; };

export function tokenize(text) {
  const lines = String(text).split(/\r?\n/);
  const out = [];
  for (let i = 0; i + 1 < lines.length; i += 2) out.push([parseInt(lines[i].trim(), 10), lines[i + 1].trim()]);
  return out;
}

// DXF is a list of group-code/value pairs. A pair with code 0 starts a new record.
export function parseDxfStructure(text) {
  const tokens = tokenize(text);
  const header = {}, layers = {}, blocks = {};
  const modelspace = [];
  let section = null, curBlock = null, rec = null;
  const flush = () => {
    if (!rec) return;
    const [type, body] = rec;
    rec = null;
    if (section === "TABLES") {
      if (type === "LAYER") { const n = first(body, 2); if (n) layers[n] = { name: n, frozenOrOff: num(first(body, 62, 1)) < 0 || (num(first(body, 70, 0)) & 1) === 1 }; }
    } else if (section === "BLOCKS") {
      if (type === "BLOCK") curBlock = { name: first(body, 2), base: [num(first(body, 10)), num(first(body, 20))], ents: [] };
      else if (type === "ENDBLK") { if (curBlock && curBlock.name) blocks[curBlock.name] = curBlock; curBlock = null; }
      else if (curBlock) curBlock.ents.push([type, body]);
    } else if (section === "ENTITIES") modelspace.push([type, body]);
  };
  let headerKey = null;
  for (let i = 0; i < tokens.length; i++) {
    const [c, v] = tokens[i];
    if (section === "HEADER" && c !== 0) { if (c === 9) { headerKey = v; header[v] = []; } else if (headerKey) header[headerKey].push([c, v]); continue; }
    if (c === 0) {
      if (v === "SECTION") { flush(); const nx = tokens[i + 1]; section = nx && nx[0] === 2 ? nx[1] : null; i++; continue; }
      if (v === "ENDSEC") { flush(); section = null; continue; }
      if (v === "EOF") { flush(); break; }
      flush();
      if (section) rec = [v, []];
    } else if (rec) rec[1].push([c, v]);
  }
  return { header, layers, blocks, modelspace };
}

// ---------- affine maths (a b c d e f) ----------
const IDENT = [1, 0, 0, 1, 0, 0];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
function compose(m, sx, sy, rotDeg, tx, ty) {
  const r = (rotDeg * Math.PI) / 180, cs = Math.cos(r), sn = Math.sin(r);
  const a = sx * cs, b = sx * sn, c = -sy * sn, d = sy * cs;
  const [A, B, C, D, E, F] = m;
  return [A * a + C * b, B * a + D * b, A * c + C * d, B * c + D * d, A * tx + C * ty + E, B * tx + D * ty + F];
}

// Strip MTEXT/TEXT formatting: %%P, \P, {\f...;}, \S..;
export function cleanText(s) {
  return String(s || "")
    .replace(/\\P/g, " ").replace(/\\~/g, " ")
    .replace(/\{\\[A-Za-z][^;}]*;/g, "").replace(/\\[A-Za-z][^;]*;/g, "").replace(/[{}]/g, "")
    .replace(/%%[pP]/g, "±").replace(/%%[dD]/g, "°").replace(/%%[cC]/g, "Ø")
    .replace(/\s+/g, " ").trim();
}

// Expand block references into one flat list: segments ({layer, pts, closed}) and texts ({text, x, y, layer}).
// Layers of geometry inside a block keep the block's own layer name, except "0" which takes the INSERT's layer, as CAD does.
export function flatten(parsed, { maxDepth = 8, skipLayers = null } = {}) {
  const segs = [], texts = [];
  let inserts = 0;
  const walk = (ents, m, depth, parentLayer) => {
    for (let i = 0; i < ents.length; i++) {
      const [t, r] = ents[i];
      let layer = first(r, 8, "0");
      if (layer === "0" && parentLayer) layer = parentLayer;
      if (skipLayers && skipLayers(layer)) { if (t === "POLYLINE") while (i + 1 < ents.length && ents[i + 1][0] !== "SEQEND") i++; continue; }
      if (t === "LINE") {
        segs.push({ layer, pts: [apply(m, num(first(r, 10)), num(first(r, 20))), apply(m, num(first(r, 11)), num(first(r, 21)))], closed: false });
      } else if (t === "LWPOLYLINE") {
        const xs = r.filter(([c]) => c === 10).map(([, v]) => num(v)), ys = r.filter(([c]) => c === 20).map(([, v]) => num(v));
        const pts = xs.map((x, k) => apply(m, x, ys[k] ?? 0));
        if (pts.length > 1) segs.push({ layer, pts, closed: (num(first(r, 70, 0)) & 1) === 1 });
      } else if (t === "POLYLINE") {
        const closed = (num(first(r, 70, 0)) & 1) === 1, pts = [];
        while (i + 1 < ents.length && ents[i + 1][0] !== "SEQEND") { i++; if (ents[i][0] === "VERTEX") pts.push(apply(m, num(first(ents[i][1], 10)), num(first(ents[i][1], 20)))); }
        if (i + 1 < ents.length) i++; // SEQEND
        if (pts.length > 1) segs.push({ layer, pts, closed });
      } else if (t === "TEXT" || t === "MTEXT") {
        const raw = t === "MTEXT" ? r.filter(([c]) => c === 3 || c === 1).map(([, v]) => v).join("") : first(r, 1, "");
        const [x, y] = apply(m, num(first(r, 10)), num(first(r, 20)));
        const text = cleanText(raw);
        if (text) texts.push({ text, x, y, layer });
      } else if (t === "INSERT") {
        const b = parsed.blocks[first(r, 2)];
        if (b && depth < maxDepth) {
          inserts++;
          const mm = compose(m, num(first(r, 41, 1), 1), num(first(r, 42, 1), 1), num(first(r, 50, 0)), num(first(r, 10)), num(first(r, 20)));
          // block base point: geometry is relative to it
          const withBase = compose(mm, 1, 1, 0, -b.base[0], -b.base[1]);
          walk(b.ents, withBase, depth + 1, layer);
        }
      }
    }
  };
  walk(parsed.modelspace, IDENT, 0, null);
  return { segs, texts, inserts };
}

// ---------- layers and units ----------
// Layer names from an expanded external reference look like "XED003-B$0$FX-FIXTURE-1"; the short name is the part after the last "$".
export const shortLayer = (l) => String(l).split("$").pop();

export function layerSummary(flat) {
  const by = {};
  for (const s of flat.segs) { const k = s.layer; (by[k] ||= { layer: k, short: shortLayer(k), segments: 0, texts: 0 }).segments++; }
  for (const t of flat.texts) { const k = t.layer; (by[k] ||= { layer: k, short: shortLayer(k), segments: 0, texts: 0 }).texts++; }
  return Object.values(by).sort((a, b) => b.segments - a.segments);
}

// Layers that probably carry fixtures (shelving, coolers, equipment), judged by name. The Floor Planner confirms.
const FIXTURE_LAYER = /(fixture|^fx|shelv|gondola|equip|cooler|freezer|case|merch|display|bin|rack|aisle|produce|checkout|counter)/i;
const NOT_FIXTURE_LAYER = /(wall|door|window|grid|dim|text|anno|note|title|demo|ceil|light|elec|mech|plumb|drain|floor|column|storefront|curb|symb|defpoints|hatch|room|rm-)/i;
export function suggestFixtureLayers(layers) {
  return layers.filter((l) => FIXTURE_LAYER.test(l.short) && !NOT_FIXTURE_LAYER.test(l.short)).map((l) => l.layer);
}

export const UNIT_INCHES = { inches: 1, feet: 12, millimeters: 1 / 25.4, centimeters: 1 / 2.54, meters: 39.3701 };
const INSUNITS = { 1: "inches", 2: "feet", 4: "millimeters", 5: "centimeters", 6: "meters" };
export function headerUnits(parsed) {
  const v = parsed.header["$INSUNITS"];
  const code = v && v[0] ? parseInt(v[0][1], 10) : 0;
  return INSUNITS[code] || null; // null = "unitless": the file does not say
}


// A drawn shape that is not square to the grid: the direction its longest edges run (degrees, 0 to 180), and its size in that direction.
// Returns null for shapes on the grid, which keep the simple box. u runs along the shape's length, v across it (counter-clockwise from u);
// a0..a1 and c0..c1 are where the shape lies along u and v, so its origin corner is a0*u + c0*v.
function orientOf(g) {
  if (!g.edges || !g.edges.length) return null;
  const bins = new Map();
  for (const [dx, dy] of g.edges) { const L = Math.hypot(dx, dy); if (L < 1e-9) continue; const k = Math.round((((Math.atan2(dy, dx) * 180) / Math.PI) % 180 + 180) % 180 * 2) / 2; bins.set(k % 180, (bins.get(k % 180) || 0) + L); }
  let best = null; for (const [k, L] of bins) if (!best || L > best.L) best = { k, L };
  if (!best) return null;
  const off = best.k % 90; if (Math.min(off, 90 - off) < 0.75) return null;
  const fit = (angle) => {
    const r = (angle * Math.PI) / 180, u = [Math.cos(r), Math.sin(r)], v = [-Math.sin(r), Math.cos(r)];
    let a0 = Infinity, a1 = -Infinity, c0 = Infinity, c1 = -Infinity;
    for (const [x, y] of g.pts) { const a = x * u[0] + y * u[1], c = x * v[0] + y * v[1]; a0 = Math.min(a0, a); a1 = Math.max(a1, a); c0 = Math.min(c0, c); c1 = Math.max(c1, c); }
    return { angle, ux: u[0], uy: u[1], a0, a1, c0, c1, len: a1 - a0, dep: c1 - c0 };
  };
  let o = fit(best.k);
  if (o.len < o.dep) o = fit((best.k + 90) % 180); // the longer side defines the direction
  return o;
}

// ---------- outlines ----------
// Fixtures in real drawings are often loose lines, not closed shapes. Join segments that touch into groups; each group's
// bounding box is one candidate outline. Closed polylines are their own group.
export function outlinesFromSegments(segs, { snap = 0.6, minLong = 6, minShort = 3 } = {}) {
  const groups = [];
  const items = [];
  for (const s of segs) {
    if (s.closed || s.pts.length > 2) groups.push({ pts: s.pts, n: 1, edges: s.pts.map((p, i) => (i + 1 < s.pts.length ? [s.pts[i + 1][0] - p[0], s.pts[i + 1][1] - p[1]] : s.closed ? [s.pts[0][0] - p[0], s.pts[0][1] - p[1]] : null)).filter(Boolean) });
    else items.push(s);
  }
  // union-find over line endpoints on a snapped grid
  const parent = items.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const grid = new Map();
  const key = (p) => `${Math.round(p[0] / snap)},${Math.round(p[1] / snap)}`;
  items.forEach((s, i) => {
    for (const p of s.pts) {
      const cx = Math.round(p[0] / snap), cy = Math.round(p[1] / snap);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const k = `${cx + dx},${cy + dy}`; const hit = grid.get(k);
        if (hit !== undefined) { const a = find(i), b = find(hit); if (a !== b) parent[a] = b; }
      }
      const k = key(p); if (!grid.has(k)) grid.set(k, i);
    }
  });
  const comp = new Map();
  items.forEach((s, i) => { const r = find(i); (comp.get(r) || comp.set(r, { pts: [], n: 0, edges: [] }).get(r)).pts.push(...s.pts); comp.get(r).n++; if (s.pts.length >= 2) comp.get(r).edges.push([s.pts[1][0] - s.pts[0][0], s.pts[1][1] - s.pts[0][1]]); (comp.get(r).layers = comp.get(r).layers || []).push(s.layer); });
  groups.push(...comp.values());
  const out = [];
  for (const g of groups) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of g.pts) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    const w = x1 - x0, h = y1 - y0;
    if (Math.max(w, h) < minLong || Math.min(w, h) < minShort) continue;
    const ls = g.layers || []; const layer = ls.sort((a, b) => ls.filter((v) => v === b).length - ls.filter((v) => v === a).length)[0] || null;
    out.push({ x0, y0, x1, y1, w, h, parts: g.n, layer, orient: orientOf(g) });
  }
  return out;
}


// Angled outlines: thin tick marks and centre lines are dropped; two long outlines side by side (the two faces of one gondola) become one.
export function mergeAngled(outlines) {
  const keep = [], sides = [];
  for (const o of outlines) {
    const q = o.orient;
    if (!q) { keep.push(o); continue; }
    if (q.dep < 3) continue; // a tick mark or a line
    (q.len >= 48 && q.dep >= 8 ? sides : keep).push(o);
  }
  const used = new Set(), out = [];
  const near = (a, b) => Math.abs(a - b) < 6;
  for (let i = 0; i < sides.length; i++) {
    if (used.has(i)) continue;
    let mate = -1;
    for (let j = i + 1; j < sides.length && mate < 0; j++) {
      if (used.has(j)) continue;
      const a = sides[i].orient, b = sides[j].orient;
      if (Math.abs(a.angle - b.angle) > 1 || !near(a.len, b.len) || !near(a.a0, b.a0)) continue;
      if (near(a.c1, b.c0) || near(b.c1, a.c0)) mate = j;
    }
    if (mate < 0) { out.push(sides[i]); continue; }
    used.add(mate);
    const a = sides[i].orient, b = sides[mate].orient;
    const q = { ...a, a0: Math.min(a.a0, b.a0), a1: Math.max(a.a1, b.a1), c0: Math.min(a.c0, b.c0), c1: Math.max(a.c1, b.c1) };
    q.len = q.a1 - q.a0; q.dep = q.c1 - q.c0;
    const pts = [[q.a0, q.c0], [q.a1, q.c0], [q.a1, q.c1], [q.a0, q.c1]].map(([aa, cc]) => [aa * q.ux - cc * q.uy, aa * q.uy + cc * q.ux]);
    out.push({ ...sides[i], orient: q, double: true, x0: Math.min(...pts.map((p) => p[0])), x1: Math.max(...pts.map((p) => p[0])), y0: Math.min(...pts.map((p) => p[1])), y1: Math.max(...pts.map((p) => p[1])), w: 0, h: 0, parts: sides[i].parts + sides[mate].parts });
    const L = out[out.length - 1]; L.w = L.x1 - L.x0; L.h = L.y1 - L.y0;
  }
  return [...keep, ...out];
}

// Compare the length written in each label with the drawn long side of the outline it was matched to, to work out the drawing's units.
// Returns {units, factor, confidence, samples} where factor converts drawing units to inches.
export function inferUnits(matched) {
  const ratios = [];
  for (const m of matched) {
    if (!m.parsed || !m.parsed.lengthIn) continue;
    const drawn = Math.max(m.outline.w, m.outline.h);
    if (drawn > 0) ratios.push(m.parsed.lengthIn / drawn); // inches per drawing unit
  }
  if (!ratios.length) return { units: null, factor: null, confidence: 0, samples: 0 };
  ratios.sort((a, b) => a - b);
  const med = ratios[Math.floor(ratios.length / 2)];
  let best = null;
  for (const [name, f] of Object.entries(UNIT_INCHES)) {
    const err = Math.abs(Math.log(med / f));
    if (!best || err < best.err) best = { units: name, factor: f, err };
  }
  const agree = ratios.filter((r) => Math.abs(Math.log(r / best.factor)) < 0.15).length / ratios.length;
  return { units: best.err < 0.2 ? best.units : null, factor: best.err < 0.2 ? best.factor : med, confidence: agree, samples: ratios.length, medianInchesPerUnit: med };
}

// ---------- the whole import ----------
// A label counts as a fixture label when it gives a length, a door count, or at least a recognisable fixture type.
export const isFixtureLabel = (p) => !!p && !!(p.lengthIn || p.doors || p.kind);
const layerKind = (l) => (/freezer/i.test(l || "") ? "freezer" : /cooler|refrig|dairy/i.test(l || "") ? "cooler" : null);
const scaleBox = (o, f) => ({ ...o, x0: o.x0 * f, y0: o.y0 * f, x1: o.x1 * f, y1: o.y1 * f, w: o.w * f, h: o.h * f, ...(o.orient ? { orient: { ...o.orient, a0: o.orient.a0 * f, a1: o.orient.a1 * f, c0: o.orient.c0 * f, c1: o.orient.c1 * f, len: o.orient.len * f, dep: o.orient.dep * f } } : {}) });

// readBlueprint(text, options) -> everything the confirm step shows. All geometry in the result is in INCHES.
//   options.fixtureLayers: layers (full names) to take fixture outlines from; default = suggested by layer name
//   options.units: "inches" | "feet" | "millimeters" | ... once the Floor Planner has confirmed it
export function readBlueprint(text, options = {}) {
  const parsed = parseDxfStructure(text);
  const flat = flatten(parsed);
  const layers = layerSummary(flat);
  const suggested = suggestFixtureLayers(layers);
  const fixtureLayers = options.fixtureLayers || suggested;
  const use = new Set(fixtureLayers);
  const raw = outlinesFromSegments(flat.segs.filter((s) => use.has(s.layer)));
  raw.forEach((o, i) => { o.id = `o${i + 1}`; });
  const labels = flat.texts.map((t) => ({ text: t.text, x: t.x, y: t.y, layer: t.layer })).filter((t) => isFixtureLabel(parseFixtureLabel(t.text)));
  const fromHeader = headerUnits(parsed);
  // Units: the file's own setting wins. When it is silent, try each unit, match labels to outlines, and keep the unit under which the
  // lengths written in the labels agree best with the lengths drawn.
  const attempt = (name) => {
    const f = UNIT_INCHES[name];
    const outs = raw.map((o) => scaleBox(o, f));
    const m = matchLabels(outs, labels.map((l) => ({ ...l, x: l.x * f, y: l.y * f })), { maxDistIn: 90 });
    const byId0 = Object.fromEntries(outs.map((o) => [o.id, o]));
    let agree = 0, samples = 0;
    for (const x of m.matched) { if (!x.parsed?.lengthIn) continue; samples++; const drawn = Math.max(byId0[x.outlineId].w, byId0[x.outlineId].h); if (drawn > 0 && Math.abs(Math.log(x.parsed.lengthIn / drawn)) < 0.15) agree++; }
    return { name, agree, samples, matches: m.matched.length };
  };
  let guessedUnits = null, guess = { samples: 0, confidence: 0 };
  if (!fromHeader) {
    const tries = Object.keys(UNIT_INCHES).map(attempt).sort((a, b) => b.agree - a.agree || b.matches - a.matches);
    if (tries[0] && tries[0].agree > 0) { guessedUnits = tries[0].name; guess = { samples: tries[0].samples, confidence: tries[0].agree / Math.max(1, tries[0].samples) }; }
  }
  // No setting and no usable labels: a store drawn in inches would be thousands of units across, so a drawing a few hundred units wide is in feet.
  let sheetGuess = null;
  if (!fromHeader && !guessedUnits) {
    let mx = 0; for (const sg of flat.segs) for (const q of sg.pts) mx = Math.max(mx, Math.abs(q[0]), Math.abs(q[1]));
    if (mx > 0 && mx < 400) sheetGuess = "feet";
  }
  const chosen = options.units || fromHeader || guessedUnits || sheetGuess || "inches";
  const factor = UNIT_INCHES[chosen] || 1;
  // Pass 2 joins loose lines with a tolerance of 0.6 in, whatever the drawing unit is.
  if (factor !== 1) {
    const re = outlinesFromSegments(flat.segs.filter((sg) => use.has(sg.layer)), { snap: 0.6 / factor, minLong: 6 / factor, minShort: 3 / factor });
    raw.length = 0; re.forEach((o, i) => { o.id = `o${i + 1}`; raw.push(o); });
  }
  // Pass 2: everything in inches.
  const outlines = mergeAngled(raw.map((o) => scaleBox(o, factor))).filter((o) => Math.max(o.w, o.h) <= 1800); // anything over 150 ft is a wall or a frame, not a fixture
  const labelsIn = labels.map((l) => ({ ...l, x: l.x * factor, y: l.y * factor }));
  const m2 = matchLabels(outlines, labelsIn, { maxDistIn: 90 });
  const byId = Object.fromEntries(outlines.map((o) => [o.id, o]));
  // an outline with no recognisable label is named after the nearest text of any kind (a category name, an aisle number)
  const allTexts = flat.texts.map((t) => ({ text: cleanText(t.text), x: t.x * factor, y: t.y * factor }));
  for (const id of m2.unmatchedOutlines) {
    const o = byId[id]; let best = null, bd = 120;
    for (const t of allTexts) { const dx = Math.max(o.x0 - t.x, 0, t.x - o.x1), dy = Math.max(o.y0 - t.y, 0, t.y - o.y1), d = Math.hypot(dx, dy); if (d < bd && t.text) { bd = d; best = t.text; } }
    o.nearText = best;
    o.layerKind = layerKind(o.layer);
  }
  // angled fixtures are recognised by their own outline: the drawn direction and size are the truth, and the nearest text names them
  const angledIds = new Set();
  const angledFixtures = [];
  for (const id of [...m2.unmatchedOutlines]) {
    const o = byId[id]; if (!o.orient || o.orient.len < 48) continue;
    const q = o.orient;
    // where a text lies in the gondola's own frame: along its length (a) and across it (c)
    const inFrame = (t) => ({ t, a: t.x * q.ux + t.y * q.uy, c: -t.x * q.uy + t.y * q.ux });
    const beside = allTexts.map(inFrame).filter(({ a, c }) => a > q.a0 - 48 && a < q.a1 + 48 && c > q.c0 - 30 && c < q.c1 + 30);
    const tagged = (beside.filter(({ t }) => /^G\d+$/i.test(t.text)).sort((x, y) => Math.abs(x.c - (q.c0 + q.c1) / 2) - Math.abs(y.c - (q.c0 + q.c1) / 2))[0] || {}).t || null;
    const sideTexts = beside.filter(({ t }) => /^[LR]:/i.test(t.text)).sort((x, y) => x.t.text.localeCompare(y.t.text)).map(({ t }) => t.text.replace(/^[LR]:\s*/i, ""));
    const depts = sideTexts.join(" / ");
    const label = [tagged ? tagged.text : null, depts || o.nearText || null].filter(Boolean).join(" ");
    const kind = layerKind(o.layer) || "gondola";
    const g = gondolaFromAngled(o, { label, kind, doubleSided: !!o.double });
    angledIds.add(id);
    angledFixtures.push({ outlineId: id, label, parsed: null, gondola: g, notes: [{ type: "angled", angle: o.orient.angle, sides: o.double ? 2 : 1 }], distIn: 0 });
  }
  // a small angled box square across the end of an angled gondola is that gondola's end cap
  const hosts = angledFixtures.filter((f) => f.gondola.angle % 90 !== 0 && f.gondola.kind !== "endcap").map((f) => f.gondola);
  for (const id of [...m2.unmatchedOutlines]) {
    const o = byId[id]; if (!o.orient || angledIds.has(id) || !hosts.length) continue;
    const q = o.orient; if (q.dep < 3 || Math.max(q.len, q.dep) > 96) continue;
    const corners = [[q.a0, q.c0], [q.a1, q.c0], [q.a1, q.c1], [q.a0, q.c1]].map(([aa, cc]) => [aa * q.ux - cc * q.uy, aa * q.uy + cc * q.ux]);
    let found = null;
    for (const h of hosts) {
      const f = gondolaFrame(h), L = gondolaLengthIn(h), D = h.depthIn || 24;
      const ha0 = h.x * f.u[0] + h.y * f.u[1], hc0 = h.x * f.v[0] + h.y * f.v[1];
      const as = corners.map((c) => c[0] * f.u[0] + c[1] * f.u[1]), cs = corners.map((c) => c[0] * f.v[0] + c[1] * f.v[1]);
      const a0 = Math.min(...as), a1 = Math.max(...as), c0 = Math.min(...cs), c1 = Math.max(...cs);
      if (Math.min(c1, hc0 + D) - Math.max(c0, hc0) < Math.min(c1 - c0, D) * 0.5) continue; // not across this gondola's width
      const far = Math.abs(a0 - (ha0 + L)) <= 8, near = Math.abs(a1 - ha0) <= 8;
      if (!far && !near) continue;
      if (a1 - a0 < 6 || c1 - c0 < 6) continue;
      found = { h, f, a0, a1, c0, c1, far };
      break;
    }
    if (!found) continue;
    const { h, f, a0, a1, c0, c1, far } = found;
    // the cap's length runs across the host; its depth reaches away along the host's direction; its origin corner is the far side in that direction
    const ao = a1, co = c0, r2 = (v) => Math.round(v * 100) / 100;
    const g = makeGondola({ id, label: "End cap", kind: "endcap", sectionIn: c1 - c0, lengthIn: c1 - c0, depthIn: r2(a1 - a0), heightIn: h.heightIn, angle: (h.angle + 90) % 360, x: r2(ao * f.u[0] + co * f.v[0]), y: r2(ao * f.u[1] + co * f.v[1]) });
    angledIds.add(id);
    angledFixtures.push({ outlineId: id, label: g.label, parsed: null, gondola: g, notes: [{ type: "angled", angle: g.angle, sides: 1 }, { type: "endcap", host: h.label || h.id }], distIn: 0, capOf: h.id, capCentre: [(a0 + a1) / 2 * f.u[0] + (c0 + c1) / 2 * f.v[0], (a0 + a1) / 2 * f.u[1] + (c0 + c1) / 2 * f.v[1]], capFar: far });
  }
  // name each end cap for the end of its gondola that faces the store's front door: "G1 Cap Front" and "G1 Cap Rear"
  {
    const entranceText = allTexts.find((t) => /\b(entrance|entry)\b/i.test(t.text));
    const doorPts = entranceText ? [] : flat.segs.filter((sg) => /door/i.test(shortLayer(sg.layer))).flatMap((sg) => sg.pts.map(([x, y]) => [x * factor, y * factor]));
    const toDoor = (pt) => (entranceText ? Math.hypot(pt[0] - entranceText.x, pt[1] - entranceText.y) : doorPts.length ? Math.min(...doorPts.map((d) => Math.hypot(pt[0] - d[0], pt[1] - d[1]))) : pt[1]); // no door at all: the bottom of the drawing is the front
    const byHost = new Map();
    for (const fx of angledFixtures) if (fx.capOf) (byHost.get(fx.capOf) || byHost.set(fx.capOf, []).get(fx.capOf)).push(fx);
    for (const [hid, caps] of byHost) {
      const h = angledFixtures.find((fx) => fx.gondola.id === hid)?.gondola; const tag = h && h.label ? h.label.split(" ")[0] : "";
      const fr = h ? gondolaFrame(h) : null;
      // when a gondola has one cap, compare it with the gondola's opposite end
      let frontOf = (fx) => toDoor(fx.capCentre);
      if (caps.length === 1 && h) { const L = gondolaLengthIn(h), D = h.depthIn || 24, at = (along) => [h.x + fr.u[0] * along + fr.v[0] * D / 2, h.y + fr.u[1] * along + fr.v[1] * D / 2]; const other = at(caps[0].capFar ? 0 : L); frontOf = (fx) => toDoor(fx.capCentre) - toDoor(other); }
      const sorted = [...caps].sort((x, y) => frontOf(x) - frontOf(y));
      sorted.forEach((fx, i) => { const word = caps.length === 1 ? (frontOf(fx) <= 0 ? "Front" : "Rear") : i === 0 ? "Front" : "Rear"; fx.label = `${tag ? tag + " " : ""}Cap ${word}`; fx.gondola = { ...fx.gondola, label: fx.label }; });
    }
  }
  const fixtures = m2.matched.map((m) => {
    const o = byId[m.outlineId];
    const lk = layerKind(o.layer); const parsedK = m.parsed && !m.parsed.kind && lk ? { ...m.parsed, kind: lk } : m.parsed;
    const made = gondolaFromOutline(o, parsedK);
    return { outlineId: m.outlineId, label: m.label, parsed: m.parsed, gondola: made.gondola, notes: made.notes, distIn: m.distIn };
  });
  fixtures.push(...angledFixtures);
  const scalePts = (s) => ({ layer: s.layer, closed: s.closed, pts: s.pts.map(([x, y]) => [x * factor, y * factor]) });
  return {
    parsedSummary: { blocks: Object.keys(parsed.blocks).length, inserts: flat.inserts, segments: flat.segs.length, texts: flat.texts.length },
    layers, suggestedFixtureLayers: suggested, fixtureLayers,
    units: { chosen, fromHeader, guessed: guessedUnits || sheetGuess, sheetGuess: !!sheetGuess, guessSamples: guess.samples, guessAgreement: guess.confidence, factor },
    outlines, fixtures, unmatchedOutlines: m2.unmatchedOutlines.filter((id) => !angledIds.has(id)).map((id) => byId[id]), unusedLabels: m2.unusedLabels,
    // line work for the underlay, in inches
    underlay: flat.segs.map(scalePts),
    labels: labelsIn,
  };
}
