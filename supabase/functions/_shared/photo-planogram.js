// Building a planogram from photos or a PDF of someone else's set. Pure functions (no React, no database, no model call).
//
//   1. The AI reads each photo/PDF into sections -> shelves (top first) -> items (left to right) with facings.   [sanitizeRead]
//   2. Items are matched to the Product Library by UPC, then by name; anything not matched stays unknown.         [buildDraft]
//   3. A person reviews the draft; unknown items are drawn as "?" boxes.
//   4. The reviewed draft becomes a Work-in-Progress planogram. Item widths and shelf spacing come from Product Library
//      dimensions, never from the photo.                                                                         [buildPlanogramFromDraft]

export const PLACEHOLDER_PRODUCT_ID = "placeholder-unknown";
import { matchKeys, gtinKey } from "./gtin.js";

export const DEFAULT_PLACEHOLDER_DIMS = { w: 3, h: 8, d: 3 };
export const isPlaceholderProduct = (p) => !!p && (p.isPlaceholder === true || p.id === PLACEHOLDER_PRODUCT_ID);
export const makePlaceholderProduct = (dims = DEFAULT_PLACEHOLDER_DIMS) => ({
  id: PLACEHOLDER_PRODUCT_ID, name: "?", sku: "", dims: { ...DEFAULT_PLACEHOLDER_DIMS, ...dims }, attributes: {}, images: {}, isPlaceholder: true, importSource: "Photo",
});

// ---- cleaning what the model returned ---------------------------------------------------------------------------------
const clamp01 = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0; };
const str = (v, n) => String(v ?? "").trim().slice(0, n);
export function sanitizeRead(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const q = r.photo && typeof r.photo === "object" ? r.photo : {};
  const out = { quality: { usable: q.usable !== false, reason: str(q.reason, 200) }, sections: [], notes: str(r.notes, 400) };
  (Array.isArray(r.sections) ? r.sections : []).slice(0, 12).forEach((s, si) => {
    const shelves = (Array.isArray(s?.shelves) ? s.shelves : []).slice(0, 15).map((sh) => ({
      items: (Array.isArray(sh?.items) ? sh.items : []).slice(0, 60).filter((i) => i && typeof i === "object").map((i) => ({
        name: str(i.name, 120), brand: str(i.brand, 60), upc: str(i.upc, 20).replace(/[^0-9]/g, ""), text: str(i.text, 120),
        facings: Math.min(30, Math.max(1, Math.round(Number(i.facings) || 1))), confidence: clamp01(i.confidence),
      })),
    })).filter((sh) => sh.items.length > 0);
    if (shelves.length) out.sections.push({ name: str(s?.name, 40) || `Section ${si + 1}`, shelves });
  });
  return out;
}

// ---- matching items to the Product Library -----------------------------------------------------------------------------
const STOP = new Set(["the", "and", "of", "oz", "ct", "pk", "pack", "count", "lb", "g", "ml", "fl", "size", "new", "a"]);
const tokens = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((t) => t.length > 1 && !STOP.has(t));
const normUpc = (u) => String(u || "").replace(/[^0-9]/g, "").replace(/^0+/, "");
export function nameScore(a, b) {
  const A = new Set(tokens(a)), B = new Set(tokens(b));
  if (A.size === 0 || B.size === 0) return 0;
  let both = 0; A.forEach((t) => { if (B.has(t)) both++; });
  const jaccard = both / (A.size + B.size - both), contain = both / Math.min(A.size, B.size);
  return Math.round((0.5 * jaccard + 0.5 * contain) * 1000) / 1000;
}
export const AUTO_MATCH = 0.75, CANDIDATE_MIN = 0.4;

export function matchItem(item, products, upcOf) {
  const lib = (products || []).filter((p) => !isPlaceholderProduct(p));
  const want = normUpc(item.upc);
  if (want.length >= 5) {
    // a printed number may be the UPC or the retailer's item number (kept in the product's SKU)
    // same product however the code is written: 10 to 14 digits, with or without the check digit or a leading zero
    const wantKeys = matchKeys(item.upc);
    const hit = (wantKeys.length && lib.find((p) => { const k = gtinKey(upcOf ? upcOf(p) : p.upc); return !!k && wantKeys.includes(k); }))
      || lib.find((p) => normUpc(upcOf ? upcOf(p) : p.upc) === want) || lib.find((p) => normUpc(p.sku) === want);
    if (hit) return { productId: hit.id, how: "upc", score: 1, candidates: [] };
  }
  const label = [item.brand, item.name].filter(Boolean).join(" ") || item.text;
  const scored = lib.map((p) => ({ productId: p.id, score: nameScore(label, p.name) })).filter((c) => c.score >= CANDIDATE_MIN).sort((a, b) => b.score - a.score).slice(0, 3);
  if (scored[0] && scored[0].score >= AUTO_MATCH) return { productId: scored[0].productId, how: "name", score: scored[0].score, candidates: scored.slice(1) };
  return { productId: null, how: null, score: scored[0]?.score || 0, candidates: scored };
}

