#!/usr/bin/env node
// Reset labor: change counting, the hours estimate and the week-by-week scheduler.
// Run: node scripts/test-labor.mjs
import assert from "node:assert/strict";
import {
  addDays, daysBetween, weekStartISO, countResetChanges, estimateResetHours, blackoutRanges, storeCapacityHours, poolForPlanogram,
  buildResetJobs, scheduleResets, laborCalibration, scaleStandards, mergeLaborSettings, DEFAULT_LABOR_STANDARDS,
} from "../src/lib/labor.js";

let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log("  ok  " + name); } catch (e) { console.error("FAIL " + name + "\n", e); process.exitCode = 1; } };

let n = 0;
const pl = (productId, facings = 1, extra = {}) => ({ id: "pl" + ++n, productId, facings, ...extra });
const fx = (id, notchY, placements, extra = {}) => ({ id, fixtureId: "shelf", notchY, xOffset: 0, placements, ...extra });
const sec = (...fixtures) => ({ id: "s" + ++n, fixtures });
const pog = (id, sections, extra = {}) => ({ id, name: id, category: "Bath", status: "approved", eventDate: "2026-12-21", storeIds: ["a"], sections, ...extra });

console.log("dates");
test("weeks start on Monday and day math ignores daylight saving", () => {
  assert.equal(weekStartISO("2026-12-23"), "2026-12-21");
  assert.equal(weekStartISO("2026-12-27"), "2026-12-21"); // a Sunday belongs to the week before the next Monday
  assert.equal(weekStartISO("2026-12-21"), "2026-12-21");
  assert.equal(addDays("2026-03-07", 2), "2026-03-09");
  assert.equal(daysBetween("2026-11-01", "2026-11-08"), 7);
});

console.log("counting what changes");
const before = () => pog("old", [sec(fx("o1", 10, [pl("A"), pl("B"), pl("C")]), fx("o2", 30, [pl("D"), pl("E")]))], { status: "live" });
test("new, removed, re-faced and re-ordered items are counted once each", () => {
  const now = pog("new", [sec(fx("n1", 10, [pl("A", 2), pl("B"), pl("N1")]), fx("n2", 30, [pl("E"), pl("D")]))]);
  const c = countResetChanges(now, before());
  assert.equal(c.newItems, 1); assert.equal(c.removedItems, 1);          // N1 in, C out
  assert.equal(c.facingChanges, 1);                                       // A went from 1 to 2 facings
  assert.equal(c.movedItems, 1);                                          // D and E swapped: one of them is out of sequence
  assert.equal(c.fixturesAdded + c.fixturesRemoved + c.fixturesMoved, 0);
  assert.equal(c.sectionsTouched, 1);
});
test("an item on a different shelf counts as moved, and a copy's new ids do not matter", () => {
  const now = pog("new", [sec(fx("zz1", 10, [pl("A"), pl("B"), pl("C"), pl("E")]), fx("zz2", 30, [pl("D")]))]);
  const c = countResetChanges(now, before());
  assert.equal(c.movedItems, 1); assert.equal(c.newItems, 0); assert.equal(c.removedItems, 0);
});
test("identical layouts have no changes even though every id is different", () => {
  const same = pog("new", [sec(fx("q1", 10, [pl("A"), pl("B"), pl("C")]), fx("q2", 30, [pl("D"), pl("E")]))]);
  const c = countResetChanges(same, before());
  assert.deepEqual([c.newItems, c.removedItems, c.movedItems, c.facingChanges, c.sectionsTouched], [0, 0, 0, 0, 0]);
  assert.equal(estimateResetHours(c, mergeLaborSettings(), "Bath").noChanges, true);
});
test("fixtures added, removed and repositioned", () => {
  const now = pog("new", [sec(fx("a1", 14, [pl("A"), pl("B"), pl("C")]), fx("a2", 50, [pl("D"), pl("E")]))]); // shelf 1 up 4in; second shelf 20in higher
  const c = countResetChanges(now, before());
  assert.ok(c.fixturesMoved >= 1);
  const grown = pog("new", [sec(fx("a1", 10, [pl("A"), pl("B"), pl("C")]), fx("a2", 30, [pl("D"), pl("E")]), fx("a3", 50, []))]);
  assert.equal(countResetChanges(grown, before()).fixturesAdded, 1);
  const shrunk = pog("new", [sec(fx("a1", 10, [pl("A"), pl("B"), pl("C"), pl("D"), pl("E")]))]);
  const s = countResetChanges(shrunk, before());
  assert.equal(s.fixturesRemoved, 1); assert.equal(s.movedItems, 2); // D and E now sit on another shelf
});
test("an added section brings its fixtures and its items", () => {
  const now = pog("new", [sec(fx("a1", 10, [pl("A"), pl("B"), pl("C")]), fx("a2", 30, [pl("D"), pl("E")])), sec(fx("b1", 10, [pl("N1"), pl("N2")]))]);
  const c = countResetChanges(now, before());
  assert.equal(c.newItems, 2); assert.equal(c.fixturesAdded, 1); assert.equal(c.sectionsTouched, 1);
});
test("with nothing to compare to it is a full set: every item and fixture is new", () => {
  const c = countResetChanges(pog("first", [sec(fx("f1", 10, [pl("A"), pl("B")]), fx("f2", 30, [pl("C")]))]), null);
  assert.equal(c.firstSet, true); assert.equal(c.newItems, 3); assert.equal(c.fixturesAdded, 2); assert.equal(c.removedItems, 0);
  assert.equal(estimateResetHours(c, mergeLaborSettings(), "Bath").basis, "full set");
});

