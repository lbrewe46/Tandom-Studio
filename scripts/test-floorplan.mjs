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
  blockStats, selectionTotals, totalsByName, replicateGondola, setGondolaAngle, gondolaFootprint, gondolasOverlap, polysOverlap, gondolaFrame, ANGLES, analyzeSelection, heatMap, facingGondolas, refsForAisle, HEAT_MEASURES, resizeGondolaEnd, periodWindows, refsForGondola, refsForKind, refsForBlock, refsForRange, refsInBox, analysisToCsv, copyBlockFromPlan, blockSize, addGondola, moveGondola, updateGondola, setSectionWidth, removeGondola, compactUnderlay, underlayPathData, blueprintFromImport, newFloorPlan, clipToFixtures, resolveStatuses, parsePsaDoors, librarySummaries, sizeOptions, linkPlacements, linkReport, floorPlanWarnings, syncPlacementsFromLibrary, doorChecks, resizeNeeds, resizeRequestsAcrossPlans, emptyDoc, starterDoc, normalizeDoc, validateRule, addRule, updateRule, deleteRule, acceptSuggestions, setGroup, deleteGroup, copyRules, rulesToCsv, rulesFromCsv, applyUpload, freeSpans, planFit, firstFit, placePlanogram, unplacePlanogram, emptyFixtureDoc, starterFixtureDoc, validateFixture, addFixture, updateFixture, deleteFixture, acceptFixtureSuggestions, gondolaSpecFromFixture, fixtureFromGondola, fixtureDifferences, applyFixtureToGondola, entryLengthIn, gondolaBox, gondolaRuns, gondolaById, isDoubleSided, setGondolaSides, addEndCap, setGondolaLocked, rotateGondola, addSectionsToGondola, removeSectionsFromGondola, snapIn, buildMatrix, matrixCategories, neighboursOfBlock, wantedNeighbours, planToRow, planFromRow, blueprintToRow, blueprintFromRow } = fp;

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

console.log("link to planograms");
const lib = (extra = []) => [
  { id: "cer8", name: "Cereal 8ft", category: "Cereal", status: "live", eventDate: "2026-01-05", sections: [{ width: 48 }, { width: 48 }] },
  { id: "cer16", name: "Cereal 16ft", category: "Cereal", status: "wip", eventDate: "", sections: [{ width: 48 }, { width: 48 }, { width: 48 }, { width: 48 }] },
  { id: "cer12", name: "Cereal 12ft", category: "Cereal", status: "approved", eventDate: "2027-02-01", sections: [{ width: 48 }, { width: 48 }, { width: 48 }] },
  { id: "old", name: "Cereal old", category: "Cereal", status: "historical", sections: [{ width: 96 }] },
  { id: "milk", name: "Dairy 3 door", category: "Dairy", status: "live", sections: [{ width: 30 }, { width: 30 }, { width: 30 }] },
  { id: "milk4", name: "Dairy 4 door", category: "Dairy", status: "live", sections: [{ width: 30 }, { width: 30 }, { width: 30 }, { width: 30 }] }, ...extra];
test("library summaries carry width, door count and the effective status on the day", () => {
  const L = librarySummaries(lib(), { today: "2027-01-20" });
  const c12 = L.find((p) => p.id === "cer12"); assert.equal(c12.widthIn, 144); assert.equal(c12.doors, 3); assert.equal(c12.status, "pending"); // 3 weeks before 2027-02-01 is 01-11
  assert.equal(librarySummaries(lib(), { today: "2026-12-01" }).find((p) => p.id === "cer12").status, "approved");
});
test("size options: the category's sizes, nearest the wanted width first, retired ones left out", () => {
  const L = librarySummaries(lib(), { today: "2026-12-23" });
  assert.deepEqual(sizeOptions(L, "cereal", { targetIn: 150 }).map((p) => p.id), ["cer12", "cer16", "cer8"]);
  assert.ok(!sizeOptions(L, "cereal").some((p) => p.id === "old")); assert.ok(sizeOptions(L, "cereal", { includeHistorical: true }).some((p) => p.id === "old"));
});
test("a placement is checked against the library: resized, missing, retired, not ready for the plan's date", () => {
  let plan = createBlock(mk(), { name: "Cereal", refs: refs("g1", 0, 1) }).plan; const bid = plan.blocks[0].id;
  plan = addPlacement(plan, { blockId: bid, planogramId: "cer8", name: "Cereal 8ft", widthIn: 80 }).plan; // placed when it was 80 in wide, library now 96
  let r = linkPlacements(plan, librarySummaries(lib(), { today: "2026-12-23" }), { today: "2026-12-23" });
  assert.deepEqual(r[0].issues.map((i) => i.type), ["planogram_resized"]); near(r[0].issues[0].libraryIn, 96);
  plan = { ...plan, eventDate: "2027-03-01", placements: [{ ...plan.placements[0], planogramId: "cer16", widthIn: 192 }] };
  r = linkPlacements(plan, librarySummaries(lib(), { today: "2026-12-23" }), { today: "2026-12-23" });
  assert.ok(r[0].issues.some((i) => i.type === "planogram_not_ready" && i.planogramStatus === "wip"));
  plan = { ...plan, placements: [{ ...plan.placements[0], planogramId: "cer12", widthIn: 144 }] };
  assert.ok(!linkPlacements(plan, librarySummaries(lib(), { today: "2026-12-23" }), { today: "2026-12-23" })[0].issues.some((i) => i.type === "planogram_not_ready")); // approved for 02-01, before the plan's 03-01
  assert.deepEqual(linkPlacements({ ...plan, placements: [{ ...plan.placements[0], planogramId: "gone" }] }, [], {})[0].issues.map((i) => i.type), ["planogram_missing"]);
  assert.deepEqual(linkPlacements({ ...plan, placements: [{ ...plan.placements[0], planogramId: "old", widthIn: 96 }] }, librarySummaries(lib(), {}), {})[0].issues.map((i) => i.type), ["planogram_retired"]);
  assert.deepEqual(linkPlacements({ ...plan, placements: [{ ...plan.placements[0], planogramId: null, exists: false }] }, [], {})[0].issues.map((i) => i.type), ["to_be_drafted"]);
});
test("syncing pulls the library's width and section cuts into the placement; width then drives the block's feet", () => {
  let plan = createBlock(mk(), { name: "Cereal", refs: refs("g1", 0, 1, 2) }).plan; const bid = plan.blocks[0].id;
  plan = addPlacement(plan, { blockId: bid, planogramId: "cer8", name: "old name", widthIn: 80 }).plan;
  const L = librarySummaries(lib(), {}); const s = syncPlacementsFromLibrary(plan, L);
  assert.equal(s.changed, 1); assert.equal(s.plan.placements[0].widthIn, 96); assert.deepEqual(s.plan.placements[0].sectionWidthsIn, [48, 48]); assert.equal(s.plan.placements[0].name, "Cereal 8ft");
  assert.equal(syncPlacementsFromLibrary(s.plan, L).changed, 0);
  assert.equal(blockStats(s.plan)[0].planogramIn, 96); assert.equal(blockStats(s.plan)[0].leftoverIn, 48);
  const edited = updatePlacement(s.plan, s.plan.placements[0].id, { widthIn: 100 }).plan; assert.equal(edited.placements[0].sectionWidthsIn, undefined); // a typed width no longer matches the cuts
});
test("section cuts from the library feed the existing section mismatch check", () => {
  let plan = createBlock(mk(), { name: "Cereal", refs: refs("g1", 0, 1) }).plan;
  plan = addPlacement(plan, { blockId: plan.blocks[0].id, planogramId: "x", name: "x", widthIn: 96, sectionWidthsIn: [48, 48] }).plan; assert.ok(!validateFloorPlan(plan).some((i) => i.type === "section_mismatch"));
  plan = setSectionWidth(plan, "g1", 1, 36).plan; // physical section is now 36, the planogram section is still 48
  assert.ok(validateFloorPlan(plan).some((i) => i.type === "section_mismatch"));
});
test("resize needs: a longer block wants a longer planogram, a shorter block a shorter one; to-be-drafted when no library size fits", () => {
  let plan = createBlock(mk(), { name: "Cereal", refs: refs("g1", 0, 1, 2, 3) }).plan; // 16 ft
  plan = addPlacement(plan, { blockId: plan.blocks[0].id, planogramId: "cer8", name: "Cereal 8ft", widthIn: 96 }).plan;
  const L = librarySummaries(lib(), {});
  let n = resizeNeeds(plan, L); assert.equal(n.length, 1); assert.equal(n[0].reason, "block_longer"); assert.equal(n[0].toIn, 192); assert.equal(n[0].exactSizeExists, true); assert.equal(n[0].options[0].id, "cer16");
  plan = removeSectionsFromBlock(plan, plan.blocks[0].id, refs("g1", 2, 3)).plan; // 8 ft again
  assert.equal(resizeNeeds(plan, L).length, 0);
  plan = removeSectionsFromBlock(plan, plan.blocks[0].id, refs("g1", 1)).plan; // 4 ft block, 8 ft planogram
  n = resizeNeeds(plan, L); assert.equal(n[0].reason, "block_shorter"); assert.equal(n[0].toIn, 48); assert.equal(n[0].toBeDrafted, true);
});
test("cooler doors: the planogram's door count has to equal the doors under it", () => {
  let plan = addGondola(mk(), { id: "c1", label: "Dairy", kind: "cooler", sections: [30, 30, 30, 30], x: 500, y: 0 }).plan;
  plan = createBlock(plan, { name: "Dairy", refs: refs("c1", 0, 1, 2, 3) }).plan; const bid = plan.blocks[0].id;
  const L = librarySummaries(lib([{ id: "wide3", name: "Dairy 3 wide doors", category: "Dairy", status: "live", sections: [{ width: 40 }, { width: 40 }, { width: 40 }] }]), {});
  let p1 = addPlacement(plan, { blockId: bid, planogramId: "milk4", name: "Dairy 4 door", widthIn: 120 }).plan;
  assert.equal(doorChecks(p1, L).length, 0);
  let p2 = addPlacement(plan, { blockId: bid, planogramId: "wide3", name: "Dairy 3 wide doors", widthIn: 120 }).plan; // 3 doors of 40 in on 4 doors of 30 in
  assert.deepEqual(doorChecks(p2, L).map((i) => [i.type, i.planogramDoors, i.blockDoors]), [["door_count_mismatch", 3, 4]]);
  assert.equal(doorChecks(mk(), L).length, 0); // dry gondolas are not checked this way
  const rep = linkReport(p2, lib([{ id: "wide3", name: "x", category: "Dairy", status: "live", sections: [{ width: 40 }, { width: 40 }, { width: 40 }] }]), { today: "2026-12-23" });
  assert.equal(rep.counts.door_count_mismatch, 1); assert.equal(rep.linked, 1); assert.equal(rep.total, 1);
});

