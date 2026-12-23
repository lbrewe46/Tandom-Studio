// The fixture library: a fixture is defined once (kind, section widths, depth, height, sides) and placed many times, the way a product is
// defined once and added to many planograms. Stored as one setting (FIXTURE_KEY). A gondola made from an entry keeps its fixtureId.
import { GONDOLA_KINDS } from "./model.js";

export const FIXTURE_KEY = "settings:floorplan-fixtures";
const clone = (x) => JSON.parse(JSON.stringify(x));
let counter = 0;
const newId = () => `fx-${Date.now().toString(36)}-${(counter++).toString(36)}`;
const KIND_IDS = GONDOLA_KINDS.map((k) => k.id);

export const emptyFixtureDoc = () => ({ version: 1, fixtures: [] });
export function normalizeFixtureDoc(raw) {
  const d = raw && typeof raw === "object" ? raw : {};
  return { version: 1, fixtures: Array.isArray(d.fixtures) ? d.fixtures : [] };
}
// Common fixtures offered until the retailer saves its own list. Marked suggested; widths and heights are typical, not a standard.
export const STARTER_FIXTURES = [
  { id: "fx-starter-gondola", name: "Gondola 4 sections, both sides", kind: "gondola", sectionWidthIn: 48, sections: 4, depthIn: 24, heightIn: 66, doubleSided: true },
  { id: "fx-starter-gondola-single", name: "Gondola 4 sections, one side", kind: "gondola", sectionWidthIn: 48, sections: 4, depthIn: 18, heightIn: 66, doubleSided: false },
  { id: "fx-starter-wall", name: "Wall run 6 sections", kind: "wall", sectionWidthIn: 48, sections: 6, depthIn: 18, heightIn: 78, doubleSided: false },
  { id: "fx-starter-endcap", name: "End cap 4 ft", kind: "endcap", sectionWidthIn: 48, sections: 1, depthIn: 24, heightIn: 66, doubleSided: false },
  { id: "fx-starter-cooler", name: "Cooler 6 doors", kind: "cooler", sectionWidthIn: 30, sections: 6, depthIn: 36, heightIn: 78, doubleSided: false },
  { id: "fx-starter-freezer", name: "Freezer 6 doors", kind: "freezer", sectionWidthIn: 30, sections: 6, depthIn: 36, heightIn: 78, doubleSided: false },
].map((f) => ({ ...f, suggested: true }));
export const starterFixtureDoc = () => ({ version: 1, fixtures: clone(STARTER_FIXTURES) });

// An entry has either sectionWidths (an explicit list, for doors that differ) or sectionWidthIn x sections.
export function entrySectionWidths(e) {
  if (Array.isArray(e.sectionWidths) && e.sectionWidths.length) return e.sectionWidths.map(Number);
  return Array.from({ length: Math.max(1, Math.floor(Number(e.sections) || 1)) }, () => Number(e.sectionWidthIn));
}
export const entryLengthIn = (e) => entrySectionWidths(e).reduce((n, w) => n + w, 0);

export function validateFixture(e, fixtures = [], ignoreId = null) {
  const name = String(e.name || "").trim();
  if (!name) return { ok: false, error: "name_required" };
  if (fixtures.some((f) => f.id !== ignoreId && String(f.name).trim().toLowerCase() === name.toLowerCase())) return { ok: false, error: "name_taken" };
  if (!KIND_IDS.includes(e.kind)) return { ok: false, error: "bad_kind" };
  const widths = entrySectionWidths(e);
  if (!widths.length || widths.some((w) => !(w > 0))) return { ok: false, error: "width_required" };
  if (!Array.isArray(e.sectionWidths) && !(Number(e.sections) >= 1 && Number(e.sections) <= 200)) return { ok: false, error: "sections_required" };
  for (const k of ["depthIn", "heightIn"]) if (!(Number(e[k]) > 0)) return { ok: false, error: k === "depthIn" ? "depth_required" : "height_required" };
  return { ok: true };
}
const tidy = (e) => {
  const out = { id: e.id, name: String(e.name).trim(), kind: e.kind, depthIn: Number(e.depthIn), heightIn: Number(e.heightIn), doubleSided: !!e.doubleSided };
  if (Array.isArray(e.sectionWidths) && e.sectionWidths.length) out.sectionWidths = e.sectionWidths.map(Number);
  else { out.sectionWidthIn = Number(e.sectionWidthIn); out.sections = Math.floor(Number(e.sections)); }
  if (Number(e.shelfCount) > 0) out.shelfCount = Math.floor(Number(e.shelfCount));
  if (e.notes && String(e.notes).trim()) out.notes = String(e.notes).trim();
  return out;
};
const stamp = (doc, ctx, action, text) => ({ ...doc, history: [{ at: ctx?.now || new Date().toISOString(), by: ctx?.by || null, action, text }, ...(doc.history || [])].slice(0, 200) });
export function addFixture(doc, entry, ctx) {
  const v = validateFixture(entry, doc.fixtures); if (!v.ok) return { ...v, doc };
  const e = tidy({ ...entry, id: entry.id || newId() });
  return { ok: true, fixture: e, doc: stamp({ ...doc, fixtures: [...doc.fixtures, e] }, ctx, "add", `Added ${e.name}`) };
}
export function updateFixture(doc, id, patch, ctx) {
  const cur = doc.fixtures.find((f) => f.id === id); if (!cur) return { ok: false, error: "unknown_fixture", doc };
  const merged = { ...cur, ...patch };
  // switching between an explicit list and a count x width: the patch decides which one applies
  if ("sectionWidths" in patch && !patch.sectionWidths) { delete merged.sectionWidths; }
  if ("sections" in patch || "sectionWidthIn" in patch) delete merged.sectionWidths;
  const v = validateFixture(merged, doc.fixtures, id); if (!v.ok) return { ...v, doc };
  const e = tidy(merged);
  return { ok: true, fixture: e, doc: stamp({ ...doc, fixtures: doc.fixtures.map((f) => (f.id === id ? e : f)) }, ctx, "update", `Changed ${e.name}`) };
}
export function deleteFixture(doc, id, ctx) {
  const cur = doc.fixtures.find((f) => f.id === id); if (!cur) return { ok: false, error: "unknown_fixture", doc };
  return { ok: true, doc: stamp({ ...doc, fixtures: doc.fixtures.filter((f) => f.id !== id) }, ctx, "delete", `Removed ${cur.name}`) };
}
export function acceptFixtureSuggestions(doc, ctx) {
  const n = doc.fixtures.filter((f) => f.suggested).length;
  return { ok: true, changed: n, doc: n ? stamp({ ...doc, fixtures: doc.fixtures.map(({ suggested, ...f }) => f) }, ctx, "accept", `Accepted ${n} suggested fixture${n === 1 ? "" : "s"}`) : doc };
}

