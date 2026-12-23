// Adjacency rules: what should (and should not) sit next to what. Guidelines only; nothing is ever blocked.
import React, { useState, useMemo, useEffect, useRef } from "react";
import { ArrowLeft, Plus, Trash2, Save, Download, Upload, Check } from "lucide-react";
import {
  can, STRENGTHS, SCOPES, LEVELS, effectiveRules, starterDoc, emptyDoc, addRule, updateRule, deleteRule, acceptSuggestions, setGroup, deleteGroup, copyRules,
  rulesToCsv, rulesFromCsv, applyUpload, buildMatrix, matrixCategories,
} from "./lib/floorplan/index.js";
import { loadAdjacency, saveAdjacency } from "./lib/db.js";

const inputCls = "w-full border border-slate-300 rounded px-2 py-1.5 text-sm bg-white focus:outline-none focus:ring-1 focus:ring-amber-400 disabled:bg-slate-50";
const labelCls = "block text-[11px] font-semibold text-slate-500 uppercase tracking-wide mb-1";
const btnCls = "inline-flex items-center gap-1.5 text-xs font-semibold rounded px-3 py-1.5 border border-slate-300 text-slate-700 bg-white hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed";
const btnPrimary = "inline-flex items-center gap-1.5 text-xs font-semibold rounded px-3 py-1.5 bg-slate-900 text-white hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed";

export const STRENGTH_STYLE = { strongly_prefer: "bg-green-600 text-white", prefer: "bg-green-200 text-green-900", neutral: "bg-slate-100 text-slate-600", prefer_apart: "bg-red-200 text-red-900", keep_apart: "bg-red-600 text-white" };
const STRENGTH_SHORT = { strongly_prefer: "++", prefer: "+", neutral: "0", prefer_apart: "−", keep_apart: "−−" };
const ERR = {
  both_sides_required: "Pick a category (or group) on both sides.", same_category: "A category can't be next to itself; the two sides must differ.", bad_strength: "Pick a strength.", bad_scope: "Pick where it applies.",
  bad_level: "Pick a level.", level_id_required: "Enter the banner, format or store this level is for.", duplicate: "That pair already has a rule for this place and level.", unknown_rule: "That rule no longer exists.",
  group_name_required: "Give the group a name.", group_empty: "Add at least one category to the group.", group_in_use: "A rule still uses this group. Delete or change those rules first.", empty: "The file is empty.",
};
const LEVEL_LABEL = { retailer: "Whole retailer", banner: "Banner", format: "Store format", store: "One store" };
const sideLabel = (s) => (String(s).startsWith("group:") ? `Group: ${String(s).slice(6)}` : s);

