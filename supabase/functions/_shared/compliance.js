// Photo compliance: comparing a store's photo of a section with the planogram that should be there, scoring it, and turning misses
// into store tasks. Pure functions (no React, no database, no model call) so the browser, the compliance-check Edge Function and
// the Node tests all run the same code.
//
// A "position" is one product placement on a shelf of a section, named by shelf (1 = top) and place on that shelf (1 = left):
// ref "s2p3" is the third product on the second shelf from the top. The AI answers per position; this file does the maths.
//
// Score = weighted average of four rates over what could be judged:
//   placement  the item is there and in its place        facings  the facing count matches
//   tags       the shelf tag is there                      extras   no unplanned items in the section
// Out-of-stock gaps are not misses (reported on their own), photos or findings the AI is unsure about are held out until a
// reviewer decides, and tags carry weight 0 by default so they are reported but do not lower the score.

export const DEFAULT_COMPLIANCE_SETTINGS = {
  weights: { placement: 50, facings: 40, extras: 10, tags: 0 },
  threshold: { default: 90, byCategory: {} },   // pass mark in percent
  minConfidence: 0.7,                           // findings below this go to a reviewer
  taskDueDays: 3,
  dailyChecksPerStore: 30,                      // cap on AI checks per store per day
  sameMissStores: 3,                            // a miss at this many stores (and 30%+) is reported as a planogram problem
};

export function mergeComplianceSettings(saved) {
  const s = saved && typeof saved === "object" ? saved : {};
  return {
    ...DEFAULT_COMPLIANCE_SETTINGS, ...s,
    weights: { ...DEFAULT_COMPLIANCE_SETTINGS.weights, ...(s.weights || {}) },
    threshold: { default: DEFAULT_COMPLIANCE_SETTINGS.threshold.default, ...(s.threshold || {}), byCategory: { ...((s.threshold || {}).byCategory || {}) } },
  };
}
export const thresholdFor = (category, settings) => {
  const v = Number(settings?.threshold?.byCategory?.[category]);
  return Number.isFinite(v) && v > 0 ? v : Number(settings?.threshold?.default) || 90;
};

// ---- what the planogram says should be on the section ----------------------------------------------------------------
export function expectedPositions(planogram, sectionIndex, products, upcOf) {
  const productById = products instanceof Map ? products : new Map((products || []).map((p) => [p.id, p]));
  const sec = (planogram?.sections || [])[sectionIndex];
  if (!sec) return [];
  const shelves = (sec.fixtures || []).filter((f) => (f.placements || []).some((p) => p.productId))
    .slice().sort((a, b) => (b.notchY || 0) - (a.notchY || 0));
  const out = [];
  shelves.forEach((fx, si) => {
    (fx.placements || []).filter((p) => p.productId).forEach((pl, pi) => {
      const prod = productById.get(pl.productId);
      if (prod?.isPlaceholder) return; // a "?" box can't be checked; its place number is kept so the others still line up
      out.push({
        ref: `s${si + 1}p${pi + 1}`, shelf: si + 1, position: pi + 1, productId: pl.productId,
        name: prod?.name || "Unknown product", upc: (upcOf && prod ? upcOf(prod) : "") || prod?.upc || prod?.sku || "",
        facings: Math.max(1, Math.round(Number(pl.facings) || 1)),
      });
    });
  });
  return out;
}

// ---- cleaning what the model returned --------------------------------------------------------------------------------
const clamp01 = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0; };
const TAGS = ["present", "missing", "not_visible"];
export function sanitizeFindings(raw, expected) {
  const r = raw && typeof raw === "object" ? raw : {};
  const q = r.photo && typeof r.photo === "object" ? r.photo : {};
  const result = {
    quality: { usable: q.usable !== false, reason: String(q.reason || "").slice(0, 200) },
    positions: {}, extras: [],
  };
  const known = new Set((expected || []).map((e) => e.ref));
  (Array.isArray(r.positions) ? r.positions : []).forEach((p) => {
    if (!p || !known.has(p.ref) || result.positions[p.ref]) return;
    const fac = p.facingsFound === null || p.facingsFound === undefined ? null : Math.round(Number(p.facingsFound));
    result.positions[p.ref] = {
      present: p.present === true, inRightPlace: p.inRightPlace === true,
      facingsFound: Number.isFinite(fac) && fac >= 0 ? fac : null,
      tag: TAGS.includes(p.tag) ? p.tag : "not_visible",
      stockOut: p.stockOut === true, confidence: clamp01(p.confidence), note: String(p.note || "").slice(0, 200),
    };
  });
  (Array.isArray(r.extras) ? r.extras : []).slice(0, 20).forEach((x) => {
    if (x && typeof x === "object" && x.description) result.extras.push({ description: String(x.description).slice(0, 160), confidence: clamp01(x.confidence) });
  });
  return result;
}

