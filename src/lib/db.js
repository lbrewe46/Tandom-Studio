import { supabase, supabaseConfigured } from "./supabaseClient.js";
import { ADJ_KEY, normalizeDoc } from "./floorplan/rules.js";
import { FIXTURE_KEY, normalizeFixtureDoc } from "./floorplan/fixtures.js";
import { planToRow, planFromRow, planSummaryFromRow, planListColumns, blueprintToRow, blueprintFromRow } from "./floorplan/records.js";

export { supabase, supabaseConfigured };

// tracks in-flight writes so the app can show a "saving…" indicator and warn before the tab
// closes/refreshes mid-save — same contract the app already relied on with localStorage/window.storage
let pendingWrites = 0;
export const pendingWriteListeners = new Set();
function notifyPendingWriteListeners() { pendingWriteListeners.forEach((fn) => fn(pendingWrites)); }
function trackWriteStart() { pendingWrites++; notifyPendingWriteListeners(); }
function trackWriteEnd() { pendingWrites = Math.max(0, pendingWrites - 1); notifyPendingWriteListeners(); }

// Resolves once no saves are in flight (or after timeoutMs, so a stuck save can't hang the UI).
// Anything that asks the *server* to read data the user just edited — like the draft-reset Edge
// Function — should wait on this first, or it will analyze the previous saved version.
export function waitForPendingWrites(timeoutMs = 10000) {
  if (pendingWrites === 0) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); pendingWriteListeners.delete(check); resolve(); };
    const check = (n) => { if (n === 0) done(); };
    const timer = setTimeout(done, timeoutMs);
    pendingWriteListeners.add(check);
  });
}

if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", (e) => {
    if (pendingWrites > 0) {
      e.preventDefault();
      e.returnValue = "Changes are still saving — leaving now may lose recent work.";
      return e.returnValue;
    }
  });
}

async function currentUserId() {
  if (!supabase) return null;
  try {
    const { data } = await supabase.auth.getUser();
    return data?.user?.id || null;
  } catch (e) {
    return null;
  }
}

// -------------------------------------------------------------------
// Settings namespace (schema:product, schema:fixture, settings:*) —
// arbitrary string key -> string value, stored in app_settings(key, value)
// -------------------------------------------------------------------

export async function safeGet(key) {
  if (!supabase) return null;
  try {
    const { data, error } = await supabase.from("app_settings").select("value").eq("key", key).maybeSingle();
    if (error || !data) return null;
    return typeof data.value === "string" ? data.value : JSON.stringify(data.value);
  } catch (e) {
    return null;
  }
}

export async function safeSet(key, value) {
  if (!supabase) return false;
  trackWriteStart();
  try {
    const userId = await currentUserId();
    const { error } = await supabase.from("app_settings").upsert({ key, value, updated_by: userId });
    return !error;
  } catch (e) {
    return false;
  } finally {
    trackWriteEnd();
  }
}

export async function safeDelete(key) {
  if (!supabase) return;
  trackWriteStart();
  try {
    await supabase.from("app_settings").delete().eq("key", key);
  } catch (e) {
    /* ignore */
  } finally {
    trackWriteEnd();
  }
}

// -------------------------------------------------------------------
// Entity kinds (product / fixture / planogram / store / perf) — each
// row is {id, data jsonb}; "data" holds the full object exactly as the
// app already reads/writes it, so no shape changes were needed anywhere
// else in the app to make this swap.
// -------------------------------------------------------------------

const KIND_TABLE = {
  product: "products",
  fixture: "fixtures",
  planogram: "planograms",
  store: "stores",
  perf: "performance",
};

export async function loadIndexed(kind) {
  if (!supabase) return [];
  const table = KIND_TABLE[kind];
  if (!table) return [];
  try {
    const { data, error } = await supabase.from(table).select("data");
    if (error || !data) return [];
    return data.map((row) => row.data);
  } catch (e) {
    return [];
  }
}

