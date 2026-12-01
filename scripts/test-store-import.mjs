import assert from "node:assert/strict";
import { planStoreImport, inferFieldType, storeTemplateHeaders } from "../src/lib/store-import.js";
let passed = 0, failed = 0;
const test = (n, fn) => { try { fn(); passed++; console.log("  ok  " + n); } catch (e) { failed++; console.log("  FAIL " + n + "\n      " + (e.stack || e).split("\n").slice(0, 3).join("\n      ")); } };
let k = 0; const newId = (p) => p + ++k;
const formats = ["Supercenter", "Express"], statuses = ["Live", "Inactive", "Pending", "Closed", "Remodel"];
const schema = [{ id: "f_area", label: "Area Type", type: "text" }, { id: "f_traffic", label: "Weekly Traffic", type: "number" }, { id: "f_rx", label: "Has Pharmacy", type: "boolean" }];

test("creates new stores with core fields, attributes and defaults", () => {
  const r = planStoreImport([{ Name: "Downtown Boston", Retailer: "Acme", "Store Number": 1001, Address: "12 Main", Region: "Northeast", Format: "express", "Sq Footage": "9,000", Status: "pending", "Area Type": "Urban", "Weekly Traffic": "7,500", "Has Pharmacy": "No" }], { schema, formats, statuses, newId });
  assert.equal(r.creates.length, 1); assert.equal(r.updates.length, 0);
  const s = r.creates[0];
  assert.equal(s.format, "Express"); assert.equal(s.status, "Pending"); assert.equal(s.squareFootage, 9000); assert.equal(s.storeNumber, "1001"); assert.equal(s.retailer, "Acme");
  assert.deepEqual(s.attributes, { f_area: "Urban", f_traffic: 7500, f_rx: false });
});
test("existing stores match on store number then name, update in place, and blanks do not wipe", () => {
  const stores = [{ id: "s1", name: "Old Name", storeNumber: "1001", region: "East", cluster: "Urban Express", format: "Express", status: "Live", attributes: { f_area: "Urban" } }, { id: "s2", name: "Plaza Austin", storeNumber: "", status: "Live" }];
  const r = planStoreImport([{ Name: "New Name", "Store Number": "1001", Region: "", "Weekly Traffic": 9000 }, { Name: "plaza austin", Region: "Southwest" }], { schema, stores, formats, statuses, newId });
  assert.equal(r.creates.length, 0); assert.equal(r.updates.length, 2);
  const a = r.updates.find((s) => s.id === "s1"), b = r.updates.find((s) => s.id === "s2");
  assert.equal(a.name, "New Name"); assert.equal(a.region, "East"); assert.equal(a.cluster, "Urban Express"); assert.deepEqual(a.attributes, { f_area: "Urban", f_traffic: 9000 });
  assert.equal(b.region, "Southwest");
});
test("rows without a name are skipped; a repeated store in one file is one store", () => {
  const r = planStoreImport([{ Name: "", Region: "x" }, { Name: "A", "Store Number": "5" }, { Name: "A again", "Store Number": "5", Region: "West" }], { schema, formats, statuses, newId });
  assert.equal(r.skipped, 1); assert.equal(r.creates.length, 1); assert.equal(r.creates[0].region, "West"); assert.equal(r.creates[0].name, "A again");
});
test("unknown columns are ignored, or added as new attributes with inferred types", () => {
  const rows = [{ Name: "A", "Climate Zone": "Cold", Pharmacies: 2, "Has Fuel": "Yes" }, { Name: "B", "Climate Zone": "Hot", Pharmacies: 0, "Has Fuel": "No" }];
  const off = planStoreImport(rows, { schema, formats, statuses, newId });
  assert.equal(off.newFields.length, 0); assert.deepEqual(off.ignoredColumns, ["Climate Zone", "Pharmacies", "Has Fuel"]); assert.ok(off.warnings.some((w) => /ignored/i.test(w)));
  const on = planStoreImport(rows, { schema, formats, statuses, addColumns: true, newId });
  assert.deepEqual(on.newFields.map((f) => [f.label, f.type]), [["Climate Zone", "text"], ["Pharmacies", "number"], ["Has Fuel", "boolean"]]);
  const zone = on.newFields[0].id, ph = on.newFields[1].id, fuel = on.newFields[2].id;
  assert.deepEqual(on.creates[0].attributes, { [zone]: "Cold", [ph]: 2, [fuel]: true });
  assert.equal(on.creates[1].attributes[ph], 0);
});
test("unknown format and status are reported; status keeps its old value", () => {
  const stores = [{ id: "s1", name: "A", status: "Remodel" }];
  const r = planStoreImport([{ Name: "A", Status: "Open", Format: "Mega Store" }], { schema, stores, formats, statuses, newId });
  assert.equal(r.updates[0].status, "Remodel"); assert.equal(r.updates[0].format, "Mega Store");
  assert.ok(r.warnings.some((w) => /Format not in the list/.test(w))); assert.ok(r.warnings.some((w) => /Status not recognised/.test(w)));
});
test("two stores with the same name but different numbers stay two stores", () => {
  const r = planStoreImport([{ Name: "Midtown", "Store Number": "1" }, { Name: "Midtown", "Store Number": "2" }], { schema, formats, statuses, newId });
  assert.equal(r.creates.length, 2);
  const again = planStoreImport([{ Name: "Midtown", "Store Number": "2", Region: "East" }], { schema, stores: r.creates, formats, statuses, newId });
  assert.equal(again.updates.length, 1); assert.equal(again.updates[0].storeNumber, "2");
  const noNum = planStoreImport([{ Name: "Plaza", Region: "West" }], { schema, stores: [{ id: "x", name: "Plaza", storeNumber: "" }], formats, statuses, newId });
  assert.equal(noNum.updates.length, 1); // an unnumbered store still matches by name, and gets the number when the file has one
});
test("accepts common header spellings", () => {
  const r = planStoreImport([{ "Store Name": "A", "Store #": "9", Banner: "Acme", "Square Footage": 1200 }], { schema, formats, statuses, newId });
  assert.equal(r.creates[0].storeNumber, "9"); assert.equal(r.creates[0].retailer, "Acme"); assert.equal(r.creates[0].squareFootage, 1200);
});
test("template headers hide Retailer unless multiple retailers is on", () => {
  assert.ok(!storeTemplateHeaders(schema).includes("Retailer")); assert.ok(storeTemplateHeaders(schema, { multiRetailer: true }).includes("Retailer"));
  assert.equal(storeTemplateHeaders(schema).at(-1), "Has Pharmacy");
  assert.equal(inferFieldType(["1", "2.5"]), "number"); assert.equal(inferFieldType(["", ""]), "text"); assert.equal(inferFieldType(["Yes", "no"]), "boolean");
});
console.log(`\n${passed} passed${failed ? `, ${failed} FAILED` : ""}`);
process.exit(failed ? 1 : 0);
