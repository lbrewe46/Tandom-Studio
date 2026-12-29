// Phase 2: the link between a floor plan and the planogram library.
// A placement remembers which planogram it points to (planogramId) and the width and section cuts it had when it was placed.
// The library is the source of truth: width drives feet, so these helpers compare the plan with the library and report what changed.
import { gondolaById, effectiveFloorplanStatus } from "./model.js";
import { blockSections, layoutPlacements, validateFloorPlan } from "./geometry.js";

const EPS = 0.5; // inches
const sum = (a) => a.reduce((n, x) => n + x, 0);
const isCold = (g) => !!g && (g.kind === "cooler" || g.kind === "freezer");
const round = (x) => Math.round(x * 100) / 100;

// One planogram from the library, reduced to what the floor plan needs. Status is the effective status on `today` (as in the planogram lifecycle).
export function planogramSummary(p, { today, settings } = {}) {
  const sections = (p.sections || []).map((s) => Number(s.width) || 0).filter((w) => w > 0);
  const status = today ? effectiveFloorplanStatus({ status: p.status, eventDate: p.eventDate }, today, settings) : (p.status || "wip");
  return { id: p.id, name: p.name || "", category: p.category || "", status, eventDate: p.eventDate || null, widthIn: sum(sections), sectionWidthsIn: sections, doors: sections.length };
}
export const librarySummaries = (planograms, opts) => (planograms || []).map((p) => planogramSummary(p, opts)).filter((p) => p.widthIn > 0);

const STATUS_RANK = { live: 0, pending: 1, approved: 2, wip: 3, historical: 4 };

// Library sizes for a category, best first: not retired, then closest to the wanted width.
export function sizeOptions(library, category, { targetIn = null, includeHistorical = false, limit = 12 } = {}) {
  const q = (category || "").toLowerCase().trim();
  const rows = (library || []).filter((p) => (includeHistorical || p.status !== "historical") && (!q || `${p.category} ${p.name}`.toLowerCase().includes(q)));
  rows.sort((a, b) => (targetIn != null ? Math.abs(a.widthIn - targetIn) - Math.abs(b.widthIn - targetIn) : a.widthIn - b.widthIn) || STATUS_RANK[a.status] - STATUS_RANK[b.status]);
  return rows.slice(0, limit);
}

// What the library says about each placement of the plan.
export function linkPlacements(plan, library, { today, settings } = {}) {
  const byId = new Map((library || []).map((p) => [p.id, p]));
  const planStatus = today ? effectiveFloorplanStatus(plan, today, settings) : plan.status;
  return (plan.placements || []).map((pl) => {
    const lib = pl.planogramId ? byId.get(pl.planogramId) || null : null;
    const out = { placementId: pl.id, blockId: pl.blockId, name: pl.name, planogramId: pl.planogramId || null, widthIn: pl.widthIn, linked: !!lib, library: lib, issues: [] };
    if (!pl.planogramId) { out.issues.push({ type: pl.exists === false ? "to_be_drafted" : "not_linked" }); return out; }
    if (!lib) { out.issues.push({ type: "planogram_missing" }); return out; }
    if (Math.abs(lib.widthIn - pl.widthIn) > EPS) out.issues.push({ type: "planogram_resized", placedIn: pl.widthIn, libraryIn: lib.widthIn });
    if (lib.status === "historical") out.issues.push({ type: "planogram_retired" });
    // the planogram has to be Live by the day the floor plan goes live
    if (plan.eventDate && lib.status !== "live" && lib.status !== "historical") {
      if (lib.status === "wip" || !lib.eventDate || lib.eventDate > plan.eventDate) out.issues.push({ type: "planogram_not_ready", planogramStatus: lib.status, planogramDate: lib.eventDate, planDate: plan.eventDate });
    }
    return out;
  });
}

// Pull the library's current width, section cuts and name into the placements (all of them, or one).
export function syncPlacementsFromLibrary(plan, library, placementId = null) {
  const byId = new Map((library || []).map((p) => [p.id, p]));
  let changed = 0;
  const placements = (plan.placements || []).map((pl) => {
    if (placementId && pl.id !== placementId) return pl;
    const lib = pl.planogramId ? byId.get(pl.planogramId) : null;
    if (!lib) return pl;
    const same = Math.abs(lib.widthIn - pl.widthIn) <= 0.01 && pl.name === lib.name && JSON.stringify(pl.sectionWidthsIn || []) === JSON.stringify(lib.sectionWidthsIn);
    if (same) return pl;
    changed++;
    return { ...pl, widthIn: lib.widthIn, name: lib.name, sectionWidthsIn: lib.sectionWidthsIn };
  });
  return { plan: { ...plan, placements }, changed };
}

// Cooler and freezer blocks: a planogram's sections are doors, so its door count has to match the doors it sits on.
export function doorChecks(plan, library) {
  const byId = new Map((library || []).map((p) => [p.id, p]));
  const issues = [];
  for (const b of plan.blocks || []) {
    const g = gondolaById(plan, b.spans?.[0]?.gondolaId);
    if (!isCold(g)) continue;
    const secs = blockSections(plan, b);
    let at = 0;
    for (const pl of (plan.placements || []).filter((x) => x.blockId === b.id)) {
      const covered = secs.filter((s) => s.startInBlock >= at - EPS && s.startInBlock < at + pl.widthIn - EPS);
      const lib = pl.planogramId ? byId.get(pl.planogramId) : null;
      const doors = lib ? lib.doors : pl.sectionWidthsIn?.length || null;
      if (doors && doors !== covered.length) issues.push({ type: "door_count_mismatch", blockId: b.id, placementId: pl.id, planogramDoors: doors, blockDoors: covered.length });
      at += pl.widthIn;
    }
  }
  return issues;
}

