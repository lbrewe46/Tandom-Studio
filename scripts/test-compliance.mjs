import assert from "node:assert/strict";
import {
  mergeComplianceSettings, thresholdFor, expectedPositions, sanitizeFindings, scoreSection, scoreFromComponents, storeCompliance, fixList,
  buildFixTasks, closeVerifiedTasks, syncFixTasks, complianceMatrix, sameMissReport, reviewQueue, aiAccuracy,
} from "../supabase/functions/_shared/compliance.js";
let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log("  ok  " + name); } catch (e) { console.error("FAIL " + name + "\n", e); process.exit(1); } };

const products = [{ id: "A", name: "Alpha", sku: "1" }, { id: "B", name: "Bravo", sku: "2" }, { id: "C", name: "Charlie", sku: "3" }, { id: "D", name: "Delta", sku: "4" }];
const pl = (productId, facings = 1) => ({ id: productId + facings, productId, facings });
const pg = (id, extra = {}) => ({
  id, name: "Bath 8FT", category: "Bath", status: "live", storeIds: ["s1", "s2", "s3", "s4"],
  sections: [{ fixtures: [{ id: "lo", notchY: 10, placements: [pl("C"), pl("D", 2)] }, { id: "hi", notchY: 40, placements: [pl("A", 2), pl("B")] }] }], ...extra,
});
const settings = mergeComplianceSettings(null);
const exp = () => expectedPositions(pg("p1"), 0, products);
const f = (over = {}) => ({ present: true, inRightPlace: true, facingsFound: null, tag: "not_visible", stockOut: false, confidence: 0.95, note: "", ...over });
const check = (positions, extra = {}) => ({ result: { quality: { usable: true }, positions, extras: [], ...extra }, reviews: {}, disputes: {}, planogramId: "p1", sectionIndex: 0 });

console.log("expected positions");
test("shelves are numbered from the top and places from the left", () => {
  const e = exp();
  assert.deepEqual(e.map((x) => [x.ref, x.name, x.facings]), [["s1p1", "Alpha", 2], ["s1p2", "Bravo", 1], ["s2p1", "Charlie", 1], ["s2p2", "Delta", 2]]);
});
console.log("cleaning model output");
test("unknown refs, bad confidence and bad tags are cleaned up", () => {
  const r = sanitizeFindings({ photo: { usable: true }, positions: [{ ref: "s9p9", present: true }, { ref: "s1p1", present: true, inRightPlace: true, confidence: 7, tag: "weird", facingsFound: "2" }, { ref: "s1p1", present: false }], extras: [{ description: "Mystery", confidence: 0.9 }, {}] }, exp());
  assert.deepEqual(Object.keys(r.positions), ["s1p1"]);
  assert.equal(r.positions.s1p1.confidence, 1); assert.equal(r.positions.s1p1.tag, "not_visible"); assert.equal(r.positions.s1p1.facingsFound, 2);
  assert.equal(r.extras.length, 1);
});
console.log("scoring");
test("the default weights ignore tags and sum placement, facings and extras", () => {
  assert.deepEqual(settings.weights, { placement: 50, facings: 40, extras: 10, tags: 0 });
});
test("everything right scores 100", () => {
  const s = scoreSection({ expected: exp(), check: check({ s1p1: f({ facingsFound: 2 }), s1p2: f({ facingsFound: 1 }), s2p1: f({ facingsFound: 1 }), s2p2: f({ facingsFound: 2 }) }), settings });
  assert.equal(s.score, 100); assert.equal(s.failKeys.length, 0);
});
test("a missing item, a wrong facing count and an extra item each cost points", () => {
  const s = scoreSection({ expected: exp(), settings, check: check({ s1p1: f({ facingsFound: 1 }), s1p2: f({ present: false, inRightPlace: false }), s2p1: f({ facingsFound: 1 }), s2p2: f({ facingsFound: 2 }) }, { extras: [{ description: "Loose box", confidence: 0.9 }] }) });
  // placement 3/4, facings 2/3, extras 3/4  ->  (50*.75 + 40*(2/3) + 10*.75) / 100
  assert.equal(s.score, Math.round((37.5 + 26.6667 + 7.5) * 10) / 10);
  assert.deepEqual(s.failKeys.sort(), ["s1p1:facings", "s1p2:placement", "x1:extra"].sort());
});
test("an item in the wrong place fails placement and its facings are not judged", () => {
  const s = scoreSection({ expected: exp(), settings, check: check({ s1p1: f({ inRightPlace: false, facingsFound: 5 }) }) });
  const p = s.positions.find((x) => x.ref === "s1p1");
  assert.deepEqual(p.failures, ["placement"]); assert.equal(s.components.facings.n, 0);
});
test("an empty slot that is a stock-out is not a miss", () => {
  const s = scoreSection({ expected: exp(), settings, check: check({ s1p1: f({ present: false, inRightPlace: false, stockOut: true }), s1p2: f(), s2p1: f(), s2p2: f() }) });
  assert.equal(s.outOfStock, 1); assert.equal(s.components.placement.n, 3); assert.equal(s.score, 100);
});
test("unsure or missing findings are held out and flagged for review", () => {
  const s = scoreSection({ expected: exp(), settings, check: check({ s1p1: f({ confidence: 0.4, present: false }), s1p2: f() }) });
  assert.equal(s.needsReview, 3); // s1p1 unsure, s2p1 and s2p2 got no answer
  assert.equal(s.components.placement.n, 1); assert.equal(s.score, 100);
});
test("tags are reported but do not change the score while their weight is 0; with a weight they do", () => {
  const c = check({ s1p1: f({ tag: "missing" }), s1p2: f({ tag: "present" }), s2p1: f(), s2p2: f() });
  const a = scoreSection({ expected: exp(), settings, check: c });
  assert.equal(a.score, 100); assert.equal(a.components.tags.n, 2); assert.equal(a.components.tags.ok, 1); assert.equal(a.failKeys.length, 0);
  const b = scoreSection({ expected: exp(), settings: mergeComplianceSettings({ weights: { tags: 20 } }), check: c });
  assert.ok(b.score < 100); assert.deepEqual(b.failKeys, ["s1p1:tag"]);
});
test("an unusable photo is not scored", () => {
  const s = scoreSection({ expected: exp(), settings, check: { result: { quality: { usable: false, reason: "Too dark" }, positions: {}, extras: [] } } });
  assert.equal(s.usable, false); assert.equal(s.score, null); assert.equal(s.reason, "Too dark");
});
test("a reviewer's decision settles a doubtful position, and a dispute sends a confident one back to review", () => {
  const c = check({ s1p1: f({ confidence: 0.3, present: false }), s1p2: f(), s2p1: f(), s2p2: f() });
  c.reviews = { s1p1: { decision: "ok" } };
  assert.equal(scoreSection({ expected: exp(), settings, check: c }).score, 100);
  c.reviews = { s1p1: { decision: "fail" } };
  assert.deepEqual(scoreSection({ expected: exp(), settings, check: c }).failKeys, ["s1p1:placement"]);
  const d = check({ s1p1: f(), s1p2: f(), s2p1: f(), s2p2: f() }); d.disputes = { s1p2: { note: "It is there" } };
  assert.equal(scoreSection({ expected: exp(), settings, check: d }).positions.find((p) => p.ref === "s1p2").status, "review");
});
test("thresholds: a category's own pass mark beats the default", () => {
  const s = mergeComplianceSettings({ threshold: { default: 90, byCategory: { Bath: 80 } } });
  assert.equal(thresholdFor("Bath", s), 80); assert.equal(thresholdFor("Soda", s), 90);
});

