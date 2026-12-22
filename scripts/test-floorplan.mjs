#!/usr/bin/env node
// Floor planning (Phase 0): data model, geometry, allocation, adjacency, blueprint labels and access rules.
// Run: node scripts/test-floorplan.mjs
import assert from "node:assert/strict";
import * as fp from "../src/lib/floorplan/index.js";
const { ft, feetLabel, makeGondola, makeBlock, makePlacement, makePath, makeFloorPlan, gondolaLengthIn, effectiveFloorplanStatus, promoteToLive, liveFloorPlans,
  blockSections, blockLengthIn, layoutPlacements, spansAlongPath, sectionsNeeded, matchSections, validateFloorPlan, unassignedLengthIn, compareBlueprints, flagAffectedBlocks,
  spaceToSalesIndex, targetSizes, sizeOptionsFor, chooseCombination, reallocateGroup, poolShares, moveInPool, poolDonors,
  effectiveRules, scoreLayout, blockNeighbors, compareNeighbors, GROCERY_STARTER_RULES, GROCERY_STARTER_GROUPS,
  parseLength, parseFixtureLabel, matchLabels, gondolaFromOutline, can, visibleFloorPlans, canEditPlan, canApprovePlan } = fp;

let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log("  ok  " + name); } catch (e) { console.error("FAIL " + name + "\n", e); process.exitCode = 1; } };
const near = (a, b, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`);

console.log("model");
test("feet and inches convert both ways and print the way planners write them", () => {
  assert.equal(ft(4), 48); assert.equal(feetLabel(48), "4'"); assert.equal(feetLabel(663), "55'-3\""); assert.equal(feetLabel(6), "6\"");
});
test("a gondola is the sum of its sections, and a remainder becomes a short last section", () => {
  const g = makeGondola({ id: "g1", lengthIn: ft(10) });
  assert.deepEqual(g.sections.map((s) => s.widthIn), [48, 48, 24]); assert.equal(gondolaLengthIn(g), 120);
  const odd = makeGondola({ id: "g2", sections: [69, 97.2, 108.5] }); near(gondolaLengthIn(odd), 274.7);
});
test("lifecycle: Approved becomes Pending 21 days before the event date and Live on it, like planograms", () => {
  const p = { status: "approved", eventDate: "2027-03-01" };
  assert.equal(effectiveFloorplanStatus(p, "2027-02-01"), "approved");
  assert.equal(effectiveFloorplanStatus(p, "2027-02-08"), "pending");
  assert.equal(effectiveFloorplanStatus(p, "2027-03-01"), "live");
  assert.equal(effectiveFloorplanStatus(p, "2027-02-20", { pendingLeadDays: 7 }), "approved");
  assert.equal(effectiveFloorplanStatus({ status: "wip", eventDate: "2020-01-01" }, "2027-01-01"), "wip");
});
test("only one Live floor plan per store: promoting one retires the previous", () => {
  const plans = [{ id: "a", storeId: "s1", status: "live" }, { id: "b", storeId: "s1", status: "approved" }, { id: "c", storeId: "s2", status: "live" }];
  const out = promoteToLive(plans, "b");
  assert.equal(out.find((p) => p.id === "a").status, "historical"); assert.equal(out.find((p) => p.id === "b").status, "live"); assert.equal(out.find((p) => p.id === "c").status, "live");
  assert.deepEqual(liveFloorPlans([...plans, { id: "d", storeId: "s1", status: "live" }]), [{ storeId: "s1", ids: ["a", "d"] }]);
});

// a small store: two 16 ft gondolas on a serpentine path, plus a 6-door cooler
const store = () => {
  const g1 = makeGondola({ id: "g1", label: "Aisle 1", lengthIn: ft(16), x: 0, y: 0 });
  const g2 = makeGondola({ id: "g2", label: "Aisle 2", lengthIn: ft(16), x: 0, y: 60 });
  const cool = makeGondola({ id: "c1", label: "6 DOOR COOLER", kind: "cooler", sections: [31, 31, 31, 31, 31, 31], x: 300, y: 0 });
  return makeFloorPlan({ id: "fp1", storeId: "s1", gondolas: [g1, g2, cool], paths: [makePath({ id: "serp", gondolaIds: ["g1", "g2"] })] });
};

console.log("geometry");
test("a block's length is the sum of the sections it covers, across gondolas", () => {
  const plan = store();
  const b = makeBlock({ id: "b1", name: "Cereal", spans: [{ gondolaId: "g1", from: 2, to: 3 }, { gondolaId: "g2", from: 0, to: 0 }] });
  plan.blocks.push(b);
  assert.equal(blockLengthIn(plan, b), 144); assert.equal(blockSections(plan, b).length, 3);
});
test("planograms are laid end to end and a planogram that runs off the gondola wraps to the next, in pieces", () => {
  const plan = store();
  const b = makeBlock({ id: "b1", name: "Cereal", spans: [{ gondolaId: "g1", from: 2, to: 3 }, { gondolaId: "g2", from: 0, to: 0 }] });
  plan.blocks.push(b);
  plan.placements.push(makePlacement({ id: "p1", blockId: "b1", planogramId: "hot", widthIn: 60 }), makePlacement({ id: "p2", blockId: "b1", planogramId: "cold", widthIn: 72 }));
  const lay = layoutPlacements(plan, b);
  assert.equal(lay.lengthIn, 144); assert.equal(lay.usedIn, 132); assert.equal(lay.leftoverIn, 12); assert.equal(lay.fits, true);
  assert.equal(lay.placed[0].wraps, false);
  const cold = lay.placed[1];
  assert.equal(cold.wraps, true);
  assert.deepEqual(cold.pieces.map((x) => [x.gondolaId, x.fromIn, x.toIn]), [["g1", 156, 192], ["g2", 0, 36]]);
});
test("planograms wider than the block are reported as overflow, not blocked", () => {
  const plan = store(); const b = makeBlock({ id: "b1", name: "Soup", spans: [{ gondolaId: "g1", from: 0, to: 0 }] });
  plan.blocks.push(b); plan.placements.push(makePlacement({ blockId: "b1", widthIn: 60 }));
  const lay = layoutPlacements(plan, b); assert.equal(lay.fits, false); assert.equal(lay.overflowIn, 12);
  assert.ok(validateFloorPlan(plan).some((i) => i.type === "planograms_exceed_block" && i.overflowIn === 12));
});
test("a fixed path (serpentine) carries a block onto the next gondola automatically", () => {
  const plan = store();
  const r = spansAlongPath(plan, "serp", "g1", 3, 3);
  assert.deepEqual(r.spans, [{ gondolaId: "g1", from: 3, to: 3 }, { gondolaId: "g2", from: 0, to: 1 }]); assert.equal(r.missing, 0);
  const end = spansAlongPath(plan, "serp", "g2", 3, 3); assert.equal(end.missing, 2); // the path ends
  const need = sectionsNeeded(plan, "serp", "g1", 2, 120); assert.equal(need.count, 3); assert.equal(need.short, false);
});
test("planogram sections are matched to physical sections: a 4 ft planogram section on a 3 ft section is flagged", () => {
  assert.equal(matchSections([48, 48], [48, 48]).ok, true);
  const m = matchSections([48, 48], [48, 36]); assert.equal(m.ok, false); assert.deepEqual(m.items[1], { index: 1, status: "mismatch", planogramIn: 48, physicalIn: 36, diffIn: 12 });
  assert.equal(matchSections([48], [48, 48]).items[1].status, "unused_section");
});
test("validation: sections in two blocks, unassigned space and mismatches are listed", () => {
  const plan = store();
  plan.blocks.push(makeBlock({ id: "b1", name: "A", spans: [{ gondolaId: "g1", from: 0, to: 1 }] }), makeBlock({ id: "b2", name: "B", spans: [{ gondolaId: "g1", from: 1, to: 2 }] }));
  const issues = validateFloorPlan(plan);
  assert.ok(issues.some((i) => i.type === "section_in_two_blocks"));
  const un = issues.find((i) => i.type === "unassigned_sections" && i.gondolaId === "g1"); assert.equal(un.count, 1);
  assert.ok(unassignedLengthIn(plan) > 0);
  const p2 = store(); p2.blocks.push(makeBlock({ id: "b", name: "X", spans: [{ gondolaId: "g1", from: 0, to: 1 }] }));
  p2.placements.push(makePlacement({ blockId: "b", widthIn: 96, sectionWidthsIn: [48, 36, 12] }));
  assert.ok(validateFloorPlan(p2).some((i) => i.type === "section_mismatch"));
});
test("a new blueprint is compared with the old one and the blocks on changed gondolas are flagged", () => {
  const plan = store(); plan.blocks.push(makeBlock({ id: "b1", name: "Cereal", spans: [{ gondolaId: "g1", from: 0, to: 3 }] }), makeBlock({ id: "b2", name: "Soup", spans: [{ gondolaId: "g2", from: 0, to: 3 }] }));
  const next = [makeGondola({ id: "x1", label: "Aisle 1", lengthIn: ft(12), x: 0, y: 0 }), makeGondola({ id: "x2", label: "Aisle 2", lengthIn: ft(16), x: 0, y: 60 }), makeGondola({ id: "x3", label: "New run", lengthIn: ft(8) })];
  const d = compareBlueprints(plan.gondolas.filter((g) => g.kind === "gondola"), next);
  assert.deepEqual(d.added, ["New run"]); assert.equal(d.resized[0].key, "Aisle 1"); assert.deepEqual(d.unchanged, ["Aisle 2"]);
  assert.deepEqual(flagAffectedBlocks(plan, d).map((x) => x.name), ["Cereal"]);
});

console.log("allocation");
test("space-to-sales index above 1 means under-spaced", () => { near(spaceToSalesIndex(0.3, 0.2), 1.5, 1e-9); assert.equal(spaceToSalesIndex(0.1, 0), null); });
test("targets sum to the fixed total, respect min and max, and follow performance", () => {
  const cats = [
    { id: "hot", sales: 10, profit: 6, growth: -0.1, currentIn: 96, minIn: 48 },
    { id: "cold", sales: 50, profit: 30, growth: 0.05, currentIn: 192, minIn: 48 },
    { id: "bag", sales: 20, profit: 14, growth: 0, currentIn: 96, minIn: 48 },
    { id: "granola", sales: 20, profit: 20, growth: 0.1, currentIn: 48, minIn: 48, maxIn: 72 },
  ];
  const t = targetSizes({ categories: cats, totalIn: 432 });
  near(t.sizes.reduce((n, s) => n + s.targetIn, 0), 432, 0.05);
  assert.ok(t.sizes.every((s) => s.targetIn >= 48 - 1e-6)); assert.ok(t.sizes.find((s) => s.id === "granola").targetIn <= 72 + 1e-6);
  assert.ok(t.sizes.find((s) => s.id === "cold").targetIn > t.sizes.find((s) => s.id === "hot").targetIn);
  assert.equal(t.feasible, true);
  assert.equal(targetSizes({ categories: cats, totalIn: 100 }).feasible, false); // the minimums alone do not fit
});
test("a flex reserve is held back before the rest is divided", () => {
  const t = targetSizes({ categories: [{ id: "a", sales: 1 }, { id: "b", sales: 1 }], totalIn: 200, flexPct: 0.1 });
  assert.equal(t.flexReserveIn, 20); near(t.sizes.reduce((n, s) => n + s.targetIn, 0), 180, 0.05);
});
test("existing sizes are offered first; new sizes are proposed only when nothing existing is close, and marked to be drafted", () => {
  const near1 = sizeOptionsFor([{ id: "a", widthIn: 96 }, { id: "b", widthIn: 144 }], 100); assert.ok(near1.every((o) => o.exists));
  const far = sizeOptionsFor([{ id: "a", widthIn: 96 }, { id: "b", widthIn: 144 }], 120);
  assert.deepEqual(far.filter((o) => o.toBeDrafted).map((o) => o.widthIn), [120]);
  const between = sizeOptionsFor([{ id: "a", widthIn: 96 }], 130); assert.deepEqual(between.filter((o) => o.toBeDrafted).map((o) => o.widthIn), [120, 132]);
});
test("the chosen combination never exceeds the fixed total and prefers existing planograms", () => {
  const cats = [
    { id: "soup", targetIn: 144, options: [{ id: "s12", widthIn: 144, exists: true }, { id: "s16", widthIn: 192, exists: true }] },
    { id: "pop", targetIn: 60, options: [{ id: "p4", widthIn: 48, exists: true }, { id: "p6", widthIn: 72, exists: true }, { id: "p5", widthIn: 60, exists: false }] },
  ];
  const r = chooseCombination({ categories: cats, totalIn: 216 });
  assert.equal(r.ok, true);
  assert.ok(r.best.usedIn <= 216); assert.deepEqual(r.best.picks.map((p) => p.optionId), ["s12", "p6"]); assert.equal(r.best.leftoverIn, 0);
  assert.equal(chooseCombination({ categories: cats, totalIn: 100 }).ok, false); // nothing fits
});
test("group reallocation of two facing cereal aisles: sizes fill the fixtures, a new size is flagged to be drafted, every change has a reason", () => {
  const categories = [
    { id: "hot", sales: 10, profit: 8, currentIn: 96, minIn: 48 }, { id: "cold", sales: 55, profit: 50, currentIn: 192, minIn: 48 },
    { id: "bag", sales: 20, profit: 17, currentIn: 96, minIn: 48 }, { id: "granola", sales: 15, profit: 25, currentIn: 48, minIn: 48 },
  ];
  const r = reallocateGroup({ categories, totalIn: 432, optionsByCategory: { hot: [{ id: "h48", widthIn: 48 }, { id: "h96", widthIn: 96 }], cold: [{ id: "c192", widthIn: 192 }, { id: "c240", widthIn: 240 }], bag: [{ id: "b96", widthIn: 96 }], granola: [{ id: "g48", widthIn: 48 }] } });
  assert.equal(r.choice.ok, true); assert.ok(r.choice.best.usedIn <= 432); assert.equal(r.reasons.length, 4);
  assert.ok(r.reasons.every((x) => typeof x.reason === "string" && x.reason.length > 10));
  assert.equal(r.toBeDrafted.length > 0, r.choice.best.usesNewSizes);
});
test("cooler pools are zero-sum: space moves between categories and the total never changes; split doors count by share", () => {
  const pool = { id: "frz", doors: [{ id: "d1", categoryId: "pizza" }, { id: "d2", categoryId: "pizza" }, { id: "d3", categoryId: "ice cream" }, { id: "d4", splits: [{ categoryId: "veg", share: 0.5 }, { categoryId: "waffles", share: 0.5 }] }] };
  assert.deepEqual(poolShares(pool), { pizza: 2, "ice cream": 1, veg: 0.5, waffles: 0.5 });
  const m = moveInPool(pool, "ice cream", "pizza", 1); assert.equal(m.ok, true); assert.equal(m.shares.pizza, 3); assert.equal(m.shares["ice cream"], 0);
  assert.equal(moveInPool(pool, "veg", "pizza", 1).ok, false);
  assert.equal(poolDonors(pool, { veg: 0.6, waffles: 1.4, "ice cream": 0.8 }, "pizza")[0].categoryId, "veg");
});

console.log("adjacency");
const aisle = () => {
  const plan = makeFloorPlan({ id: "x", gondolas: [makeGondola({ id: "a", lengthIn: 192, x: 0, y: 0 }), makeGondola({ id: "b", lengthIn: 192, x: 0, y: 84 })] });
  plan.blocks.push(makeBlock({ id: "1", name: "Pasta", spans: [{ gondolaId: "a", from: 0, to: 1 }] }), makeBlock({ id: "2", name: "Pasta Sauce", spans: [{ gondolaId: "a", from: 2, to: 3 }] }),
    makeBlock({ id: "3", name: "Cleaning Supplies", spans: [{ gondolaId: "b", from: 0, to: 1 }] }), makeBlock({ id: "4", name: "Baby Food", spans: [{ gondolaId: "b", from: 2, to: 3 }] }));
  return plan;
};
test("neighbors: same run along a gondola, and facing across an aisle where the blocks overlap", () => {
  const n = blockNeighbors(aisle());
  assert.ok(n.some((x) => x.scope === "same_run" && [x.a, x.b].sort().join() === "1,2"));
  assert.ok(n.some((x) => x.scope === "facing" && [x.a, x.b].sort().join() === "1,3"));
  assert.ok(!n.some((x) => x.scope === "facing" && [x.a, x.b].sort().join() === "1,4"));
});
test("scoring: pasta beside sauce is good; chemicals facing baby food is against; it never blocks", () => {
  const rules = [{ id: "r1", a: "Pasta", b: "Pasta Sauce", strength: "strongly_prefer", scope: "same_run", level: "retailer" }, { id: "r2", a: "Cleaning Supplies", b: "Baby Food", strength: "keep_apart", scope: "same_run", level: "retailer" },
    { id: "r3", a: "Pasta", b: "Cleaning Supplies", strength: "prefer_apart", scope: "facing", level: "retailer" }];
  const s = scoreLayout(aisle(), rules);
  assert.equal(s.good, 1); assert.equal(s.against, 2); near(s.total, -0.75, 1e-9); // +2 (same run) -2 (same run) -0.75 (facing at 75%)
  assert.ok(s.pairs.find((p) => p.ruleId === "r2")); // chemicals and baby food sit side by side on gondola b
});
test("rules can name groups, and the most specific level wins", () => {
  const groups = { hot_drinks: ["Coffee", "Tea"] };
  const plan = makeFloorPlan({ id: "g", gondolas: [makeGondola({ id: "a", lengthIn: 96 })] });
  plan.blocks.push(makeBlock({ id: "1", name: "Coffee", spans: [{ gondolaId: "a", from: 0, to: 0 }] }), makeBlock({ id: "2", name: "Creamer", spans: [{ gondolaId: "a", from: 1, to: 1 }] }));
  const all = [{ id: "r", a: "group:hot_drinks", b: "Creamer", strength: "prefer", scope: "same_run", level: "retailer" }, { id: "s", a: "Creamer", b: "Coffee", strength: "keep_apart", scope: "same_run", level: "store", levelId: "s9" }];
  assert.equal(scoreLayout(plan, effectiveRules(all, { storeId: "s1" }), { groups }).pairs[0].strength, "prefer");
  assert.equal(scoreLayout(plan, effectiveRules(all, { storeId: "s9" }), { groups }).pairs[0].strength, "keep_apart");
});
test("compare: neighbors gained, kept and lost between two layouts", () => {
  const a = aisle(), b = aisle(); b.blocks[1] = makeBlock({ id: "2", name: "Pasta Sauce", spans: [{ gondolaId: "b", from: 2, to: 3 }] }); b.blocks[3] = makeBlock({ id: "4", name: "Baby Food", spans: [{ gondolaId: "a", from: 2, to: 3 }] });
  const c = compareNeighbors(a, b); assert.ok(c.lost.length > 0 && c.gained.length > 0);
});
test("the grocery starter set is all suggestions, points at known categories, and only uses known strengths and scopes", () => {
  const known = new Set(Object.values(GROCERY_STARTER_GROUPS).flat());
  for (const r of GROCERY_STARTER_RULES) {
    assert.equal(r.suggested, true); assert.ok(known.has(r.a) && known.has(r.b), `${r.a} / ${r.b}`);
    assert.ok(["strongly_prefer", "prefer", "neutral", "prefer_apart", "keep_apart"].includes(r.strength)); assert.ok(["same_run", "facing", "same_department", "same_lineup", "same_door"].includes(r.scope));
  }
  assert.equal(new Set(GROCERY_STARTER_RULES.map((r) => r.id)).size, GROCERY_STARTER_RULES.length);
});

console.log("blueprint labels (taken from the grocery fixture plan)");
test("lengths in feet and inches", () => { assert.equal(parseLength("55'-3\" GROCERY SHELVING"), 663); assert.equal(parseLength("8' GROCERY END"), 96); assert.equal(parseLength("22'-6\" GROCERY"), 270); assert.equal(parseLength("2'-6\" WIDE"), 30); assert.equal(parseLength("CART"), null); });
test("real labels are read into type, length, height, depth and doors", () => {
  const a = parseFixtureLabel("55'-3\" GROCERY SHELVING (66\" HIGH)"); assert.equal(a.lengthIn, 663); assert.equal(a.heightIn, 66); assert.equal(a.kind, "gondola");
  const b = parseFixtureLabel("44' DRY PRODUCE BINS (38\" DEEP, 66\" HIGH)"); assert.equal(b.lengthIn, 528); assert.equal(b.depthIn, 38); assert.equal(b.heightIn, 66); assert.equal(b.kind, "bin");
  assert.equal(parseFixtureLabel("29 DOOR FROZEN FOOD").doors, 29); assert.equal(parseFixtureLabel("29 DOOR FROZEN FOOD").kind, "freezer");
  assert.equal(parseFixtureLabel("24' REF DAIRY/DELI").kind, "cooler"); assert.equal(parseFixtureLabel("36' M/D DELI").kind, "cooler"); assert.equal(parseFixtureLabel("8' GROCERY END").kind, "endcap");
  assert.equal(parseFixtureLabel("28' HBA SHELVING (26\" DEEP, 66\" HIGH)").depthIn, 26); assert.equal(parseFixtureLabel(""), null);
});
test("each outline gets its nearest label, a label is used once, and the leftovers are listed for the Floor Planner", () => {
  const outlines = [{ id: "o1", x0: 0, y0: 0, x1: 663, y1: 30 }, { id: "o2", x0: 0, y0: 200, x1: 288, y1: 230 }, { id: "o3", x0: 900, y0: 900, x1: 1000, y1: 930 }];
  const labels = [{ text: "55'-3\" GROCERY SHELVING (66\" HIGH)", x: 300, y: 40 }, { text: "24' REF DAIRY/DELI", x: 100, y: 215 }, { text: "CART", x: 5000, y: 5000 }];
  const m = matchLabels(outlines, labels);
  assert.equal(m.matched.length, 2); assert.equal(m.matched.find((x) => x.outlineId === "o1").parsed.lengthIn, 663);
  assert.deepEqual(m.unmatchedOutlines, ["o3"]); assert.deepEqual(m.unusedLabels, ["CART"]);
});
test("a recognised fixture becomes a gondola cut into 4 ft sections; a door count cuts a cooler into doors; label and drawing disagreements are reported", () => {
  const g = gondolaFromOutline({ id: "o1", x0: 0, y0: 0, x1: 663, y1: 30 }, parseFixtureLabel("55'-3\" GROCERY SHELVING (66\" HIGH)"));
  assert.equal(gondolaLengthIn(g.gondola), 663); assert.equal(g.gondola.sections.length, 14); assert.equal(g.gondola.sections.at(-1).widthIn, 39); assert.equal(g.notes.length, 0);
  const f = gondolaFromOutline({ id: "o9", x0: 0, y0: 0, x1: 870, y1: 36 }, parseFixtureLabel("29 DOOR FROZEN FOOD"));
  assert.equal(f.gondola.sections.length, 29); assert.equal(f.gondola.kind, "freezer"); near(f.gondola.sections[0].widthIn, 30);
  const off = gondolaFromOutline({ id: "o2", x0: 0, y0: 0, x1: 700, y1: 30 }, parseFixtureLabel("55'-3\" GROCERY SHELVING"));
  assert.equal(off.notes[0].type, "label_vs_drawing");
});

console.log("access");
test("only Floor Planners (and Admin) edit floor plans; category and space managers approve; the design team decides fixture changes", () => {
  assert.equal(can("floor_planner", "floorplan.edit"), true); assert.equal(can("category_manager", "floorplan.edit"), false); assert.equal(can("store_associate", "floorplan.edit"), false);
  assert.equal(can("category_manager", "floorplan.approve"), true); assert.equal(can("floor_planner", "floorplan.approve"), false);
  assert.equal(can("floor_planner", "blueprint.propose_change"), true); assert.equal(can("store_design", "blueprint.decide_change"), true); assert.equal(can("floor_planner", "blueprint.decide_change"), false);
  assert.equal(can("store_design", "floorplan.edit"), false); assert.equal(can("admin", "blueprint.decide_change"), true); assert.equal(can("nobody", "floorplan.view"), false);
});
test("a plan is editable only while WIP or Approved, and nobody approves a plan they created", () => {
  assert.equal(canEditPlan({ role: "floor_planner" }, { status: "wip" }), true); assert.equal(canEditPlan({ role: "floor_planner" }, { status: "live" }), false);
  assert.equal(canApprovePlan({ role: "admin", id: "u1" }, { createdBy: "u1" }), false); assert.equal(canApprovePlan({ role: "category_manager", id: "u2" }, { createdBy: "u1" }), true);
});
test("stores see only their Live plan, and Pending once the Pending window opens; never WIP", () => {
  const plans = [{ id: "live", storeId: "s1", status: "live" }, { id: "soon", storeId: "s1", status: "approved", eventDate: "2027-03-01" }, { id: "wip", storeId: "s1", status: "wip" }, { id: "other", storeId: "s2", status: "live" }];
  const u = { role: "store_associate", storeId: "s1" };
  assert.deepEqual(visibleFloorPlans(u, plans, { today: "2027-01-15" }).map((p) => p.id), ["live"]);
  assert.deepEqual(visibleFloorPlans(u, plans, { today: "2027-02-15" }).map((p) => p.id), ["live", "soon"]);
  assert.deepEqual(visibleFloorPlans(u, plans, { today: "2027-02-15" }).map((p) => p.effectiveStatus), ["live", "pending"]);
  assert.deepEqual(visibleFloorPlans({ role: "store_associate", store_id: "s1" }, plans, { today: "2027-01-15" }).map((p) => p.id), ["live"]); // profile rows use store_id
  assert.equal(visibleFloorPlans({ role: "store_associate" }, plans, { today: "2027-02-15" }).length, 0);
  const rm = { role: "regional_manager", regions: ["West"] };
  assert.deepEqual(visibleFloorPlans(rm, plans, { today: "2027-02-15", stores: [{ id: "s1", region: "West" }, { id: "s2", region: "East" }] }).map((p) => p.id), ["live", "soon"]);
  assert.equal(visibleFloorPlans({ role: "floor_planner" }, plans, { today: "2027-02-15" }).length, 4);
});

console.log(`\n${passed} passed`);
