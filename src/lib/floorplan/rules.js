// Editing the adjacency rules: pure operations on one document { groups, rules, history }, so the screen and the tests share them.
// The document is saved as one setting (ADJ_KEY). Until someone saves it, the grocery starter suggestions are used and marked as suggestions.
import { STRENGTHS, SCOPES, LEVELS, GROCERY_STARTER_RULES, GROCERY_STARTER_GROUPS, expandRuleSide, ruleFor, blockNeighbors } from "./adjacency.js";

export const ADJ_KEY = "settings:floorplan-adjacency";
const HISTORY_MAX = 300;
let counter = 0;
const newId = () => `r-${Date.now().toString(36)}-${(counter++).toString(36)}`;
const clone = (x) => JSON.parse(JSON.stringify(x));

export const emptyDoc = () => ({ version: 1, groups: {}, rules: [], history: [] });
export const starterDoc = () => ({ version: 1, groups: clone(GROCERY_STARTER_GROUPS), rules: clone(GROCERY_STARTER_RULES), history: [] });
export function normalizeDoc(raw) {
  const d = raw && typeof raw === "object" ? raw : {};
  return { version: 1, groups: d.groups && typeof d.groups === "object" ? d.groups : {}, rules: Array.isArray(d.rules) ? d.rules : [], history: Array.isArray(d.history) ? d.history : [] };
}

export const ruleKey = (r) => [[r.a, r.b].sort().join("~"), r.scope, r.level || "retailer", r.levelId || ""].join("|");
const sideName = (s) => (typeof s === "string" && s.startsWith("group:") ? `[${s.slice(6)}]` : s);
const describe = (r) => `${sideName(r.a)} / ${sideName(r.b)}: ${STRENGTHS.find((s) => s.id === r.strength)?.label || r.strength}, ${SCOPES.find((s) => s.id === r.scope)?.id}${r.level && r.level !== "retailer" ? ` (${r.level} ${r.levelId || ""})` : ""}`;

export function validateRule(rule, rules, ignoreId = null) {
  const a = (rule.a || "").trim(), b = (rule.b || "").trim();
  if (!a || !b) return { ok: false, error: "both_sides_required" };
  if (a.toLowerCase() === b.toLowerCase()) return { ok: false, error: "same_category" };
  if (!STRENGTHS.some((s) => s.id === rule.strength)) return { ok: false, error: "bad_strength" };
  if (!SCOPES.some((s) => s.id === rule.scope)) return { ok: false, error: "bad_scope" };
  const level = rule.level || "retailer";
  if (!LEVELS.includes(level)) return { ok: false, error: "bad_level" };
  if (level !== "retailer" && !(rule.levelId || "").trim()) return { ok: false, error: "level_id_required" };
  const key = ruleKey({ ...rule, a, b, level });
  if ((rules || []).some((r) => r.id !== ignoreId && ruleKey(r) === key)) return { ok: false, error: "duplicate" };
  return { ok: true };
}

const stamp = (doc, ctx, action, text) => ({ ...doc, history: [{ at: (ctx?.now || new Date().toISOString()), by: ctx?.by || null, action, text }, ...(doc.history || [])].slice(0, HISTORY_MAX) });
const clean = (r) => ({ ...r, a: r.a.trim(), b: r.b.trim(), level: r.level || "retailer", levelId: (r.level && r.level !== "retailer") ? (r.levelId || "").trim() : undefined, note: r.note ? String(r.note).trim() : undefined });

export function addRule(doc, rule, ctx) {
  const v = validateRule(rule, doc.rules); if (!v.ok) return { ...v, doc };
  const r = { ...clean(rule), id: rule.id || newId(), suggested: false };
  return { ok: true, rule: r, doc: stamp({ ...doc, rules: [...doc.rules, r] }, ctx, "add", describe(r)) };
}
export function updateRule(doc, id, patch, ctx) {
  const cur = doc.rules.find((r) => r.id === id); if (!cur) return { ok: false, error: "unknown_rule", doc };
  const next = clean({ ...cur, ...patch, suggested: false });
  const v = validateRule(next, doc.rules, id); if (!v.ok) return { ...v, doc };
  return { ok: true, rule: next, doc: stamp({ ...doc, rules: doc.rules.map((r) => (r.id === id ? next : r)) }, ctx, "update", `${describe(cur)}  →  ${describe(next)}`) };
}
export function deleteRule(doc, id, ctx) {
  const cur = doc.rules.find((r) => r.id === id); if (!cur) return { ok: false, error: "unknown_rule", doc };
  return { ok: true, doc: stamp({ ...doc, rules: doc.rules.filter((r) => r.id !== id) }, ctx, "delete", describe(cur)) };
}
// Starter suggestions stay marked until a person accepts them (all, or some).
export function acceptSuggestions(doc, ids = null, ctx) {
  const set = ids ? new Set(ids) : null; let n = 0;
  const rules = doc.rules.map((r) => { if (r.suggested && (!set || set.has(r.id))) { n++; return { ...r, suggested: false }; } return r; });
  return { ok: true, changed: n, doc: n ? stamp({ ...doc, rules }, ctx, "accept", `Accepted ${n} suggested rule${n === 1 ? "" : "s"}`) : doc };
}