console.log("hours");
test("the estimate is setup plus a time standard for each kind of change, and shows its arithmetic", () => {
  const c = { newItems: 2, removedItems: 1, movedItems: 1, facingChanges: 1, fixturesAdded: 0, fixturesRemoved: 0, fixturesMoved: 0, sectionsTouched: 1 };
  const est = estimateResetHours(c, mergeLaborSettings(), "Bath");
  assert.equal(est.minutes, 30 + 2 * 4 + 3 + 2.5 + 1.5 + 5); // 50
  assert.equal(est.hours, 0.8);
  assert.equal(est.lines[0].label, "Setup per store visit");
  assert.equal(est.lines.reduce((t, l) => t + l.minutes, 0), 50);
});
test("a category factor scales the whole estimate; custom standards replace the defaults", () => {
  const c = { newItems: 2, removedItems: 0, movedItems: 0, facingChanges: 0, fixturesAdded: 0, fixturesRemoved: 0, fixturesMoved: 0, sectionsTouched: 0 };
  const s = mergeLaborSettings({ categoryFactor: { Bulky: 2 }, standards: { setup: 10, newItem: 10 } });
  assert.equal(estimateResetHours(c, s, "Bath").minutes, 30);
  assert.equal(estimateResetHours(c, s, "Bulky").minutes, 60);
  assert.equal(estimateResetHours(c, s, "Bulky").hours, 1);
});
test("settings merge fills in anything missing", () => {
  const s = mergeLaborSettings({ capacity: { store: { default: 20 } } });
  assert.equal(s.capacity.store.default, 20); assert.equal(s.capacity.crew.default, 16); assert.equal(s.standards.newItem, DEFAULT_LABOR_STANDARDS.newItem);
  assert.equal(mergeLaborSettings(null).defaultPool, "store");
});

console.log("capacity, pools, blackouts");
test("a store's own capacity beats its format, which beats the default", () => {
  const s = mergeLaborSettings({ capacity: { store: { default: 12, byFormat: { Express: 8 }, byStore: { x: 20 } } } });
  assert.equal(storeCapacityHours({ id: "x", format: "Express" }, "store", s), 20);
  assert.equal(storeCapacityHours({ id: "y", format: "Express" }, "store", s), 8);
  assert.equal(storeCapacityHours({ id: "z", format: "Supercenter" }, "store", s), 12);
  assert.equal(storeCapacityHours({ id: "z" }, "crew", s), 16);
});
test("a planogram's own pool wins, then its category's, then the default", () => {
  const s = mergeLaborSettings({ defaultPool: "store", poolByCategory: { Bath: "crew" } });
  assert.equal(poolForPlanogram({ category: "Bath" }, s), "crew");
  assert.equal(poolForPlanogram({ category: "Bath", laborPool: "store" }, s), "store");
  assert.equal(poolForPlanogram({ category: "Other" }, s), "store");
});
test("blackout events are found by type id or by a type label that says so", () => {
  const evs = [{ id: "1", name: "Holiday freeze", type: "blk", startDate: "2026-12-14", endDate: "2026-12-20" }, { id: "2", name: "Promo", type: "promo", startDate: "2026-12-01" }, { id: "3", name: "Inventory", type: "blackout", startDate: "2026-12-07" }];
  const r = blackoutRanges(evs, [{ id: "blk", label: "Corporate Blackout" }, { id: "promo", label: "Promo" }]);
  assert.deepEqual(r.map((b) => b.id), ["1", "3"]); assert.equal(r[1].end, "2026-12-07");
});