export async function saveIndexed(kind, obj) {
  const table = KIND_TABLE[kind];
  if (!supabase || !table) return;
  trackWriteStart();
  try {
    const userId = await currentUserId();
    await supabase.from(table).upsert({ id: obj.id, data: obj, updated_by: userId });
  } catch (e) {
    /* ignore — matches the app's existing fire-and-forget save contract */
  } finally {
    trackWriteEnd();
  }
}

export async function deleteIndexed(kind, id) {
  const table = KIND_TABLE[kind];
  if (!supabase || !table) return;
  trackWriteStart();
  try {
    await supabase.from(table).delete().eq("id", id);
  } catch (e) {
    /* ignore */
  } finally {
    trackWriteEnd();
  }
}

// -------------------------------------------------------------------
// Proposals + activity log (Phase 3). Agents write Proposals through an
// Edge Function; people only read them and record a decision through the
// review_proposal() database function — there is no direct write path.
// -------------------------------------------------------------------

// Pending Proposals, newest first. `ok` is false when the table can't be read (e.g. the latest
// schema.sql hasn't been run yet) so callers can fall back instead of treating it as "none".
export async function loadPendingProposals() {
  if (!supabase) return { ok: false, rows: [] };
  try {
    // Paged, because a chain-wide assortment run can leave thousands of drafts waiting.
    const PAGE = 1000, MAX = 10000;
    const rows = [];
    for (let from = 0; from < MAX; from += PAGE) {
      const { data, error } = await supabase
        .from("proposals")
        .select("id, agent_id, target_type, target_id, reason, score, status, requested_by, created_at")
        .eq("status", "pending")
        .order("created_at", { ascending: false })
        .range(from, from + PAGE - 1);
      if (error || !data) return { ok: false, rows: [] };
      rows.push(...data);
      if (data.length < PAGE) break;
    }
    return { ok: true, rows };
  } catch (e) {
    return { ok: false, rows: [] };
  }
}

// Records an Admin / Category Manager's decision ("approved" | "rejected"). Throws with the
// database's message (wrong role, already decided differently, …) so the caller can show it.
export async function reviewProposal(proposalId, decision, note) {
  if (!supabase) throw new Error("Supabase isn't configured.");
  const { data, error } = await supabase.rpc("review_proposal", { p_id: proposalId, p_decision: decision, p_note: note || null });
  if (error) throw new Error(error.message);
  return data;
}

// id -> display name (falls back to email) for the given user ids.
export async function loadProfileNames(ids) {
  const unique = [...new Set((ids || []).filter(Boolean))];
  if (!supabase || unique.length === 0) return {};
  try {
    const { data, error } = await supabase.from("profiles").select("id, display_name, email").in("id", unique);
    if (error || !data) return {};
    return Object.fromEntries(data.map((p) => [p.id, p.display_name || p.email || "Someone"]));
  } catch (e) {
    return {};
  }
}

// Newest-first activity for any of the given target ids (a planogram and the version it was
// drafted from, say), with the people involved resolved to names.
export async function loadActivity(targetIds, limit = 100) {
  const ids = [...new Set((targetIds || []).filter(Boolean))];
  if (!supabase || ids.length === 0) return { ok: true, rows: [], names: {} };
  try {
    const { data, error } = await supabase
      .from("activity_log")
      .select("id, actor_type, actor_id, action, target_type, target_id, detail, created_at")
      .in("target_id", ids)
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error || !data) return { ok: false, rows: [], names: {}, error: error?.message };
    const userIds = data.flatMap((r) => [r.actor_type === "user" ? r.actor_id : null, r.detail?.requestedBy]);
    return { ok: true, rows: data, names: await loadProfileNames(userIds) };
  } catch (e) {
    return { ok: false, rows: [], names: {}, error: e?.message };
  }
}

// -------------------------------------------------------------------
// Edge Functions + applying proposals (Phase 4)
// -------------------------------------------------------------------

// Calls an Edge Function and returns its JSON. On failure throws an Error carrying the
// function's own message when it sent one (e.g. "Your role is not permitted…"), else a generic one.
export async function invokeEdgeFunction(name, body) {
  if (!supabase) throw new Error("Supabase isn't configured.");
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    let message = error.message || `The ${name} function couldn't be reached.`;
    try { const detail = await error.context.json(); if (detail?.error) message = detail.detail ? `${detail.error} (${detail.detail})` : detail.error; } catch (e) { /* keep the generic message */ }
    throw new Error(message);
  }
  return data;
}