// Planograms that need to be resized because the space they sit on is not their width: this is what feeds Minor and Major reset drafting.
// A block with one planogram wants a planogram as long as the block. A block with several is checked on the total (over is always a problem,
// under is reported as spare space). `options` are library sizes for the category, nearest the wanted width first.
export function resizeNeeds(plan, library, { tolerateUnderIn = 0 } = {}) {
  const out = [];
  for (const b of plan.blocks || []) {
    const lay = layoutPlacements(plan, b);
    const pls = (plan.placements || []).filter((p) => p.blockId === b.id);
    if (!pls.length) continue;
    if (lay.overflowIn > EPS) {
      const last = pls[pls.length - 1];
      const to = Math.max(0, last.widthIn - lay.overflowIn);
      out.push({ blockId: b.id, blockName: b.name, placementId: last.id, planogramId: last.planogramId || null, planogramName: last.name, fromIn: last.widthIn, toIn: round(to), reason: "block_shorter", options: sizeOptions(library, b.name, { targetIn: to, limit: 5 }) });
    } else if (pls.length === 1 && lay.leftoverIn > Math.max(EPS, tolerateUnderIn)) {
      const p = pls[0];
      out.push({ blockId: b.id, blockName: b.name, placementId: p.id, planogramId: p.planogramId || null, planogramName: p.name, fromIn: p.widthIn, toIn: round(lay.lengthIn), reason: "block_longer", options: sizeOptions(library, b.name, { targetIn: lay.lengthIn, limit: 5 }) });
    }
  }
  return out.map((r) => ({ ...r, exactSizeExists: r.options.some((o) => Math.abs(o.widthIn - r.toIn) <= 1), toBeDrafted: !r.options.some((o) => Math.abs(o.widthIn - r.toIn) <= 1) }));
}

// Resize requests across many saved floor plans, grouped by the planogram that has to change: this is the list reset drafting works from.
// Retired (Historical) plans are skipped. A request disappears by itself once the floor plan or the planogram is fixed.
// -> [{ key, planogramId, planogramName, category, fromIn, toIn, toBeDrafted, plans: [{ planId, planName, storeId, status, eventDate, blockName, reason }], earliestDate }]
export function resizeRequestsAcrossPlans(plans, planograms, { today, settings } = {}) {
  const library = librarySummaries(planograms, { today, settings });
  const groups = new Map();
  for (const plan of plans || []) {
    const eff = today ? effectiveFloorplanStatus(plan, today, settings) : plan.status;
    if (eff === "historical") continue;
    for (const r of resizeNeeds(plan, library)) {
      const lib = r.planogramId ? library.find((p) => p.id === r.planogramId) : null;
      const key = `${r.planogramId || `new:${r.blockName.toLowerCase()}`}|${Math.round(r.toIn)}`;
      const g = groups.get(key) || { key, planogramId: r.planogramId || null, planogramName: lib?.name || r.planogramName || r.blockName, category: lib?.category || r.blockName, fromIn: lib ? lib.widthIn : r.fromIn, toIn: r.toIn, toBeDrafted: r.toBeDrafted, options: r.options, plans: [], earliestDate: null };
      g.plans.push({ planId: plan.id, planName: plan.name, storeId: plan.storeId || null, status: eff, eventDate: plan.eventDate || null, blockName: r.blockName, reason: r.reason });
      if (plan.eventDate && (!g.earliestDate || plan.eventDate < g.earliestDate)) g.earliestDate = plan.eventDate;
      groups.set(key, g);
    }
  }
  return [...groups.values()].sort((a, b) => (a.earliestDate || "9999").localeCompare(b.earliestDate || "9999") || b.plans.length - a.plans.length);
}

// Everything the editor shows for the link, in one pass.
export function linkReport(plan, planograms, { today, settings } = {}) {
  const library = librarySummaries(planograms, { today, settings });
  const links = linkPlacements(plan, library, { today, settings });
  const doors = doorChecks(plan, library);
  const resize = resizeNeeds(plan, library);
  const issues = [...links.flatMap((l) => l.issues.map((i) => ({ ...i, placementId: l.placementId, blockId: l.blockId, name: l.name }))), ...doors];
  const counts = {};
  for (const i of issues) counts[i.type] = (counts[i.type] || 0) + 1;
  return { library, links, doors, resize, issues, counts, linked: links.filter((l) => l.linked).length, total: links.length };
}


// What needs fixing on a plan, in the three groups the editor shows: the layout itself (blocks too small for their planograms, sections in two
// blocks, and so on), the link to the planogram library (resized, retired, not ready by the event date, door count) and planograms that
// need a different size. "To be drafted" is not counted: it is a request in progress, not a fault. Same rules as the editor's own list.
export function floorPlanWarnings(plan, planograms, { today, settings } = {}) {
  const layout = validateFloorPlan(plan, settings).filter((i) => i.type !== "unassigned_sections").length;
  const link = linkReport(plan, planograms, { today, settings });
  const links = link.issues.filter((i) => i.type !== "to_be_drafted").length;
  const resize = link.resize.length;
  return { layout, links, resize, total: layout + links + resize };
}