console.log("jobs");
const stores = [{ id: "a", name: "Store A", format: "Standard Grocery" }, { id: "b", name: "Store B", format: "Standard Grocery" }];
const changed = (id, extra = {}) => pog(id, [sec(fx("x", 10, [pl("A"), pl("B"), pl("N1"), pl("N2"), pl("N3")]))], extra);
const prior = () => pog("prior", [sec(fx("p", 10, [pl("A"), pl("B")]))], { status: "live" });
const S = mergeLaborSettings();
const jobsFor = (planograms, extra = {}) => buildResetJobs({ planograms, stores, settings: S, today: "2026-11-30", predecessorOf: () => prior(), ...extra });
test("only approved and pending planograms with a date and stores become jobs, one per store, minus completed stores", () => {
  const pgs = [
    changed("ok", { storeIds: ["a", "b"] }), changed("pend", { status: "pending", storeIds: ["a"] }), changed("draft", { status: "wip" }), changed("liveone", { status: "live" }),
    changed("nodate", { eventDate: "" }), changed("nostores", { storeIds: ["ghost"] }), changed("done", { storeIds: ["a", "b"], execution: { a: { status: "completed" } } }),
  ];
  const { jobs, skipped } = jobsFor(pgs);
  assert.deepEqual(jobs.map((j) => j.id).sort(), ["done::b", "ok::a", "ok::b", "pend::a"]);
  assert.deepEqual(skipped.map((s) => s.reason).sort(), ["no event date", "no stores assigned"]);
  assert.equal(jobsFor([changed("d", { status: "wip" })], { includeWip: true }).jobs.length, 1);
});
test("a planogram with no changes from the one it replaces makes no job", () => {
  const same = pog("same", [sec(fx("p", 10, [pl("A"), pl("B")]))]);
  const r = jobsFor([same]);
  assert.equal(r.jobs.length, 0); assert.match(r.skipped[0].reason, /no changes/);
});
test("each job's window opens at the pending date (or today) and closes on the event date", () => {
  const j = jobsFor([changed("w", { eventDate: "2026-12-21" })]).jobs[0];
  assert.equal(j.windowStart, "2026-11-30"); assert.equal(j.windowEnd, "2026-12-21"); assert.equal(j.pool, "store");
  const late = jobsFor([changed("w", { eventDate: "2027-02-01" })]).jobs[0];
  assert.equal(late.windowStart, "2027-01-11");
  assert.equal(jobsFor([changed("w", { eventDate: "2026-11-20" })]).jobs[0].overdue, true);
});

