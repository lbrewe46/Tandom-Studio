import assert from "node:assert/strict";
import { sanitizeRead, matchItem, nameScore, buildDraft, draftStats, buildPlanogramFromDraft, PLACEHOLDER_PRODUCT_ID, makePlaceholderProduct } from "../supabase/functions/_shared/photo-planogram.js";
let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log("  ok  " + name); } catch (e) { console.error("FAIL " + name + "\n", e); process.exit(1); } };

const products = [
  { id: "A", name: "Charmin Ultra Soft Bath Tissue 12 ct", upc: "003700002001", dims: { w: 5, h: 6, d: 8 } },
  { id: "B", name: "Cottonelle Gentle Care 8 ct", upc: "0036000123456", dims: { w: 4, h: 5, d: 7 } },
  { id: "C", name: "Angel Soft 12 pk", upc: "", dims: { w: 5, h: 6, d: 8 } },
];
let n = 0; const newId = (p) => `${p}${++n}`;
const read = (items) => sanitizeRead({ photo: { usable: true }, sections: [{ name: "A", shelves: [{ items }] }] });

test("model output is cleaned: bad numbers, empty shelves, long text", () => {
  const r = sanitizeRead({ photo: { usable: true }, sections: [{ shelves: [{ items: [{ name: "x".repeat(500), facings: "3", confidence: 9, upc: "0-37000-00200-1" }, null] }, { items: [] }] }, null] });
  assert.equal(r.sections.length, 1); assert.equal(r.sections[0].shelves.length, 1);
  const it = r.sections[0].shelves[0].items[0];
  assert.equal(it.name.length, 120); assert.equal(it.facings, 3); assert.equal(it.confidence, 1); assert.equal(it.upc, "037000002001");
});
test("an unusable read is carried through", () => {
  assert.equal(sanitizeRead({ photo: { usable: false, reason: "Too dark" } }).quality.usable, false);
});
test("UPC matches regardless of leading zeros; names match on shared words", () => {
  assert.equal(matchItem({ upc: "3700002001", name: "whatever" }, products).productId, "A");
  assert.equal(matchItem({ upc: "36000123456" }, products).how, "upc");
  const m = matchItem({ brand: "Charmin", name: "Ultra Soft Bath Tissue" }, products);
  assert.equal(m.productId, "A"); assert.equal(m.how, "name");
});
test("a printed item number matches the product SKU", () => {
  const lib = [{ id: "H", name: "Halls Cough Drop Honey Lemon", sku: "205076", dims: { w: 2, h: 3, d: 2 } }];
  const m = matchItem({ upc: "205076", name: "totally different words" }, lib);
  assert.equal(m.productId, "H"); assert.equal(m.how, "upc");
});
test("a weak name match is a candidate, not a match, and nothing similar stays unknown", () => {
  const m = matchItem({ name: "Soft Bath Tissue Mega Roll" }, products);
  assert.equal(m.productId, null); assert.ok(m.candidates.length >= 1);
  const u = matchItem({ name: "Mystery Brand Paper" }, products);
  assert.equal(u.productId, null); assert.deepEqual(u.candidates, []);
  assert.ok(nameScore("Angel Soft 12 pk", "Angel Soft") >= 0.75);
});
test("the draft keeps order, matches what it can, and counts the rest", () => {
  const d = buildDraft({ reads: [{ label: "photo1.jpg", read: read([{ name: "Charmin Ultra Soft Bath Tissue", facings: 2, confidence: 0.9 }, { name: "Unknown thing", facings: 1, confidence: 0.5 }]) }, { label: "bad.jpg", read: { quality: { usable: false, reason: "Blurry" }, sections: [] } }], products, newId });
  assert.equal(d.sections.length, 1); assert.deepEqual(d.sections[0].shelves[0].items.map((i) => i.productId), ["A", null]);
  assert.match(d.warnings[0], /bad\.jpg couldn't be used: Blurry/);
  assert.deepEqual(draftStats(d), { items: 2, unknown: 1, lowConfidence: 0, matched: 1 });
});
test("a brand already in the name is not repeated", () => {
  const d = buildDraft({ reads: [{ label: "x", read: read([{ brand: "Charmin", name: "Charmin Ultra Soft", facings: 1, confidence: 1 }]) }], products, newId });
  assert.equal(d.sections[0].shelves[0].items[0].readName, "Charmin Ultra Soft");
});
test("several photos are joined left to right as separate sections", () => {
  const d = buildDraft({ reads: [{ label: "left", read: read([{ name: "Angel Soft", facings: 1, confidence: 1 }]) }, { label: "right", read: read([{ name: "Angel Soft", facings: 1, confidence: 1 }]) }], products, newId });
  assert.deepEqual(d.sections.map((s) => s.source), ["left", "right"]);
});

const shelf = { id: "shelf48", type: "Shelf", dims: { w: 48, h: 1.5, d: 20 } };
const draft = () => ({ sections: [{ id: "d1", name: "Section 1", source: "p.jpg", shelves: [
  { id: "top", items: [{ id: "i1", productId: "B", facings: 2 }, { id: "i2", productId: null, facings: 1, readName: "red box with a bear" }] },
  { id: "bot", items: [{ id: "i3", productId: "A", facings: 3 }] },
] }] });
test("the planogram stacks shelves from the bottom up using library heights, with ? boxes for unknowns", () => {
  const { planogram: p, usedPlaceholder, placeholder, warnings } = buildPlanogramFromDraft({ draft: draft(), products, opts: { name: "Rival set", category: "Bath", sectionWidthIn: 48, heightIn: 72, depthIn: 20, shelfFixture: shelf }, newId });
  assert.equal(p.status, "wip"); assert.equal(p.sections.length, 1); assert.equal(p.sections[0].width, 48);
  const [bottom, top] = p.sections[0].fixtures;
  assert.equal(bottom.notchY, 4); assert.deepEqual(bottom.placements.map((x) => x.productId), ["A"]);
  assert.equal(top.notchY, Math.round(4 + 1.5 + 6 + 1)); // bottom shelf + its tallest item (A is 6 in) + clearance
  assert.deepEqual(top.placements.map((x) => x.productId), ["B", PLACEHOLDER_PRODUCT_ID]);
  assert.equal(top.placements[1].unknownNote, "red box with a bear");
  assert.equal(usedPlaceholder, true); assert.equal(placeholder.id, PLACEHOLDER_PRODUCT_ID); assert.equal(placeholder.isPlaceholder, true);
  assert.equal(warnings.length, 0);
  assert.equal(p.importSource.system, "Photo");
});
test("the placeholder is not created again once it is in the library", () => {
  const r = buildPlanogramFromDraft({ draft: draft(), products: [...products, makePlaceholderProduct()], opts: { sectionWidthIn: 48, heightIn: 72, shelfFixture: shelf }, newId });
  assert.equal(r.placeholder, null); assert.equal(r.usedPlaceholder, true);
});
test("too-wide shelves and too-tall stacks are reported, and the height is raised", () => {
  const wide = { sections: [{ id: "d", name: "S", shelves: [{ id: "s", items: [{ id: "x", productId: "A", facings: 12 }] }] }] };
  const r = buildPlanogramFromDraft({ draft: wide, products, opts: { sectionWidthIn: 48, heightIn: 8, shelfFixture: shelf }, newId });
  assert.ok(r.warnings.some((w) => /need 60 in but the section is 48/.test(w)));
  assert.ok(r.warnings.some((w) => /height was raised/.test(w))); assert.ok(r.planogram.dims.h > 8);
});
test("UPC matches however the code is written (10 to 14 digits, with or without check digit)", () => {
  const lib = [{ id: "U", name: "Some Cereal", upc: "012345678905", dims: { w: 5, h: 6, d: 8 } }, { id: "V", name: "Other Cereal", upc: "4006381333931", dims: { w: 5, h: 6, d: 8 } }];
  for (const printed of ["012345678905", "12345678905", "0012345678905", "00012345678905", "0-12345-67890-5"]) assert.equal(matchItem({ upc: printed }, lib).productId, "U", printed);
  assert.equal(matchItem({ upc: "4006381333931" }, lib).productId, "V");
  // case-level GTIN-14 (indicator 1) of the same item
  assert.equal(matchItem({ upc: "10012345678902" }, lib).productId, "U");
  // a code with a bad check digit still falls back to the old digit comparison
  assert.equal(matchItem({ upc: "003700002001" }, products).productId, "A");
});
console.log(passed + " passed");