export function setGroup(doc, id, members, ctx) {
  const gid = (id || "").trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_|_$/g, "");
  const list = [...new Set((members || []).map((m) => String(m).trim()).filter(Boolean))];
  if (!gid) return { ok: false, error: "group_name_required", doc };
  if (!list.length) return { ok: false, error: "group_empty", doc };
  const existed = gid in doc.groups;
  return { ok: true, id: gid, doc: stamp({ ...doc, groups: { ...doc.groups, [gid]: list } }, ctx, "group", `${existed ? "Changed" : "Added"} group ${gid}: ${list.join(", ")}`) };
}
export function deleteGroup(doc, id, ctx) {
  const used = doc.rules.filter((r) => r.a === `group:${id}` || r.b === `group:${id}`).length;
  if (used) return { ok: false, error: "group_in_use", uses: used, doc };
  const groups = { ...doc.groups }; delete groups[id];
  return { ok: true, doc: stamp({ ...doc, groups }, ctx, "group", `Removed group ${id}`) };
}

// Copy the rules of one level (say the "convenience" format) to another (say store 12). Rules the target already has are left alone.
export function copyRules(doc, from, to, ctx) {
  const at = (r, l) => (r.level || "retailer") === l.level && (r.levelId || "") === (l.levelId || "");
  const have = new Set(doc.rules.filter((r) => at(r, to)).map((r) => ruleKey({ ...r, level: to.level, levelId: to.levelId })));
  const add = [];
  for (const r of doc.rules.filter((r) => at(r, from))) {
    const c = { ...r, id: newId(), level: to.level, levelId: to.level === "retailer" ? undefined : to.levelId, suggested: false };
    if (!have.has(ruleKey(c))) add.push(c);
  }
  if (!add.length) return { ok: true, copied: 0, doc };
  return { ok: true, copied: add.length, doc: stamp({ ...doc, rules: [...doc.rules, ...add] }, ctx, "copy", `Copied ${add.length} rule${add.length === 1 ? "" : "s"} from ${from.level} ${from.levelId || ""} to ${to.level} ${to.levelId || ""}`.replace(/\s+/g, " ")) };
}

// ---- spreadsheet in and out ----
const HEAD = ["Category A", "Category B", "Strength", "Scope", "Level", "Level id", "Note"];
const csvCell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
export const rulesToCsv = (rules) => [HEAD, ...rules.map((r) => [r.a, r.b, r.strength, r.scope, r.level || "retailer", r.levelId || "", r.note || ""])].map((row) => row.map(csvCell).join(",")).join("\n");
function parseCsv(text) {
  const rows = []; let row = [], cell = "", q = false;
  const s = String(text || "").replace(/^\uFEFF/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === "," || c === "\t") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && s[i + 1] === "\n") i++; row.push(cell); cell = ""; if (row.some((x) => x.trim())) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}
