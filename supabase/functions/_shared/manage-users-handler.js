// Request handling for the manage-users Edge Function (plain JS, service-role client injected).
// Admin only. This is the one place user accounts are created: sign-up is closed, so a person gets in
// only through an emailed invitation an Admin sends here, with their role and store/regions set up front.
//
// Contract
//   POST { action: "invite", email, displayName?, role, storeId? (store_associate), regions? (regional_manager), redirectTo? }
//   200 { ok: true, userId }
//   400 bad input · 401 no/invalid JWT · 403 not an Admin · 409 that email already has an account · 502 invite email failed
//   POST { action: "deactivate" | "reactivate", userId }   blocks (or restores) sign-in and access; the person stays in the list
//   200 { ok: true } · 400 can't deactivate yourself or the last active Admin · 404 no such user · 500 run the latest schema.sql · 502 sign-in block failed
//   POST { action: "remove", userId }   permanently deletes that person's account (their profile goes with it)
//   200 { ok: true } · 400 can't remove yourself or the last Admin · 404 no such user · 502 the account couldn't be deleted
//
// The service-role key never leaves this function; the browser only ever sends the form fields above.

import { json, preflightOrWrongMethod, authenticate } from "./http.js";

export const ALLOWED_ROLES = ["admin"];
export const ASSIGNABLE_ROLES = ["admin", "category_manager", "regional_manager", "event_planner", "store_associate", "floor_planner", "store_design"];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function fetchAll(db, table, columns) {
  const { data, error } = await db.from(table).select(columns).range(0, 9999);
  if (error) throw new Error(`reading ${table}: ${error.message}`);
  return data || [];
}

export async function handleManageUsers(req, db) {
  const early = preflightOrWrongMethod(req);
  if (early) return early;
  const auth = await authenticate(req, db, ALLOWED_ROLES, "Only an Admin can manage users");
  if (auth.response) return auth.response;

  let body;
  try { body = await req.json(); } catch { return json(400, { error: "Body must be JSON" }); }
  if (body?.action === "remove") return removeUser(auth, db, body);
  if (body?.action === "deactivate" || body?.action === "reactivate") return setActive(auth, db, body, body.action === "reactivate");
  if (body?.action !== "invite") return json(400, { error: "Unknown action" });

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!EMAIL.test(email)) return json(400, { error: "Enter a valid email address" });
  const role = body.role;
  if (!ASSIGNABLE_ROLES.includes(role)) return json(400, { error: "Choose a role" });
  const displayName = typeof body.displayName === "string" && body.displayName.trim() ? body.displayName.trim().slice(0, 120) : email;
  let redirectTo;
  if (body.redirectTo !== undefined) {
    try { const u = new URL(body.redirectTo); if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("bad"); redirectTo = u.origin; } catch { return json(400, { error: "redirectTo must be a web address" }); }
  }

  let storeId = null;
  let regions = [];
  try {
    const stores = await fetchAll(db, "stores", "id, name:data->>name, region:data->>region");
    // the same row can come back as {data:{...}} from a plain select (tests) or as aliased columns (PostgREST)
    const view = stores.map((s) => (s.data ? { id: s.id, region: s.data.region } : { id: s.id, region: s.region }));
    if (role === "store_associate") {
      if (typeof body.storeId !== "string" || !view.some((s) => s.id === body.storeId)) return json(400, { error: "Choose the store this person works in" });
      storeId = body.storeId;
    }
    if (role === "regional_manager") {
      regions = Array.isArray(body.regions) ? [...new Set(body.regions.filter((r) => typeof r === "string" && r.trim()).map((r) => r.trim()))] : [];
      if (regions.length === 0) return json(400, { error: "Choose at least one region" });
      const known = new Set(view.map((s) => s.region).filter(Boolean));
      const unknown = regions.filter((r) => !known.has(r));
      if (unknown.length) return json(400, { error: `No store is in region: ${unknown.join(", ")}` });
    }
  } catch (e) {
    console.error("manage-users: could not read stores", e);
    return json(500, { error: "Could not check the store list" });
  }

  const { data: invited, error: inviteErr } = await db.auth.admin.inviteUserByEmail(email, { data: { display_name: displayName }, ...(redirectTo ? { redirectTo } : {}) });
  if (inviteErr || !invited?.user) {
    const msg = inviteErr?.message || "The invitation could not be sent";
    if (/already|registered|exists/i.test(msg)) return json(409, { error: "That email already has an account. Change their role in the list below, or ask them to use Forgot password." });
    console.error("manage-users: invite failed", inviteErr);
    return json(502, { error: `The invitation email could not be sent (${msg})` });
  }
  const userId = invited.user.id;

  // The sign-up trigger normally creates the profile; make sure it exists and carries the assignment.
  const { error: profileErr } = await db.from("profiles").upsert({ id: userId, email, display_name: displayName, role, store_id: storeId, regions });
  if (profileErr) {
    console.error("manage-users: invited but could not set the role", profileErr);
    return json(500, { error: `The invitation was sent, but setting their role failed (${profileErr.message}). Set it in the Users list.` });
  }
  try {
    await db.from("activity_log").insert([{ actor_type: "user", actor_id: auth.user.id, action: "user_invited", target_type: "user", target_id: userId, detail: { email, role, storeId, regions } }]);
  } catch (e) { console.error("manage-users: invited but activity log write failed", e); }
  return json(200, { ok: true, userId });
}

