// Floor planning access rules: who may do what, and what a store sees. Roles `floor_planner` and `store_design` are new;
// the existing roles keep working as before. Pure functions so the browser and the tests share them.
import { effectiveFloorplanStatus } from "./model.js";

export const FLOORPLAN_ROLES = [
  { id: "floor_planner", label: "Floor Planner", hint: "Builds and edits floor plans, imports blueprints, proposes fixture changes" },
  { id: "store_design", label: "Store Design Team", hint: "Views blueprints and floor plans, accepts or rejects proposed fixture changes, uploads new blueprint versions" },
];

export const ACTIONS = [
  "floorplan.view", "floorplan.comment", "floorplan.edit", "floorplan.import", "floorplan.submit", "floorplan.approve",
  "floorplan.view_store", "floorplan.analyze", "adjacency.edit", "blueprint.view", "blueprint.upload", "blueprint.propose_change", "blueprint.decide_change",
];

const ALL = ACTIONS;
const PERMS = {
  admin: ALL,
  floor_planner: ["floorplan.view", "floorplan.comment", "floorplan.edit", "floorplan.import", "floorplan.submit", "adjacency.edit", "blueprint.view", "blueprint.propose_change"],
  category_manager: ["floorplan.view", "floorplan.comment", "floorplan.approve", "floorplan.analyze", "adjacency.edit", "blueprint.view"],         // Space Planner in the UI
  event_planner: [],                                                                                                         // not decided; add when asked
  regional_manager: ["floorplan.view_store"],                                                                                // stores in their regions
  store_associate: ["floorplan.view_store"],                                                                                 // their one store
  store_design: ["floorplan.view", "floorplan.comment", "blueprint.view", "blueprint.upload", "blueprint.decide_change"],
};
// Operations approves on feasibility (fixture moves, labor, timing). In this app Operations has no role of its own yet, so approval
// by Operations is an approver slot on the proposal; people in the roles above fill it. Floor Planners cannot approve their own plans.

export const can = (role, action) => (PERMS[role] || []).includes(action);

// Which floor plans may this user see, and in what state? Store users see only Live, plus Pending when the retailer's
// Pending setting has made it visible; never WIP or Approved-but-not-yet-Pending.
export function visibleFloorPlans(user, plans, { today, settings, stores } = {}) {
  const role = user?.role;
  if (can(role, "floorplan.view")) return (plans || []).map((p) => ({ ...p, effectiveStatus: effectiveFloorplanStatus(p, today, settings) }));
  if (!can(role, "floorplan.view_store")) return [];
  const myStores = new Set(
    role === "store_associate" ? ((user.storeId ?? user.store_id) ? [user.storeId ?? user.store_id] : []) : (stores || []).filter((s) => (user.regions || []).includes(s.region)).map((s) => s.id)
  );
  return (plans || [])
    .filter((p) => myStores.has(p.storeId))
    .map((p) => ({ ...p, effectiveStatus: effectiveFloorplanStatus(p, today, settings) }))
    .filter((p) => p.effectiveStatus === "live" || p.effectiveStatus === "pending");
}

// Only Floor Planners (and Admin) edit; a plan is read-only to everyone once it is Live or Historical (edit a new version instead).
export function canEditPlan(user, plan) { return can(user?.role, "floorplan.edit") && ["wip", "approved"].includes(plan?.status || "wip"); }
// A person cannot approve a plan they built, except an Admin (one person often holds every role in a small team).
export function canApprovePlan(user, plan) { return can(user?.role, "floorplan.approve") && (user?.role === "admin" || plan?.createdBy !== user?.id); }
