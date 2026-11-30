// Exercises the real compliance-check handler against an in-memory Supabase stand-in and a scripted model.
import assert from "node:assert/strict";
import { handleComplianceCheck, buildPrompt, parseModelJson, MAX_IMAGE_CHARS } from "../supabase/functions/_shared/compliance-check-handler.js";

function makeDb({ tables, tokens }) {
  class Query {
    constructor(t) { this.t = t; this.f = []; }
    select() { return this; }
    eq(c, v) { this.f.push((r) => r[c] === v); return this; }
    in(c, vs) { this.f.push((r) => vs.includes(r[c])); return this; }
    run() { return { data: (tables[this.t] || []).filter((r) => this.f.every((f) => f(r))), error: null }; }
    maybeSingle() { return Promise.resolve({ data: this.run().data[0] ?? null, error: null }); }
    then(res, rej) { return Promise.resolve(this.run()).then(res, rej); }
  }
  return { from: (t) => new Query(t), auth: { getUser: async (tok) => (tokens[tok] ? { data: { user: { id: tokens[tok] } }, error: null } : { data: { user: null }, error: { message: "bad" } }) } };
}
const tables = () => ({
  profiles: [{ id: "u-admin", role: "admin" }, { id: "u-assoc", role: "store_associate", store_id: "s1" }, { id: "u-assoc2", role: "store_associate", store_id: "s2" }, { id: "u-reg", role: "regional_manager", regions: ["West"] }, { id: "u-none", role: "viewer" }],
  agents: [{ id: "compliance-agent", enabled: true }],
  stores: [{ id: "s1", data: { name: "One", region: "East" } }, { id: "s2", data: { name: "Two", region: "West" } }],
  planograms: [{ id: "p1", data: { name: "Bath 8FT", storeIds: ["s1"], sections: [{ fixtures: [{ id: "f", notchY: 10, placements: [{ productId: "A", facings: 2 }, { productId: "B", facings: 1 }] }] }] } }],
  products: [{ id: "A", data: { name: "Alpha", sku: "111", images: { front: "HUGE" } } }, { id: "B", data: { name: "Bravo", sku: "222" } }],
});
const tokens = { admin: "u-admin", assoc: "u-assoc", assoc2: "u-assoc2", reg: "u-reg", none: "u-none" };
const IMG = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
const req = (token, body) => new Request("http://x", { method: "POST", headers: { Authorization: "Bearer " + token, "content-type": "application/json" }, body: JSON.stringify(body) });
const answer = (obj) => async () => ({ content: [{ type: "text", text: "Here you go:\n" + JSON.stringify(obj) }] });
const good = { photo: { usable: true }, positions: [{ ref: "s1p1", present: true, inRightPlace: true, facingsFound: 2, tag: "present", confidence: 0.9 }, { ref: "s1p2", present: false, inRightPlace: false, stockOut: true, confidence: 0.8 }, { ref: "zzz", present: true }], extras: [{ description: "Loose box", confidence: 0.6 }] };

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log("  ok  " + name); } catch (e) { console.error("FAIL " + name + "\n", e); process.exit(1); } };
const run = (token, body, model = { callModel: answer(good) }, t = tables()) => handleComplianceCheck(req(token, body), makeDb({ tables: t, tokens }), model);
const base = { storeId: "s1", planogramId: "p1", sectionIndex: 0, imageData: IMG };

await test("the prompt lists each position and the model's JSON is cleaned", async () => {
  let seen;
  const res = await run("assoc", base, { callModel: async (a) => { seen = a; return answer(good)(); } });
  assert.equal(res.status, 200);
  const text = seen.messages[0].content.find((b) => b.type === "text").text;
  assert.match(text, /s1p1: Alpha \(UPC 111\), 2 facings, shelf 1 from the top, place 1 from the left/);
  assert.equal(seen.messages[0].content[0].source.media_type, "image/jpeg");
  assert.doesNotMatch(JSON.stringify(seen), /HUGE/);
  const body = await res.json();
  assert.deepEqual(Object.keys(body.result.positions).sort(), ["s1p1", "s1p2"]); // the invented ref is dropped
  assert.equal(body.expected.length, 2); assert.equal(body.result.extras.length, 1);
});
await test("roles and store scope are enforced", async () => {
  assert.equal((await run("none", base)).status, 403);
  assert.equal((await run("assoc2", base)).status, 403);                         // another store's associate
  assert.equal((await run("reg", base)).status, 403);                            // outside the regional manager's regions
  assert.equal((await run("admin", base)).status, 200);
  assert.equal((await run("assoc", { ...base, storeId: "s2" })).status, 403);   // the associate's store comes from their profile
  assert.equal((await handleComplianceCheck(new Request("http://x", { method: "POST", body: "{}" }), makeDb({ tables: tables(), tokens }), {})).status, 401);
});
await test("bad input, unknown targets and big images are refused before any model call", async () => {
  const never = { callModel: async () => { throw new Error("should not be called"); } };
  assert.equal((await run("admin", { ...base, imageData: "not an image" }, never)).status, 400);
  assert.equal((await run("admin", { ...base, sectionIndex: -1 }, never)).status, 400);
  assert.equal((await run("admin", { ...base, imageData: "data:image/jpeg;base64," + "A".repeat(MAX_IMAGE_CHARS) }, never)).status, 413);
  assert.equal((await run("admin", { ...base, planogramId: "nope" }, never)).status, 404);
  assert.equal((await run("admin", { ...base, sectionIndex: 5 }, never)).status, 404);
  assert.equal((await run("admin", { ...base, storeId: "s2" }, never)).status, 403); // planogram isn't assigned to that store
});
await test("disabled agent and missing key", async () => {
  const t = tables(); t.agents[0].enabled = false;
  assert.equal((await run("admin", base, { callModel: answer(good) }, t)).status, 403);
  assert.equal((await run("admin", base, { callModel: answer(good), configured: false })).status, 503);
});
await test("model failures give an actionable message, and unreadable answers a 502", async () => {
  const r1 = await run("assoc", base, { callModel: async () => { throw new Error("model API 401: bad key"); } });
  assert.equal(r1.status, 502); const b1 = await r1.json(); assert.match(b1.error, /API key/); assert.equal(b1.detail, undefined);
  const b2 = await (await run("admin", base, { callModel: async () => { throw new Error("model API 429: slow"); } })).json(); assert.match(b2.error, /busy/); assert.match(b2.detail, /429/);
  assert.equal((await run("admin", base, { callModel: async () => ({ content: [{ type: "text", text: "I can't help" }] }) })).status, 502);
});
await test("helpers", () => {
  assert.deepEqual(parseModelJson('x {"a":1} y'), { a: 1 }); assert.equal(parseModelJson("nothing"), null);
  assert.match(buildPrompt([{ ref: "s1p1", name: "A", facings: 1, shelf: 1, position: 1 }], "P", 0), /1 facing,/);
});
console.log(passed + " passed");