export default function AdjacencyRules({ role, userId, stores = [], onBack, onChanged }) {
  const canEdit = can(role, "adjacency.edit");
  const [doc, setDoc] = useState(null);
  const [saved, setSaved] = useState(null); // the JSON last saved, to know when there is something to save
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState(null);
  const [tab, setTab] = useState("rules");
  const [level, setLevel] = useState({ level: "retailer", levelId: "" });
  const [scope, setScope] = useState("same_run");
  const [draft, setDraft] = useState({ a: "", b: "", strength: "prefer", scope: "same_run", note: "" });
  const [groupForm, setGroupForm] = useState({ id: "", members: "" });
  const [copyFrom, setCopyFrom] = useState({ level: "retailer", levelId: "" });
  const [saving, setSaving] = useState(false);
  const fileRef = useRef(null);
  const ctx = { by: userId };

  useEffect(() => { (async () => { const d = await loadAdjacency(); const start = d || starterDoc(); setDoc(start); setSaved(d ? JSON.stringify(d) : null); setLoading(false); })(); }, []);
  const dirty = doc && JSON.stringify(doc) !== saved;
  const isStarterOnly = doc && saved === null;
  const flash = (kind, text) => setMsg({ kind, text });
  const take = (r, okText) => { if (!r.ok) { flash("err", ERR[r.error] || "That isn't possible."); return false; } setDoc(r.doc); if (okText) flash("ok", okText); return true; };

  const inLevel = (r) => (r.level || "retailer") === level.level && (level.level === "retailer" || (r.levelId || "").toLowerCase() === level.levelId.trim().toLowerCase());
  const rules = useMemo(() => (doc ? doc.rules.filter(inLevel) : []), [doc, level]);
  const categories = useMemo(() => {
    const fromStores = new Set(); // block names seen on saved plans are not loaded here; use the names in the rules and groups
    return doc ? matrixCategories(doc, [...fromStores]) : [];
  }, [doc]);
  const ctxForMatrix = { banner: level.level === "banner" ? level.levelId : undefined, format: level.level === "format" ? level.levelId : undefined, storeId: level.level === "store" ? level.levelId : undefined };
  const matrix = useMemo(() => (doc ? buildMatrix(effectiveRules(doc.rules, ctxForMatrix), doc.groups, categories, scope) : {}), [doc, categories, scope, level]);

  const save = async () => {
    setSaving(true);
    try { await saveAdjacency(doc); setSaved(JSON.stringify(doc)); flash("ok", "Rules saved."); onChanged?.(doc); }
    catch (e) { flash("err", e.message || String(e)); }
    setSaving(false);
  };
  const back = () => { if (dirty && !window.confirm("You have unsaved changes to the rules. Leave without saving?")) return; onBack(); };
  const levelBad = level.level !== "retailer" && !level.levelId.trim();
  const levelOptions = level.level === "format" ? [...new Set(stores.map((s) => s.format).filter(Boolean))] : level.level === "banner" ? [...new Set(stores.map((s) => s.retailer).filter(Boolean))] : [];

  const download = (name, text) => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
  const upload = async (file) => {
    if (!file) return;
    const { rules: up, errors } = rulesFromCsv(await file.text());
    const r = applyUpload(doc, up, ctx); setDoc(r.doc);
    flash(errors.length ? "err" : "ok", `${r.added} added, ${r.changed} changed.${errors.length ? ` ${errors.length} row${errors.length === 1 ? "" : "s"} skipped: ${errors.slice(0, 4).map((e) => `row ${e.row} (${ERR[e.error] || e.error})`).join("; ")}${errors.length > 4 ? "…" : ""}` : ""}`);
  };

  if (loading || !doc) return <div className="text-sm text-slate-500">Loading the rules…</div>;
  const suggestedCount = doc.rules.filter((r) => r.suggested).length;
  const groupOptions = Object.keys(doc.groups);
  const datalist = <datalist id="adj-cats">{categories.map((c) => <option key={c} value={c} />)}{groupOptions.map((g) => <option key={g} value={`group:${g}`} />)}</datalist>;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <button className={btnCls} onClick={back}><ArrowLeft size={12} /> Floor plans</button>
        <h2 className="text-lg font-bold text-slate-800">Adjacency rules</h2>
        <span className="text-xs text-slate-500">What should and shouldn't sit next to what. Guidelines only; nothing is blocked.</span>
        {canEdit && <button className={btnPrimary + " ml-auto"} disabled={!dirty || saving} onClick={save}><Save size={12} /> {saving ? "Saving…" : dirty ? "Save rules" : "Saved"}</button>}
      </div>
      {msg && <div className={`text-xs rounded p-2 border ${msg.kind === "err" ? "text-red-700 bg-red-50 border-red-200" : "text-green-800 bg-green-50 border-green-200"}`}>{msg.text}</div>}
      {!canEdit && <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded p-2">You can read the rules. Floor Planners, Space Planners and admins edit them.</div>}
      {suggestedCount > 0 && (
        <div className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded p-2 flex items-center gap-2 flex-wrap">
          <span>{isStarterOnly ? "Nobody has saved rules yet, so the grocery starter suggestions are in use." : `${suggestedCount} rules are still starter suggestions.`} Edit one to make it yours, or accept them all.</span>
          {canEdit && <button className={btnCls + " ml-auto"} onClick={() => take(acceptSuggestions(doc, null, ctx), "Suggestions accepted. Save to keep them.")}><Check size={12} /> Accept all suggestions</button>}
        </div>
      )}

      <div className="flex items-end gap-3 flex-wrap bg-white border border-slate-200 rounded-lg p-3">
        <div className="w-44"><label className={labelCls}>Rules for</label>
          <select className={inputCls} value={level.level} onChange={(e) => setLevel({ level: e.target.value, levelId: "" })}>{LEVELS.map((l) => <option key={l} value={l}>{LEVEL_LABEL[l]}</option>)}</select></div>
        {level.level !== "retailer" && (
          <div className="w-52"><label className={labelCls}>{level.level === "store" ? "Store" : level.level === "format" ? "Format" : "Banner"}</label>
            {level.level === "store"
              ? <select className={inputCls} value={level.levelId} onChange={(e) => setLevel({ ...level, levelId: e.target.value })}><option value="">Choose…</option>{stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
              : <><input className={inputCls} list="adj-levels" value={level.levelId} onChange={(e) => setLevel({ ...level, levelId: e.target.value })} placeholder="Type or choose" /><datalist id="adj-levels">{levelOptions.map((o) => <option key={o} value={o} />)}</datalist></>}
          </div>)}
        <p className="text-[11px] text-slate-500 flex-1 min-w-48">{level.level === "retailer" ? "These rules apply to every store." : "Rules here replace the retailer's rule for the same pair, for matching stores only. The most specific level wins."}</p>
        <div className="flex gap-1">{[["rules", "Rules"], ["matrix", "Matrix"], ["groups", "Groups"], ["history", "History"]].map(([id, l]) => <button key={id} className={tab === id ? btnPrimary : btnCls} onClick={() => setTab(id)}>{l}</button>)}</div>
      </div>
      {datalist}

      {tab === "rules" && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {canEdit && (
            <div className="p-3 border-b border-slate-100 flex items-end gap-2 flex-wrap">
              <div className="w-40"><label className={labelCls}>Category</label><input className={inputCls} list="adj-cats" value={draft.a} onChange={(e) => setDraft({ ...draft, a: e.target.value })} placeholder="Cereal" /></div>
              <div className="w-40"><label className={labelCls}>Next to</label><input className={inputCls} list="adj-cats" value={draft.b} onChange={(e) => setDraft({ ...draft, b: e.target.value })} placeholder="Milk" /></div>
              <div className="w-44"><label className={labelCls}>Strength</label><select className={inputCls} value={draft.strength} onChange={(e) => setDraft({ ...draft, strength: e.target.value })}>{STRENGTHS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></div>
              <div className="w-56"><label className={labelCls}>Where</label><select className={inputCls} value={draft.scope} onChange={(e) => setDraft({ ...draft, scope: e.target.value })}>{SCOPES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></div>
              <div className="flex-1 min-w-32"><label className={labelCls}>Why (optional)</label><input className={inputCls} value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} /></div>
              <button className={btnPrimary} disabled={levelBad} title={levelBad ? "Choose who these rules are for first" : ""} onClick={() => { if (take(addRule(doc, { ...draft, ...level }, ctx))) { setDraft({ ...draft, a: "", b: "", note: "" }); setMsg(null); } }}><Plus size={12} /> Add rule</button>
            </div>
          )}
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs text-slate-500"><tr><th className="px-3 py-2">Category</th><th>Next to</th><th>Strength</th><th>Where</th><th>Why</th><th /></tr></thead>
            <tbody>
              {rules.map((r) => (
                <tr key={r.id} className="border-t border-slate-100 align-top">
                  <td className="px-3 py-1.5 font-semibold text-slate-800">{sideLabel(r.a)}{r.suggested && <span className="ml-1.5 text-[10px] font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded px-1">suggested</span>}</td>
                  <td className="font-semibold text-slate-800">{sideLabel(r.b)}</td>
                  <td><select className={inputCls + " !w-44 !py-0.5 !text-xs"} disabled={!canEdit} value={r.strength} onChange={(e) => take(updateRule(doc, r.id, { strength: e.target.value }, ctx))}>{STRENGTHS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></td>
                  <td><select className={inputCls + " !w-48 !py-0.5 !text-xs"} disabled={!canEdit} value={r.scope} onChange={(e) => take(updateRule(doc, r.id, { scope: e.target.value }, ctx))}>{SCOPES.map((s) => <option key={s.id} value={s.id}>{s.label.split(" (")[0]}</option>)}</select></td>
                  <td><input className={inputCls + " !py-0.5 !text-xs"} disabled={!canEdit} defaultValue={r.note || ""} key={r.id + (r.note || "")} onBlur={(e) => { if (e.target.value !== (r.note || "")) take(updateRule(doc, r.id, { note: e.target.value }, ctx)); }} /></td>
                  <td className="pr-3 text-right">{canEdit && <button className="text-slate-400 hover:text-red-600" title="Delete rule" onClick={() => take(deleteRule(doc, r.id, ctx))}><Trash2 size={14} /></button>}</td>
                </tr>
              ))}
              {!rules.length && <tr><td colSpan={6} className="px-3 py-8 text-center text-slate-400 text-sm">{levelBad ? "Choose who these rules are for." : "No rules at this level yet."}</td></tr>}
            </tbody>
          </table>
          <div className="p-3 border-t border-slate-100 flex items-center gap-2 flex-wrap">
            <button className={btnCls} onClick={() => download("adjacency-rules.csv", rulesToCsv(doc.rules))}><Download size={12} /> Download all rules (CSV)</button>
            {canEdit && <><button className={btnCls} onClick={() => fileRef.current?.click()}><Upload size={12} /> Upload rules (CSV)</button><input ref={fileRef} type="file" accept=".csv,text/csv,.txt" className="hidden" onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ""; }} /></>}
            {canEdit && level.level !== "retailer" && !levelBad && (
              <span className="flex items-center gap-1.5 ml-auto text-xs text-slate-600">Start from
                <select className={inputCls + " !w-36 !py-0.5 !text-xs"} value={copyFrom.level} onChange={(e) => setCopyFrom({ level: e.target.value, levelId: "" })}>{LEVELS.filter((l) => l !== level.level).map((l) => <option key={l} value={l}>{LEVEL_LABEL[l]}</option>)}</select>
                {copyFrom.level !== "retailer" && <input className={inputCls + " !w-28 !py-0.5 !text-xs"} placeholder="which one" value={copyFrom.levelId} onChange={(e) => setCopyFrom({ ...copyFrom, levelId: e.target.value })} />}
                <button className={btnCls} onClick={() => { const r = copyRules(doc, copyFrom, level, ctx); if (take(r)) flash("ok", r.copied ? `Copied ${r.copied} rule${r.copied === 1 ? "" : "s"}.` : "Nothing new to copy."); }}>Copy rules here</button>
              </span>)}
          </div>
          <p className="px-3 pb-3 text-[11px] text-slate-500">CSV columns: Category A, Category B, Strength, Scope, Level, Level id, Note. Strength and scope accept the words shown here. A pair that already exists is updated.</p>
        </div>
      )}

      {tab === "matrix" && (
        <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-2">
          <div className="flex items-center gap-2 flex-wrap">
            <label className="text-xs text-slate-600">Where</label>
            <select className={inputCls + " !w-60 !py-1"} value={scope} onChange={(e) => setScope(e.target.value)}>{SCOPES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select>
            <span className="text-[11px] text-slate-500">Shows the rules in force for {level.level === "retailer" ? "the whole retailer" : `${LEVEL_LABEL[level.level].toLowerCase()} ${level.levelId || "…"}`}, including rules written for groups.</span>
            <span className="ml-auto flex gap-1 text-[10px] font-bold">{STRENGTHS.map((s) => <span key={s.id} className={`px-1.5 py-0.5 rounded ${STRENGTH_STYLE[s.id]}`}>{STRENGTH_SHORT[s.id]} {s.label.replace(" next to", "")}</span>)}</span>
          </div>
          <div className="overflow-auto max-h-[70vh]">
            <table className="text-[11px] border-separate border-spacing-0">
              <thead><tr><th className="sticky top-0 left-0 z-20 bg-white" />{categories.map((c) => <th key={c} className="sticky top-0 z-10 bg-white px-1 pb-1 align-bottom"><div className="[writing-mode:vertical-rl] rotate-180 whitespace-nowrap font-semibold text-slate-600 max-h-28 overflow-hidden">{c}</div></th>)}</tr></thead>
              <tbody>
                {categories.map((r) => (
                  <tr key={r}><th className="sticky left-0 z-10 bg-white text-right pr-2 font-semibold text-slate-600 whitespace-nowrap">{r}</th>
                    {categories.map((c) => {
                      if (r === c) return <td key={c} className="w-6 h-6 bg-slate-200" />;
                      const cell = matrix[[r, c].sort().join("|")];
                      return <td key={c} title={cell ? `${r} / ${c}: ${STRENGTHS.find((s) => s.id === cell.strength)?.label}${cell.viaGroup ? " (through a group)" : ""}` : `${r} / ${c}: no rule`} className={`w-6 h-6 text-center font-bold border border-white ${cell ? STRENGTH_STYLE[cell.strength] : "bg-slate-50"} ${cell?.suggested ? "opacity-70" : ""}`}>{cell ? STRENGTH_SHORT[cell.strength] : ""}</td>;
                    })}
                  </tr>))}
              </tbody>
            </table>
            {!categories.length && <div className="text-sm text-slate-400 py-6 text-center">Add a rule to see the matrix.</div>}
          </div>
        </div>
      )}

      {tab === "groups" && (
        <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-3">
          <p className="text-xs text-slate-600">A group is a set of categories that act alike, such as Breakfast: Cereal, Granola, Oatmeal. Use it in a rule as "Group: breakfast" so one rule covers them all.</p>
          {Object.entries(doc.groups).map(([id, members]) => (
            <div key={id} className="flex items-start gap-2 text-sm border-t border-slate-100 pt-2">
              <div className="w-40 font-semibold text-slate-800">{id}</div>
              <div className="flex-1 text-xs text-slate-600">{members.join(", ")}</div>
              {canEdit && <><button className={btnCls} onClick={() => setGroupForm({ id, members: members.join(", ") })}>Edit</button><button className="text-slate-400 hover:text-red-600" title="Delete group" onClick={() => take(deleteGroup(doc, id, ctx))}><Trash2 size={14} /></button></>}
            </div>))}
          {!groupOptions.length && <div className="text-xs text-slate-400">No groups yet.</div>}
          {canEdit && (
            <div className="border-t border-slate-100 pt-3 flex items-end gap-2 flex-wrap">
              <div className="w-44"><label className={labelCls}>Group name</label><input className={inputCls} value={groupForm.id} onChange={(e) => setGroupForm({ ...groupForm, id: e.target.value })} placeholder="breakfast" /></div>
              <div className="flex-1 min-w-60"><label className={labelCls}>Categories, separated by commas</label><input className={inputCls} value={groupForm.members} onChange={(e) => setGroupForm({ ...groupForm, members: e.target.value })} placeholder="Cereal, Granola, Oatmeal" /></div>
              <button className={btnPrimary} onClick={() => { if (take(setGroup(doc, groupForm.id, groupForm.members.split(","), ctx))) setGroupForm({ id: "", members: "" }); }}>Save group</button>
            </div>)}
        </div>
      )}

      {tab === "history" && (
        <div className="bg-white border border-slate-200 rounded-lg p-3">
          {doc.history.length ? doc.history.map((h, i) => (
            <div key={i} className="flex gap-3 text-xs py-1 border-t first:border-t-0 border-slate-100"><span className="w-36 text-slate-500 shrink-0">{new Date(h.at).toLocaleString()}</span><span className="w-16 font-semibold text-slate-600 shrink-0">{h.action}</span><span className="text-slate-700">{h.text}</span></div>
          )) : <div className="text-xs text-slate-400">No changes recorded yet. Changes are written here when you save.</div>}
        </div>
      )}
    </div>
  );
}
