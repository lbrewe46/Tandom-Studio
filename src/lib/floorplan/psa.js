// Reads the door layout of a cooler or freezer planogram from a ProSpace .psa file (plain text, CSV lines).
// A "Segment" record is one section of the planogram, so for a cooler the segment count is the door count (confirmed on a Circle K 8-door file).
// Fixtures (shelves) are placed by x/y inside the planogram, so the shelves of each door are the fixtures whose x falls inside its segment.
const splitCsv = (line) => { const out = []; let cur = "", esc = false; for (const ch of line) { if (esc) { cur += ch; esc = false; } else if (ch === "\\") { cur += ch; esc = true; } else if (ch === ",") { out.push(cur); cur = ""; } else cur += ch; } out.push(cur); return out; };
const n = (v) => { const x = parseFloat(v); return Number.isFinite(x) ? x : 0; };

export function parsePsaDoors(text) {
  const lines = String(text || "").split(/\r?\n/);
  if (!/PROSPACE SCHEMATIC FILE/i.test(lines[0] || "")) return { ok: false, error: "not_psa" };
  let pog = null; const segs = [], shelves = [];
  for (const line of lines) {
    if (line.startsWith("Planogram,") && !pog) { const f = splitCsv(line); pog = { name: f[1], widthIn: n(f[3]), heightIn: n(f[4]), depthIn: n(f[5]) }; }
    else if (line.startsWith("Segment,")) { const f = splitCsv(line); segs.push({ widthIn: n(f[4]), xIn: n(f[10]) }); }
    else if (line.startsWith("Fixture,")) { const f = splitCsv(line); shelves.push({ name: f[3], xIn: n(f[4]), widthIn: n(f[5]), yIn: n(f[6]) }); }
  }
  if (!pog) return { ok: false, error: "no_planogram" };
  const doors = segs.map((s, i) => ({ index: i + 1, xIn: s.xIn, widthIn: s.widthIn, shelves: 0 }));
  const strays = [];
  for (const sh of shelves) {
    const d = doors.find((x) => sh.xIn >= x.xIn - 0.01 && sh.xIn < x.xIn + x.widthIn - 0.01);
    if (d && sh.yIn <= pog.heightIn) d.shelves++; else strays.push(sh);
  }
  const total = doors.reduce((a, d) => a + d.widthIn, 0);
  return { ok: true, ...pog, doors, doorCount: doors.length, strayFixtures: strays.length, widthMatchesDoors: Math.abs(total - pog.widthIn) < 0.5 };
}
