// Bulk store upload: turns the rows of a spreadsheet into stores to create and stores to update. Pure (no React, no file
// reading) so it can be tested. Existing stores are matched on Store Number, else on Name, and are updated in place; a
// blank cell never wipes what a store already has.

const CORE = {
  name: ["name", "store name"],
  retailer: ["retailer", "banner"],
  storeNumber: ["store number", "store #", "store no", "store no.", "storenumber", "store id"],
  address: ["address"],
  region: ["region"],
  cluster: ["cluster"],
  format: ["format", "store format"],
  squareFootage: ["sq footage", "square footage", "sq ft", "sqft", "square feet"],
  status: ["status"],
};
export const STORE_CORE_HEADERS = ["Name", "Retailer", "Store Number", "Address", "Region", "Cluster", "Format", "Sq Footage", "Status"];

const norm = (h) => String(h ?? "").trim().toLowerCase();
const txt = (v) => (v === undefined || v === null ? "" : String(v).trim());
const isBlank = (v) => txt(v) === "";
const YES = /^(y|yes|true|1)$/i, NO = /^(n|no|false|0)$/i;

function coreKeyOf(header) {
  const h = norm(header);
  return Object.keys(CORE).find((k) => CORE[k].includes(h)) || null;
}

// Guess a type for a new attribute column from its values.
export function inferFieldType(values) {
  const vals = values.map(txt).filter(Boolean);
  if (vals.length === 0) return "text";
  if (vals.every((v) => YES.test(v) || NO.test(v)) && vals.some((v) => /^(y|yes|n|no|true|false)$/i.test(v))) return "boolean";
  if (vals.every((v) => v !== "" && Number.isFinite(Number(String(v).replace(/,/g, ""))))) return "number";
  return "text";
}

export function planStoreImport(rows, { schema = [], stores = [], formats = [], statuses = [], addColumns = false, newId = (p) => p + Math.random().toString(36).slice(2, 9) } = {}) {
  const headers = [...new Set((rows || []).flatMap((r) => Object.keys(r || {})))];
  const coreCols = {};      // core key -> original header
  const attrCols = [];      // { header, field }
  const newFields = [];
  const ignoredColumns = [];
  const schemaByLabel = Object.fromEntries((schema || []).map((f) => [norm(f.label), f]));
  headers.forEach((h) => {
    if (!txt(h) || /^__empty/i.test(h)) return;
    const ck = coreKeyOf(h);
    if (ck) { if (!coreCols[ck]) coreCols[ck] = h; return; }
    const f = schemaByLabel[norm(h)];
    if (f) { attrCols.push({ header: h, field: f }); return; }
    if (addColumns) {
      const field = { id: newId("f"), label: txt(h), type: inferFieldType(rows.map((r) => r[h])) };
      newFields.push(field); attrCols.push({ header: h, field }); return;
    }
    ignoredColumns.push(txt(h));
  });

  const byNumber = new Map(), byName = new Map();
  (stores || []).forEach((s) => { if (txt(s.storeNumber)) byNumber.set(norm(s.storeNumber), s); byName.set(norm(s.name), s); });
  const fmtByLower = Object.fromEntries((formats || []).map((f) => [norm(f), f]));
  const stByLower = Object.fromEntries((statuses || []).map((s) => [norm(s), s]));

  const created = new Map(), updated = new Map(); // keyed by id so a repeated row updates the same store
  const warnings = []; let skipped = 0, unknownFormats = new Set(), unknownStatuses = new Set();
  const warn = (m) => { if (warnings.length < 20) warnings.push(m); };

  (rows || []).forEach((r, i) => {
    const get = (ck) => (coreCols[ck] !== undefined ? r[coreCols[ck]] : undefined);
    const name = txt(get("name"));
    if (!name) { skipped++; return; }
    const num = txt(get("storeNumber"));
    // Store Number is the key. A name only matches when it can't contradict a number (two stores may share a name).
    const byNm = byName.get(norm(name));
    const nameOk = byNm && (!num || !txt(byNm.storeNumber) || norm(byNm.storeNumber) === norm(num));
    const existing = (num && byNumber.get(norm(num))) || (nameOk ? byNm : null) || null;
    const base = existing ? { ...(created.get(existing.id) || updated.get(existing.id) || existing) } : { id: newId("store"), name, storeNumber: num, address: "", region: "", cluster: "", format: "", squareFootage: 0, status: "Live", attributes: {} };
    const s = { ...base, attributes: { ...(base.attributes || {}) } };
    s.name = name;
    if (num) s.storeNumber = num;
    ["retailer", "address", "region", "cluster"].forEach((k) => { const v = txt(get(k)); if (v) s[k] = v; });
    const fmt = txt(get("format"));
    if (fmt) { const m = fmtByLower[norm(fmt)]; if (m) s.format = m; else { s.format = fmt; unknownFormats.add(fmt); } }
    const sq = get("squareFootage");
    if (!isBlank(sq)) { const n = Number(String(sq).replace(/,/g, "")); if (Number.isFinite(n)) s.squareFootage = n; else warn(`Row ${i + 2}: square footage "${txt(sq)}" isn't a number`); }
    const st = txt(get("status"));
    if (st) { const m = stByLower[norm(st)]; if (m) s.status = m; else { s.status = existing?.status || "Live"; unknownStatuses.add(st); } }
    attrCols.forEach(({ header, field }) => {
      const raw = r[header];
      if (isBlank(raw)) return;
      if (field.type === "number") { const n = Number(String(raw).replace(/,/g, "")); if (Number.isFinite(n)) s.attributes[field.id] = n; }
      else if (field.type === "boolean") s.attributes[field.id] = YES.test(txt(raw));
      else s.attributes[field.id] = txt(raw);
    });
    if (existing && created.has(existing.id)) { created.set(existing.id, s); } else if (existing) { updated.set(existing.id, s); } else { created.set(s.id, s); byName.set(norm(name), s); if (num) byNumber.set(norm(num), s); }
  });
  if (unknownFormats.size) warn(`Format not in the list, kept as typed: ${[...unknownFormats].slice(0, 5).join(", ")}${unknownFormats.size > 5 ? "…" : ""}`);
  if (unknownStatuses.size) warn(`Status not recognised (Live, Inactive, Pending, Closed, Remodel), left as it was: ${[...unknownStatuses].slice(0, 5).join(", ")}`);
  if (ignoredColumns.length) warn(`Columns ignored (not a store field or attribute): ${ignoredColumns.join(", ")}`);
  return { creates: [...created.values()], updates: [...updated.values()], newFields, ignoredColumns, skipped, warnings };
}

export function storeTemplateHeaders(schema, { multiRetailer = false } = {}) {
  const core = multiRetailer ? STORE_CORE_HEADERS : STORE_CORE_HEADERS.filter((h) => h !== "Retailer");
  return [...core, ...(schema || []).map((f) => f.label)];
}
