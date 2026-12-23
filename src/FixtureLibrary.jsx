// Fixture library: define a fixture once (kind, section widths, depth, height, sides), place it many times from the Gondolas panel.
import React, { useState, useEffect, useMemo } from "react";
import { ArrowLeft, Plus, Trash2, Save, Check } from "lucide-react";
import { can, GONDOLA_KINDS, starterFixtureDoc, addFixture, updateFixture, deleteFixture, acceptFixtureSuggestions, entrySectionWidths, entryLengthIn, feetLabel } from "./lib/floorplan/index.js";
import { loadFixtureLibrary, saveFixtureLibrary } from "./lib/db.js";

const inputCls = "w-full border border-slate-300 rounded px-2 py-1.5 text-sm bg-white focus:outline-none focus:ring-1 focus:ring-amber-400 disabled:bg-slate-50";
const labelCls = "block text-[11px] font-semibold text-slate-500 uppercase tracking-wide mb-1";
const btnCls = "inline-flex items-center gap-1.5 text-xs font-semibold rounded px-3 py-1.5 border border-slate-300 text-slate-700 bg-white hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed";
const btnPrimary = "inline-flex items-center gap-1.5 text-xs font-semibold rounded px-3 py-1.5 bg-slate-900 text-white hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed";
export const FIXTURE_ERR = {
  name_required: "Give the fixture a name.", name_taken: "Another fixture already has that name.", bad_kind: "Pick a type.", width_required: "Every section needs a width greater than zero.",
  sections_required: "Enter the number of sections (1 to 200).", depth_required: "Enter the depth in inches.", height_required: "Enter the height in inches.", unknown_fixture: "That fixture no longer exists.",
};
const KIND_LABEL = Object.fromEntries(GONDOLA_KINDS.map((k) => [k.id, k.label]));
const BLANK = { id: null, name: "", kind: "gondola", mode: "count", sectionWidthIn: "48", sections: "4", widthsText: "", depthIn: "24", heightIn: "66", doubleSided: false, shelfCount: "", notes: "" };
const toForm = (e) => ({ id: e.id, name: e.name, kind: e.kind, mode: e.sectionWidths ? "list" : "count", sectionWidthIn: String(e.sectionWidthIn ?? 48), sections: String(e.sections ?? 4), widthsText: (e.sectionWidths || []).join(", "), depthIn: String(e.depthIn), heightIn: String(e.heightIn), doubleSided: !!e.doubleSided, shelfCount: e.shelfCount ? String(e.shelfCount) : "", notes: e.notes || "" });
const fromForm = (f) => ({ name: f.name, kind: f.kind, depthIn: Number(f.depthIn), heightIn: Number(f.heightIn), doubleSided: f.doubleSided, shelfCount: f.shelfCount, notes: f.notes,
  ...(f.mode === "list" ? { sectionWidths: f.widthsText.split(/[,\s]+/).filter(Boolean).map(Number) } : { sectionWidthIn: Number(f.sectionWidthIn), sections: Number(f.sections) }) });

