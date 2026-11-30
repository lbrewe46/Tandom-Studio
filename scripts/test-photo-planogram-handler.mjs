import assert from "node:assert/strict";
import { handlePhotoPlanogram, countPdfPages, buildPrompt, MAX_PDF_CHARS, MAX_IMAGE_CHARS } from "../supabase/functions/_shared/photo-planogram-handler.js";

function makeDb({ tables, tokens }) {
  class Q { constructor(t) { this.t = t; this.f = []; } select() { return this; } eq(c, v) { this.f.push((r) => r[c] === v); return this; }
    maybeSingle() { return Promise.resolve({ data: (tables[this.t] || []).filter((r) => this.f.every((f) => f(r)))[0] ?? null, error: null }); } }
  return { from: (t) => new Q(t), auth: { getUser: async (tok) => (tokens[tok] ? { data: { user: { id: tokens[tok] } }, error: null } : { data: { user: null }, error: { message: "bad" } }) } };
}
const tables = () => ({ profiles: [{ id: "u1", role: "admin" }, { id: "u2", role: "category_manager" }, { id: "u3", role: "store_associate", store_id: "s1" }], agents: [{ id: "photo-planogram-agent", enabled: true }] });
const tokens = { admin: "u1", cm: "u2", assoc: "u3" };
const IMG = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
const pdfOf = (pages) => "data:application/pdf;base64," + Buffer.from("%PDF-1.4\n" + "1 0 obj << /Type /Pages >>\n" + Array.from({ length: pages }, (_, i) => `${i + 2} 0 obj << /Type /Page >>\n`).join("")).toString("base64");
const req = (token, body) => new Request("http://x", { method: "POST", headers: { Authorization: "Bearer " + token }, body: JSON.stringify(body) });
const answer = (o) => async () => ({ content: [{ type: "text", text: "```json\n" + JSON.stringify(o) + "\n```" }] });
const good = { photo: { usable: true }, sections: [{ name: "S1", shelves: [{ items: [{ name: "Alpha", facings: 2, confidence: 0.9, upc: "0-12345-67890-5" }] }] }] };
const run = (token, body, model = { callModel: answer(good) }, t = tables()) => handlePhotoPlanogram(req(token, body), makeDb({ tables: t, tokens }), model);
let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log("  ok  " + name); } catch (e) { console.error("FAIL " + name + "\n", e); process.exit(1); } };

await test("a photo is sent as an image block and the answer is cleaned", async () => {
  let seen; const res = await run("cm", { imageData: IMG, sectionCount: 2, shelfCount: 5 }, { callModel: async (a) => { seen = a; return answer(good)(); } });
  assert.equal(res.status, 200);
  assert.equal(seen.messages[0].content[0].type, "image");
  const text = seen.messages[0].content[1].text; assert.match(text, /2 sections/); assert.match(text, /about 5 shelves/); assert.match(text, /photo of a retail shelf/);
  const body = await res.json(); assert.equal(body.read.sections[0].shelves[0].items[0].upc, "012345678905");
});
await test("a PDF is sent as a document block with the PDF wording", async () => {
  let seen; const res = await run("admin", { pdfData: pdfOf(3) }, { callModel: async (a) => { seen = a; return answer(good)(); } });
  assert.equal(res.status, 200); assert.equal(seen.messages[0].content[0].type, "document"); assert.equal(seen.messages[0].content[0].source.media_type, "application/pdf");
  assert.match(seen.messages[0].content[1].text, /This PDF shows a retail planogram/);
});
await test("only planners may use it", async () => {
  assert.equal((await run("assoc", { imageData: IMG })).status, 403);
  assert.equal((await handlePhotoPlanogram(new Request("http://x", { method: "POST", body: "{}" }), makeDb({ tables: tables(), tokens }), {})).status, 401);
});
await test("bad input is refused before any model call", async () => {
  const never = { callModel: async () => { throw new Error("no"); } };
  assert.equal((await run("cm", {}, never)).status, 400);
  assert.equal((await run("cm", { imageData: IMG, pdfData: pdfOf(1) }, never)).status, 400);
  assert.equal((await run("cm", { imageData: "junk" }, never)).status, 400);
  assert.equal((await run("cm", { imageData: IMG, sectionCount: 0 }, never)).status, 400);
  assert.equal((await run("cm", { imageData: "data:image/jpeg;base64," + "A".repeat(MAX_IMAGE_CHARS) }, never)).status, 413);
  assert.equal((await run("cm", { pdfData: "data:application/pdf;base64," + "A".repeat(MAX_PDF_CHARS) }, never)).status, 413);
  const r = await run("cm", { pdfData: pdfOf(25) }, never); assert.equal(r.status, 413); assert.match((await r.json()).error, /25 pages/);
});
await test("disabled agent, missing key, model failures", async () => {
  const t = tables(); t.agents[0].enabled = false;
  assert.equal((await run("cm", { imageData: IMG }, { callModel: answer(good) }, t)).status, 403);
  assert.equal((await run("cm", { imageData: IMG }, { callModel: answer(good), configured: false })).status, 503);
  const b = await (await run("cm", { imageData: IMG }, { callModel: async () => { throw new Error("model API 429: slow"); } })).json(); assert.match(b.error, /busy/); assert.equal(b.detail, undefined);
  const p = await (await run("admin", { pdfData: pdfOf(1) }, { callModel: async () => { throw new Error("model API 400: could not process pdf"); } })).json(); assert.match(p.error, /open that PDF/); assert.ok(p.detail);
  assert.equal((await run("cm", { imageData: IMG }, { callModel: async () => ({ content: [{ type: "text", text: "sorry" }] }) })).status, 502);
});
await test("page counting", () => { assert.equal(countPdfPages(pdfOf(4).split(",")[1]), 4); assert.equal(countPdfPages("%%%"), 0); assert.match(buildPrompt({ isPdf: false }), /Work out how many sections/); });
console.log(passed + " passed");