console.log("store roll-up");
const photo = (id, planogramId, sectionIndex, positions, at, extra = {}) => ({ id, uploadedAt: at, purpose: "compliance", compliance: { ...check(positions, extra), planogramId, sectionIndex } });
const good = { s1p1: f({ facingsFound: 2 }), s1p2: f({ facingsFound: 1 }), s2p1: f({ facingsFound: 1 }), s2p2: f({ facingsFound: 2 }) };
const bad = { ...good, s1p2: f({ present: false, inRightPlace: false }) };
const statusOf = (p) => p.status;
test("the latest usable photo of a section counts, and only live sets are scored", () => {
  const store = { id: "s1", name: "One", photos: [photo("old", "p1", 0, good, "2026-11-01"), photo("new", "p1", 0, bad, "2026-11-20"), photo("future", "p2", 0, good, "2026-11-25")] };
  const c = storeCompliance({ store, planograms: [pg("p1"), pg("p2", { status: "pending" })], products, settings, statusOf });
  assert.equal(c.categories.length, 1); assert.equal(c.categories[0].sections[0].photo.id, "new");
  assert.ok(c.score < 100); assert.equal(c.pass, false); assert.deepEqual(c.coverage, { done: 1, total: 1 });
});
test("a store with no photos has no score, not a zero", () => {
  const c = storeCompliance({ store: { id: "s1", photos: [] }, planograms: [pg("p1")], products, settings, statusOf });
  assert.equal(c.score, null); assert.equal(c.categories[0].pass, null); assert.deepEqual(c.categories[0].coverage, { done: 0, total: 1 });
});
test("a store that rejected the reset is not scored on it", () => {
  const c = storeCompliance({ store: { id: "s1", photos: [] }, planograms: [pg("p1", { execution: { s1: { status: "rejected" } } })], products, settings, statusOf });
  assert.equal(c.categories.length, 0);
});
test("the fix list leads with what is worth the most points", () => {
  const store = { id: "s1", photos: [photo("x", "p1", 0, { ...good, s1p1: f({ facingsFound: 1 }), s1p2: f({ present: false, inRightPlace: false }) }, "2026-11-20", { extras: [{ description: "Box", confidence: 0.9 }] })] };
  const list = fixList(storeCompliance({ store, planograms: [pg("p1")], products, settings, statusOf }), settings);
  assert.deepEqual(list.map((x) => x.kind), ["placement", "facings", "extra"]);
});

