#!/usr/bin/env node
// Floor planning (Phase 0): data model, geometry, allocation, adjacency, blueprint labels and access rules.
// Run: node scripts/test-floorplan.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import * as fp from "../src/lib/floorplan/index.js";
const { ft, feetLabel, makeGondola, makeBlock, makePlacement, makePath, makeFloorPlan, gondolaLengthIn, effectiveFloorplanStatus, promoteToLive, liveFloorPlans,
  blockSections, blockLengthIn, layoutPlacements, spansAlongPath, sectionsNeeded, matchSections, validateFloorPlan, unassignedLengthIn, compareBlueprints, flagAffectedBlocks,
  spaceToSalesIndex, targetSizes, sizeOptionsFor, chooseCombination, reallocateGroup, poolShares, moveInPool, poolDonors,
  effectiveRules, scoreLayout, blockNeighbors, compareNeighbors, GROCERY_STARTER_RULES, GROCERY_STARTER_GROUPS,
  parseLength, parseFixtureLabel, matchLabels, gondolaFromOutline, can, visibleFloorPlans, canEditPlan, canApprovePlan,
  readBlueprint, flatten, parseDxfStructure, cleanText, sectionRects, planBounds, spansFromSections, createBlock, addSectionsToBlock, removeSectionsFromBlock, deleteBlock, addPlacement, movePlacement, updatePlacement,
  blockStats, selectionTotals, totalsByName, addGondola, moveGondola, updateGondola, setSectionWidth, removeGondola, compactUnderlay, underlayPathData, blueprintFromImport, newFloorPlan, clipToFixtures, resolveStatuses, parsePsaDoors, planToRow, planFromRow, blueprintToRow, blueprintFromRow } = fp;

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
test("a label that states a length goes to the outline of that length, not just the nearest piece", () => {
  const outlines = [{ id: "near", x0: 0, y0: 0, x1: 48, y1: 24 }, { id: "right", x0: 100, y0: 0, x1: 196, y1: 24 }];
  const m = matchLabels(outlines, [{ text: "8' GROCERY END", x: 30, y: 30 }]);
  assert.equal(m.matched[0].outlineId, "right"); assert.deepEqual(m.unmatchedOutlines, ["near"]);
  const only = matchLabels([outlines[0]], [{ text: "8' GROCERY END", x: 30, y: 30 }]); assert.equal(only.matched[0].outlineId, "near"); // still matched, and flagged later by gondolaFromOutline
});
test("a door count on an outline too short to hold the doors uses 30 in doors and says so", () => {
  const r = gondolaFromOutline({ id: "o", x0: 0, y0: 0, x1: 43, y1: 20 }, parseFixtureLabel("29 DOOR FROZEN FOOD"));
  assert.equal(r.gondola.sections.length, 29); assert.equal(gondolaLengthIn(r.gondola), 870); assert.equal(r.notes[0].type, "doors_outline_too_short");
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
test("a plan is editable only while WIP or Approved, and nobody but an Admin approves a plan they created", () => {
  assert.equal(canEditPlan({ role: "floor_planner" }, { status: "wip" }), true); assert.equal(canEditPlan({ role: "floor_planner" }, { status: "live" }), false);
  assert.equal(canApprovePlan({ role: "admin", id: "u1" }, { createdBy: "u1" }), true); assert.equal(canApprovePlan({ role: "category_manager", id: "u1" }, { createdBy: "u1" }), false); assert.equal(canApprovePlan({ role: "floor_planner", id: "u1" }, { createdBy: "u2" }), false); assert.equal(canApprovePlan({ role: "category_manager", id: "u2" }, { createdBy: "u1" }), true);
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



// ---------------------------------------------------------------------------------------------------------------------------
console.log("DXF reader");
const dxfFile = (...parts) => parts.join("\n");
const rec = (...pairs) => pairs.map(([c, v]) => `${c}\n${v}`).join("\n");
const lineRec = (layer, x1, y1, x2, y2) => rec([0, "LINE"], [8, layer], [10, x1], [20, y1], [30, 0], [11, x2], [21, y2], [31, 0]);
const textRec = (layer, x, y, t) => rec([0, "TEXT"], [8, layer], [10, x], [20, y], [30, 0], [40, 6], [1, t]);
const boxLines = (layer, x0, y0, x1, y1) => [lineRec(layer, x0, y0, x1, y0), lineRec(layer, x1, y0, x1, y1), lineRec(layer, x1, y1, x0, y1), lineRec(layer, x0, y1, x0, y0)].join("\n");
const sampleDxf = (units = 1, scale = 1) => dxfFile(
  rec([0, "SECTION"], [2, "HEADER"], [9, "$INSUNITS"], [70, units]), rec([0, "ENDSEC"]),
  rec([0, "SECTION"], [2, "TABLES"]), rec([0, "TABLE"], [2, "LAYER"]), rec([0, "LAYER"], [2, "FIXTURES"], [70, 0]), rec([0, "LAYER"], [2, "A-WALL"], [70, 0]), rec([0, "ENDTAB"]), rec([0, "ENDSEC"]),
  rec([0, "SECTION"], [2, "BLOCKS"]),
  rec([0, "BLOCK"], [8, "0"], [2, "SHELF8"], [10, 0], [20, 0]), boxLines("0", 0, 0, 96 * scale, 26 * scale), rec([0, "ENDBLK"]),
  rec([0, "ENDSEC"]),
  rec([0, "SECTION"], [2, "ENTITIES"]),
  // 8 ft gondola by block reference, 30 ft gondola drawn as loose lines, a 6-door cooler as a closed polyline, walls
  rec([0, "INSERT"], [8, "FIXTURES"], [2, "SHELF8"], [10, 100 * scale], [20, 200 * scale], [41, 1], [42, 1], [50, 0]),
  textRec("A-TEXT", 130 * scale, 240 * scale, "8' GROCERY SHELVING (66\" HIGH)"),
  boxLines("FIXTURES", 100 * scale, 400 * scale, 460 * scale, 426 * scale), textRec("A-TEXT", 200 * scale, 440 * scale, "30' GROCERY SHELVING"),
  rec([0, "LWPOLYLINE"], [8, "FIXTURES"], [90, 4], [70, 1], [10, 600 * scale], [20, 200 * scale], [10, 780 * scale], [20, 200 * scale], [10, 780 * scale], [20, 236 * scale], [10, 600 * scale], [20, 236 * scale]),
  textRec("A-TEXT", 650 * scale, 260 * scale, "6 DOOR REF DAIRY"),
  lineRec("A-WALL", 0, 0, 1000 * scale, 0), lineRec("A-WALL", 1000 * scale, 0, 1000 * scale, 700 * scale),
  rec([0, "ENDSEC"]), rec([0, "EOF"])
);
test("blocks are expanded, layers listed, and fixture outlines found whether drawn as lines or closed shapes", () => {
  const r = readBlueprint(sampleDxf());
  assert.ok(r.layers.some((l) => l.short === "FIXTURES")); assert.deepEqual(r.suggestedFixtureLayers, ["FIXTURES"]); assert.equal(r.parsedSummary.inserts, 1);
  assert.equal(r.outlines.length, 3);
  const lens = r.fixtures.map((f) => Math.round(gondolaLengthIn(f.gondola))).sort((a, b) => a - b);
  assert.deepEqual(lens, [96, 180, 360]); // 8 ft, the 6-door cooler as drawn (15 ft), 30 ft
});
test("labels give each fixture its type, length and doors; the cooler is cut into doors", () => {
  const r = readBlueprint(sampleDxf());
  const cooler = r.fixtures.find((f) => f.gondola.kind === "cooler");
  assert.equal(cooler.gondola.sections.length, 6); near(cooler.gondola.sections[0].widthIn, 30);
  const g30 = r.fixtures.find((f) => f.parsed.lengthIn === 360); assert.equal(g30.gondola.sections.length, 8); assert.equal(g30.notes.length, 0);
});
test("units: the file's own setting wins, and when it is silent the labels reveal them", () => {
  assert.equal(readBlueprint(sampleDxf(1)).units.chosen, "inches"); assert.equal(readBlueprint(sampleDxf(1)).units.fromHeader, "inches");
  const silent = readBlueprint(sampleDxf(0)); assert.equal(silent.units.fromHeader, null); assert.equal(silent.units.guessed, "inches"); assert.equal(silent.units.chosen, "inches");
  const mm = readBlueprint(sampleDxf(0, 25.4)); assert.equal(mm.units.guessed, "millimeters"); assert.equal(mm.units.chosen, "millimeters");
  assert.deepEqual(mm.fixtures.map((f) => Math.round(gondolaLengthIn(f.gondola))).sort((a, b) => a - b), [96, 180, 360]);
  const forced = readBlueprint(sampleDxf(0), { units: "feet" }); assert.equal(forced.units.chosen, "feet"); assert.equal(forced.units.factor, 12);
});
test("choosing a different fixture layer set re-reads the outlines", () => {
  const w = readBlueprint(sampleDxf(), { fixtureLayers: ["A-WALL"] }); assert.equal(w.outlines.length, 1); assert.equal(w.outlines[0].w, 1000);
});
test("MTEXT formatting and nested block references are cleaned up and followed", () => {
  assert.equal(cleanText(String.raw`{\fArial|b0;55'-3" GROCERY\PSHELVING}`), "55'-3\" GROCERY SHELVING");
  const nested = dxfFile(rec([0, "SECTION"], [2, "BLOCKS"]), rec([0, "BLOCK"], [2, "IN"], [10, 0], [20, 0]), lineRec("FIXTURES", 0, 0, 48, 0), rec([0, "ENDBLK"]),
    rec([0, "BLOCK"], [2, "OUT"], [10, 0], [20, 0]), rec([0, "INSERT"], [8, "0"], [2, "IN"], [10, 10], [20, 0], [41, 2], [42, 2]), rec([0, "ENDBLK"]), rec([0, "ENDSEC"]),
    rec([0, "SECTION"], [2, "ENTITIES"]), rec([0, "INSERT"], [8, "FIXTURES"], [2, "OUT"], [10, 100], [20, 100], [50, 90]), rec([0, "ENDSEC"]), rec([0, "EOF"]));
  const f = flatten(parseDxfStructure(nested));
  assert.equal(f.segs.length, 1); const [a, b] = f.segs[0].pts; // scaled 2x and moved 10 along x, then the whole thing turned 90 degrees and moved to 100,100
  near(a[0], 100); near(a[1], 110); near(b[0], 100); near(b[1], 206);
});
test("the sample drawings, when present, import without error and find the labelled fixtures", () => {
  const f = "/mnt/user-data/uploads/1c1d7633-ED003_F-01Fixture_Plan.dxf";
  if (!fs.existsSync(f)) return;
  const r = readBlueprint(fs.readFileSync(f, "utf8"));
  assert.ok(r.fixtures.length >= 40); assert.equal(r.units.chosen, "inches");
  assert.ok(r.fixtures.some((x) => x.label === "55'-3\" GROCERY SHELVING (66\" HIGH)" && Math.round(gondolaLengthIn(x.gondola)) === 663));
  const doc = blueprintFromImport(r, { name: "ED003", include: r.fixtures.map((x) => x.outlineId) });
  assert.ok(JSON.stringify(doc.underlay).length < 3_000_000);
});

console.log("editor");
const mk = () => {
  let plan = newFloorPlan({ name: "T", storeId: "s1" });
  plan = addGondola(plan, { id: "g1", label: "Aisle 1", lengthIn: 192, x: 0, y: 0 }).plan;      // 4 sections of 48
  plan = addGondola(plan, { id: "g2", label: "Aisle 2", lengthIn: 192, x: 0, y: 80 }).plan;
  plan = addGondola(plan, { id: "g3", label: "Side", lengthIn: 96, x: 300, y: 0, angle: 90 }).plan;
  return plan;
};
const refs = (g, ...idx) => idx.map((i) => ({ gondolaId: g, idx: i }));
test("section boxes follow the gondola's direction", () => {
  const plan = mk();
  assert.deepEqual(sectionRects(plan.gondolas[0]).map((r) => [r.x, r.y, r.w, r.h]), [[0, 0, 48, 24], [48, 0, 48, 24], [96, 0, 48, 24], [144, 0, 48, 24]]);
  assert.deepEqual(sectionRects(plan.gondolas[2]).map((r) => [r.x, r.y, r.w, r.h]), [[300, 0, 24, 48], [300, 48, 24, 48]]);
  assert.deepEqual(planBounds(plan, 0), { x0: 0, y0: 0, x1: 324, y1: 104 });
});
test("picked sections become spans, runs per gondola, and a block can continue onto the next gondola", () => {
  const plan = mk();
  assert.deepEqual(spansFromSections(plan, [...refs("g2", 0, 1), ...refs("g1", 2, 3, 0)]), [{ gondolaId: "g1", from: 0, to: 0 }, { gondolaId: "g1", from: 2, to: 3 }, { gondolaId: "g2", from: 0, to: 1 }]);
  const r = createBlock(plan, { name: "Cereal", refs: [...refs("g1", 2, 3), ...refs("g2", 0)] });
  assert.equal(r.ok, true); assert.equal(blockLengthIn(r.plan, r.block), 144); assert.ok(r.block.color);
});
test("a section belongs to one block: taking one that is used changes nothing and names the owner", () => {
  const a = createBlock(mk(), { name: "Cereal", refs: refs("g1", 0, 1) });
  const b = createBlock(a.plan, { name: "Soup", refs: refs("g1", 1, 2) });
  assert.equal(b.ok, false); assert.equal(b.error, "sections_taken"); assert.equal(b.conflicts[0].blockId, a.block.id); assert.equal(b.plan, a.plan);
  assert.equal(createBlock(a.plan, { name: "", refs: refs("g1", 3) }).error, "name_required"); assert.equal(createBlock(a.plan, { name: "X", refs: [] }).error, "no_sections");
});
test("blocks grow, shrink and disappear; planograms go with a deleted block", () => {
  let { plan, block } = createBlock(mk(), { name: "Cereal", refs: refs("g1", 0, 1) });
  plan = addSectionsToBlock(plan, block.id, refs("g1", 2)).plan; assert.equal(blockLengthIn(plan, plan.blocks[0]), 144);
  plan = removeSectionsFromBlock(plan, block.id, refs("g1", 1)).plan; assert.deepEqual(plan.blocks[0].spans.map((s) => [s.from, s.to]), [[0, 0], [2, 2]]);
  plan = addPlacement(plan, { blockId: block.id, name: "Cereal 4ft", widthIn: 48 }).plan;
  plan = deleteBlock(plan, block.id).plan; assert.equal(plan.blocks.length, 0); assert.equal(plan.placements.length, 0);
});
test("planogram placements: order, widths, leftover and overflow", () => {
  let { plan, block } = createBlock(mk(), { name: "Soup", refs: [...refs("g1", 0, 1, 2), ...refs("g2", 0)] }); // 192 in, wraps onto g2
  plan = addPlacement(plan, { blockId: block.id, name: "Soup A", widthIn: 100 }).plan; plan = addPlacement(plan, { blockId: block.id, name: "Soup B", widthIn: 60 }).plan;
  let st = blockStats(plan)[0]; assert.equal(st.lengthIn, 192); assert.equal(st.planogramIn, 160); assert.equal(st.leftoverIn, 32); assert.equal(st.fits, true); assert.equal(st.wraps, true);
  assert.equal(addPlacement(plan, { blockId: block.id, widthIn: 0 }).error, "width_required"); assert.equal(addPlacement(plan, { blockId: "nope", widthIn: 10 }).error, "unknown_block");
  plan = movePlacement(plan, plan.placements[1].id, -1).plan; assert.deepEqual(plan.placements.map((p) => p.name), ["Soup B", "Soup A"]);
  plan = updatePlacement(plan, plan.placements[0].id, { widthIn: 120 }).plan; st = blockStats(plan)[0]; assert.equal(st.overflowIn, 28); assert.equal(st.fits, false);
});
test("group totals: the selection's feet are fixed by the sections under it; coolers are counted apart from dry space", () => {
  let plan = mk(); plan = addGondola(plan, { id: "c1", label: "Dairy", kind: "cooler", sections: [30, 30, 30], x: 500, y: 0 }).plan;
  plan = createBlock(plan, { name: "Hot cereal", refs: refs("g1", 0, 1) }).plan; plan = createBlock(plan, { name: "Cold cereal", refs: refs("g1", 2, 3) }).plan;
  plan = createBlock(plan, { name: "Granola", level: "department", refs: refs("g2", 0) }).plan; plan = createBlock(plan, { name: "Milk", refs: refs("c1", 0, 1, 2) }).plan;
  const ids = plan.blocks.slice(0, 2).map((b) => b.id);
  const sel = selectionTotals(plan, ids); assert.equal(sel.totalIn, 192); assert.equal(sel.count, 2); assert.deepEqual(sel.byLevel, { category: 192 });
  const t = totalsByName(plan);
  assert.equal(t.rows.find((r) => r.name === "Milk").space, "cold"); assert.equal(t.rows.find((r) => r.name === "Hot cereal").space, "dry");
  assert.equal(t.totalIn, 192 + 192 + 96 + 90);
  assert.equal(t.unassignedIn, 192 - 48 + 96); // g2 minus the one section Granola has, plus the side gondola
});
test("blocks with one name share a colour", () => {
  let plan = createBlock(mk(), { name: "Pasta", refs: refs("g1", 0) }).plan; plan = createBlock(plan, { name: "pasta", refs: refs("g2", 0) }).plan;
  assert.equal(plan.blocks[0].color, plan.blocks[1].color);
});
test("gondolas can be added by hand, resized per section and removed with their blocks", () => {
  let plan = mk(); assert.equal(addGondola(plan, { label: "x" }).error, "length_required");
  plan = createBlock(plan, { name: "A", refs: refs("g3", 0, 1) }).plan; plan = addPlacement(plan, { blockId: plan.blocks[0].id, widthIn: 40 }).plan;
  plan = setSectionWidth(plan, "g1", 0, 36).plan; assert.equal(gondolaLengthIn(plan.gondolas[0]), 180);
  plan = removeGondola(plan, "g3").plan; assert.equal(plan.blocks.length, 0); assert.equal(plan.placements.length, 0);
  plan = moveGondola(plan, "g1", 10, -5).plan; assert.deepEqual([plan.gondolas[0].x, plan.gondolas[0].y], [10, -5]);
  plan = updateGondola(plan, "g1", { label: "Aisle 9", x: 120, y: "60", angle: "90", kind: "endcap", depthIn: 30 }).plan;
  assert.deepEqual([plan.gondolas[0].label, plan.gondolas[0].x, plan.gondolas[0].y, plan.gondolas[0].angle, plan.gondolas[0].kind, plan.gondolas[0].depthIn], ["Aisle 9", 120, 60, 90, "endcap", 30]);
  assert.equal(updateGondola(plan, "g1", { depthIn: 0 }).ok, false);
});
test("the underlay keeps walls and fixtures, drops notes, and round-trips to drawable paths", () => {
  const segs = [{ layer: "X$0$A-WALL", closed: false, pts: [[0, 0], [100.04, 0]] }, { layer: "X$0$FIXTURES", closed: true, pts: [[0, 0], [10, 0], [10, 5], [0, 5]] }, { layer: "A-ANNO-TEXT", closed: false, pts: [[0, 0], [1, 1]] }, { layer: "GRID-LINE", closed: false, pts: [[0, 0], [1, 1]] }];
  const u = compactUnderlay(segs); assert.deepEqual(u.layers, ["A-WALL", "FIXTURES"]);
  const paths = underlayPathData(u); assert.equal(paths[0].d, "M0 0L100 0"); assert.equal(paths[1].d, "M0 0L10 0L10 5L0 5Z");
  assert.equal(compactUnderlay(Array.from({ length: 50 }, (_, i) => ({ layer: "A-WALL", closed: false, pts: [[0, 0], [i + 1, 0]] })), { maxSegments: 10 }).items.length, 10);
});
test("the saved drawing keeps what is near the fixtures and drops the rest of the sheet", () => {
  const g = [makeGondola({ id: "a", lengthIn: 96, x: 0, y: 0 })];
  const segs = [{ layer: "A-WALL", closed: false, pts: [[-100, -50], [300, -50]] }, { layer: "A-WALL", closed: false, pts: [[90000, 90000], [90100, 90000]] }];
  assert.equal(clipToFixtures(segs, g).length, 1); assert.equal(clipToFixtures(segs, []).length, 2);
});
test("an import becomes a saved blueprint: only the confirmed fixtures, with the planner's corrections", () => {
  const r = readBlueprint(sampleDxf());
  const keep = r.fixtures.filter((f) => f.gondola.kind !== "cooler").map((f) => f.outlineId);
  const over = { [keep[0]]: { label: "Aisle 1", lengthIn: 120 } };
  const bp = blueprintFromImport(r, { name: "Store 12", storeId: "s12", include: keep, overrides: over });
  assert.equal(bp.gondolas.length, 2); assert.equal(bp.units, "inches"); assert.equal(bp.storeId, "s12");
  const g = bp.gondolas.find((x) => x.id === keep[0]); assert.equal(g.label, "Aisle 1"); assert.equal(gondolaLengthIn(g), 120);
  const plan = newFloorPlan({ name: "Spring", storeId: "s12", blueprint: bp }); assert.equal(plan.gondolas.length, 2); assert.equal(plan.blueprintId, bp.id);
  plan.gondolas[0].sections[0].widthIn = 1; assert.notEqual(bp.gondolas[0].sections[0].widthIn, 1); // the plan has its own copy
});
test("with several plans reaching their date, only the newest is Live for a store, the older ones show as Historical", () => {
  const plans = [{ id: "a", storeId: "s1", status: "approved", eventDate: "2026-06-01" }, { id: "b", storeId: "s1", status: "approved", eventDate: "2026-11-01" }, { id: "c", storeId: "s1", status: "approved", eventDate: "2027-03-01" }, { id: "d", storeId: "s2", status: "approved", eventDate: "2026-01-01" }];
  const r = resolveStatuses(plans, "2026-12-22");
  assert.deepEqual(r.map((p) => p.effectiveStatus), ["historical", "live", "approved", "live"]);
  assert.equal(resolveStatuses(plans, "2027-02-20")[2].effectiveStatus, "pending");
});

test("plans and blueprints are saved as a few columns plus one JSON column and read back unchanged", () => {
  let plan = mk(); plan = createBlock(plan, { name: "Cereal", refs: refs("g1", 0, 1) }).plan; plan.eventDate = "2027-03-01"; plan.entrance = { x: 5, y: 5 };
  const back = planFromRow({ ...planToRow(plan), created_by: "u1", updated_at: "t" });
  assert.deepEqual(back.blocks, plan.blocks); assert.deepEqual(back.gondolas, plan.gondolas); assert.equal(back.eventDate, "2027-03-01"); assert.deepEqual(back.entrance, { x: 5, y: 5 }); assert.equal(back.createdBy, "u1");
  assert.equal(planToRow(plan).data.name, undefined); assert.equal(planToRow(plan).data.status, undefined);
  const bp = blueprintFromImport(readBlueprint(sampleDxf()), { name: "Store 9", storeId: "s9" });
  const bb = blueprintFromRow(blueprintToRow(bp)); assert.equal(bb.name, "Store 9"); assert.equal(bb.storeId, "s9"); assert.deepEqual(bb.gondolas, bp.gondolas); assert.deepEqual(bb.underlay, bp.underlay);
});

test("a cooler planogram (.psa) gives its door count from the Segment records, with each door's shelves", () => {
  const psa = ["PROSPACE SCHEMATIC FILE", "; Version 2008.1.2", "Project,P,,0", "Planogram,2372 - 8D 7S 9W,,58,84,36", "Segment,,,0,29,0,0,0,0,0,0", "Segment,,,0,29,0,0,0,0,0,29", "Fixture,0,1,S1,1,27,4,1", "Fixture,0,2,S2,1,27,17,1", "Fixture,0,3,S3,30,27,4,1", "Fixture,0,4,Label,30,27,90,1"].join("\n");
  const r = parsePsaDoors(psa);
  assert.equal(r.doorCount, 2); assert.deepEqual(r.doors.map((d) => d.shelves), [2, 1]); assert.equal(r.widthMatchesDoors, true); assert.equal(r.strayFixtures, 1);
  assert.equal(parsePsaDoors("hello").error, "not_psa");
  const f = "/mnt/user-data/uploads/b2b0dd41-2372_-_8D7S9W.psa";
  if (fs.existsSync(f)) { const real = parsePsaDoors(fs.readFileSync(f, "utf8")); assert.equal(real.doorCount, 8); assert.equal(real.widthIn, 232); assert.equal(real.widthMatchesDoors, true); }
});

test("a small drawing in feet: units read from the header or guessed from size, loose lines joined in inches, unlabelled outlines named from nearby text", () => {
  const dxf = fs.readFileSync(new URL("./fixtures-small-grocery.dxf", import.meta.url), "utf8");
  for (const txt of [dxf, dxf.replace(/9\n\$INSUNITS\n70\n2\n/, "")]) {
    const r = readBlueprint(txt);
    assert.equal(r.units.chosen, "feet");
    assert.equal(r.fixtures.length + r.unmatchedOutlines.length, 15);
    assert.equal(r.fixtures.find((f) => f.label === "DAIRY AND EGGS").gondola.kind, "cooler");
    const dairy = r.fixtures.map((f) => r.outlines.find((o) => o.id === f.outlineId)).find((o, i) => r.fixtures[i].label === "DAIRY AND EGGS");
    assert.ok(dairy && Math.abs(Math.max(dairy.w, dairy.h) - 228) < 2); // 19 ft, not joined to its neighbour
    assert.ok(r.fixtures.find((f) => f.label === "MEAT AND DELI" && Math.abs(gondolaLengthIn(f.gondola) - 240) < 2));
  }
});

console.log(`\n${passed} passed`);