// The spec for addGondola from an entry. Sections come from the entry, so a cooler with doors of different widths keeps them.
export function gondolaSpecFromFixture(e, { x = 0, y = 0, angle = 0, label } = {}) {
  return { label: label != null && label !== "" ? label : e.name, kind: e.kind, sections: entrySectionWidths(e), depthIn: e.depthIn, heightIn: e.heightIn, doubleSided: !!e.doubleSided, fixtureId: e.id, x, y, angle: angle === 90 ? 90 : 0 };
}
// "Save as library fixture": a gondola on the floor becomes an entry.
export function fixtureFromGondola(g, name) {
  const widths = (g.sections || []).map((s) => s.widthIn);
  const same = widths.length > 0 && widths.every((w) => Math.abs(w - widths[0]) < 0.01);
  return { name: name || g.label || "Fixture", kind: g.kind || "gondola", depthIn: g.depthIn || 24, heightIn: g.heightIn || 66, doubleSided: Array.isArray(g.sectionsB) && g.sectionsB.length > 0, ...(same ? { sectionWidthIn: widths[0], sections: widths.length } : { sectionWidths: widths }) };
}
// How a placed gondola differs from its library entry (so a library change can be offered, never applied silently).
export function fixtureDifferences(g, e) {
  if (!e) return [{ type: "fixture_missing" }];
  const out = [];
  const gw = (g.sections || []).map((s) => s.widthIn), ew = entrySectionWidths(e);
  if (gw.length !== ew.length || gw.some((w, i) => Math.abs(w - ew[i]) > 0.01)) out.push({ type: "sections", had: gw, library: ew });
  if (Math.abs((g.depthIn || 0) - e.depthIn) > 0.01) out.push({ type: "depth", had: g.depthIn, library: e.depthIn });
  if (Math.abs((g.heightIn || 0) - e.heightIn) > 0.01) out.push({ type: "height", had: g.heightIn, library: e.heightIn });
  if (g.kind !== e.kind) out.push({ type: "kind", had: g.kind, library: e.kind });
  if (!!(g.sectionsB && g.sectionsB.length) !== !!e.doubleSided) out.push({ type: "sides", had: !!(g.sectionsB && g.sectionsB.length), library: !!e.doubleSided });
  return out;
}
// Bring a placed gondola in line with its entry. Refused when locked, or when blocks sit on sections the entry would remove.
export function applyFixtureToGondola(plan, gondolaId, e) {
  const g = (plan.gondolas || []).find((x) => x.id === gondolaId); if (!g) return { ok: false, error: "unknown_gondola", plan };
  if (g.locked) return { ok: false, error: "gondola_locked", plan };
  const ew = entrySectionWidths(e);
  const usedA = (plan.blocks || []).some((b) => (b.spans || []).some((sp) => sp.gondolaId === g.id && sp.to >= ew.length));
  const usedB = (plan.blocks || []).some((b) => (b.spans || []).some((sp) => sp.gondolaId === g.id + "~B" && (!e.doubleSided || sp.to >= ew.length)));
  if (usedA || usedB) return { ok: false, error: "sections_in_use", plan };
  const next = { ...g, kind: e.kind, depthIn: e.depthIn, heightIn: e.heightIn, fixtureId: e.id, sections: ew.map((w, i) => ({ id: g.sections[i]?.id || `${g.id}-s${i + 1}`, widthIn: w })) };
  if (e.doubleSided) next.sectionsB = ew.map((w, i) => ({ id: g.sectionsB?.[i]?.id || `${g.id}-b${i + 1}`, widthIn: w }));
  else delete next.sectionsB;
  return { ok: true, plan: { ...plan, gondolas: plan.gondolas.map((x) => (x.id === gondolaId ? next : x)) } };
}