const norm = (x) => String(x || "").toLowerCase().replace(/[^a-z]+/g, " ").trim();
const strengthOf = (x) => { const n = norm(x); return STRENGTHS.find((s) => norm(s.id) === n || norm(s.label) === n || (n === "strongly prefer" && s.id === "strongly_prefer") || (n === "keep apart" && s.id === "keep_apart"))?.id || null; };
const scopeOf = (x) => { const n = norm(x); return SCOPES.find((s) => norm(s.id) === n || norm(s.label) === n || norm(s.label).startsWith(n) && n.length > 3)?.id || null; };
// -> { rules (valid, not yet merged), errors: [{ row, error }] }
export function rulesFromCsv(text) {
  const rows = parseCsv(text); const errors = []; const rules = [];
  if (!rows.length) return { rules, errors: [{ row: 0, error: "empty" }] };
  const first = rows[0].map(norm);
  const hasHeader = first[0] === "category a" || first[0] === "a";
  const body = hasHeader ? rows.slice(1) : rows;
  body.forEach((c, i) => {
    const row = i + (hasHeader ? 2 : 1);
    const strength = strengthOf(c[2]), scope = scopeOf(c[3]) || "same_run";
    if (!strength) { errors.push({ row, error: "bad_strength", value: c[2] }); return; }
    if (c[3] && !scopeOf(c[3])) { errors.push({ row, error: "bad_scope", value: c[3] }); return; }
    const level = (c[4] || "retailer").trim().toLowerCase() || "retailer";
    const r = { a: (c[0] || "").trim(), b: (c[1] || "").trim(), strength, scope, level, levelId: (c[5] || "").trim() || undefined, note: (c[6] || "").trim() || undefined };
    const v = validateRule(r, rules); if (!v.ok) { errors.push({ row, error: v.error }); return; }
    rules.push(r);
  });
  return { rules, errors };
}
// Merge uploaded rules: a rule that already exists (same pair, scope and level) is changed to the uploaded strength; others are added.
export function applyUpload(doc, uploaded, ctx) {
  let d = doc, added = 0, changed = 0;
  for (const r of uploaded) {
    const ex = d.rules.find((x) => ruleKey(x) === ruleKey({ ...r, level: r.level || "retailer" }));
    if (ex) { if (ex.strength !== r.strength || (ex.note || "") !== (r.note || "")) { const u = updateRule(d, ex.id, { strength: r.strength, note: r.note }, { ...ctx, now: ctx?.now }); if (u.ok) { d = u.doc; changed++; } } }
    else { const a = addRule(d, r, ctx); if (a.ok) { d = a.doc; added++; } }
  }
  if (added || changed) d = stamp({ ...d, history: d.history.slice(added + changed) }, ctx, "upload", `Uploaded: ${added} added, ${changed} changed`);
  return { ok: true, added, changed, doc: d };
}

// Category names in the order a person would scan a matrix: groups' members first, then the rest.
export function matrixCategories(doc, extra = []) {
  const set = new Set();
  for (const m of Object.values(doc.groups)) m.forEach((c) => set.add(c));
  for (const r of doc.rules) for (const s of [r.a, r.b]) if (!String(s).startsWith("group:")) set.add(s);
  extra.filter(Boolean).forEach((c) => set.add(c));
  return [...set].sort((a, b) => a.localeCompare(b));
}
// For every pair of categories the strength in force for one scope (or null), and whether it came through a group.
export function buildMatrix(rules, groups, categories, scope) {
  const cells = {};
  for (const a of categories) for (const b of categories) {
    if (a >= b) continue;
    const r = ruleFor(rules, groups, a, b, scope);
    if (r) cells[`${a}|${b}`] = { strength: r.strength, ruleId: r.id, viaGroup: String(r.a).startsWith("group:") || String(r.b).startsWith("group:"), suggested: !!r.suggested };
  }
  return cells;
}

// While placing: who sits next to this block, and what the rules say about each neighbour.
export function neighboursOfBlock(plan, blockId, rules, groups, settings) {
  const byId = new Map((plan.blocks || []).map((b) => [b.id, b]));
  const me = byId.get(blockId); if (!me) return [];
  const out = [];
  for (const n of blockNeighbors(plan, settings)) {
    if (n.a !== blockId && n.b !== blockId) continue;
    const other = byId.get(n.a === blockId ? n.b : n.a); if (!other) continue;
    const r = ruleFor(rules, groups, me.name, other.name, n.scope);
    const score = r ? (STRENGTHS.find((s) => s.id === r.strength)?.score ?? 0) : 0;
    out.push({ blockId: other.id, name: other.name, scope: n.scope, strength: r ? r.strength : null, note: r?.note || null, verdict: !r ? "no_rule" : score > 0 ? "good" : score < 0 ? "against" : "neutral" });
  }
  const order = { against: 0, good: 1, neutral: 2, no_rule: 3 };
  return out.sort((x, y) => order[x.verdict] - order[y.verdict] || x.name.localeCompare(y.name));
}
// Rules that exist for a block's category but have no neighbour yet: what could be moved next to it.
export function wantedNeighbours(rules, groups, category, { limit = 8 } = {}) {
  const out = [];
  for (const r of rules) {
    const A = expandRuleSide(r.a, groups), B = expandRuleSide(r.b, groups);
    const score = STRENGTHS.find((s) => s.id === r.strength)?.score ?? 0;
    if (score <= 0) continue;
    if (A.includes(category)) B.forEach((o) => o !== category && out.push({ category: o, strength: r.strength, scope: r.scope }));
    else if (B.includes(category)) A.forEach((o) => o !== category && out.push({ category: o, strength: r.strength, scope: r.scope }));
  }
  const seen = new Set();
  return out.filter((x) => (seen.has(x.category) ? false : seen.add(x.category))).slice(0, limit);
}