// What the AI itself concluded for a position (used to track how often reviewers agree with it)
export const aiSaysCompliant = (f) => !!f && f.present && f.inRightPlace;

// ---- scoring one section ---------------------------------------------------------------------------------------------
const COMPONENTS = ["placement", "facings", "tags", "extras"];
export const emptyComponents = () => ({ placement: { ok: 0, n: 0 }, facings: { ok: 0, n: 0 }, tags: { ok: 0, n: 0 }, extras: { ok: 0, n: 0 } });
export function scoreFromComponents(c, settings) {
  let num = 0, den = 0;
  COMPONENTS.forEach((k) => {
    const w = Number(settings?.weights?.[k]) || 0;
    if (w > 0 && c[k].n > 0) { num += w * (c[k].ok / c[k].n); den += w; }
  });
  return den > 0 ? Math.round((num / den) * 1000) / 10 : null;
}
export const addComponents = (a, b) => { const out = emptyComponents(); COMPONENTS.forEach((k) => { out[k] = { ok: a[k].ok + b[k].ok, n: a[k].n + b[k].n }; }); return out; };

// check = { result, reviews:{ref:{decision:"ok"|"fail"}}, disputes:{ref:{note}} }
export function scoreSection({ expected, check, settings }) {
  const result = check?.result;
  const comp = emptyComponents();
  const base = { positions: [], components: comp, score: null, usable: !!result && result.quality?.usable !== false, outOfStock: 0, extras: 0, failKeys: [], passKeys: [], needsReview: 0 };
  if (!result) return { ...base, usable: false, reason: "Not checked yet" };
  if (!base.usable) return { ...base, reason: result.quality?.reason || "The photo couldn't be used" };
  const minConf = Number(settings?.minConfidence) || 0;
  let evaluated = 0;
  expected.forEach((e) => {
    const f = result.positions?.[e.ref];
    const review = check.reviews?.[e.ref];
    const disputed = !!check.disputes?.[e.ref];
    const pos = { ...e, finding: f || null, status: "ok", failures: [], disputed, reviewed: !!review, note: f?.note || "" };
    const keyOf = (kind) => `${e.ref}:${kind}`;
    const fail = (kind) => { pos.failures.push(kind); base.failKeys.push(keyOf(kind)); };
    if (review) {                                   // a person's call settles it
      comp.placement.n++; evaluated++;
      if (review.decision === "ok") { comp.placement.ok++; base.passKeys.push(keyOf("placement"), keyOf("facings")); } else { pos.status = "fail"; fail("placement"); }
    } else if (!f) { pos.status = "unverified"; base.needsReview++; }
    else if (f.confidence < minConf || disputed) { pos.status = "review"; base.needsReview++; }
    else if (!f.present) {
      if (f.stockOut) { pos.status = "stockout"; base.outOfStock++; }
      else { comp.placement.n++; evaluated++; pos.status = "fail"; fail("placement"); }
    } else {
      comp.placement.n++; evaluated++;
      if (f.inRightPlace) {
        comp.placement.ok++; base.passKeys.push(keyOf("placement"));
        if (f.facingsFound !== null) {
          comp.facings.n++;
          if (f.facingsFound === e.facings) { comp.facings.ok++; base.passKeys.push(keyOf("facings")); } else { pos.status = "fail"; fail("facings"); }
        }
      } else { pos.status = "fail"; fail("placement"); }
      if (f.tag !== "not_visible") {
        comp.tags.n++;
        if (f.tag === "present") comp.tags.ok++; else { pos.tagMissing = true; if (Number(settings?.weights?.tags) > 0) fail("tag"); }
      }
    }
    base.positions.push(pos);
  });
  const extras = (result.extras || []).filter((x) => x.confidence >= minConf);
  base.extras = extras.length;
  base.extraList = extras;
  if (evaluated > 0) { comp.extras.n = evaluated; comp.extras.ok = Math.max(0, evaluated - extras.length); }
  extras.forEach((x, i) => base.failKeys.push(`x${i + 1}:extra`));
  base.score = scoreFromComponents(comp, settings);
  return base;
}