console.log("tasks");
test("each miss becomes one task and none is created twice", () => {
  const store = { id: "s1", photos: [photo("x", "p1", 0, bad, "2026-11-20")] };
  const c = storeCompliance({ store, planograms: [pg("p1")], products, settings, statusOf });
  const scored = c.categories[0].sections[0].scored;
  let n = 0;
  const tasks = buildFixTasks({ planogram: pg("p1"), sectionIndex: 0, photoId: "x", scored, existingTasks: [], settings, today: "2026-11-30", newId: () => "t" + ++n });
  assert.equal(tasks.length, 1); assert.equal(tasks[0].type, "compliance_fix"); assert.equal(tasks[0].dueDate, "2026-12-03");
  assert.match(tasks[0].description, /Shelf 1, position 2: Bravo is missing/);
  assert.equal(buildFixTasks({ planogram: pg("p1"), sectionIndex: 0, photoId: "y", scored, existingTasks: tasks, settings, today: "2026-11-30" }).length, 0);
});
test("a new photo that shows the fix closes the task; one that is unsure does not", () => {
  const tasks = [{ id: "t1", status: "open", sourceKey: "cmp:p1:0:s1p2:placement" }, { id: "t2", status: "open", sourceKey: "cmp:p1:0:s2p1:placement" }, { id: "t3", status: "open", sourceKey: "cmp:p1:1:s1p2:placement" }];
  const scored = scoreSection({ expected: exp(), settings, check: check({ s1p1: f({ facingsFound: 2 }), s1p2: f({ facingsFound: 1 }), s2p1: f({ confidence: 0.2 }), s2p2: f({ facingsFound: 2 }) }) });
  const out = closeVerifiedTasks({ tasks, planogramId: "p1", sectionIndex: 0, scored, now: "now" });
  assert.deepEqual(out.map((t) => t.status), ["completed", "open", "open"]); assert.equal(out[0].verifiedByPhoto, true);
});

test("syncing a photo adds tasks for its misses and a later good photo closes them", () => {
  const p1 = photo("a", "p1", 0, bad, "2026-11-20");
  const t1 = syncFixTasks({ tasks: [], photo: p1, planogram: pg("p1"), products, settings, today: "2026-11-30" });
  assert.equal(t1.length, 1); assert.equal(t1[0].status, "open");
  const t2 = syncFixTasks({ tasks: t1, photo: photo("b", "p1", 0, good, "2026-11-25"), planogram: pg("p1"), products, settings, today: "2026-11-30" });
  assert.equal(t2.length, 1); assert.equal(t2[0].status, "completed");
  const unusable = { compliance: { result: { quality: { usable: false }, positions: {}, extras: [] }, planogramId: "p1", sectionIndex: 0 } };
  assert.equal(syncFixTasks({ tasks: t1, photo: unusable, planogram: pg("p1"), products, settings, today: "2026-11-30" }).length, 1);
});

console.log("planner views");
const stores = ["s1", "s2", "s3", "s4"].map((id, i) => ({ id, name: "Store " + id, region: "East", photos: [photo("ph" + id, "p1", 0, i === 3 ? good : { ...good, s2p1: f({ present: false, inRightPlace: false }) }, "2026-11-20")] }));
test("the matrix has a row per store, a column per category, and a summary", () => {
  const m = complianceMatrix({ stores, planograms: [pg("p1")], products, settings, statusOf });
  assert.equal(m.rows.length, 4); assert.deepEqual(m.categories, ["Bath"]);
  assert.equal(m.summary.Bath.scored, 4); assert.equal(m.summary.Bath.passing, 1);
});
test("a miss at many stores is reported as a possible planogram problem", () => {
  const m = complianceMatrix({ stores, planograms: [pg("p1")], products, settings, statusOf });
  const r = sameMissReport({ rows: m.rows, settings });
  assert.equal(r.length, 1); assert.equal(r[0].name, "Charlie"); assert.equal(r[0].failed, 3);
});
test("the review queue lists unsure and disputed positions until a person decides", () => {
  const s = { id: "s1", name: "One", photos: [photo("q", "p1", 0, { ...good, s1p1: f({ confidence: 0.3 }) }, "2026-11-20")] };
  s.photos[0].compliance.disputes = { s1p2: { note: "It's there" } };
  let q = reviewQueue({ stores: [s], planograms: [pg("p1")], products, settings, statusOf });
  assert.deepEqual(q.map((x) => [x.position.ref, x.reason]), [["s1p1", "The AI wasn't sure"], ["s1p2", "Disputed by the store"]]);
  s.photos[0].compliance.reviews = { s1p1: { decision: "ok" } };
  assert.equal(reviewQueue({ stores: [s], planograms: [pg("p1")], products, settings, statusOf }).length, 1);
});
test("AI accuracy counts how often a reviewer agrees with the AI's call", () => {
  const s = { photos: [{ compliance: { result: { positions: { a: f(), b: f({ present: false }), c: f() } }, reviews: { a: { decision: "ok" }, b: { decision: "ok" }, c: { decision: "fail" } } } }] };
  const r = aiAccuracy([s]); assert.equal(r.reviewed, 3); assert.equal(r.agreed, 1);
});
console.log(passed + " passed");