async function removeUser(auth, db, body) {
  const userId = typeof body.userId === "string" ? body.userId : "";
  if (!userId) return json(400, { error: "Choose the person to remove" });
  if (userId === auth.user.id) return json(400, { error: "You can't remove your own account. Ask another Admin." });
  let people;
  try { people = await fetchAll(db, "profiles", "id, email, role"); } catch (e) { console.error("manage-users: could not read profiles", e); return json(500, { error: "Could not read the user list" }); }
  const target = people.find((p) => p.id === userId);
  if (!target) return json(404, { error: "That person isn't in the user list" });
  if (target.role === "admin" && people.filter((p) => p.role === "admin").length <= 1) return json(400, { error: "There must always be at least one Admin." });
  const { error: delErr } = await db.auth.admin.deleteUser(userId);
  if (delErr) { console.error("manage-users: delete failed", delErr); return json(502, { error: `The account couldn't be deleted (${delErr.message})` }); }
  try {
    await db.from("activity_log").insert([{ actor_type: "user", actor_id: auth.user.id, action: "user_removed", target_type: "user", target_id: userId, detail: { email: target.email, role: target.role } }]);
  } catch (e) { console.error("manage-users: removed but activity log write failed", e); }
  return json(200, { ok: true });
}

// Deactivate keeps the account and its place in the list but ends access: the profile is flagged (the database rules and the
// other functions then treat the person as having no role) and their sign-in is banned so no new session can start.
async function setActive(auth, db, body, active) {
  const userId = typeof body.userId === "string" ? body.userId : "";
  if (!userId) return json(400, { error: "Choose the person" });
  if (!active && userId === auth.user.id) return json(400, { error: "You can't deactivate your own account. Ask another Admin." });
  let people;
  try { people = await fetchAll(db, "profiles", "id, email, role, deactivated_at"); } catch (e) {
    console.error("manage-users: could not read profiles", e);
    return json(500, { error: "Could not read the user list. Run the latest supabase/schema.sql in the Supabase SQL Editor first (it adds the deactivation column)." });
  }
  const target = people.find((p) => p.id === userId);
  if (!target) return json(404, { error: "That person isn't in the user list" });
  if (!active && target.role === "admin" && !target.deactivated_at && people.filter((p) => p.role === "admin" && !p.deactivated_at).length <= 1) return json(400, { error: "There must always be at least one active Admin." });
  const { error: upErr } = await db.from("profiles").update({ deactivated_at: active ? null : new Date().toISOString() }).eq("id", userId);
  if (upErr) { console.error("manage-users: could not update profile", upErr); return json(500, { error: `Couldn't update the account (${upErr.message}). Run the latest supabase/schema.sql first.` }); }
  const { error: banErr } = await db.auth.admin.updateUserById(userId, { ban_duration: active ? "none" : "876000h" });
  if (banErr) { console.error("manage-users: ban update failed", banErr); return json(502, { error: `Access was ${active ? "restored in the app, but the sign-in block could not be lifted" : "turned off in the app, but the sign-in block could not be set"} (${banErr.message}).` }); }
  try {
    await db.from("activity_log").insert([{ actor_type: "user", actor_id: auth.user.id, action: active ? "user_reactivated" : "user_deactivated", target_type: "user", target_id: userId, detail: { email: target.email, role: target.role } }]);
  } catch (e) { console.error("manage-users: activity log write failed", e); }
  return json(200, { ok: true });
}