// One full Proposal, including its proposed change set (the pending list leaves that out).
export async function loadProposal(proposalId) {
  if (!supabase) return { ok: false, error: "Supabase isn't configured." };
  try {
    const { data, error } = await supabase.from("proposals").select("*").eq("id", proposalId).maybeSingle();
    if (error) return { ok: false, error: error.message };
    if (!data) return { ok: false, error: "This proposal no longer exists." };
    return { ok: true, row: data };
  } catch (e) {
    return { ok: false, error: e?.message || "Couldn't load the proposal." };
  }
}

// Approving a proposal: the apply-proposal function builds the new WIP version and commits it
// (planogram + proposal status + activity entry) in one step. Resolves { planogramId, planogram }.
export function applyProposal(proposalId) {
  return invokeEdgeFunction("apply-proposal", { proposalId });
}

// -------------------------------------------------------------------
// Reset Impact + Execution Follow-up agents
// -------------------------------------------------------------------

// Measured resets (one row per Live version). `ids`, when given, limits to those versions or the
// versions that replaced them (so a source version's Activity can show how its reset turned out).
export async function loadResetImpacts(ids) {
  if (!supabase) return { ok: false, rows: [] };
  try {
    let q = supabase.from("reset_impacts").select("planogram_id, baseline_planogram_id, proposal_id, go_live_date, params, result, computed_at");
    const list = [...new Set((ids || []).filter(Boolean))];
    if (ids) {
      if (list.length === 0) return { ok: true, rows: [] };
      const inList = `(${list.map((x) => `"${String(x).replace(/"/g, "")}"`).join(",")})`;
      q = q.or(`planogram_id.in.${inList},baseline_planogram_id.in.${inList}`);
    }
    const { data, error } = await q.order("computed_at", { ascending: false }).limit(1000);
    if (error || !data) return { ok: false, rows: [], error: error?.message };
    return { ok: true, rows: data };
  } catch (e) {
    return { ok: false, rows: [], error: e?.message };
  }
}

export async function loadEscalations() {
  if (!supabase) return { ok: false, rows: [] };
  try {
    const { data, error } = await supabase
      .from("escalations")
      .select("id, planogram_id, planogram_name, store_id, store_name, kind, days_overdue, reason, prior_escalations, status, created_at, resolved_at, resolution")
      .order("created_at", { ascending: false })
      .limit(200);
    if (error || !data) return { ok: false, rows: [], error: error?.message };
    return { ok: true, rows: data };
  } catch (e) {
    return { ok: false, rows: [], error: e?.message };
  }
}

export async function resolveEscalation(id, note) {
  if (!supabase) throw new Error("Supabase isn't configured.");
  const { data: auth } = await supabase.auth.getUser();
  const { error } = await supabase.from("escalations")
    .update({ status: "resolved", resolved_at: new Date().toISOString(), resolved_by: auth?.user?.id || null, resolution: note || "Resolved by a person" })
    .eq("id", id);
  if (error) throw new Error(error.message);
}

// Admin-only usage numbers (DAU/WAU/MAU, stickiness, session length and counts), computed in the database.
export async function loadUsageMetrics(days, timeZone) {
  if (!supabase) return { ok: false, error: "Supabase isn't configured." };
  try {
    const { data, error } = await supabase.rpc("usage_metrics", { p_days: days, p_tz: timeZone || "UTC" });
    if (error) return { ok: false, error: error.message };
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: e?.message || "Couldn't load usage." };
  }
}

// -------------------------------------------------------------------
// Assortment plans: approved Assortment Planner output with dates and a status
// -------------------------------------------------------------------

// Newest first. `ok` is false when the table can't be read (schema.sql not run yet).
export async function loadAssortmentPlans() {
  if (!supabase) return { ok: false, rows: [], error: "Supabase isn't configured." };
  try {
    const { data, error } = await supabase.from("assortment_plans").select("*").order("created_at", { ascending: false }).limit(500);
    if (error || !data) return { ok: false, rows: [], error: error?.message };
    return { ok: true, rows: data };
  } catch (e) {
    return { ok: false, rows: [], error: e?.message };
  }
}

