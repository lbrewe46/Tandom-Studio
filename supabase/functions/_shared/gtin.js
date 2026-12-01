// Product codes come in many shapes: 12-digit UPC-A, 13-digit EAN, 14-digit GTIN (case level too), 8-digit UPC-E,
// and codes that lost a leading zero in a spreadsheet or never had their check digit. Matching on the raw text
// fails across retailers. This module turns any of them into one standard 14-digit key (GTIN-14) and says how sure
// it is. The original text is never thrown away: callers keep it and only compare the key.
//
// confidence: "valid" (the check digit proves it), "repaired" (a digit was added or restored to make it valid),
// "ambiguous" (two repairs are possible; the likelier one is used and both are tried when matching),
// "invalid" (check digit fails, or it can't be a GTIN: kept as the retailer's own item code), "empty".

export const UPC_STYLES = ["auto", "standard", "no-check-digit", "lost-zero"];
export const UPC_STYLE_LABELS = {
  auto: "Detect automatically (recommended)",
  standard: "Standard: 12 or 13 digits with the check digit",
  "no-check-digit": "My codes have no check digit (10 or 11 digits)",
  "lost-zero": "My codes lose their leading zeros (spreadsheet)",
};

// Digits only. Handles numbers, "7.53E+11" from Excel, "123.0", dashes and spaces.
export function cleanCode(v) {
  if (v === null || v === undefined) return "";
  let t = typeof v === "number" ? (Number.isFinite(v) ? String(v) : "") : String(v).trim();
  if (/^\d*\.?\d+e[+-]?\d+$/i.test(t)) { const n = Number(t); if (Number.isFinite(n) && n >= 0) t = n.toFixed(0); }
  t = t.replace(/\.0+$/, "");
  return t.replace(/[^0-9]/g, "");
}

// GS1 check digit for the digits before the last one.
export function checkDigit(body) {
  let sum = 0;
  for (let i = body.length - 1, w = 3; i >= 0; i--, w = w === 3 ? 1 : 3) sum += Number(body[i]) * w;
  return (10 - (sum % 10)) % 10;
}
export function isValidGtin(d) {
  return /^\d+$/.test(d) && [8, 12, 13, 14].includes(d.length) && String(checkDigit(d.slice(0, -1))) === d.slice(-1);
}

// 8-digit UPC-E (number system 0 or 1) back to its 12-digit UPC-A.
export function expandUpcE(e) {
  if (!/^[01]\d{7}$/.test(e)) return "";
  const [ns, a, b, c, d, f, x, chk] = e;
  let body;
  if ("012".includes(x)) body = ns + a + b + x + "00" + "00" + c + d + f;
  else if (x === "3") body = ns + a + b + c + "00" + "000" + d + f;
  else if (x === "4") body = ns + a + b + c + d + "0" + "0000" + f;
  else body = ns + a + b + c + d + f + "0000" + x;
  return body + chk;
}

const pad14 = (d) => d.padStart(14, "0");

// One code to its standard form. style tells how this source formats its codes (see UPC_STYLES); "auto" guesses per
// code and marks the guess "ambiguous" when it can't be sure.
export function canonicalizeUpc(raw, { style = "auto" } = {}) {
  const original = raw === null || raw === undefined ? "" : String(raw).trim();
  let d = cleanCode(raw);
  const base = { original, digits: d, gtin14: "", key: "", level: "each", confidence: "invalid", how: "", candidates: [] };
  if (!d) return { ...base, confidence: "empty" };
  if (d.length > 14) {
    const t = d.replace(/^0+/, "");
    if (t.length > 14 || !t) return { ...base, how: "too long to be a GTIN" };
    d = t;
  }
  const done = (gtin14, confidence, how, extra = {}) => {
    let level = "each", key = gtin14, eachGtin14;
    if (gtin14.length === 14 && gtin14[0] !== "0" && confidence !== "invalid") {
      // case or pack level GTIN-14: the same item at "each" level has indicator 0 and its own check digit
      level = "case";
      const body = "0" + gtin14.slice(1, 13);
      eachGtin14 = body + checkDigit(body);
      key = eachGtin14;
    }
    return { ...base, digits: d, gtin14, key, level, eachGtin14, confidence, how, candidates: [gtin14], ...extra };
  };
  const n = d.length;
  if (n === 8) {
    const ex = expandUpcE(d);
    if (ex && isValidGtin(ex)) return done(pad14(ex), "valid", "UPC-E expanded to UPC-A");
    if (isValidGtin(d)) return done(pad14(d), "valid", "GTIN-8");
    return { ...base, how: "8 digits but the check digit fails" };
  }
  if (n === 12 || n === 13 || n === 14) {
    return isValidGtin(d) ? done(pad14(d), "valid", n === 12 ? "UPC-A" : n === 13 ? "EAN-13" : "GTIN-14")
      : { ...base, gtin14: pad14(d), how: "check digit fails", candidates: [pad14(d)] };
  }
  if (n === 10 || n === 11) {
    const A = d.padStart(12, "0");                                   // a leading zero was lost
    const p11 = d.padStart(11, "0"); const B = p11 + checkDigit(p11); // the check digit was dropped
    const validA = isValidGtin(A);
    if (style === "standard") return { ...base, how: `${n} digits; expected 12 with a check digit` };
    if (style === "no-check-digit") return done(pad14(B), "repaired", "check digit added");
    if (style === "lost-zero") return validA ? done(pad14(A), "repaired", "leading zero restored") : { ...base, gtin14: pad14(A), how: "leading zero restored but the check digit fails", candidates: [pad14(A)] };
    if (validA) return done(pad14(A), "ambiguous", "leading zero restored (or a check digit was dropped)", { candidates: [pad14(A), pad14(B)] });
    return done(pad14(B), "repaired", "check digit added");
  }
  return { ...base, how: n < 8 ? "too short to be a UPC (kept as an item code)" : "9 digits is not a UPC format" };
}