console.log("scheduling");
const job = (id, storeId, hours, over = {}) => ({ id, planogramId: id, planogramName: id, category: "Bath", storeId, storeName: storeId, hours, pool: "store", eventDate: "2026-12-21", windowStart: "2026-11-30", windowEnd: "2026-12-20", overdue: false, status: "approved", ...over });
const cap10 = mergeLaborSettings({ capacity: { store: { default: 10 }, crew: { default: 10 } } });
const sched = (jobs, extra = {}) => scheduleResets({ jobs, stores, settings: cap10, today: "2026-11-30", ...extra });
test("a job that fits goes in one week", () => {
  const r = sched([job("j1", "a", 6)]);
  assert.equal(r.jobs[0].assigned.length, 1); assert.equal(r.jobs[0].assigned[0].hours, 6); assert.equal(r.findings.length, 0);
});
test("two jobs at one store land in different weeks instead of piling into one", () => {
  const r = sched([job("j1", "a", 8), job("j2", "a", 8)]);
  const w = r.jobs.map((j) => j.assigned[0].weekStart);
  assert.notEqual(w[0], w[1]); assert.equal(r.rows[0].anyOver, false);
});
test("different stores do not share capacity", () => {
  const r = sched([job("j1", "a", 10), job("j2", "b", 10)]);
  assert.equal(r.jobs[0].assigned[0].weekStart, r.jobs[1].assigned[0].weekStart); assert.equal(r.findings.length, 0);
});
test("store associates and an outside crew are separate pools at the same store", () => {
  const r = sched([job("j1", "a", 10), job("j2", "a", 10, { pool: "crew" })]);
  assert.equal(r.jobs[0].assigned[0].weekStart, r.jobs[1].assigned[0].weekStart);
  assert.equal(r.rows.filter((x) => x.storeId === "a").length, 2);
});
test("a blackout week is never used", () => {
  const r = sched([job("j1", "a", 6)], { blackouts: [{ start: "2026-11-30", end: "2026-12-06" }, { start: "2026-12-14", end: "2026-12-14" }] });
  assert.equal(r.jobs[0].assigned[0].weekStart, "2026-12-07");
  assert.deepEqual(r.blackoutWeeks, ["2026-11-30", "2026-12-14"]);
});
test("a job bigger than any one week is split across weeks", () => {
  const r = sched([job("big", "a", 25)]);
  assert.equal(r.findings.length, 0);
  assert.equal(r.jobs[0].assigned.reduce((t, a) => t + a.hours, 0), 25); assert.ok(r.jobs[0].assigned.length >= 3);
  assert.ok(r.jobs[0].assigned.every((a) => a.hours <= 10 + 1e-9));
});
test("when the window cannot hold the work it says by how much, and the grid shows the overload", () => {
  const r = sched([job("big", "a", 45)]); // weeks Nov 30, Dec 7, Dec 14 = 30h
  const f = r.findings[0];
  assert.equal(f.type, "infeasible"); assert.equal(f.needHours, 45); assert.equal(f.windowHours, 30); assert.equal(f.shortfall, 15);
  assert.equal(r.rows[0].anyOver, true);
});
test("a window that is entirely blackout is reported as one", () => {
  const r = sched([job("j1", "a", 5)], { blackouts: [{ start: "2026-11-30", end: "2026-12-20" }] });
  assert.equal(r.findings[0].type, "blackout");
});
test("the last week only counts the days up to the event date", () => {
  const r = sched([job("j1", "a", 8, { windowStart: "2026-12-14", windowEnd: "2026-12-16", eventDate: "2026-12-16" })]); // Mon-Wed of one week: 3/7 x 10h = 4.3h
  assert.equal(r.findings[0].type, "infeasible"); assert.equal(r.findings[0].windowHours, 4.3);
});
test("a job whose event date has passed is placed this week and flagged", () => {
  const r = sched([job("late", "a", 5, { overdue: true, windowEnd: "2026-11-20", eventDate: "2026-11-20" })]);
  assert.equal(r.jobs[0].assigned[0].weekStart, "2026-11-30"); assert.equal(r.findings[0].type, "overdue");
});
test("the tightest windows are placed first so they get the weeks they need", () => {
  const tight = job("tight", "a", 10, { windowStart: "2026-12-07", windowEnd: "2026-12-13" });
  const loose = job("loose", "a", 10);
  const r = sched([loose, tight]);
  assert.equal(r.findings.length, 0);
  assert.equal(r.jobs.find((j) => j.id === "tight").assigned[0].weekStart, "2026-12-07");
  assert.notEqual(r.jobs.find((j) => j.id === "loose").assigned[0].weekStart, "2026-12-07");
});
test("the grid has one row per store and pool with a cell for every week, worst stores first", () => {
  const r = sched([job("j1", "a", 4), job("j2", "b", 45)]);
  assert.equal(r.rows[0].storeId, "b"); assert.equal(r.rows[0].cells.length, r.weeks.length);
  assert.equal(r.rows[0].totalHours, 45);
});

console.log("estimate accuracy");
test("actual hours are compared with the estimate recorded at completion", () => {
  const p = (id, ex) => ({ id, name: id, category: "Bath", execution: ex });
  const c = laborCalibration([
    p("p1", { a: { status: "completed", estimatedHours: 2, hoursSpent: 3 }, b: { status: "completed", estimatedHours: 2, hoursSpent: 3 } }),
    p("p2", { a: { status: "completed", estimatedHours: 4, hoursSpent: 4 }, b: { status: "in_progress", estimatedHours: 4, hoursSpent: 9 }, c: { status: "completed", estimatedHours: 4 } }),
  ]);
  assert.equal(c.stores, 3); assert.equal(c.rows.length, 2);
  assert.equal(c.ratio, 10 / 8); assert.equal(c.rows[0].planogramId, "p1"); // furthest from 1 first
  assert.equal(laborCalibration([]).ratio, null);
});
test("scaling standards multiplies every one of them", () => {
  const s = scaleStandards({ ...DEFAULT_LABOR_STANDARDS }, 1.5);
  assert.equal(s.setup, 45); assert.equal(s.newItem, 6); assert.equal(s.movedItem, 3.8);
  assert.deepEqual(scaleStandards(DEFAULT_LABOR_STANDARDS, 0), DEFAULT_LABOR_STANDARDS);
});

console.log(`\n${passed} passed`);