test("resize requests across plans: grouped by planogram and size, earliest event date first, retired plans left out", () => {
  const build = (id, name, date, status, placedId, placedIn) => {
    let plan = createBlock(mk(), { name: "Cereal", refs: refs("g1", 0, 1, 2, 3) }).plan; // 16 ft block
    plan = addPlacement(plan, { blockId: plan.blocks[0].id, planogramId: placedId, name: "Cereal 8ft", widthIn: placedIn }).plan;
    return { ...plan, id, name, storeId: "s" + id, status, eventDate: date };
  };
  const plans = [build("1", "Store 1", "2027-04-01", "wip", "cer8", 96), build("2", "Store 2", "2027-03-01", "approved", "cer8", 96), build("3", "Store 3", "2027-02-01", "historical", "cer8", 96), build("4", "Store 4", "2027-05-01", "wip", "cer16", 192)];
  const r = resizeRequestsAcrossPlans(plans, lib(), { today: "2026-12-23" });
  assert.equal(r.length, 1); assert.equal(r[0].planogramId, "cer8"); assert.equal(r[0].toIn, 192); assert.equal(r[0].toBeDrafted, false);
  assert.deepEqual(r[0].plans.map((p) => p.planId), ["1", "2"]); assert.equal(r[0].earliestDate, "2027-03-01");
  const none = lib().filter((p) => p.id !== "cer16"); // no 16 ft planogram in the library: the same request is a new size to draft
  assert.equal(resizeRequestsAcrossPlans(plans.slice(0, 2), none, { today: "2026-12-23" })[0].toBeDrafted, true);
});

console.log("adjacency rules editor");
const ctx = { by: "u1", now: "2026-12-23T00:00:00Z" };
test("rules are validated: both sides, not the same, a real strength and scope, a level id below retailer, no duplicates", () => {
  const ok = { a: "Cereal", b: "Milk", strength: "prefer", scope: "same_run" };
  assert.equal(validateRule(ok, []).ok, true);
  assert.equal(validateRule({ ...ok, b: "" }, []).error, "both_sides_required"); assert.equal(validateRule({ ...ok, b: "cereal" }, []).error, "same_category");
  assert.equal(validateRule({ ...ok, strength: "love" }, []).error, "bad_strength"); assert.equal(validateRule({ ...ok, scope: "far" }, []).error, "bad_scope");
  assert.equal(validateRule({ ...ok, level: "format" }, []).error, "level_id_required"); assert.equal(validateRule({ ...ok, level: "format", levelId: "Convenience" }, []).ok, true);
  assert.equal(validateRule({ ...ok, a: "Milk", b: "Cereal" }, [{ ...ok, id: "x", level: "retailer" }]).error, "duplicate"); // order does not matter
  assert.equal(validateRule({ ...ok, a: "Milk", b: "Cereal" }, [{ ...ok, id: "x" }], "x").ok, true); // editing the rule itself
});
test("add, change and delete a rule; every change is written to the history, newest first", () => {
  let d = emptyDoc(); let r = addRule(d, { a: "Cereal", b: "Milk", strength: "prefer", scope: "same_run", note: "breakfast" }, ctx); assert.ok(r.ok); d = r.doc;
  assert.equal(d.rules.length, 1); assert.equal(d.rules[0].suggested, false);
  const u = updateRule(d, d.rules[0].id, { strength: "strongly_prefer" }, ctx); d = u.doc; assert.equal(d.rules[0].strength, "strongly_prefer");
  assert.equal(addRule(d, { a: "Milk", b: "Cereal", strength: "prefer", scope: "same_run" }, ctx).error, "duplicate");
  d = deleteRule(d, d.rules[0].id, ctx).doc; assert.equal(d.rules.length, 0);
  assert.deepEqual(d.history.map((h) => h.action), ["delete", "update", "add"]); assert.equal(d.history[0].by, "u1");
  assert.equal(deleteRule(d, "nope", ctx).error, "unknown_rule");
});
test("starter suggestions stay marked until accepted; editing a suggestion accepts it", () => {
  let d = starterDoc(); assert.ok(d.rules.length > 20 && d.rules.every((r) => r.suggested));
  const first = d.rules[0].id; d = updateRule(d, first, { note: "mine" }, ctx).doc; assert.equal(d.rules.find((r) => r.id === first).suggested, false);
  const acc = acceptSuggestions(d, null, ctx); assert.ok(acc.changed > 20); assert.ok(acc.doc.rules.every((r) => !r.suggested)); assert.equal(acceptSuggestions(acc.doc, null, ctx).changed, 0);
});
test("groups: added, changed, and not removable while a rule uses them", () => {
  let d = emptyDoc(); d = setGroup(d, "Breakfast Items", ["Cereal", "Granola", "Cereal"], ctx).doc; assert.deepEqual(d.groups.breakfast_items, ["Cereal", "Granola"]);
  assert.equal(setGroup(d, "x", [], ctx).error, "group_empty"); assert.equal(setGroup(d, " ", ["a"], ctx).error, "group_name_required");
  d = addRule(d, { a: "group:breakfast_items", b: "Milk", strength: "prefer", scope: "same_department" }, ctx).doc;
  assert.equal(deleteGroup(d, "breakfast_items", ctx).error, "group_in_use");
  d = deleteRule(d, d.rules[0].id, ctx).doc; assert.equal(deleteGroup(d, "breakfast_items", ctx).ok, true);
});
test("copy the rules of one level to another; rules already there are left alone", () => {
  let d = emptyDoc();
  d = addRule(d, { a: "Cereal", b: "Milk", strength: "prefer", scope: "same_run", level: "format", levelId: "Large" }, ctx).doc;
  d = addRule(d, { a: "Chips", b: "Soda", strength: "prefer", scope: "same_run", level: "format", levelId: "Large" }, ctx).doc;
  d = addRule(d, { a: "Chips", b: "Soda", strength: "keep_apart", scope: "same_run", level: "store", levelId: "S1" }, ctx).doc;
  const c = copyRules(d, { level: "format", levelId: "Large" }, { level: "store", levelId: "S1" }, ctx); assert.equal(c.copied, 1);
  assert.equal(c.doc.rules.filter((r) => r.level === "store" && r.levelId === "S1").length, 2);
  assert.equal(c.doc.rules.find((r) => r.level === "store" && r.a === "Chips").strength, "keep_apart"); // the store's own rule is kept
  assert.equal(copyRules(c.doc, { level: "format", levelId: "Large" }, { level: "store", levelId: "S1" }, ctx).copied, 0);
});
test("the store's own level wins over the format and retailer defaults", () => {
  let d = emptyDoc();
  d = addRule(d, { a: "Chips", b: "Soda", strength: "prefer", scope: "same_run" }, ctx).doc;
  d = addRule(d, { a: "Chips", b: "Soda", strength: "keep_apart", scope: "same_run", level: "store", levelId: "S1" }, ctx).doc;
  assert.equal(effectiveRules(d.rules, { storeId: "S1" })[0].strength, "keep_apart"); assert.equal(effectiveRules(d.rules, { storeId: "S2" })[0].strength, "prefer");
});
test("spreadsheet in and out: round trip, friendly strength and scope words, bad rows reported with their row number", () => {
  let d = emptyDoc(); d = addRule(d, { a: "Cereal", b: "Milk, whole", strength: "prefer", scope: "same_run", note: 'say "hi"' }, ctx).doc;
  const back = rulesFromCsv(rulesToCsv(d.rules)); assert.equal(back.errors.length, 0); assert.equal(back.rules[0].b, "Milk, whole"); assert.equal(back.rules[0].note, 'say "hi"');
  const csv = ["Category A,Category B,Strength,Scope,Level,Level id,Note", "Pasta,Pasta Sauce,Strongly prefer next to,same run,,,", "Chips,Chips,prefer,same_run", "Soda,Water,adore,same_run", "Rice,Beans,keep apart,facing,format,Large,", "Tea,Coffee,prefer,sideways"].join("\n");
  const r = rulesFromCsv(csv); assert.equal(r.rules.length, 2); assert.equal(r.rules[0].strength, "strongly_prefer"); assert.equal(r.rules[0].scope, "same_run"); assert.equal(r.rules[1].scope, "facing");
  assert.deepEqual(r.errors.map((e) => [e.row, e.error]), [[3, "same_category"], [4, "bad_strength"], [6, "bad_scope"]]);
  const merged = applyUpload(emptyDoc(), r.rules, ctx); assert.deepEqual([merged.added, merged.changed], [2, 0]); assert.equal(merged.doc.history[0].action, "upload");
  const again = applyUpload(merged.doc, [{ ...r.rules[0], strength: "prefer" }], ctx); assert.deepEqual([again.added, again.changed], [0, 1]);
});
test("matrix: the strength in force for each pair, through groups too", () => {
  let d = emptyDoc(); d = setGroup(d, "bf", ["Cereal", "Granola"], ctx).doc;
  d = addRule(d, { a: "group:bf", b: "Milk", strength: "prefer", scope: "same_run" }, ctx).doc; d = addRule(d, { a: "Soda", b: "Milk", strength: "keep_apart", scope: "same_run" }, ctx).doc;
  const cats = matrixCategories(d); assert.deepEqual(cats, ["Cereal", "Granola", "Milk", "Soda"]);
  const m = buildMatrix(d.rules, d.groups, cats, "same_run");
  assert.equal(m["Cereal|Milk"].strength, "prefer"); assert.equal(m["Cereal|Milk"].viaGroup, true); assert.equal(m["Granola|Milk"].strength, "prefer"); assert.equal(m["Milk|Soda"].strength, "keep_apart"); assert.equal(m["Cereal|Soda"], undefined);
  assert.equal(Object.keys(buildMatrix(d.rules, d.groups, cats, "facing")).length, 0);
});
test("while placing: each neighbour of a block is judged by the rules, against first; wanted neighbours listed", () => {
  let plan = mk(); plan = createBlock(plan, { name: "Cereal", refs: refs("g1", 0, 1) }).plan; plan = createBlock(plan, { name: "Soda", refs: refs("g1", 2) }).plan; plan = createBlock(plan, { name: "Candy", refs: refs("g1", 3) }).plan;
  let d = emptyDoc(); d = addRule(d, { a: "Cereal", b: "Soda", strength: "keep_apart", scope: "same_run", note: "no reason" }, ctx).doc; d = addRule(d, { a: "Cereal", b: "Milk", strength: "prefer", scope: "same_run" }, ctx).doc;
  const cerealId = plan.blocks[0].id; const n = neighboursOfBlock(plan, cerealId, d.rules, d.groups);
  assert.deepEqual(n.map((x) => [x.name, x.verdict]), [["Soda", "against"]]); assert.equal(n[0].note, "no reason");
  const sodaId = plan.blocks[1].id; assert.deepEqual(neighboursOfBlock(plan, sodaId, d.rules, d.groups).map((x) => [x.name, x.verdict]), [["Cereal", "against"], ["Candy", "no_rule"]]);
  assert.deepEqual(wantedNeighbours(d.rules, d.groups, "Cereal").map((x) => x.category), ["Milk"]);
});