// ---- a store's current compliance ------------------------------------------------------------------------------------
// The latest usable photo of each section of each LIVE planogram assigned to the store. Photos of sets that are not live yet are
// kept for review but do not count.
export function storeCompliance({ store, planograms, products, settings, statusOf, upcOf }) {
  const productById = products instanceof Map ? products : new Map((products || []).map((p) => [p.id, p]));
  const photos = (store.photos || []).filter((p) => p.compliance?.result && p.compliance.planogramId != null);
  const latest = new Map();
  photos.slice().sort((a, b) => (a.uploadedAt || "").localeCompare(b.uploadedAt || "")).forEach((p) => {
    if (p.compliance.result.quality?.usable === false) return;
    latest.set(`${p.compliance.planogramId}::${p.compliance.sectionIndex}`, p);
  });
  const categories = [];
  (planograms || []).filter((pg) => (pg.storeIds || []).includes(store.id) && (statusOf ? statusOf(pg) : pg.status) === "live" && pg.execution?.[store.id]?.status !== "rejected")
    .forEach((pg) => {
      const sections = (pg.sections || []).map((_, i) => {
        const photo = latest.get(`${pg.id}::${i}`) || null;
        const expected = expectedPositions(pg, i, productById, upcOf);
        const scored = photo ? scoreSection({ expected, check: photo.compliance, settings }) : null;
        return { index: i, photo, expected, scored };
      }).filter((s) => s.expected.length > 0);
      if (sections.length === 0) return;
      const done = sections.filter((s) => s.scored && s.scored.usable);
      const components = done.reduce((acc, s) => addComponents(acc, s.scored.components), emptyComponents());
      const score = scoreFromComponents(components, settings);
      const threshold = thresholdFor(pg.category, settings);
      categories.push({
        category: pg.category || "Uncategorized", planogramId: pg.id, planogramName: pg.name, sections, components, score, threshold,
        pass: score === null ? null : score >= threshold, coverage: { done: done.length, total: sections.length },
        outOfStock: done.reduce((t, s) => t + s.scored.outOfStock, 0), needsReview: done.reduce((t, s) => t + s.scored.needsReview, 0),
      });
    });
  const components = categories.reduce((acc, c) => addComponents(acc, c.components), emptyComponents());
  const score = scoreFromComponents(components, settings);
  return { storeId: store.id, categories, components, score, pass: score === null ? null : score >= thresholdFor(null, settings), coverage: categories.reduce((a, c) => ({ done: a.done + c.coverage.done, total: a.total + c.coverage.total }), { done: 0, total: 0 }) };
}

