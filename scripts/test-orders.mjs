import assert from "node:assert/strict";
import { buildStoreOrderList, productUnitsOnPlanogram } from "../src/lib/orders.js";
let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log("  ok  " + name); } catch (e) { console.error("FAIL " + name + "\n", e); process.exit(1); } };
let n = 0;
const pl = (productId, facings = 1, extra = {}) => ({ id: "pl" + ++n, productId, facings, ...extra });
const sh = (...p) => ({ id: "s" + ++n, fixtures: [{ id: "f" + ++n, fixtureId: "shelf", notchY: 10, xOffset: 0, placements: p }] });
const pog = (id, placements, extra = {}) => ({ id, name: id, status: "pending", eventDate: "2026-12-21", storeIds: ["a"], sections: [sh(...placements)], ...extra });
const products = [{ id: "A", name: "Alpha", casePack: 12 }, { id: "B", name: "Bravo" }, { id: "N1", name: "New One", casePack: 6 }, { id: "N2", name: "New Two" }];
const live = pog("old", [pl("A"), pl("B")], { status: "live" });
const args = (pgs, extra = {}) => ({ storeId: "a", planograms: pgs, products, statusOf: (p) => p.status, predecessorOf: (p) => (p.id === "new" ? live : null), today: "2026-11-30", ...extra });

test("units are facings x high x deep, plus caps", () => {
  const u = productUnitsOnPlanogram(pog("x", [pl("A", 2, { high: 2, deep: 3, cap: { productId: "B", count: 1 } })]));
  assert.equal(u.get("A"), 12); assert.equal(u.get("B"), 6);
});
test("only items missing from the version it replaces are listed", () => {
  const r = buildStoreOrderList(args([live, pog("new", [pl("A"), pl("N1", 2, { high: 2, deep: 2 }), pl("N2")])]));
  assert.deepEqual(r.sets[0].lines.map((l) => l.productId), ["N1", "N2"].sort((a, b) => (a === "N1" ? "New One" : "New Two").localeCompare(b === "N1" ? "New One" : "New Two")));
  const n1 = r.sets[0].lines.find((l) => l.productId === "N1");
  assert.equal(n1.units, 8); assert.equal(n1.cases, 2); assert.equal(r.sets[0].lines.find((l) => l.productId === "N2").cases, null);
});
test("with no earlier version every item is new", () => {
  const r = buildStoreOrderList(args([pog("solo", [pl("A"), pl("B")])]));
  assert.equal(r.sets[0].firstSet, true); assert.equal(r.totalLines, 2);
});
test("only pending sets for this store, not finished ones", () => {
  const r = buildStoreOrderList(args([pog("w", [pl("N1")], { status: "wip" }), pog("o", [pl("N1")], { storeIds: ["b"] }), pog("d", [pl("N1")], { execution: { a: { status: "completed" } } }), live]));
  assert.equal(r.sets.length, 0);
});
test("ordered ticks are per store and counted", () => {
  const r = buildStoreOrderList(args([live, pog("new", [pl("N1"), pl("N2")], { orderChecks: { a: { N1: true }, b: { N2: true } } })]));
  assert.equal(r.outstanding, 1);
});
test("sets sort by event date", () => {
  const r = buildStoreOrderList(args([pog("p1", [pl("N1")], { eventDate: "2026-12-30" }), pog("p2", [pl("N2")], { eventDate: "2026-12-10" })]));
  assert.deepEqual(r.sets.map((s) => s.planogramId), ["p2", "p1"]);
});
console.log(passed + " passed");