export default function FixtureLibrary({ role, userId, onBack, onChanged }) {
  const canEdit = can(role, "floorplan.edit");
  const [doc, setDoc] = useState(null);
  const [saved, setSaved] = useState(null);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState(null);
  const [form, setForm] = useState(BLANK);
  const [saving, setSaving] = useState(false);
  const ctx = { by: userId };
  useEffect(() => { (async () => { const d = await loadFixtureLibrary(); setDoc(d || starterFixtureDoc()); setSaved(d ? JSON.stringify(d) : null); setLoading(false); })(); }, []);
  const dirty = doc && JSON.stringify(doc) !== saved;
  const flash = (kind, text) => setMsg({ kind, text });
  const take = (r, okText) => { if (!r.ok) { flash("err", FIXTURE_ERR[r.error] || "That isn't possible."); return false; } setDoc(r.doc); flash("ok", okText || "Done. Save to keep it."); return true; };
  const save = async () => { setSaving(true); try { await saveFixtureLibrary(doc); setSaved(JSON.stringify(doc)); flash("ok", "Fixture library saved."); onChanged?.(doc); } catch (e) { flash("err", e.message || String(e)); } setSaving(false); };
  const back = () => { if (dirty && !window.confirm("You have unsaved changes to the fixture library. Leave without saving?")) return; onBack(); };
  const submit = () => {
    const entry = fromForm(form);
    const r = form.id ? updateFixture(doc, form.id, entry, ctx) : addFixture(doc, entry, ctx);
    if (take(r, form.id ? "Fixture changed. Save to keep it." : "Fixture added. Save to keep it.")) setForm(BLANK);
  };
  const suggested = useMemo(() => (doc ? doc.fixtures.filter((f) => f.suggested).length : 0), [doc]);
  if (loading || !doc) return <div className="text-sm text-slate-500">Loading the fixture library…</div>;
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <button className={btnCls} onClick={back}><ArrowLeft size={12} /> Floor plans</button>
        <h2 className="text-lg font-bold text-slate-800">Fixture library</h2>
        <span className="text-xs text-slate-500">Define a fixture once, place it on any floor plan. A planogram then goes on the fixture.</span>
        {canEdit && <button className={btnPrimary + " ml-auto"} disabled={!dirty || saving} onClick={save}><Save size={12} /> {saving ? "Saving…" : dirty ? "Save library" : "Saved"}</button>}
      </div>
      {msg && <div className={`text-xs rounded p-2 border ${msg.kind === "err" ? "text-red-700 bg-red-50 border-red-200" : "text-green-800 bg-green-50 border-green-200"}`}>{msg.text}</div>}
      {suggested > 0 && (
        <div className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded p-2 flex items-center gap-2 flex-wrap">
          <span>{saved === null ? "No library has been saved yet, so these common fixtures are offered as suggestions." : `${suggested} fixtures are still suggestions.`} Sizes are typical, not a standard: edit them to match your fixtures.</span>
          {canEdit && <button className={btnCls + " ml-auto"} onClick={() => take(acceptFixtureSuggestions(doc, ctx), "Suggestions accepted. Save to keep them.")}><Check size={12} /> Accept all</button>}
        </div>
      )}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs text-slate-500"><tr><th className="px-3 py-2">Fixture</th><th>Type</th><th>Sections</th><th>Length</th><th>Depth</th><th>Height</th><th>Sides</th><th /></tr></thead>
          <tbody>
            {doc.fixtures.map((f) => {
              const w = entrySectionWidths(f);
              return (
                <tr key={f.id} className="border-t border-slate-100">
                  <td className="px-3 py-1.5 font-semibold text-slate-800">{f.name}{f.suggested && <span className="ml-1.5 text-[10px] font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded px-1">suggested</span>}{f.notes && <div className="text-[11px] font-normal text-slate-500">{f.notes}</div>}</td>
                  <td>{KIND_LABEL[f.kind] || f.kind}</td>
                  <td className="text-xs">{f.sectionWidths ? w.join(" + ") + " in" : `${w.length} × ${f.sectionWidthIn} in`}</td>
                  <td>{feetLabel(entryLengthIn(f))}</td><td>{f.depthIn} in</td><td>{f.heightIn} in</td><td>{f.doubleSided ? "Both" : "One"}</td>
                  <td className="pr-3 text-right whitespace-nowrap">{canEdit && <><button className={btnCls + " !py-0.5"} onClick={() => setForm(toForm(f))}>Edit</button> <button className="text-slate-400 hover:text-red-600 align-middle" title="Delete" onClick={() => take(deleteFixture(doc, f.id, ctx), "Fixture removed. Gondolas already placed keep their size.")}><Trash2 size={14} /></button></>}</td>
                </tr>);
            })}
            {!doc.fixtures.length && <tr><td colSpan={8} className="px-3 py-8 text-center text-slate-400">No fixtures yet.</td></tr>}
          </tbody>
        </table>
      </div>
      {canEdit && (
        <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-2">
          <div className="text-sm font-bold text-slate-800">{form.id ? "Change fixture" : "New fixture"}</div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
            <div className="col-span-2"><label className={labelCls}>Name</label><input className={inputCls} value={form.name} onChange={set("name")} placeholder="Gondola 4 sections, both sides" /></div>
            <div><label className={labelCls}>Type</label><select className={inputCls} value={form.kind} onChange={set("kind")}>{GONDOLA_KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}</select></div>
            <div><label className={labelCls}>Sections</label><select className={inputCls} value={form.mode} onChange={set("mode")}><option value="count">Same width</option><option value="list">Each its own width</option></select></div>
            {form.mode === "count"
              ? <><div><label className={labelCls}>Number of sections</label><input type="number" className={inputCls} value={form.sections} onChange={set("sections")} /></div><div><label className={labelCls}>Section width (in)</label><input type="number" className={inputCls} value={form.sectionWidthIn} onChange={set("sectionWidthIn")} /></div></>
              : <div className="col-span-2"><label className={labelCls}>Widths in inches, separated by commas</label><input className={inputCls} value={form.widthsText} onChange={set("widthsText")} placeholder="29, 30, 30, 30.5" /></div>}
            <div><label className={labelCls}>Depth (in)</label><input type="number" className={inputCls} value={form.depthIn} onChange={set("depthIn")} /></div>
            <div><label className={labelCls}>Height (in)</label><input type="number" className={inputCls} value={form.heightIn} onChange={set("heightIn")} /></div>
            <div><label className={labelCls}>Shelves (optional)</label><input type="number" className={inputCls} value={form.shelfCount} onChange={set("shelfCount")} /></div>
            <label className="flex items-center gap-2 text-xs text-slate-600 mt-5"><input type="checkbox" checked={form.doubleSided} onChange={set("doubleSided")} /> Shelving on both sides</label>
            <div className="col-span-2 md:col-span-4"><label className={labelCls}>Notes (optional)</label><input className={inputCls} value={form.notes} onChange={set("notes")} /></div>
          </div>
          <div className="flex gap-2"><button className={btnPrimary} onClick={submit}><Plus size={12} /> {form.id ? "Update fixture" : "Add fixture"}</button>{form.id && <button className={btnCls} onClick={() => setForm(BLANK)}>Cancel</button>}</div>
        </div>
      )}
    </div>
  );
}
