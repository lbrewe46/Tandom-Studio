import assert from "node:assert/strict";
import { cleanCode, checkDigit, isValidGtin, expandUpcE, canonicalizeUpc, gtinKey, matchKeys, sameUpc, toUpcA, codeForms, detectUpcStyle, summarizeUpcs } from "../supabase/functions/_shared/gtin.js";

let passed = 0, failed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log("  ok  " + name); } catch (e) { failed++; console.log("  FAIL " + name + "\n      " + (e.stack || e).split("\n").slice(0, 3).join("\n      ")); } };

// A real UPC-A and EAN-13 from the GS1 examples
const UPC = "012345678905", EAN = "4006381333931";
const withCheck = (body) => body + checkDigit(body);

test("check digit and validity", () => {
  assert.equal(checkDigit("01234567890"), 5); assert.ok(isValidGtin(UPC)); assert.ok(isValidGtin(EAN));
  assert.ok(!isValidGtin("012345678906")); assert.ok(!isValidGtin("12345"));
});
test("cleaning: dashes, spaces, numbers, .0 and Excel scientific notation", () => {
  assert.equal(cleanCode("0-12345-67890-5"), UPC); assert.equal(cleanCode(" 012 345 678 905 "), UPC);
  assert.equal(cleanCode(12345678905), "12345678905"); assert.equal(cleanCode("12345678905.0"), "12345678905");
  assert.equal(cleanCode("7.53E+11"), "753000000000"); assert.equal(cleanCode(null), ""); assert.equal(cleanCode(undefined), "");
});
test("12, 13 and 14 digit forms of one item share a key", () => {
  const k = gtinKey(UPC);
  assert.equal(k, "00012345678905"); assert.equal(gtinKey("0" + UPC), k); assert.equal(gtinKey("00" + UPC), k);
  assert.equal(canonicalizeUpc(UPC).confidence, "valid"); assert.equal(canonicalizeUpc("0" + UPC).how, "EAN-13");
  assert.ok(sameUpc(UPC, "0012345678905"));
});
test("EAN-13 stays distinct from a UPC", () => {
  assert.equal(gtinKey(EAN), "0" + EAN); assert.ok(!sameUpc(EAN, UPC));
});
test("UPC-E expands to its UPC-A (GS1 example) and 8 digit GTIN-8 is kept", () => {
  assert.equal(expandUpcE("04252614"), "042100005264");
  const c = canonicalizeUpc("04252614"); assert.equal(c.confidence, "valid"); assert.equal(c.key, "00042100005264");
  const e8 = withCheck("9638507"); assert.equal(canonicalizeUpc(e8).how, "GTIN-8");
  assert.equal(canonicalizeUpc("12345678").confidence, "invalid");
});
test("case-level GTIN-14 maps back to the each-level item", () => {
  const body = "1" + UPC.slice(0, 12); // indicator 1 + the 12 digits of the item (without check)
  const caseCode = body.slice(0, 13) + checkDigit(body.slice(0, 13));
  const c = canonicalizeUpc(caseCode);
  assert.equal(c.level, "case"); assert.equal(c.confidence, "valid");
  assert.equal(c.key, c.eachGtin14); assert.equal(c.key.slice(0, 1), "0"); assert.equal(c.key.slice(1, 13), UPC.slice(0, 12).padStart(12, "0"));
  assert.ok(isValidGtin(c.key));
  assert.ok(matchKeys(caseCode).includes(c.eachGtin14));
});
test("11 digits: lost leading zero (auto is ambiguous when it passes, both readings are tried)", () => {
  const lost = UPC.slice(1); // 11 digits, leading zero dropped
  const c = canonicalizeUpc(lost);
  assert.equal(c.confidence, "ambiguous"); assert.equal(c.key, "00012345678905");
  assert.equal(c.candidates.length, 2);
  assert.ok(matchKeys(lost).includes("00012345678905"));
});
test("11 digits: dropped check digit is repaired when the zero reading fails", () => {
  const body11 = "12345678901"; assert.ok(!isValidGtin("0" + body11));
  const c = canonicalizeUpc(body11);
  assert.equal(c.confidence, "repaired"); assert.equal(c.key, "00" + withCheck(body11).padStart(12, "0"));
});
test("style removes the ambiguity", () => {
  const lost = UPC.slice(1);
  assert.equal(canonicalizeUpc(lost, { style: "lost-zero" }).confidence, "repaired");
  assert.equal(canonicalizeUpc(lost, { style: "lost-zero" }).key, "00012345678905");
  const noCheck = canonicalizeUpc(lost, { style: "no-check-digit" });
  assert.equal(noCheck.confidence, "repaired"); assert.equal(noCheck.key, "00" + withCheck(lost).padStart(12, "0"));
  assert.equal(canonicalizeUpc(lost, { style: "standard" }).confidence, "invalid");
});
test("10 digits: number system and check digit both dropped, or two zeros lost", () => {
  const ten = "2345678901"; // 5+5 digits without number system or check digit
  const c = canonicalizeUpc(ten, { style: "no-check-digit" });
  assert.equal(c.key.length, 14); assert.ok(isValidGtin(c.key)); assert.equal(c.key.slice(2, 3), "0");
  const twelve = withCheck("00123456789"); // two leading zeros lost leaves 10 digits
  const lost2 = canonicalizeUpc(twelve.slice(2), { style: "lost-zero" });
  assert.equal(lost2.confidence, "repaired"); assert.equal(lost2.key, "00" + twelve);
  assert.equal(canonicalizeUpc("1234567890", { style: "lost-zero" }).confidence, "invalid"); // zeros restored but the check digit fails
});
test("short item numbers and bad check digits are not forced into UPCs", () => {
  const sku = canonicalizeUpc("480101"); assert.equal(sku.confidence, "invalid"); assert.equal(sku.key, "");
  const bad = canonicalizeUpc("012345678906"); assert.equal(bad.confidence, "invalid"); assert.equal(bad.how, "check digit fails");
  assert.equal(canonicalizeUpc("").confidence, "empty"); assert.equal(canonicalizeUpc("123456789012345678").confidence, "invalid");
  assert.ok(!sameUpc("480101", "480101")); // no key, never a UPC match
});
test("detect how a column is formatted", () => {
  const mk = (n, fn) => Array.from({ length: n }, (_, i) => fn(i));
  const lostZero = mk(40, (i) => withCheck("0" + String(1000000000 + i * 7919).slice(0, 10)).slice(1)); // valid 12-digit codes starting with 0, zero dropped
  assert.equal(detectUpcStyle(lostZero).style, "lost-zero");
  const noCheck = mk(40, (i) => String(10000000000 + i * 104729).slice(0, 11));
  assert.equal(detectUpcStyle(noCheck).style, "no-check-digit");
  assert.equal(detectUpcStyle([UPC, EAN]).style, "auto");
});
test("summary counts each kind and lists problems", () => {
  const s = summarizeUpcs([UPC, "0" + UPC, UPC.slice(1), "12345678901", "480101", "", "012345678906"]);
  assert.equal(s.total, 7); assert.equal(s.counts.valid, 2); assert.equal(s.counts.empty, 1); assert.equal(s.counts.invalid, 2);
  assert.ok(s.counts.ambiguous + s.counts.repaired === 2); assert.ok(s.problems.some((p) => p.original === "480101"));
});
test("display and file-name forms", () => {
  assert.equal(toUpcA("0" + UPC), UPC); assert.equal(toUpcA(EAN), "");
  const f = codeForms("0" + UPC); assert.ok(f.includes(UPC) && f.includes("0" + UPC) && f.includes(UPC.slice(1)));
});

console.log(`\n${passed} passed${failed ? `, ${failed} FAILED` : ""}`);
process.exit(failed ? 1 : 0);