// fixes ordered by what they are worth: the points a store gains by correcting each one
export function fixList(compliance, settings) {
  const items = [];
  compliance.categories.forEach((cat) => cat.sections.forEach((s) => {
    if (!s.scored?.usable) return;
    s.scored.positions.forEach((p) => p.failures.forEach((kind) => items.push({ category: cat.category, planogramId: cat.planogramId, planogramName: cat.planogramName, sectionIndex: s.index, ref: p.ref, shelf: p.shelf, position: p.position, name: p.name, kind, text: describeMiss(p, kind) })));
    (s.scored.extraList || []).forEach((x, i) => items.push({ category: cat.category, planogramId: cat.planogramId, planogramName: cat.planogramName, sectionIndex: s.index, ref: `x${i + 1}`, kind: "extra", name: x.description, text: `Not on the planogram: ${x.description}` }));
  }));
  const wt = settings?.weights || {};
  const weight = (k) => Number(k === "tag" ? wt.tags : wt[k === "extra" ? "extras" : k]) || 0;
  return items.sort((a, b) => weight(b.kind) - weight(a.kind) || a.sectionIndex - b.sectionIndex);
}
export function describeMiss(p, kind) {
  const where = `Shelf ${p.shelf}, position ${p.position}`;
  if (kind === "placement") return p.finding && p.finding.present ? `${where}: ${p.name} is in the wrong place.` : `${where}: ${p.name} is missing.`;
  if (kind === "facings") return `${where}: ${p.name} should have ${p.facings} facing${p.facings === 1 ? "" : "s"}${p.finding?.facingsFound != null ? `, found ${p.finding.facingsFound}` : ""}.`;
  if (kind === "tag") return `${where}: shelf tag for ${p.name} is missing.`;
  return `${where}: ${p.name}`;
}

// ---- tasks -----------------------------------------------------------------------------------------------------------
export const COMPLIANCE_TASK_TYPE = "compliance_fix";
const addDaysISO = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);

// New tasks for a section's misses; skips any miss that already has an open task
export function buildFixTasks({ planogram, sectionIndex, photoId, scored, existingTasks, settings, today, newId }) {
  const open = new Set((existingTasks || []).filter((t) => t.status === "open" && t.sourceKey).map((t) => t.sourceKey));
  const out = [];
  if (!scored?.usable) return out;
  const push = (ref, kind, text) => {
    const sourceKey = `cmp:${planogram.id}:${sectionIndex}:${ref}:${kind}`;
    if (open.has(sourceKey)) return;
    open.add(sourceKey);
    out.push({
      id: newId ? newId("task") : `task-${out.length}-${sourceKey}`, type: COMPLIANCE_TASK_TYPE, status: "open", sourceKey,
      description: `${planogram.name || "Planogram"}, section ${sectionIndex + 1}. ${text}`, dueDate: addDaysISO(today, Number(settings?.taskDueDays) || 3),
      createdAt: new Date().toISOString(), completedAt: null, source: { photoId, planogramId: planogram.id, sectionIndex, ref },
    });
  };
  scored.positions.forEach((p) => p.failures.forEach((k) => push(p.ref, k, describeMiss(p, k))));
  (scored.extraList || []).forEach((x, i) => push(`x${i + 1}`, "extra", `Not on the planogram: ${x.description}. Remove it from this section.`));
  return out;
}

// After a new photo of a section: close open tasks for misses that the new photo shows as fixed
export function closeVerifiedTasks({ tasks, planogramId, sectionIndex, scored, now }) {
  if (!scored?.usable) return tasks;
  const passed = new Set(scored.passKeys.map((k) => `cmp:${planogramId}:${sectionIndex}:${k}`));
  if (scored.extras === 0) (tasks || []).forEach((t) => { if (t.sourceKey?.startsWith(`cmp:${planogramId}:${sectionIndex}:x`)) passed.add(t.sourceKey); });
  return (tasks || []).map((t) => (t.status === "open" && t.sourceKey && passed.has(t.sourceKey) ? { ...t, status: "completed", completedAt: now || new Date().toISOString(), verifiedByPhoto: true } : t));
}

// ---- planner roll-ups --------------------------------------------------------------------------------------------------
export function complianceMatrix({ stores, planograms, products, settings, statusOf, upcOf }) {
  const productById = new Map((products || []).map((p) => [p.id, p]));
  const cats = new Set();
  const rows = (stores || []).map((s) => {
    const c = storeCompliance({ store: s, planograms, products: productById, settings, statusOf, upcOf });
    const byCategory = {};
    c.categories.forEach((x) => { cats.add(x.category); byCategory[x.category] = x; });
    return { storeId: s.id, name: s.name, region: s.region || "", overall: c, byCategory };
  }).filter((r) => r.overall.coverage.total > 0);
  const categories = [...cats].sort();
  const summary = {};
  categories.forEach((cat) => {
    const list = rows.map((r) => r.byCategory[cat]).filter(Boolean);
    const scored = list.filter((x) => x.score !== null);
    summary[cat] = { stores: list.length, scored: scored.length, passing: scored.filter((x) => x.pass).length, avg: scored.length ? Math.round((scored.reduce((t, x) => t + x.score, 0) / scored.length) * 10) / 10 : null };
  });
  return { rows, categories, summary };
}