// reads = [{ label, read }] in left-to-right order (one per photo or PDF)
export function buildDraft({ reads, products, upcOf, newId }) {
  const id = newId || ((p) => `${p}-${Math.random().toString(36).slice(2, 9)}`);
  const sections = [];
  const warnings = [];
  (reads || []).forEach(({ label, read }) => {
    if (!read || read.quality?.usable === false) { warnings.push(`${label || "A file"} couldn't be used${read?.quality?.reason ? `: ${read.quality.reason}` : ""}.`); return; }
    if (read.sections.length === 0) warnings.push(`${label || "A file"}: no shelves with items were found.`);
    read.sections.forEach((s) => sections.push({
      id: id("dsec"), name: read.sections.length > 1 || (reads || []).length > 1 ? `${s.name}${(reads || []).length > 1 ? ` (${label})` : ""}` : s.name, source: label || "",
      shelves: s.shelves.map((sh) => ({
        id: id("dsh"),
        items: sh.items.map((it) => {
          const m = matchItem(it, products, upcOf);
          return { id: id("dit"), readName: (it.brand && it.name && !it.name.toLowerCase().includes(it.brand.toLowerCase()) ? `${it.brand} ${it.name}` : it.name || it.brand) || it.text || "", readUpc: it.upc, facings: it.facings, confidence: it.confidence, productId: m.productId, how: m.how, score: m.score, candidates: m.candidates };
        }),
      })),
    }));
  });
  return { sections, warnings };
}

export function draftStats(draft) {
  let items = 0, unknown = 0, low = 0;
  (draft?.sections || []).forEach((s) => s.shelves.forEach((sh) => sh.items.forEach((i) => { items++; if (!i.productId) unknown++; else if (i.confidence < 0.6 || (i.how === "name" && i.score < 0.9)) low++; })));
  return { items, unknown, lowConfidence: low, matched: items - unknown };
}

// ---- the planogram ---------------------------------------------------------------------------------------------------
// opts: { name, category, sectionWidthIn, heightIn, depthIn, shelfFixture (library definition), placeholderDims }
export function buildPlanogramFromDraft({ draft, products, opts, newId }) {
  const id = newId || ((p) => `${p}-${Math.random().toString(36).slice(2, 9)}`);
  const warnings = [];
  const placeholder = makePlaceholderProduct(opts.placeholderDims);
  const byId = new Map((products || []).map((p) => [p.id, p]));
  if (!byId.has(PLACEHOLDER_PRODUCT_ID)) byId.set(PLACEHOLDER_PRODUCT_ID, placeholder);
  const shelfDef = opts.shelfFixture;
  const shelfThickness = Number(shelfDef?.dims?.h) || 1.5;
  const width = Math.max(1, Math.round(Number(opts.sectionWidthIn) || 48));
  let usedPlaceholder = false, tallestSection = 0;

  const sections = (draft.sections || []).map((ds, si) => {
    // shelves are listed from the top; stack them from the bottom up, each tall enough for its tallest item
    const shelves = ds.shelves.slice().reverse();
    let y = 4;
    const fixtures = shelves.map((sh, bi) => {
      const shelfNo = ds.shelves.length - bi;
      let tallest = 0, usedIn = 0;
      const placements = sh.items.map((it) => {
        const unknown = !it.productId || !byId.get(it.productId);
        if (unknown) usedPlaceholder = true;
        const prod = unknown ? byId.get(PLACEHOLDER_PRODUCT_ID) : byId.get(it.productId);
        tallest = Math.max(tallest, Number(prod?.dims?.h) || 0);
        usedIn += (Number(prod?.dims?.w) || 0) * (it.facings || 1);
        return { id: id("pl"), productId: prod.id, facings: it.facings || 1, ...(unknown && it.readName ? { unknownNote: it.readName } : {}) };
      });
      if (usedIn > width + 0.5) warnings.push(`${ds.name}, shelf ${shelfNo}: items need ${Math.round(usedIn)} in but the section is ${width} in wide. Check facings or the section width.`);
      const fx = { id: id("fxi"), fixtureId: shelfDef?.id || null, notchY: Math.round(y), xOffset: 0, alignment: "left", placements };
      y += shelfThickness + Math.max(tallest, 4) + 1;
      return fx;
    });
    tallestSection = Math.max(tallestSection, y);
    return { id: id("sec"), name: ds.name || `Section ${si + 1}`, width, fixtures };
  });
  let h = Math.round(Number(opts.heightIn) || 72);
  if (tallestSection > h) { warnings.push(`The shelves need about ${Math.ceil(tallestSection)} in of height, more than the ${h} in entered, so the planogram height was raised.`); h = Math.ceil(tallestSection); }
  if (!shelfDef) warnings.push("No shelf fixture was chosen, so shelves have no fixture definition.");
  const planogram = {
    id: id("pog"), name: opts.name || "Planogram from photos", category: opts.category || "", eventDate: "",
    dims: { w: width * Math.max(1, sections.length), h, d: Math.round(Number(opts.depthIn) || 20) }, base: 0, sections, storeIds: [],
    status: "wip", masterId: null, versionNumber: 1, importSource: { system: "Photo", key: (draft.sections || []).map((s) => s.source).filter(Boolean).join(", ") },
  };
  return { planogram, warnings, placeholder: usedPlaceholder && !(products || []).some((p) => p.id === PLACEHOLDER_PRODUCT_ID) ? placeholder : null, usedPlaceholder };
}
