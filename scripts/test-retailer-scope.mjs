#!/usr/bin/env node
// Retailer (banner) scope for performance: matching rows to stores when store numbers repeat across retailers, and the
// All stores / one retailer / one store scope. Run: node scripts/test-retailer-scope.mjs
import assert from "node:assert/strict";
import { makeStoreMatcher, storeScopeFilter, storeMatchesScope, storeScopeLabel } from "../supabase/functions/_shared/app-core.js";

let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log("  ok  " + name); } catch (e) { console.error("FAIL " + name + "\n", e); process.exitCode = 1; } };

const stores = [
  { id: "h101", name: "Harvest Fresh Main St", storeNumber: "101", retailer: "Harvest Fresh" },
  { id: "h102", name: "Harvest Fresh Oak", storeNumber: "102", retailer: "Harvest Fresh" },
  { id: "s101", name: "Sunrise Foods Plaza", storeNumber: "101", retailer: "Sunrise Foods" },
  { id: "p300", name: "Pacific Pantry Bay", storeNumber: "300", retailer: "Pacific Pantry" },
  { id: "x1", name: "Corner Market", storeNumber: "", retailer: "" },
];

console.log("matching rows to stores");
test("a number that only one store has matches with no retailer given (as before)", () => {
  const m = makeStoreMatcher(stores);
  assert.equal(m("300", ""), "p300"); assert.equal(m("102", ""), "h102");
  assert.equal(m("", "corner market"), "x1");
});
test("a number shared by two retailers is ambiguous, never guessed", () => {
  assert.equal(makeStoreMatcher(stores)("101", ""), "ambiguous");
});
test("the row's Retailer cell picks the right store", () => {
  const m = makeStoreMatcher(stores);
  assert.equal(m("101", "", "Harvest Fresh"), "h101"); assert.equal(m("101", "", " sunrise foods "), "s101");
});
test("a retailer chosen for the whole load does the same, and a row's own cell overrides it", () => {
  assert.equal(makeStoreMatcher(stores, "Sunrise Foods")("101", ""), "s101");
  assert.equal(makeStoreMatcher(stores, "Sunrise Foods")("101", "", "Harvest Fresh"), "h101");
});
test("a store of another retailer is not matched when a retailer is given", () => {
  assert.equal(makeStoreMatcher(stores, "Sunrise Foods")("300", ""), null);
  assert.equal(makeStoreMatcher(stores)("999", ""), null);
});
test("store name is the fallback when the number does not match", () => {
  assert.equal(makeStoreMatcher(stores, "Harvest Fresh")("555", "Harvest Fresh Oak"), "h102");
});

console.log("scope");
test("blended keeps everything, including rows with no store", () => {
  assert.equal(storeScopeFilter("blended", stores), null); assert.equal(storeMatchesScope("", null), true);
});
test("a retailer scope keeps only that retailer's stores and leaves out unattributed rows", () => {
  const f = storeScopeFilter("r:Harvest Fresh", stores);
  assert.deepEqual([...f].sort(), ["h101", "h102"]);
  assert.equal(storeMatchesScope("h101", f), true); assert.equal(storeMatchesScope("s101", f), false); assert.equal(storeMatchesScope("", f), false);
});
test("a single store id works as before", () => {
  const f = storeScopeFilter("s101", stores);
  assert.equal(f, "s101"); assert.equal(storeMatchesScope("s101", f), true); assert.equal(storeMatchesScope("h101", f), false);
});
test("labels", () => {
  assert.equal(storeScopeLabel("blended", stores), "All stores (blended)");
  assert.equal(storeScopeLabel("r:Sunrise Foods", stores), "All Sunrise Foods stores");
  assert.equal(storeScopeLabel("p300", stores), "Pacific Pantry Bay");
});

console.log(`\n${passed} passed`);