// Misses that repeat across stores: the planogram, not the stores, may be the problem
export function sameMissReport({ rows, settings }) {
  const agg = new Map();
  rows.forEach((r) => Object.values(r.byCategory).forEach((cat) => cat.sections.forEach((s) => {
    if (!s.scored?.usable) return;
    s.scored.positions.forEach((p) => {
      if (p.status === "review" || p.status === "unverified" || p.status === "stockout") return;
      const key = `${cat.planogramId}:${s.index}:${p.ref}`;
      const a = agg.get(key) || { planogramId: cat.planogramId, planogramName: cat.planogramName, sectionIndex: s.index, ref: p.ref, shelf: p.shelf, position: p.position, name: p.name, scored: 0, failed: 0, stores: [] };
      a.scored++;
      if (p.failures.some((k) => k !== "tag")) { a.failed++; a.stores.push(r.name); }
      agg.set(key, a);
    });
  })));
  const min = Number(settings?.sameMissStores) || 3;
  return [...agg.values()].filter((a) => a.failed >= min && a.failed / a.scored >= 0.3).sort((a, b) => b.failed - a.failed);
}

// Positions waiting for a person: AI unsure, couldn't be checked, or disputed by the store
export function reviewQueue({ stores, planograms, products, settings, statusOf }) {
  const productById = new Map((products || []).map((p) => [p.id, p]));
  const out = [];
  (stores || []).forEach((s) => (s.photos || []).forEach((photo) => {
    const c = photo.compliance;
    if (!c?.result || c.result.quality?.usable === false) return;
    const pg = (planograms || []).find((p) => p.id === c.planogramId);
    if (!pg) return;
    const expected = expectedPositions(pg, c.sectionIndex, productById);
    scoreSection({ expected, check: c, settings }).positions.forEach((p) => {
      if (p.reviewed) return;
      if (p.status === "review" || p.status === "unverified" || p.disputed) out.push({ storeId: s.id, storeName: s.name, photoId: photo.id, planogramId: pg.id, planogramName: pg.name, sectionIndex: c.sectionIndex, position: p, reason: p.disputed ? "Disputed by the store" : p.status === "unverified" ? "The AI gave no answer" : "The AI wasn't sure", disputeNote: c.disputes?.[p.ref]?.note || "" });
    });
  }));
  return out;
}

// How often reviewers agree with the AI's own call
export function aiAccuracy(stores) {
  let reviewed = 0, agreed = 0;
  (stores || []).forEach((s) => (s.photos || []).forEach((photo) => {
    const c = photo.compliance; if (!c?.reviews) return;
    Object.entries(c.reviews).forEach(([ref, r]) => {
      const f = c.result?.positions?.[ref]; if (!f) return;
      reviewed++;
      const ai = f.present && f.inRightPlace;
      if (ai === (r.decision === "ok")) agreed++;
    });
  }));
  return { reviewed, agreed, rate: reviewed ? agreed / reviewed : null };
}

// Bring a store's task list in line with one photo's result: close tasks the photo shows as fixed, add tasks for new misses.
export function syncFixTasks({ tasks, photo, planogram, products, settings, today, newId, now }) {
  const c = photo?.compliance;
  if (!c?.result || !planogram) return tasks || [];
  const scored = scoreSection({ expected: expectedPositions(planogram, c.sectionIndex, products), check: c, settings });
  if (!scored.usable) return tasks || [];
  const closed = closeVerifiedTasks({ tasks, planogramId: planogram.id, sectionIndex: c.sectionIndex, scored, now });
  return [...closed, ...buildFixTasks({ planogram, sectionIndex: c.sectionIndex, photoId: photo.id, scored, existingTasks: closed, settings, today, newId })];
}