// Creates (no id) or updates (with id) a plan. Throws with the database's message so the caller can show it.
export async function saveAssortmentPlan(plan) {
  if (!supabase) throw new Error("Supabase isn't configured.");
  const row = {
    name: plan.name, category: plan.category || null, status: plan.status || "draft",
    effective_date: plan.effective_date || null, review_by: plan.review_by || null, notes: plan.notes || null,
    proposal_ids: plan.proposal_ids || [], items: plan.items || [], event_id: plan.event_id || null,
  };
  const q = plan.id ? supabase.from("assortment_plans").update(row).eq("id", plan.id) : supabase.from("assortment_plans").insert(row);
  const { data, error } = await q.select("*").maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("The plan wasn't saved (does your role allow it?).");
  return data;
}

export async function deleteAssortmentPlan(id) {
  if (!supabase) throw new Error("Supabase isn't configured.");
  const { data, error } = await supabase.from("assortment_plans").delete().eq("id", id).select("id");
  if (error) throw new Error(error.message);
  if (!data || data.length === 0) throw new Error("The plan wasn't deleted (does your role allow it?).");
}

// Assortment drafts a person has approved (waiting to be applied, or already applied), newest first, with their change sets.
export async function loadApprovedAssortmentProposals() {
  if (!supabase) return { ok: false, rows: [] };
  try {
    const rows = [];
    for (let from = 0; from < 5000; from += 500) {
      const { data, error } = await supabase.from("proposals")
        .select("id, target_id, reason, score, status, created_at, reviewed_at, proposed_change")
        .eq("agent_id", "assortment-agent").in("status", ["approved", "applied"])
        .order("reviewed_at", { ascending: false }).range(from, from + 499);
      if (error || !data) return { ok: false, rows: [] };
      rows.push(...data);
      if (data.length < 500) break;
    }
    return { ok: true, rows };
  } catch (e) {
    return { ok: false, rows: [] };
  }
}

// Current change sets for the given proposals (used to preview a plan).
export async function loadProposalsByIds(ids) {
  const unique = [...new Set((ids || []).filter(Boolean))];
  if (!supabase || unique.length === 0) return { ok: true, rows: [] };
  try {
    const rows = [];
    for (let i = 0; i < unique.length; i += 100) {
      const { data, error } = await supabase.from("proposals").select("id, target_id, status, reason, proposed_change, applied_id").in("id", unique.slice(i, i + 100));
      if (error || !data) return { ok: false, rows: [] };
      rows.push(...data);
    }
    return { ok: true, rows };
  } catch (e) {
    return { ok: false, rows: [] };
  }
}