// The key to store or index a known code under (library side): strict.
export function gtinKey(raw, opts) {
  return canonicalizeUpc(raw, opts).key;
}
// Keys to look an incoming code up by (data side): tolerant, so an ambiguous code tries both of its readings.
export function matchKeys(raw, opts) {
  const c = canonicalizeUpc(raw, opts);
  const keys = [];
  if (c.key) keys.push(c.key);
  if (c.confidence === "ambiguous") c.candidates.forEach((k) => keys.push(k));
  if (c.eachGtin14) keys.push(c.eachGtin14);
  return [...new Set(keys)];
}
export function sameUpc(a, b, opts) {
  const keyB = gtinKey(b, opts);
  return !!keyB && matchKeys(a, opts).includes(keyB);
}

// 12-digit UPC-A text for display, when the key has one.
export function toUpcA(raw, opts) {
  const k = gtinKey(raw, opts);
  return k && k.startsWith("00") ? k.slice(2) : "";
}

// Forms worth trying as an image filename: what was typed, then the usual standard forms.
export function codeForms(raw, opts) {
  const d = cleanCode(raw);
  const c = canonicalizeUpc(raw, opts);
  const out = [String(raw ?? "").trim(), d];
  if (c.key) {
    out.push(c.key.slice(2), c.key.slice(1)); // 12 and 13 digits
    if (c.key.startsWith("00")) out.push(c.key.slice(3)); // 11 digits (no check digit)
  }
  return [...new Set(out.filter(Boolean))].slice(0, 5);
}

// Looks at a whole column of codes and works out how this source formats them. Needs enough 10 and 11 digit codes to
// tell: when a leading zero was lost, about 9 in 10 pass the check digit once it is put back; when the check digit was
// dropped, only about 1 in 10 do.
export function detectUpcStyle(list) {
  let short = 0, validA = 0;
  (list || []).forEach((raw) => {
    const d = cleanCode(raw);
    if (d.length === 10 || d.length === 11) { short++; if (isValidGtin(d.padStart(12, "0"))) validA++; }
  });
  if (short < 5) return { style: "auto", short, rate: null };
  const rate = validA / short;
  return { style: rate >= 0.7 ? "lost-zero" : rate <= 0.3 ? "no-check-digit" : "auto", short, rate };
}

// For an import report: how many codes are solid, repaired, ambiguous or unusable, with a few examples of each problem.
export function summarizeUpcs(list, { style = "auto", sampleSize = 25 } = {}) {
  const resolved = style === "auto" ? detectUpcStyle(list).style : style;
  const counts = { valid: 0, repaired: 0, ambiguous: 0, invalid: 0, empty: 0 };
  const problems = [];
  const seen = new Set();
  (list || []).forEach((raw) => {
    const c = canonicalizeUpc(raw, { style: resolved });
    counts[c.confidence]++;
    if ((c.confidence === "ambiguous" || c.confidence === "invalid") && problems.length < sampleSize && !seen.has(c.original)) {
      seen.add(c.original); problems.push({ original: c.original, confidence: c.confidence, how: c.how });
    }
  });
  return { total: (list || []).length, counts, problems, style: resolved };
}