console.log("gondola tools");
const gp = () => { let p = newFloorPlan({ name: "G" }); p = addGondola(p, { id: "gx", label: "Aisle", lengthIn: 96, sectionIn: 48, x: 100, y: 200 }).plan; return p; };
test("a locked gondola cannot be moved, turned, resized or deleted until unlocked; names still change", () => {
  let p = setGondolaLocked(gp(), "gx", true).plan;
  for (const r of [moveGondola(p, "gx", 10, 0), rotateGondola(p, "gx"), updateGondola(p, "gx", { x: 5 }), updateGondola(p, "gx", { depthIn: 30 }), setSectionWidth(p, "gx", 0, 40), addSectionsToGondola(p, "gx", { count: 1 }), removeSectionsFromGondola(p, "gx", 1), removeGondola(p, "gx")]) { assert.equal(r.ok, false); assert.equal(r.error, "gondola_locked"); }
  assert.equal(updateGondola(p, "gx", { label: "Renamed", x: 100 }).ok, true); // an unchanged x is not a move
  assert.equal(updateGondola(p, "gx", { label: "Renamed" }).plan.gondolas[0].label, "Renamed");
  p = setGondolaLocked(p, "gx", false).plan; assert.equal(moveGondola(p, "gx", 10, 5).plan.gondolas[0].x, 110);
  assert.equal(setGondolaLocked(p, "nope", true).error, "unknown_gondola");
});
test("everything that comes from a blueprint import starts locked, hand drawn gondolas do not", () => {
  const bp = blueprintFromImport({ units: { chosen: "inches" }, fixtures: [{ outlineId: "o1", gondola: makeGondola({ id: "o1", lengthIn: 96, x: 0, y: 0 }) }], unmatchedOutlines: [{ id: "o2", x0: 200, y0: 0, x1: 296, y1: 24, w: 96, h: 24 }], underlay: [] }, { name: "x", include: ["o1", "o2"] });
  assert.ok(bp.gondolas.length === 2 && bp.gondolas.every((g) => g.locked));
  assert.equal(gp().gondolas[0].locked, undefined);
  assert.ok(newFloorPlan({ name: "p", blueprint: bp }).gondolas.every((g) => g.locked));
});
test("turning a gondola keeps its middle where it was", () => {
  const p = rotateGondola(gp(), "gx").plan; const g = p.gondolas[0]; assert.equal(g.angle, 90);
  const b = gondolaBox(g); assert.deepEqual([(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2], [148, 212]); assert.deepEqual([b.x1 - b.x0, b.y1 - b.y0], [24, 96]);
  assert.equal(rotateGondola(p, "gx").plan.gondolas[0].angle, 0);
});
test("sections can be added to the end and removed from it, but not while a block covers them or the last one", () => {
  let p = addSectionsToGondola(gp(), "gx", { count: 2, widthIn: 36 }).plan; const g = p.gondolas[0];
  assert.deepEqual(g.sections.map((s) => s.widthIn), [48, 48, 36, 36]); assert.equal(new Set(g.sections.map((s) => s.id)).size, 4);
  assert.equal(addSectionsToGondola(p, "gx", { count: 0 }).error, "width_required");
  p = createBlock(p, { name: "Cereal", refs: refs("gx", 0, 2) }).plan;
  assert.equal(removeSectionsFromGondola(p, "gx", 2).error, "sections_in_use"); // the block covers sections 1 to 3
  assert.equal(removeSectionsFromGondola(p, "gx", 1).ok, true); // the last one is free
  p = deleteBlock(p, p.blocks[0].id).plan; assert.deepEqual(removeSectionsFromGondola(p, "gx", 2).plan.gondolas[0].sections.length, 2);
  assert.equal(removeSectionsFromGondola(p, "gx", 4).error, "keep_one_section");
  let q = createBlock(gp(), { name: "Milk", refs: refs("gx", 0) }).plan; q = addSectionsToGondola(q, "gx", { count: 2 }).plan;
  assert.equal(removeSectionsFromGondola(q, "gx", 2).ok, true); // the block only covers the first section
});
test("snap rounds to the grid", () => { assert.equal(snapIn(14), 12); assert.equal(snapIn(15), 18); assert.equal(snapIn(-4, 12), 0); });

console.log("gondola sides and end caps");
const dp = () => { let p = newFloorPlan({ name: "D" }); p = addGondola(p, { id: "gd", label: "Aisle", lengthIn: 96, sectionIn: 48, depthIn: 24, x: 0, y: 0, doubleSided: true }).plan; return p; };
test("a double-sided gondola has two sides, each with its own sections, sharing the depth", () => {
  const p = dp(); const runs = gondolaRuns(p); assert.deepEqual(runs.map((r) => r.id), ["gd", "gd~B"]);
  assert.deepEqual(runs.map((r) => r.depthIn), [12, 12]); assert.deepEqual([runs[0].y, runs[1].y], [0, 12]);
  assert.equal(isDoubleSided(p.gondolas[0]), true); assert.equal(gondolaById(p, "gd~B").sections.length, 2); assert.equal(gondolaById(p, "gd").depthIn, 12);
  assert.equal(new Set(runs.flatMap((r) => r.sections.map((x) => x.id))).size, 4);
  const q = addGondola(newFloorPlan({ name: "S" }), { id: "gs", lengthIn: 96, depthIn: 24 }).plan; assert.equal(gondolaById(q, "gs~B"), null); assert.equal(gondolaById(q, "gs").depthIn, 24); // single-sided is unchanged
  const v = addGondola(newFloorPlan({ name: "V" }), { id: "gv", lengthIn: 96, depthIn: 24, angle: 90, x: 10, y: 20, doubleSided: true }).plan;
  assert.deepEqual([gondolaById(v, "gv~B").x, gondolaById(v, "gv~B").y], [22, 20]);
});
test("blocks sit on one side; both sides count in the totals and in the unassigned check", () => {
  let p = dp(); p = createBlock(p, { name: "Cereal", refs: refs("gd", 0, 1) }).plan; p = createBlock(p, { name: "Pasta", refs: refs("gd~B", 0) }).plan;
  assert.equal(p.blocks.length, 2); assert.deepEqual(p.blocks.map((b) => b.spans[0].gondolaId), ["gd", "gd~B"]);
  assert.equal(createBlock(p, { name: "Dup", refs: refs("gd~B", 0) }).error, "sections_taken"); // a section is owned once, per side
  const t = totalsByName(p); assert.equal(t.totalIn, 192); assert.equal(t.unassignedIn, 48);
  assert.equal(validateFloorPlan(p).find((i) => i.type === "unassigned_sections").gondolaId, "gd~B");
});
test("the two sides of one gondola are 'back to back', not 'facing'", () => {
  let p = dp(); p = createBlock(p, { name: "Cereal", refs: refs("gd", 0, 1) }).plan; p = createBlock(p, { name: "Milk", refs: refs("gd~B", 0, 1) }).plan;
  const n = blockNeighbors(p); assert.deepEqual(n.map((x) => x.scope), ["back_to_back"]);
  let r = addGondola(p, { id: "g2", lengthIn: 96, x: 0, y: 60, depthIn: 24 }).plan; r = createBlock(r, { name: "Soda", refs: refs("g2", 0, 1) }).plan;
  assert.deepEqual(blockNeighbors(r).map((x) => x.scope).sort(), ["back_to_back", "facing"]);
});
test("an end cap is a neighbour of the block on the end it closes", () => {
  let p = dp(); p = createBlock(p, { name: "Cereal", refs: refs("gd", 0) }).plan; p = createBlock(p, { name: "Granola", refs: refs("gd", 1) }).plan;
  const cap = addEndCap(p, "gd", { end: "far" }); assert.ok(cap.ok); p = cap.plan;
  assert.equal(cap.gondola.kind, "endcap"); assert.equal(cap.gondola.angle, 90);
  const capId = cap.gondola.id; p = createBlock(p, { name: "Promo", refs: refs(capId, 0) }).plan;
  const names = new Map(p.blocks.map((b) => [b.id, b.name]));
  const pairs = blockNeighbors(p).map((x) => [names.get(x.a), names.get(x.b)].sort().join("+")).sort();
  assert.deepEqual(pairs, ["Cereal+Granola", "Granola+Promo"]); // the cap closes the far end, which is Granola, not Cereal
  const near = addEndCap(dp(), "gd", { end: "near" }); assert.ok(gondolaBox(near.gondola).x1 <= 0.001);
});
test("an end cap on a turned gondola is a neighbour of the block on the end it closes", () => {
  let p = addGondola({ gondolas: [], blocks: [], placements: [] }, { id: "ta", lengthIn: 96, sectionIn: 48, depthIn: 24, x: 0, y: 0, angle: 45 }).plan;
  p = createBlock(p, { name: "Cereal", refs: refs("ta", 0) }).plan; p = createBlock(p, { name: "Granola", refs: refs("ta", 1) }).plan;
  const cap = addEndCap(p, "ta", { end: "far" }); assert.ok(cap.ok); p = cap.plan;
  p = createBlock(p, { name: "Promo", refs: refs(cap.gondola.id, 0) }).plan;
  const names = new Map(p.blocks.map((b) => [b.id, b.name]));
  assert.deepEqual(blockNeighbors(p).map((x) => [names.get(x.a), names.get(x.b)].sort().join("+")).sort(), ["Cereal+Granola", "Granola+Promo"]);
});
test("sides can be switched on and off; off is refused while a block sits on side B; deleting removes both sides' blocks", () => {
  let p = addGondola(newFloorPlan({ name: "T" }), { id: "g1", lengthIn: 96, sectionIn: 48 }).plan;
  p = setGondolaSides(p, "g1", true).plan; assert.deepEqual(p.gondolas[0].sectionsB.map((s) => s.widthIn), [48, 48]);
  p = createBlock(p, { name: "A", refs: refs("g1", 0) }).plan; p = createBlock(p, { name: "B", refs: refs("g1~B", 1) }).plan;
  assert.equal(setGondolaSides(p, "g1", false).error, "sections_in_use");
  const gone = removeGondola(p, "g1").plan; assert.equal(gone.blocks.length, 0);
  p = deleteBlock(p, p.blocks[1].id).plan; const single = setGondolaSides(p, "g1", false).plan; assert.equal(isDoubleSided(single.gondolas[0]), false);
  assert.equal(setGondolaLocked(p, "g1", true).ok, true); assert.equal(setGondolaSides(setGondolaLocked(p, "g1", true).plan, "g1", false).error, "gondola_locked");
});
test("sections on side B are added, removed and resized on their own", () => {
  let p = dp();
  p = addSectionsToGondola(p, "gd~B", { count: 1, widthIn: 36 }).plan; assert.deepEqual(p.gondolas[0].sectionsB.map((s) => s.widthIn), [48, 48, 36]); assert.equal(p.gondolas[0].sections.length, 2);
  assert.equal(new Set(p.gondolas[0].sectionsB.map((s) => s.id)).size, 3);
  p = setSectionWidth(p, "gd~B", 0, 40).plan; assert.equal(p.gondolas[0].sectionsB[0].widthIn, 40); assert.equal(p.gondolas[0].sections[0].widthIn, 48);
  p = createBlock(p, { name: "X", refs: refs("gd~B", 2) }).plan; assert.equal(removeSectionsFromGondola(p, "gd~B", 1).error, "sections_in_use");
  assert.equal(removeSectionsFromGondola(p, "gd", 1).ok, true);
});
test("a plan saved before sides existed loads and behaves the same (no side B)", () => {
  const old = { gondolas: [{ id: "g1", x: 0, y: 0, angle: 0, depthIn: 24, heightIn: 66, kind: "gondola", sections: [{ id: "g1-s1", widthIn: 48 }] }], blocks: [], placements: [] };
  assert.deepEqual(gondolaRuns(old).map((r) => r.id), ["g1"]); assert.equal(gondolaById(old, "g1").depthIn, 24);
});

console.log("fixture library");
const fctx = { by: "u1", now: "2026-12-23T00:00:00Z" };
const gondolaEntry = { name: "Gondola 4 x 4 ft", kind: "gondola", sectionWidthIn: 48, sections: 4, depthIn: 24, heightIn: 66, doubleSided: true };
test("an entry needs a name, a real kind, widths, depth and height; names are unique", () => {
  assert.equal(validateFixture(gondolaEntry, []).ok, true);
  assert.equal(validateFixture({ ...gondolaEntry, name: " " }, []).error, "name_required"); assert.equal(validateFixture({ ...gondolaEntry, kind: "sofa" }, []).error, "bad_kind");
  assert.equal(validateFixture({ ...gondolaEntry, sectionWidthIn: 0 }, []).error, "width_required"); assert.equal(validateFixture({ ...gondolaEntry, sections: 0 }, []).error, "sections_required");
  assert.equal(validateFixture({ ...gondolaEntry, depthIn: 0 }, []).error, "depth_required"); assert.equal(validateFixture({ ...gondolaEntry, heightIn: -1 }, []).error, "height_required");
  assert.equal(validateFixture(gondolaEntry, [{ id: "x", name: "gondola 4 X 4 FT" }]).error, "name_taken");
  assert.equal(validateFixture({ ...gondolaEntry, sections: undefined, sectionWidthIn: undefined, sectionWidths: [30, 36, 30] }, []).ok, true);
});
test("add, change and delete entries, with a history; the starter set stays marked until accepted", () => {
  let d = emptyFixtureDoc(); const a = addFixture(d, gondolaEntry, fctx); assert.ok(a.ok); d = a.doc;
  assert.equal(addFixture(d, gondolaEntry, fctx).error, "name_taken");
  const u = updateFixture(d, a.fixture.id, { sections: 6 }, fctx); assert.equal(entryLengthIn(u.fixture), 288); d = u.doc;
  const w = updateFixture(d, a.fixture.id, { sectionWidths: [30, 30, 36] }, fctx); assert.equal(entryLengthIn(w.fixture), 96); assert.equal(w.fixture.sections, undefined);
  assert.equal(updateFixture(d, "nope", {}, fctx).error, "unknown_fixture");
  d = deleteFixture(d, a.fixture.id, fctx).doc; assert.equal(d.fixtures.length, 0);
  assert.deepEqual(d.history.map((h) => h.action), ["delete", "update", "add"]); // newest first
  const st = starterFixtureDoc(); assert.ok(st.fixtures.length >= 5 && st.fixtures.every((f) => f.suggested && validateFixture(f, []).ok));
  const acc = acceptFixtureSuggestions(st, fctx); assert.ok(acc.doc.fixtures.every((f) => !f.suggested));
});
test("placing an entry makes a gondola with the entry's sections, depth, height, sides and a link back", () => {
  const e = addFixture(emptyFixtureDoc(), { ...gondolaEntry, name: "Mixed doors", kind: "cooler", sections: undefined, sectionWidthIn: undefined, sectionWidths: [29, 30, 30.5], depthIn: 36, heightIn: 78, doubleSided: false }, fctx).fixture;
  let p = addGondola(newFloorPlan({ name: "F" }), gondolaSpecFromFixture(e, { x: 100, y: 50, label: "" })).plan; const g = p.gondolas[0];
  assert.deepEqual(g.sections.map((s) => s.widthIn), [29, 30, 30.5]); assert.deepEqual([g.kind, g.depthIn, g.heightIn, g.fixtureId, g.x, g.y, g.label], ["cooler", 36, 78, e.id, 100, 50, "Mixed doors"]);
  assert.equal(g.sectionsB, undefined);
  const d = addFixture(emptyFixtureDoc(), gondolaEntry, fctx).fixture; const two = addGondola(newFloorPlan({ name: "F" }), gondolaSpecFromFixture(d)).plan.gondolas[0];
  assert.equal(two.sections.length, 4); assert.equal(two.sectionsB.length, 4);
});
test("a gondola on the floor can be saved as an entry (equal widths stay a count, unequal ones a list)", () => {
  let p = addGondola(newFloorPlan({ name: "F" }), { id: "g1", label: "Aisle 7", lengthIn: 192, sectionIn: 48, depthIn: 30, heightIn: 72, doubleSided: true }).plan;
  const e = fixtureFromGondola(p.gondolas[0]); assert.deepEqual([e.name, e.sections, e.sectionWidthIn, e.depthIn, e.heightIn, e.doubleSided], ["Aisle 7", 4, 48, 30, 72, true]);
  assert.equal(validateFixture(e, []).ok, true);
  const odd = fixtureFromGondola({ label: "Odd", sections: [{ widthIn: 69 }, { widthIn: 97.2 }], depthIn: 24, heightIn: 66 }); assert.deepEqual(odd.sectionWidths, [69, 97.2]); assert.equal(odd.doubleSided, false);
});
test("a placed gondola shows how it differs from its entry; applying the entry is refused when locked or when blocks would be cut off", () => {
  const e = addFixture(emptyFixtureDoc(), gondolaEntry, fctx).fixture;
  let p = addGondola(newFloorPlan({ name: "F" }), gondolaSpecFromFixture(e)).plan; const id = p.gondolas[0].id;
  assert.deepEqual(fixtureDifferences(p.gondolas[0], e), []);
  assert.deepEqual(fixtureDifferences(p.gondolas[0], { ...e, heightIn: 72, sections: 5 }).map((d) => d.type), ["sections", "height"]);
  assert.deepEqual(fixtureDifferences(p.gondolas[0], null), [{ type: "fixture_missing" }]);
  const bigger = { ...e, sections: 6, heightIn: 72 };
  const ok = applyFixtureToGondola(p, id, bigger); assert.ok(ok.ok); assert.equal(ok.plan.gondolas[0].sections.length, 6); assert.equal(ok.plan.gondolas[0].sectionsB.length, 6); assert.equal(ok.plan.gondolas[0].heightIn, 72);
  assert.equal(new Set(ok.plan.gondolas[0].sections.map((s) => s.id)).size, 6);
  const q = createBlock(p, { name: "Cereal", refs: refs(id, 3) }).plan; const smaller = { ...e, sections: 2 };
  assert.equal(applyFixtureToGondola(q, id, smaller).error, "sections_in_use");
  assert.equal(applyFixtureToGondola(setGondolaLocked(p, id, true).plan, id, bigger).error, "gondola_locked");
  const one = applyFixtureToGondola(p, id, { ...e, doubleSided: false }); assert.equal(one.plan.gondolas[0].sectionsB, undefined);
  const r = createBlock(p, { name: "Milk", refs: refs(id + "~B", 0) }).plan; assert.equal(applyFixtureToGondola(r, id, { ...e, doubleSided: false }).error, "sections_in_use");
});

console.log("placing planograms on fixtures");
const pg = (o = {}) => ({ id: "pg1", name: "Cereal 8ft", category: "Cereal", status: "live", widthIn: 96, sectionWidthsIn: [48, 48], doors: 2, ...o });
test("free stretches are listed per side", () => {
  let p = dp(); p = createBlock(p, { name: "X", refs: refs("gd", 0) }).plan;
  assert.deepEqual(freeSpans(p).map((f) => [f.runId, f.from, f.to, f.widthIn]), [["gd", 1, 1, 48], ["gd~B", 0, 1, 96]]);
});
test("a planogram covers just enough free sections; the block is named after its category and the planogram sits on it", () => {
  const p = dp(); const r = placePlanogram(p, pg(), { runId: "gd" }); assert.ok(r.ok);
  assert.deepEqual(r.block.spans, [{ gondolaId: "gd", from: 0, to: 1 }]); assert.equal(r.block.name, "Cereal");
  assert.deepEqual([r.placement.planogramId, r.placement.widthIn, r.placement.blockId], ["pg1", 96, r.block.id]);
  const six = placePlanogram(dp(), pg({ widthIn: 60, sectionWidthsIn: [60], doors: 1 }), { runId: "gd~B" }); assert.deepEqual(six.block.spans, [{ gondolaId: "gd~B", from: 0, to: 1 }]); assert.equal(six.fit.overIn, 36); // 60 in needs two 48 in sections
  const link = linkReport(r.plan, [{ id: "pg1", name: "Cereal 8ft", category: "Cereal", status: "live", sections: [{ width: 48 }, { width: 48 }] }], { today: "2026-12-23" });
  assert.deepEqual(link.links[0].issues, []); // linked, same width, matching cuts
});
test("floorPlanWarnings counts what the editor lists: layout, link and resize, not 'to be drafted'", () => {
  const p = dp(); const r = placePlanogram(p, pg(), { runId: "gd" }); assert.ok(r.ok);
  const lib = (o = {}) => [{ id: "pg1", name: "Cereal 8ft", category: "Cereal", status: "live", sections: [{ width: 48 }, { width: 48 }], ...o }];
  const ok = floorPlanWarnings(r.plan, lib(), { today: "2026-12-23" });
  assert.deepEqual([ok.layout, ok.links, ok.resize, ok.total], [0, 0, 0, 0]);
  const retired = floorPlanWarnings(r.plan, lib({ status: "historical" }), { today: "2026-12-23" });
  assert.ok(retired.links >= 1 && retired.total >= 1);
  const gone = floorPlanWarnings(r.plan, [], { today: "2026-12-23" });
  assert.ok(gone.total >= 1);
});
test("it starts at the first free stretch that is big enough, or at the section you pick", () => {
  let p = dp(); p = createBlock(p, { name: "A", refs: refs("gd", 0) }).plan; // gd has one free section left: 48 in
  assert.equal(firstFit(p, "gd", pg()), null); assert.equal(placePlanogram(p, pg(), { runId: "gd" }).error, "not_enough_space");
  assert.equal(firstFit(p, "gd~B", pg()).startIdx, 0);
  const r = placePlanogram(p, pg({ widthIn: 48, sectionWidthsIn: [48], doors: 1 }), { runId: "gd", startIdx: 1 }); assert.ok(r.ok); assert.deepEqual(r.block.spans, [{ gondolaId: "gd", from: 1, to: 1 }]);
  assert.equal(planFit(p, "gd~B", 1, pg()).enough, false); assert.equal(planFit(p, "gd~B", 1, pg()).shortIn, 48);
  const taken = placePlanogram(p, pg({ widthIn: 48, sectionWidthsIn: [48], doors: 1 }), { runId: "gd", startIdx: 0 }); assert.equal(taken.error, "not_enough_space");
});
test("on a cooler one door is used for each planogram section", () => {
  let p = addGondola(newFloorPlan({ name: "C" }), { id: "c1", label: "Beer", kind: "cooler", sections: [30, 30, 30, 30, 30, 30], depthIn: 36 }).plan;
  const beer = pg({ id: "beer", name: "Beer 6 door", category: "Beer", widthIn: 180, sectionWidthsIn: [30, 30, 30, 30, 30, 30], doors: 6 });
  const r = placePlanogram(p, beer, { runId: "c1" }); assert.deepEqual([r.block.spans[0].from, r.block.spans[0].to], [0, 5]);
  const four = placePlanogram(p, pg({ id: "w", widthIn: 120, sectionWidthsIn: [30, 30, 30, 30], doors: 4 }), { runId: "c1" }); assert.deepEqual(four.block.spans, [{ gondolaId: "c1", from: 0, to: 3 }]);
  assert.equal(placePlanogram(r.plan, four.placement && pg({ id: "w2", widthIn: 60, sectionWidthsIn: [30, 30], doors: 2 }), { runId: "c1" }).error, "not_enough_space");
});
test("taking a planogram off removes the block made for it, but keeps a block that holds other planograms", () => {
  const r = placePlanogram(dp(), pg(), { runId: "gd" }); const gone = unplacePlanogram(r.plan, r.placement.id);
  assert.deepEqual([gone.removedBlock, gone.plan.blocks.length, gone.plan.placements.length], [true, 0, 0]); assert.equal(freeSpans(gone.plan).length, 2);
  const two = addPlacement(r.plan, { blockId: r.block.id, planogramId: "pg2", name: "Granola", widthIn: 48 }).plan;
  const one = unplacePlanogram(two, r.placement.id); assert.deepEqual([one.removedBlock, one.plan.blocks.length, one.plan.placements.length], [false, 1, 1]);
  let by = createBlock(dp(), { name: "By hand", refs: refs("gd", 0) }).plan; by = addPlacement(by, { blockId: by.blocks[0].id, name: "x", widthIn: 48 }).plan;
  assert.equal(unplacePlanogram(by, by.placements[0].id).removedBlock, false); // a block made by hand stays
  assert.equal(unplacePlanogram(by, "nope").error, "unknown_placement");
});

console.log("replicate gondola");
const rp = () => addGondola({ gondolas: [], blocks: [], placements: [] }, { id: "ga", label: "Aisle 1", lengthIn: 96, depthIn: 30, heightIn: 60, doubleSided: true, x: 0, y: 0, fixtureId: "fx1" }).plan;
test("copies go in a row with the gap between them, and are new, empty, unlocked gondolas", () => {
  let p = rp(); p = { ...p, gondolas: [{ ...p.gondolas[0], locked: true }] };
  const r = replicateGondola(p, "ga", { copies: 3, direction: "right", gapIn: 72 });
  assert.ok(r.ok); assert.equal(r.plan.gondolas.length, 4);
  assert.deepEqual(r.gondolas.map((g) => g.x), [168, 336, 504]); // 96 long + 72 gap
  assert.deepEqual(r.gondolas.map((g) => g.label), ["Aisle 2", "Aisle 3", "Aisle 4"]);
  assert.ok(r.gondolas.every((g) => !g.locked && g.fixtureId === "fx1" && g.depthIn === 30 && g.heightIn === 60 && g.sectionsB.length === g.sections.length));
  assert.equal(new Set(r.plan.gondolas.flatMap((g) => [...g.sections, ...g.sectionsB].map((s) => s.id))).size, 4 * 4); // no shared section ids
});
test("copies can go up, down or left, and the original keeps its blocks while copies carry none", () => {
  let p = rp(); p = createBlock(p, { name: "Cereal", refs: refs("ga", 0, 1) }).plan;
  const up = replicateGondola(p, "ga", { copies: 2, direction: "up", gapIn: 0 });
  assert.ok(up.ok); assert.equal(up.gondolas[0].y, 30); assert.equal(up.gondolas[1].y, 60); assert.equal(up.plan.blocks.length, 1);
  const left = replicateGondola(rp(), "ga", { copies: 1, direction: "left", gapIn: 48 });
  assert.equal(left.gondolas[0].x, -144);
});
test("copies of a gondola turned up and down step by its length along y, and unequal sections are kept", () => {
  let p = addGondola({ gondolas: [], blocks: [], placements: [] }, { id: "gv", sections: [48, 36], angle: 90, x: 0, y: 0, depthIn: 24 }).plan;
  const r = replicateGondola(p, "gv", { copies: 1, direction: "up", gapIn: 60 });
  assert.equal(r.gondolas[0].y, 84 + 60); assert.deepEqual(r.gondolas[0].sections.map((s) => s.widthIn), [48, 36]);
});
test("refuses a copy that would land on another fixture, too many copies, a bad gap and unknown gondolas", () => {
  const p = rp();
  assert.equal(replicateGondola(p, "ga", { copies: 2, direction: "right", gapIn: -1 }).error, "bad_gap");
  assert.equal(replicateGondola(p, "ga", { copies: 51 }).error, "bad_copies");
  assert.equal(replicateGondola(p, "nope", {}).error, "unknown_gondola");
  const blocked = addGondola(p, { id: "gz", lengthIn: 48, x: 200, y: 0, depthIn: 24 }).plan;
  const r = replicateGondola(blocked, "ga", { copies: 3, direction: "right", gapIn: 72 });
  assert.equal(r.error, "copy_overlaps"); assert.equal(r.plan.gondolas.length, 2);
});

console.log("copy a block from another plan");
const srcPlan = () => {
  let p = addGondola({ gondolas: [], blocks: [], placements: [] }, { id: "s1", lengthIn: 144, depthIn: 24, x: 0, y: 0 }).plan; // 3 sections of 48
  p = addGondola(p, { id: "c1", kind: "cooler", sections: [30, 30, 30], depthIn: 30, x: 0, y: 100 }).plan;
  p = createBlock(p, { name: "Cereal", refs: refs("s1", 0, 1), color: "#aa5500" }).plan;
  const bid = p.blocks[0].id; p = { ...p, blocks: p.blocks.map((b) => ({ ...b, zone: "center" })) };
  p = addPlacement(p, { blockId: bid, planogramId: "pg1", name: "Cereal 8ft", widthIn: 96 }).plan;
  p = createBlock(p, { name: "Beer", refs: refs("c1", 0, 1, 2) }).plan;
  return p;
};
const dstPlan = () => { let p = addGondola({ gondolas: [], blocks: [], placements: [] }, { id: "d1", lengthIn: 192, depthIn: 24 }).plan; p = addGondola(p, { id: "dc", kind: "cooler", sections: [36, 36, 36, 36], depthIn: 30, x: 0, y: 100 }).plan; return p; };
test("a copy keeps name, colour, zone and planogram links, and lands on the first free stretch that is wide enough", () => {
  const src = srcPlan(); const dst = dstPlan();
  const r = copyBlockFromPlan(dst, src, src.blocks[0].id, { runId: "d1" });
  assert.ok(r.ok); assert.equal(r.block.name, "Cereal"); assert.equal(r.block.color, "#aa5500"); assert.equal(r.block.zone, "center");
  assert.equal(r.placements, 1); assert.equal(r.plan.placements[0].planogramId, "pg1"); assert.equal(r.plan.placements[0].widthIn, 96);
  assert.deepEqual(r.plan.blocks[0].spans, [{ gondolaId: "d1", from: 0, to: 1 }]);
  assert.equal(src.blocks.length, 2); assert.equal(src.placements.length, 1); // the other plan is untouched
});
test("a second copy goes after the first, a pick sets the start, and a copy that does not fit is refused", () => {
  const src = srcPlan(); const dst = dstPlan();
  let r = copyBlockFromPlan(dst, src, src.blocks[0].id, { runId: "d1" });
  r = copyBlockFromPlan(r.plan, src, src.blocks[0].id, { runId: "d1" });
  assert.ok(r.ok); assert.deepEqual(r.plan.blocks[1].spans, [{ gondolaId: "d1", from: 2, to: 3 }]);
  const third = copyBlockFromPlan(r.plan, src, src.blocks[0].id, { runId: "d1" });
  assert.equal(third.error, "not_enough_space");
  const picked = copyBlockFromPlan(dst, src, src.blocks[0].id, { runId: "d1", startIdx: 2 });
  assert.deepEqual(picked.plan.blocks[0].spans, [{ gondolaId: "d1", from: 2, to: 3 }]);
});
test("a cooler block takes one door per original section, even when the doors differ in width", () => {
  const src = srcPlan(); const dst = dstPlan();
  const beer = src.blocks.find((b) => b.name === "Beer");
  assert.equal(blockSize(src, beer).sections, 3); assert.ok(blockSize(src, beer).cold);
  const r = copyBlockFromPlan(dst, src, beer.id, { runId: "dc" });
  assert.ok(r.ok); assert.deepEqual(r.plan.blocks[0].spans, [{ gondolaId: "dc", from: 0, to: 2 }]);
  assert.equal(copyBlockFromPlan(dst, src, "nope", { runId: "dc" }).error, "unknown_block");
});

console.log("select and analyze");
// A store with one two-sided gondola: side A has Cereal (2 planogram sections, 2 physical) ; side B has Pasta (1 section of 96 across 2 physical).
const pgs = [
  { id: "pgC", name: "Cereal 8ft", category: "Cereal", sections: [{ width: 48, fixtures: [{ placements: [{ productId: "oats" }, { productId: "flakes" }] }] }, { width: 48, fixtures: [{ placements: [{ productId: "puffs" }] }] }] },
  { id: "pgP", name: "Pasta 8ft", category: "Pasta", sections: [{ width: 96, fixtures: [{ placements: [{ productId: "penne" }, { productId: "oats" }, { productId: "dead" }] }] }] },
];
const wk = (d, units, price = 2, cost = 1, storeId = "s1") => ({ weekEnding: d, units, price, unitCost: cost, storeId });
const weeks = (n, end, f) => Array.from({ length: n }, (_, i) => { const t = Date.parse(end + "T00:00:00Z") - i * 7 * 86400000; return f(new Date(t).toISOString().slice(0, 10)); });
const perf = {
  oats: [...weeks(26, "2026-12-19", (d) => wk(d, 10, 3, 1)), wk("2026-12-19", 99, 3, 1, "s2")],   // $30/week, other store ignored
  flakes: weeks(26, "2026-12-19", (d) => wk(d, 10, 2, 1)),     // $20/week
  puffs: weeks(13, "2026-12-19", (d) => wk(d, 5, 2, 1)),       // $10/week now, nothing before
  penne: weeks(26, "2026-12-19", (d) => wk(d, 20, 1, 0.5)),    // $20/week
  dead: [],
};
const an = () => {
  let p = newFloorPlan({ name: "T", storeId: "s1" });
  p = addGondola(p, { id: "ga", label: "Aisle 1", lengthIn: 96, doubleSided: true, depthIn: 30, x: 0, y: 0 }).plan; // 2 sections per side
  p = createBlock(p, { name: "Cereal", refs: refs("ga", 0, 1) }).plan;
  p = addPlacement(p, { blockId: p.blocks[0].id, planogramId: "pgC", name: "Cereal 8ft", widthIn: 96 }).plan;
  p = createBlock(p, { name: "Pasta", refs: refs("ga~B", 0, 1) }).plan;
  p = addPlacement(p, { blockId: p.blocks[1].id, planogramId: "pgP", name: "Pasta 8ft", widthIn: 96 }).plan;
  return p;
};
const names = new Map([["oats", "Oats"], ["flakes", "Flakes"], ["puffs", "Puffs"], ["penne", "Penne"], ["dead", "Dead item"]]);
const run = (p, r, o = {}) => analyzeSelection(p, { planograms: pgs, perf, productNames: names, refs: r, ...o });
test("periods are 13 weeks ending at the store's latest week, with the 13 before", () => {
  const w = periodWindows(perf, "s1"); assert.equal(w.cur.end, "2026-12-19"); assert.equal(w.cur.start, "2026-09-20"); assert.equal(w.prior.end, "2026-09-19"); assert.equal(w.prior.start, "2026-06-21");
  assert.equal(periodWindows(perf, "nobody"), null);
});
test("selecting the whole Cereal side adds up its products: sales, units, profit, per foot and trend", () => {
  const p = an(); const a = run(p, refsForGondola(p, "ga", "A"));
  assert.ok(a.ok);
  // oats is also on Pasta (weight 1 of 2 placements): half of its sales sit on Cereal. flakes 20 + puffs 10 + oats 30/2 = 45 a week x 13
  assert.equal(Math.round(a.totals.sales), 45 * 13); assert.equal(a.totals.feet, 8);
  assert.equal(Math.round(a.totals.salesPerFt), Math.round((45 * 13) / 8));
  assert.equal(a.estimate, false); assert.equal(a.placements.length, 1);
  assert.equal(Math.round(a.totals.priorSales), 35 * 13); // puffs had no sales before
  assert.ok(a.totals.trendPct > 28 && a.totals.trendPct < 29);
});
test("the whole plan adds up to the sales of the products on it, with no product counted twice", () => {
  const p = an(); const a = run(p, refsForGondola(p, "ga", "both"));
  assert.equal(Math.round(a.totals.sales), (30 + 20 + 10 + 20) * 13); assert.equal(Math.round(a.totals.index * 100), 100);
});
test("a partial run uses only the planogram sections that sit on the selected sections", () => {
  const p = an(); const a = run(p, refsForRange(p, "ga", 0, 0)); // first Cereal section: oats (shared) and flakes
  assert.equal(Math.round(a.totals.sales), (15 + 20) * 13); assert.equal(a.estimate, false); assert.equal(a.totals.feet, 4);
  assert.deepEqual(a.sections.map((s) => s.idx), [0]);
});
test("when the planogram's cuts do not line up with the physical sections the figures are shared by width and marked as estimates", () => {
  const p = an(); const a = run(p, refsForRange(p, "ga~B", 0, 0)); // first 48 in of a 96 in Pasta section
  assert.equal(a.estimate, true); assert.equal(Math.round(a.totals.sales), Math.round((20 + 15 + 0) * 13 / 2));
});
test("products with no sales are listed, best and worst are ranked, and free sections add feet but no sales", () => {
  const p = an(); const a = run(p, refsForGondola(p, "ga", "B"));
  assert.deepEqual(a.noSales.map((x) => x.name), ["Dead item"]); assert.equal(a.best[0].name, "Penne");
  let q = addGondola(p, { id: "gf", lengthIn: 96, x: 0, y: 200, depthIn: 24 }).plan;
  const b = run(q, refsForGondola(q, "gf")); assert.equal(b.totals.sales, 0); assert.equal(b.totals.feet, 8); assert.equal(b.emptyFeet, 8);
});
test("ways to select: a type, a block, a box on the floor", () => {
  let p = an(); p = addGondola(p, { id: "gc", kind: "cooler", sections: [30, 30], x: 0, y: 300, depthIn: 30 }).plan;
  assert.equal(refsForKind(p, "cooler").length, 2); assert.equal(refsForBlock(p, p.blocks[0].id).length, 2);
  assert.equal(refsInBox(p, { x0: -10, y0: -10, x1: 200, y1: 50 }).length, 4); // both sides of the first gondola, not the cooler
  assert.equal(refsInBox(p, { x0: 0, y0: 290, x1: 10, y1: 310 }).length, 1);
});
test("a plan without a store, or a store without sales, says so; the table exports", () => {
  const p = an(); assert.equal(analyzeSelection({ ...p, storeId: null }, { planograms: pgs, perf, refs: [] }).error, "no_store");
  assert.equal(analyzeSelection({ ...p, storeId: "s9" }, { planograms: pgs, perf, refs: [] }).error, "no_performance");
  const csv = analysisToCsv(run(p, refsForGondola(p, "ga", "A"))); assert.ok(csv.includes("Selection total") && csv.split("\n").length >= 4);
});

console.log("drag an end to resize");
const rz = () => addGondola({ gondolas: [], blocks: [], placements: [] }, { id: "gr", lengthIn: 192, depthIn: 24, x: 0, y: 0, doubleSided: true }).plan; // 4 + 4 sections of 48
test("dragging the far end out adds whole sections to both sides, and in removes them", () => {
  const p = rz();
  const out = resizeGondolaEnd(p, "gr", 100); // 100 in is about 2 sections
  assert.ok(out.ok); assert.equal(out.changed, 2); assert.equal(out.plan.gondolas[0].sections.length, 6); assert.equal(out.plan.gondolas[0].sectionsB.length, 6);
  const back = resizeGondolaEnd(out.plan, "gr", -100); assert.equal(back.plan.gondolas[0].sections.length, 4);
  assert.equal(new Set(out.plan.gondolas[0].sections.map((s) => s.id)).size, 6);
  assert.equal(resizeGondolaEnd(p, "gr", 10).changed, 0); // under half a section: nothing
});
test("a gondola turned up and down grows along y, a block on the end sections or a lock refuses, and so does hitting another fixture", () => {
  const v = addGondola({ gondolas: [], blocks: [], placements: [] }, { id: "gv", lengthIn: 96, angle: 90, x: 0, y: 0, depthIn: 24 }).plan;
  assert.equal(gondolaBox(resizeGondolaEnd(v, "gv", 48).plan.gondolas[0]).y1, 144);
  let p = createBlock(rz(), { name: "Cereal", refs: refs("gr", 2, 3) }).plan;
  assert.equal(resizeGondolaEnd(p, "gr", -96).error, "sections_in_use");
  assert.equal(resizeGondolaEnd(p, "gr", -400).error, "keep_one_section");
  assert.equal(resizeGondolaEnd({ ...rz(), gondolas: [{ ...rz().gondolas[0], locked: true }] }, "gr", 96).error, "gondola_locked");
  const q = addGondola(rz(), { id: "gz", lengthIn: 48, x: 220, y: 0, depthIn: 24 }).plan;
  assert.equal(resizeGondolaEnd(q, "gr", 96).error, "would_overlap"); assert.equal(q.gondolas[0].sections.length, 4);
});

console.log("colour the floor, select an aisle");
test("the heat map colours every section that has data, the weakest light and the strongest dark, and leaves empty sections out", () => {
  const p = an(); const all = refsForGondola(p, "ga", "both"); const a = run(p, all);
  const h = heatMap(p, a, "salesPerFt");
  assert.equal(h.cells.size, 4); assert.ok(h.max > h.min);
  const lo = [...h.cells.values()].find((c) => c.value === h.min), hi = [...h.cells.values()].find((c) => c.value === h.max);
  assert.notEqual(lo.color, hi.color); assert.ok(parseInt(hi.color.slice(1, 3), 16) < parseInt(lo.color.slice(1, 3), 16)); // darker
  const q = addGondola(p, { id: "gf2", lengthIn: 96, x: 0, y: 200, depthIn: 24 }).plan; // free sections: no data
  assert.equal(heatMap(q, run(q, refsForGondola(q, "gf2")), "salesPerFt").cells.size, 2); // free sections appear but with zero
  assert.equal(heatMap(p, a, "nope"), null);
});
test("diverging measures put the centre at the plan average and colour below red, above green", () => {
  const p = an(); const a = run(p, refsForGondola(p, "ga", "both"));
  const h = heatMap(p, a, "index"); const vals = [...h.cells.values()];
  const below = vals.find((c) => c.value < 1), above = vals.find((c) => c.value > 1);
  assert.ok(below && above); assert.ok(parseInt(below.color.slice(1, 3), 16) > parseInt(below.color.slice(3, 5), 16)); // red-ish
  assert.ok(parseInt(above.color.slice(3, 5), 16) > parseInt(above.color.slice(1, 3), 16)); // green-ish
  assert.ok(HEAT_MEASURES.every((m) => ["sequential", "diverging"].includes(m.kind)));
});
test("an aisle is a gondola plus the ones facing it across the aisle, nearest on each side, and not ones too far away or not overlapping", () => {
  let p = an(); // ga at y 0, 30 deep, x 0..96
  p = addGondola(p, { id: "gn", lengthIn: 96, x: 0, y: 30 + 72, depthIn: 30 }).plan;   // 6 ft aisle above
  p = addGondola(p, { id: "gs", lengthIn: 96, x: 0, y: -(72 + 30), depthIn: 30 }).plan; // 6 ft aisle below
  p = addGondola(p, { id: "gfar", lengthIn: 96, x: 0, y: 30 + 72 + 30 + 400, depthIn: 30 }).plan; // too far
  p = addGondola(p, { id: "gside", lengthIn: 96, x: 500, y: 30 + 72, depthIn: 30 }).plan; // does not overlap along the length
  assert.deepEqual(facingGondolas(p, "ga").sort(), ["gn", "gs"]);
  assert.equal(refsForAisle(p, "ga").length, 4 + 2 + 2); // ga has 2 + 2 sections, the two single-sided ones 2 each
  assert.deepEqual(facingGondolas(p, "gn"), ["ga"]);
});

console.log("angled gondolas");
const ang = (id, a, x = 0, y = 0, extra = {}) => ({ id, lengthIn: 96, depthIn: 24, x, y, angle: a, ...extra });
const nr = (a, b, tol = 0.01) => Math.abs(a - b) < tol;
test("a 45 degree gondola's sections are turned boxes along its direction, and the grid ones are exactly as before", () => {
  const p = addGondola({ gondolas: [], blocks: [], placements: [] }, ang("g45", 45)).plan; const g = p.gondolas[0];
  const rs = sectionRects(g); assert.equal(rs.length, 2); assert.equal(rs[0].poly.length, 4);
  const c = Math.SQRT1_2; assert.ok(nr(rs[0].poly[1][0], 48 * c) && nr(rs[0].poly[1][1], 48 * c)); // end of section 1 runs up and right
  assert.ok(nr(rs[1].poly[1][0], 96 * c));
  const f = gondolaFootprint(g); assert.ok(nr(f[1][0], 96 * c) && nr(f[3][0], -24 * c)); // depth runs up and to the left
  const flat = sectionRects(addGondola({ gondolas: [], blocks: [], placements: [] }, ang("g0", 0)).plan.gondolas[0]); assert.equal(flat[0].poly, undefined); assert.equal(flat[1].x, 48);
  const up = sectionRects(addGondola({ gondolas: [], blocks: [], placements: [] }, ang("g90", 90)).plan.gondolas[0]); assert.deepEqual([up[0].x, up[0].y, up[0].w, up[0].h], [0, 0, 24, 48]);
});
test("setting an angle keeps the gondola centred where it was, refuses odd angles, and a locked one", () => {
  let p = addGondola({ gondolas: [], blocks: [], placements: [] }, ang("g1", 0, 100, 50)).plan;
  const mid = (g) => { const f = gondolaFootprint(g); return [(f[0][0] + f[2][0]) / 2, (f[0][1] + f[2][1]) / 2]; };
  const before = mid(p.gondolas[0]);
  for (const a of [30, 45, 60, 90, 120, 135, 150, 0]) { const r = setGondolaAngle(p, "g1", a); assert.ok(r.ok); p = r.plan; assert.equal(p.gondolas[0].angle, a); const m = mid(p.gondolas[0]); assert.ok(nr(m[0], before[0]) && nr(m[1], before[1]), "angle " + a); }
  assert.equal(setGondolaAngle(p, "g1", 17).error, "bad_angle");
  assert.equal(setGondolaAngle({ ...p, gondolas: [{ ...p.gondolas[0], locked: true }] }, "g1", 45).error, "gondola_locked");
  assert.equal(rotateGondola(setGondolaAngle(p, "g1", 30).plan, "g1").plan.gondolas[0].angle, 120);
  assert.ok(ANGLES.includes(45) && !gondolaFrame({ angle: 45 }).axis && gondolaFrame({ angle: 90 }).axis);
});
test("overlap uses the real outline: two diagonal gondolas side by side are apart even where their boxes overlap, and crossing ones overlap", () => {
  const a = addGondola({ gondolas: [] }, ang("a", 45, 0, 0)).plan.gondolas[0];
  const apart = addGondola({ gondolas: [] }, ang("b", 45, 40, 0)).plan.gondolas[0];       // slid sideways along the x axis: parallel and clear of a
  const hit = addGondola({ gondolas: [] }, ang("c", 135, 40, 0)).plan.gondolas[0];        // crosses a
  const b1 = gondolaBox(a), b2 = gondolaBox(apart);
  assert.ok(b1.x1 > b2.x0 && b1.y1 > b2.y0); // the boxes do overlap
  assert.equal(gondolasOverlap(a, apart), false); assert.equal(gondolasOverlap(a, hit), true);
  assert.equal(polysOverlap([[0, 0], [10, 0], [10, 10], [0, 10]], [[10, 0], [20, 0], [20, 10], [10, 10]]), false); // touching edges
});
test("a double-sided turned gondola puts side B across its depth, and sides are back to back", () => {
  let p = addGondola({ gondolas: [], blocks: [], placements: [] }, ang("gd", 45, 0, 0, { doubleSided: true, depthIn: 30 })).plan;
  const runs = gondolaRuns(p); const c = Math.SQRT1_2;
  assert.ok(nr(runs[1].x, -15 * c) && nr(runs[1].y, 15 * c)); // B is half the depth across, up and to the left
  p = createBlock(p, { name: "Cereal", refs: refs("gd", 0, 1) }).plan; p = createBlock(p, { name: "Milk", refs: refs("gd~B", 0, 1) }).plan;
  assert.deepEqual(blockNeighbors(p).map((x) => x.scope), ["back_to_back"]);
});
test("parallel turned gondolas face each other across an aisle; ones turned differently, or too far apart, do not", () => {
  const mk = (a2) => { let p = addGondola({ gondolas: [], blocks: [], placements: [] }, ang("g1", 45, 0, 0)).plan; p = addGondola(p, ang("g2", a2, -72 * Math.SQRT1_2 * 1 - 24 * Math.SQRT1_2 + 0, 72 * Math.SQRT1_2 + 24 * Math.SQRT1_2 + 0)).plan; p = createBlock(p, { name: "Apples", refs: refs("g1", 0, 1) }).plan; return createBlock(p, { name: "Bananas", refs: refs("g2", 0, 1) }).plan; };
  // g2 is g1 moved 96 in across (v = (-sin, cos)): origin shifts by 96*(-0.707, 0.707) minus 24 deep = a 72 in aisle
  const c = Math.SQRT1_2; let p = addGondola({ gondolas: [], blocks: [], placements: [] }, ang("g1", 45, 0, 0)).plan; p = addGondola(p, ang("g2", 45, -96 * c, 96 * c)).plan;
  p = createBlock(p, { name: "Apples", refs: refs("g1", 0, 1) }).plan; p = createBlock(p, { name: "Bananas", refs: refs("g2", 0, 1) }).plan;
  assert.deepEqual(blockNeighbors(p).map((x) => x.scope), ["facing"]);
  const diff = setGondolaAngle(p, "g2", 135).plan; assert.deepEqual(blockNeighbors(diff).map((x) => x.scope), []);
  const far = { ...p, gondolas: p.gondolas.map((g) => (g.id === "g2" ? { ...g, x: -400 * c, y: 400 * c } : g)) }; assert.deepEqual(blockNeighbors(far).map((x) => x.scope), []);
});
test("copies of a turned gondola go along its own direction, resizing its end follows it, a box finds its sections, and end caps turn with them", () => {
  const p = addGondola({ gondolas: [], blocks: [], placements: [] }, ang("g1", 30, 0, 0)).plan; const c30 = Math.cos(Math.PI / 6), s30 = Math.sin(Math.PI / 6);
  const r = replicateGondola(p, "g1", { copies: 2, direction: "right", gapIn: 24 }); assert.ok(r.ok);
  assert.ok(nr(r.gondolas[0].x, 120 * c30) && nr(r.gondolas[0].y, 120 * s30)); // 96 long + 24 gap along 30 degrees
  const up = replicateGondola(p, "g1", { copies: 1, direction: "up", gapIn: 48 }); assert.ok(nr(up.gondolas[0].x, -72 * s30) && nr(up.gondolas[0].y, 72 * c30)); // across: 24 deep + 48 gap
  const grown = resizeGondolaEnd(p, "g1", 50); assert.equal(grown.plan.gondolas[0].sections.length, 3);
  const blocker = addGondola(p, ang("gb", 30, 150 * c30, 150 * s30)).plan; assert.equal(resizeGondolaEnd(blocker, "g1", 96).error, "would_overlap");
  // an end cap on a turned gondola is turned a quarter from it and sits square across its end
  const cp = addEndCap(p, "g1", { end: "far", widthIn: 36, depthIn: 18 }); assert.ok(cp.ok); assert.equal(cp.gondola.angle, 120);
  const capPoly = sectionRects(cp.gondola)[0].poly, hostPoly = sectionRects(p.gondolas[0])[1].poly; // host's last section
  const proj = (pt) => pt[0] * c30 + pt[1] * s30; // along the host's direction
  assert.ok(Math.abs(Math.min(...capPoly.map(proj)) - Math.max(...hostPoly.map(proj))) < 0.05); // starts exactly where the host ends
  assert.ok(Math.abs(Math.max(...capPoly.map(proj)) - Math.min(...capPoly.map(proj)) - 18) < 0.05); // 18 deep along the host
  const both = addEndCap(p, "g1", { end: "both" }); assert.equal(both.gondolas.length, 2); assert.equal(both.plan.gondolas.length, 3);
  assert.equal(addEndCap(p, "g1", { widthIn: 2 }).error, "bad_endcap");
  assert.equal(addEndCap(blocker, "g1", { end: "far", depthIn: 60 }).error, "endcap_overlaps");
  const sec1 = sectionRects(p.gondolas[0])[0].poly; const inside = refsInBox(p, { x0: sec1[1][0] - 5, y0: sec1[1][1] - 5, x1: sec1[1][0] + 1, y1: sec1[1][1] + 1 });
  assert.deepEqual(inside.map((x) => x.idx), [0, 1].filter((i) => polysOverlap(sectionRects(p.gondolas[0])[i].poly, [[sec1[1][0] - 5, sec1[1][1] - 5], [sec1[1][0] + 1, sec1[1][1] - 5], [sec1[1][0] + 1, sec1[1][1] + 1], [sec1[1][0] - 5, sec1[1][1] + 1]])));
});
test("a drawing with angled two-sided gondolas imports as angled gondolas, not boxes", () => {
  const r = fp.readBlueprint(fs.readFileSync(new URL("./fixture-small-grocery-angled.dxf", import.meta.url), "utf8"));
  const ang = r.fixtures.filter((f) => f.gondola.angle === 60);
  assert.equal(ang.length, 7); // five two-sided gondolas and two produce tables
  const two = ang.filter((f) => f.gondola.sectionsB); assert.equal(two.length, 5);
  assert.deepEqual(two.map((f) => f.label), ["G1 BAKERY / BREAD", "G2 CANNED / SOUPS", "G3 PASTA / SAUCES", "G4 CEREAL / COFFEE", "G5 SNACKS / DRINKS"]);
  assert.equal(r.fixtures.filter((f) => f.gondola.kind === "cooler" || f.gondola.kind === "freezer").length, 3);
  assert.equal(r.outlines.filter((o) => o.orient && o.orient.dep < 3).length, 0); // tick marks are not fixtures
  // the small boxes across the ends become end caps, square to their gondola, not on top of anything
  const caps = r.fixtures.filter((f) => f.gondola.kind === "endcap"); assert.equal(caps.length, 10);
  assert.ok(caps.every((f) => f.gondola.angle === 150 && f.gondola.sections.length === 1));
  assert.deepEqual(caps.map((f) => f.label).slice(0, 2), ["G1 Cap Front", "G1 Cap Rear"]);
  const all = fp.blueprintFromImport(r, { id: "bp2", name: "y" }).gondolas; const bodies = all.filter((g) => g.kind !== "endcap");
  for (const c of all.filter((g) => g.kind === "endcap")) for (const o of all) if (o !== c) assert.equal(fp.gondolasOverlap(c, o), false, `${c.label} overlaps ${o.label}`);
  // the imported gondola stands exactly where it was drawn
  const bp = fp.blueprintFromImport(r, { id: "bp", name: "x" }); const g1 = bp.gondolas.find((g) => g.label.startsWith("G1"));
  const o = r.outlines.find((x) => x.id === g1.id); const poly = fp.sectionRects(g1).flatMap((s) => s.poly || []);
  assert.ok(Math.abs(Math.min(...poly.map((p) => p[0])) - o.x0) < 1 && Math.abs(Math.max(...poly.map((p) => p[1])) - o.y1) < 1);
});
test("a store outline, an entrance on any wall, and turning the whole store", () => {
  const { setStoreSize, placeEntrance, setEntranceDir, rotateStore, rotateUnderlay, planBounds } = fp;
  const empty = { gondolas: [], blocks: [], placements: [] };
  const sized = setStoreSize(empty, { widthIn: 200 * 12, depthIn: 300 * 12 }); assert.ok(sized.ok);
  assert.deepEqual(sized.plan.store, { x: 0, y: 0, widthIn: 2400, depthIn: 3600 });
  assert.equal(setStoreSize(empty, { widthIn: 5, depthIn: 5 }).error, "bad_store");
  assert.equal(setStoreSize(sized.plan, {}).plan.store, null);
  const b = planBounds(sized.plan, 0); assert.equal(b.x1, 2400); assert.equal(b.y1, 3600);
  const st = sized.plan;
  assert.deepEqual(placeEntrance(st, { x: 1000, y: 40 }), { x: 1000, y: 0, dir: "up" }); // bottom wall: shoppers walk up
  assert.deepEqual(placeEntrance(st, { x: 1000, y: 3580 }), { x: 1000, y: 3600, dir: "down" });
  assert.deepEqual(placeEntrance(st, { x: 30, y: 900 }), { x: 0, y: 900, dir: "right" }); // a side entry
  assert.deepEqual(placeEntrance(st, { x: 2390, y: 900 }), { x: 2400, y: 900, dir: "left" });
  assert.deepEqual(placeEntrance(empty, { x: 5, y: 6 }, "left"), { x: 5, y: 6, dir: "left" });
  assert.equal(setEntranceDir({ ...empty, entrance: { x: 1, y: 2 } }, "down").plan.entrance.dir, "down");
  // turning: a 96 in gondola lying along the bottom wall stands along the right wall after a quarter turn left, the entrance goes with it
  let p = addGondola({ ...st, gondolas: [], blocks: [], placements: [] }, { id: "g1", lengthIn: 96, depthIn: 24, x: 100, y: 50, angle: 0 }).plan;
  p = { ...p, entrance: { x: 1000, y: 0, dir: "up" } };
  const t1 = rotateStore(p, 1); assert.ok(t1.ok);
  assert.equal(t1.plan.store.widthIn, 3600); assert.equal(t1.plan.store.depthIn, 2400);
  assert.deepEqual([t1.plan.store.x, t1.plan.store.y], [-3600, 0]);
  const g = t1.plan.gondolas[0]; assert.equal(g.angle, 90); assert.deepEqual([g.x, g.y], [-74, 100]); // 24 deep, 96 long, now running up the screen
  assert.deepEqual(t1.plan.entrance, { x: 0, y: 1000, dir: "left" }); assert.equal(t1.plan.underlayTurns, 1);
  // four quarter turns come home
  let q = p; for (let i = 0; i < 4; i++) q = rotateStore(q, 1).plan;
  assert.deepEqual(q.store, p.store); assert.deepEqual([q.gondolas[0].x, q.gondolas[0].y, q.gondolas[0].angle], [100, 50, 0]); assert.equal(q.underlayTurns, 0);
  assert.equal(rotateStore(p, -1).plan.underlayTurns, 3);
  // an angled gondola turns with it
  const a = addGondola({ gondolas: [], blocks: [], placements: [] }, { id: "ga", lengthIn: 96, depthIn: 24, x: 10, y: 20, angle: 30 }).plan;
  const ra = rotateStore(a, 1).plan.gondolas[0]; assert.equal(ra.angle, 120); assert.ok(Math.abs(ra.x + 20) < 0.01 && Math.abs(ra.y - 10) < 0.01);
  // not once categories or planograms are placed
  assert.equal(rotateStore({ ...p, blocks: [{ id: "b" }] }, 1).error, "turn_has_content");
  // the drawing turns the same way
  const u = rotateUnderlay({ layers: ["W"], items: [[0, 0, [10, 0, 10, 5]]] }, 1); assert.deepEqual(u.items[0][2], [0, 10, -5, 10]);
});
test("copy several gondolas together as a set, one set-width apart, with their own names", () => {
  const { replicateGondolaSet } = fp;
  let p = { gondolas: [], blocks: [], placements: [] };
  p = addGondola(p, { id: "a", label: "Aisle 1", lengthIn: 96, depthIn: 24, x: 0, y: 0, angle: 0 }).plan;
  p = addGondola(p, { id: "b", label: "Aisle 2", lengthIn: 96, depthIn: 24, x: 0, y: 72, angle: 0 }).plan; // 48 in aisle above
  const r = replicateGondolaSet(p, ["a", "b"], { copies: 2, direction: "right", gapIn: 60 }); assert.ok(r.ok);
  assert.equal(r.plan.gondolas.length, 6);
  assert.deepEqual(r.gondolas.map((g) => [g.x, g.y]), [[156, 0], [156, 72], [312, 0], [312, 72]]); // 96 wide + 60 gap
  assert.deepEqual(r.gondolas.map((g) => g.label), ["Aisle 3", "Aisle 4", "Aisle 5", "Aisle 6"]); // names count on from the highest taken
  const up = replicateGondolaSet(p, ["a", "b"], { copies: 1, direction: "up", gapIn: 48 }); assert.deepEqual(up.gondolas.map((g) => g.y), [144, 216]); // set is 96 tall + 48
  assert.equal(replicateGondolaSet(p, ["a", "b"], { copies: 1, direction: "right", gapIn: -1 }).error, "bad_gap");
  assert.equal(replicateGondolaSet(p, [], {}).error, "no_gondolas");
  const tooClose = addGondola(p, { id: "c", lengthIn: 96, depthIn: 24, x: 160, y: 0, angle: 0 }).plan; assert.equal(replicateGondolaSet(tooClose, ["a", "b"], { copies: 1, direction: "right", gapIn: 60 }).error, "copy_overlaps");
  const turned = addGondola(p, { id: "t", lengthIn: 96, depthIn: 24, x: 900, y: 900, angle: 30 }).plan; assert.equal(replicateGondolaSet(turned, ["a", "t"], { copies: 1 }).error, "set_angled");
});

console.log("space report");
test("the space report sets each block's share of sales against its share of space and says where space could move", () => {
  const { spaceReport, spaceReportToCsv } = fp;
  const p = an(); const all = fp.gondolaRuns(p).flatMap((g) => g.sections.map((_, i) => ({ gondolaId: g.id, idx: i })));
  const a = run(p, all); const rep = spaceReport(p, a); assert.ok(rep.ok);
  assert.deepEqual(rep.rows.map((r) => r.name).sort(), ["Cereal", "Pasta"]); assert.equal(rep.totalFeet, 16);
  const near1 = (x, y) => Math.abs(x - y) < 1e-6;
  assert.ok(near1(rep.rows.reduce((n, r) => n + r.shareSales, 0), 1) && near1(rep.rows.reduce((n, r) => n + r.shareSpace, 0), 1));
  assert.ok(near1(rep.rows.reduce((n, r) => n + r.balanceFt, 0), 0)); // moving space to match sales keeps the total
  for (const r of rep.rows) assert.ok(near1(r.index, (r.shareSales / r.shareSpace) * 100));
  const hi = rep.rows.reduce((x, y) => (x.index > y.index ? x : y)), lo = rep.rows.reduce((x, y) => (x.index > y.index ? y : x));
  assert.ok(hi.balanceFt > 0 && lo.balanceFt < 0);
  // a block with no planogram has space and no index
  const bare = fp.createBlock(p, { name: "Empty", refs: [] }); // refused: no sections
  assert.equal(bare.ok, false);
  const csv = spaceReportToCsv(rep); assert.ok(csv.includes("Category block") && csv.includes("Cereal") && csv.split("\n").length === 4);
  // limits decide the call
  assert.equal(spaceReport(p, a, { limits: { under: 0, over: -1 } }).rows.every((r) => r.call === "under"), true);
  assert.equal(spaceReport(p, { ok: false, error: "no_performance" }).error, "no_performance");
});
test("this store against stores of the same format: share of sales by category, with the peers that have sales", () => {
  const { formatCompare, formatCompareToCsv } = fp;
  const plan = { storeId: "s1", gondolas: [], blocks: [], placements: [] };
  const stores = [{ id: "s1", name: "Me", format: "Express" }, { id: "s2", format: "express" }, { id: "s3", format: "Express" }, { id: "s4", format: "Express" }, { id: "s5", format: "Express" }, { id: "x1", format: "Warehouse" }, { id: "s6", format: "Express" }];
  const cat = { a: "Cereal", b: "Pasta" }; const win = { cur: { start: "2026-10-01", end: "2026-12-19" } };
  const mk = (sid, ua, ub) => [["a", ua], ["b", ub]].map(([pid, u]) => [pid, { weekEnding: "2026-12-12", units: u, price: 1, unitCost: 0.5, storeId: sid }]);
  const perfX = {}; const put = (rows) => rows.forEach(([pid, r]) => (perfX[pid] ||= []).push(r));
  put(mk("s1", 70, 30)); put(mk("s2", 50, 50)); put(mk("s3", 50, 50)); put(mk("s4", 50, 50)); put(mk("x1", 90, 10)); put([["a", { weekEnding: "2026-01-01", units: 999, price: 1, unitCost: 0, storeId: "s2" }]]); // s5 and s6 have no sales; the January sale is outside the window
  const r = formatCompare(plan, { stores, perf: perfX, win, categoryOf: (pid) => cat[pid], spaceRows: [{ name: "cereal", shareSpace: 0.25, feet: 12 }] });
  assert.ok(r.ok); assert.equal(r.peers, 3); assert.equal(r.format, "Express");
  const c = r.rows.find((x) => x.category === "Cereal"); assert.ok(Math.abs(c.shareSales - 0.7) < 1e-9 && Math.abs(c.formatShare - 0.5) < 1e-9 && Math.abs(c.diffPts - 20) < 1e-6);
  assert.equal(c.feet, 12); assert.equal(r.rows.find((x) => x.category === "Pasta").shareSpace, null);
  assert.equal(formatCompare(plan, { stores, perf: perfX, win, categoryOf: (pid) => cat[pid], minPeers: 4 }).error, "few_peers");
  assert.equal(formatCompare({ storeId: "zz" }, { stores, perf: perfX, win, categoryOf: () => "x" }).error, "no_store");
  assert.equal(formatCompare(plan, { stores: [{ id: "s1" }], perf: perfX, win, categoryOf: () => "x" }).error, "no_format");
  assert.ok(formatCompareToCsv(r).includes("Cereal"));
});

console.log(`\n${passed} passed`);

console.log("unplaced products");
test("a planogram's unplaced list changes no sales or space figure, and a new version starts without it", async () => {
  const { spaceReport } = fp;
  const p = an(); const all = fp.gondolaRuns(p).flatMap((g) => g.sections.map((_, i) => ({ gondolaId: g.id, idx: i })));
  const withList = pgs.map((g) => (g.id === "pgC" ? { ...g, unplaced: [{ id: "u1", productId: "penne", source: "removed", reason: "Removed by planner" }, { id: "u2", productId: "dead", source: "assortment" }] } : g));
  const a0 = analyzeSelection(p, { planograms: pgs, perf, productNames: names, refs: all }), a1 = analyzeSelection(p, { planograms: withList, perf, productNames: names, refs: all });
  assert.deepEqual(a1.totals, a0.totals); assert.equal(a1.planSales, a0.planSales); assert.deepEqual(a1.placements.map((x) => [x.name, x.sales, x.feet]), a0.placements.map((x) => [x.name, x.sales, x.feet]));
  assert.deepEqual(spaceReport(p, a1).rows.map((r) => [r.name, r.feet, r.sales, r.index]), spaceReport(p, a0).rows.map((r) => [r.name, r.feet, r.sales, r.index]));
  const core = await import("../supabase/functions/_shared/app-core.js");
  const src = { id: "pogA", name: "Cereal 8ft", category: "Cereal", sections: [{ id: "s1", name: "Sec 1", width: 48, fixtures: [] }], unplaced: withList[0].unplaced, status: "live", dims: { w: 48, h: 84, d: 20 } };
  const v2 = core.makePlanogramVersion(src, [src], "pogB");
  assert.deepEqual(v2.unplaced, []); assert.equal(v2.sections.length, 1); assert.equal(src.unplaced.length, 2);
});

console.log("planogram change dates");
test("only weeks since a planogram went in count, and a block that is too new is flagged instead of judged", () => {
  const { spaceReport, settledWeeks } = fp;
  const p = an(); const all = fp.gondolaRuns(p).flatMap((g) => g.sections.map((_, i) => ({ gondolaId: g.id, idx: i })));
  const w = periodWindows(perf, "s1");
  assert.equal(settledWeeks(w, null), 13); assert.equal(settledWeeks(w, "2026-01-01"), 13); assert.equal(settledWeeks(w, "2026-11-28"), 3); assert.equal(settledWeeks(w, "2027-01-01"), 0);
  const withDate = (d) => pgs.map((g) => (g.id === "pgC" ? { ...g, eventDate: d } : g));
  const go = (d, o = {}) => analyzeSelection(p, { planograms: withDate(d), perf, productNames: names, refs: all, ...o });
  const base = go(null), recent = go("2026-11-28"), older = go("2026-11-06");
  const cer = (a) => a.placements.find((x) => x.name === "Cereal 8ft");
  assert.equal(cer(base).weeksOnShelf, 13); assert.equal(cer(base).tooNew, false);
  assert.equal(cer(recent).weeksOnShelf, 3); assert.equal(cer(recent).tooNew, true); assert.equal(cer(recent).partial, true);
  assert.equal(cer(older).weeksOnShelf, 6); assert.equal(cer(older).tooNew, false); assert.equal(cer(older).partial, true);
  // a steady seller keeps the same 13-week figure: the weeks it was on the shelf are scaled to the window
  assert.ok(Math.abs(cer(recent).sales - cer(base).sales) < 1e-6);
  // a product that sold more before the change is not credited with those weeks
  const hot = { ...perf, oats: perf.oats.map((r) => (r.storeId === "s1" && r.weekEnding < "2026-12-05" ? { ...r, units: r.units * 3 } : r)) };
  const a1 = analyzeSelection(p, { planograms: withDate("2026-11-28"), perf: hot, productNames: names, refs: all }), a0 = analyzeSelection(p, { planograms: withDate(null), perf: hot, productNames: names, refs: all });
  assert.ok(a0.placements.find((x) => x.name === "Cereal 8ft").sales > a1.placements.find((x) => x.name === "Cereal 8ft").sales);
  assert.equal(go("2026-11-28", { settle: false }).placements.find((x) => x.name === "Cereal 8ft").tooNew, false);
  // the report does not call a too-new block under- or over-spaced
  const rep = spaceReport(p, recent); const row = rep.rows.find((r) => r.name === "Cereal");
  assert.equal(row.call, "too_new"); assert.equal(row.balanceFt, null); assert.ok(!rep.underspaced.includes(row) && !rep.overspaced.includes(row));
  assert.notEqual(spaceReport(p, older).rows.find((r) => r.name === "Cereal").call, "too_new");
});