// ---- Floor Planning ----------------------------------------------------------------------------------------------------------
// Plans and blueprints live in their own tables (see supabase/schema.sql). The list comes without the big JSON; open one to get it all.
export async function loadFloorPlanList() {
  if (!supabase) return { ok: false, rows: [], error: "Supabase isn't configured." };
  try {
    const { data, error } = await supabase.from("floor_plans").select(planListColumns).order("updated_at", { ascending: false }).limit(1000);
    if (error || !data) return { ok: false, rows: [], error: error?.message };
    return { ok: true, rows: data.map(planSummaryFromRow) };
  } catch (e) { return { ok: false, rows: [], error: e?.message }; }
}
// Every saved plan that is not retired, with its blocks and placements: what the Planograms tab needs to list resize requests.
export async function loadFloorPlansForRequests() {
  if (!supabase) return { ok: false, rows: [] };
  try {
    const { data, error } = await supabase.from("floor_plans").select("*").neq("status", "historical").order("event_date", { ascending: true, nullsFirst: false }).limit(500);
    if (error || !data) return { ok: false, rows: [], error: error?.message };
    return { ok: true, rows: data.map(planFromRow) };
  } catch (e) { return { ok: false, rows: [], error: e?.message }; }
}
export async function loadFloorPlan(id) {
  if (!supabase) throw new Error("Supabase isn't configured.");
  const { data, error } = await supabase.from("floor_plans").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("That floor plan wasn't found (or your role can't see it).");
  return planFromRow(data);
}
// Creates or updates. A save that changes nothing a person may change comes back empty, which is reported rather than hidden.
export async function saveFloorPlan(plan, { isNew = false } = {}) {
  if (!supabase) throw new Error("Supabase isn't configured.");
  const row = planToRow(plan);
  const q = isNew ? supabase.from("floor_plans").insert(row) : supabase.from("floor_plans").update(row).eq("id", plan.id);
  const { data, error } = await q.select("*").maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("The floor plan wasn't saved (does your role allow it?).");
  return planFromRow(data);
}
export async function setFloorPlanStatus(id, status) {
  if (!supabase) throw new Error("Supabase isn't configured.");
  const { data, error } = await supabase.from("floor_plans").update({ status }).eq("id", id).select("*").maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("The status wasn't changed (does your role allow it?).");
  return planFromRow(data);
}
export async function deleteFloorPlan(id) {
  if (!supabase) throw new Error("Supabase isn't configured.");
  const { data, error } = await supabase.from("floor_plans").delete().eq("id", id).select("id");
  if (error) throw new Error(error.message);
  if (!data || data.length === 0) throw new Error("The floor plan wasn't deleted (only Work in progress or Historical plans can be deleted).");
}
export async function loadBlueprintList() {
  if (!supabase) return { ok: false, rows: [] };
  try {
    const { data, error } = await supabase.from("blueprints").select("id, store_id, name, updated_at").order("updated_at", { ascending: false }).limit(500);
    if (error || !data) return { ok: false, rows: [], error: error?.message };
    return { ok: true, rows: data.map((r) => ({ id: r.id, storeId: r.store_id || null, name: r.name, updatedAt: r.updated_at })) };
  } catch (e) { return { ok: false, rows: [], error: e?.message }; }
}
export async function loadBlueprint(id) {
  if (!supabase) throw new Error("Supabase isn't configured.");
  const { data, error } = await supabase.from("blueprints").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("That blueprint wasn't found (or your role can't see it).");
  return blueprintFromRow(data);
}
export async function saveBlueprint(bp, { isNew = true } = {}) {
  if (!supabase) throw new Error("Supabase isn't configured.");
  const row = blueprintToRow(bp);
  const q = isNew ? supabase.from("blueprints").insert(row) : supabase.from("blueprints").update(row).eq("id", bp.id);
  const { data, error } = await q.select("id").maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("The blueprint wasn't saved (does your role allow it?).");
  return bp;
}
export async function loadFloorplanSettings() {
  const v = await safeGet("settings:floorplan"); // safeGet hands back a string, so the JSON has to be read here
  try { const o = typeof v === "string" ? JSON.parse(v) : v; return o && typeof o === "object" ? o : {}; } catch (e) { return {}; }
}
// The adjacency rules (groups, rules and their history) are one setting. null = nobody has saved them yet (the grocery suggestions apply).
export async function loadAdjacency() {
  const v = await safeGet(ADJ_KEY);
  if (v == null) return null;
  try { const o = typeof v === "string" ? JSON.parse(v) : v; return o && typeof o === "object" ? normalizeDoc(o) : null; } catch (e) { return null; }
}
// The fixture library is one setting. null = nobody has saved one yet (the starter fixtures are offered).
export async function loadFixtureLibrary() {
  const v = await safeGet(FIXTURE_KEY);
  if (v == null) return null;
  try { const o = typeof v === "string" ? JSON.parse(v) : v; return o && typeof o === "object" ? normalizeFixtureDoc(o) : null; } catch (e) { return null; }
}
export async function saveFixtureLibrary(doc) {
  const ok = await safeSet(FIXTURE_KEY, doc);
  if (!ok) throw new Error("The fixture library wasn't saved (does your role allow it?).");
  return true;
}
export async function saveAdjacency(doc) {
  const ok = await safeSet(ADJ_KEY, doc);
  if (!ok) throw new Error("The rules weren't saved (does your role allow it?).");
  return true;
}
