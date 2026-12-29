// Floor Planning: import the store design team's blueprint (DXF), build category blocks on its sections, place planograms on the blocks.
// The rules (geometry, allocation, adjacency, access) live in src/lib/floorplan and are tested there; this file is the screens.
import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { Plus, Trash2, ArrowLeft, Save, Upload, AlertTriangle, RefreshCw, Check, ZoomIn, ZoomOut, Maximize2, Undo2, Redo2, Printer, X, ChevronDown, ChevronUp, Crosshair, TrendingUp, Download, Lock, Unlock, RotateCw, Move, Copy, Pencil } from "lucide-react";
import {
  can, canEditPlan, canApprovePlan, resolveStatuses, feetLabel, GONDOLA_KINDS, BLOCK_LEVELS, ROLE_TAGS, gondolaLengthIn, gondolaById, blockById,
  linkReport, sizeOptions, syncPlacementsFromLibrary, replacePlacementPlanogram, readBlueprint, parseFixtureLabel, blueprintFromImport, newFloorPlan, underlayPathData, sectionRects, spaceReport, spaceReportToCsv, formatCompare, formatCompareToCsv, setStoreSize, placeEntrance, setEntranceDir, rotateStore, rotateUnderlay, replicateGondolaSet, ENTRANCE_DIRS, ENTRANCE_LABEL, gondolaBox, planBounds, secKey, sectionOwners, sectionsFromSpans,
  createBlock, addSectionsToBlock, removeSectionsFromBlock, updateBlock, deleteBlock, addPlacement, removePlacement, unplacePlanogram, freeSpans, planFit, firstFit, placePlanogram, updatePlacement, movePlacement,
  starterFixtureDoc, addFixture, gondolaSpecFromFixture, fixtureFromGondola, fixtureDifferences, applyFixtureToGondola, entrySectionWidths, entryLengthIn, gondolaRuns, isDoubleSided, runParentId, setGondolaSides, addEndCap, replicateGondola, analyzeSelection, analysisToCsv, resizeGondolaEnd, setGondolaAngle, ANGLES, ANGLE_LABEL, gondolaFootprint, gondolaFrame, heatMap, HEAT_MEASURES, refsForAisle, refsForGondola, refsForKind, refsForBlock, refsForRange, refsInBox, copyBlockFromPlan, blockSize, blockStats, selectionTotals, effectiveRules, starterDoc, normalizeDoc, neighboursOfBlock, wantedNeighbours, totalsByName, addGondola, removeGondola, updateGondola, setSectionWidth, moveGondola, setGondolaLocked, rotateGondola, addSectionsToGondola, removeSectionsFromGondola, snapIn, validateFloorPlan, scoreLayout, GROCERY_STARTER_RULES, GROCERY_STARTER_GROUPS,
} from "./lib/floorplan/index.js";
import AdjacencyRules from "./AdjacencyRules.jsx";
import FixtureLibrary from "./FixtureLibrary.jsx";
import { loadAdjacency, loadFixtureLibrary, saveFixtureLibrary, loadFloorPlanList, loadFloorPlansForRequests, loadFloorPlan, saveFloorPlan, setFloorPlanStatus, deleteFloorPlan, loadBlueprintList, loadBlueprint, saveBlueprint } from "./lib/db.js";

const inputCls = "w-full border border-slate-300 rounded px-2 py-1.5 text-sm bg-white focus:outline-none focus:ring-1 focus:ring-amber-400";
const labelCls = "block text-[11px] font-semibold text-slate-500 uppercase tracking-wide mb-1";
const btnCls = "inline-flex items-center gap-1.5 text-xs font-semibold rounded px-3 py-1.5 border border-slate-300 text-slate-700 bg-white hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed";
const btnPrimary = "inline-flex items-center gap-1.5 text-xs font-semibold rounded px-3 py-1.5 bg-slate-900 text-white hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed";

const STATUS_STYLE = {
  wip: ["Work in progress", "bg-slate-100 text-slate-600 border-slate-300"], approved: ["Approved", "bg-blue-50 text-blue-700 border-blue-200"],
  pending: ["Pending", "bg-amber-50 text-amber-700 border-amber-200"], live: ["Live", "bg-green-50 text-green-700 border-green-200"], historical: ["Historical", "bg-slate-50 text-slate-400 border-slate-200"],
};
function StatusBadge({ status }) {
  const [label, cls] = STATUS_STYLE[status] || STATUS_STYLE.wip;
  return <span className={`inline-flex items-center text-[10px] font-semibold uppercase tracking-wide rounded-full px-2 py-0.5 border ${cls}`}>{label}</span>;
}
const KIND_LABEL = { gondola: "Gondola", endcap: "End cap", wall: "Wall run", bin: "Bin / table", cooler: "Cooler", freezer: "Freezer", service: "Service counter" };
const fmtFt = (inches) => `${Math.round((inches / 12) * 10) / 10} ft`;
const todayISO = () => new Date().toISOString().slice(0, 10);
const ERRORS = {
  bad_endcap: "An end cap needs a width and a depth of at least 6 inches.", endcap_overlaps: "The end cap would land on another fixture. Make it shallower or move that fixture.",
  no_gondolas: "Choose at least one gondola.", set_angled: "A set can only be copied when every gondola in it is on the straight grid. Copy angled gondolas one at a time.",
  bad_store: "A store outline needs a width and a depth of at least 10 feet.", turn_has_content: "Turn the store before placing category blocks or planograms. Remove them first, or start a new floor plan from the turned drawing.",
  name_required: "Give the block a name.", no_sections: "Pick some sections first.", sections_taken: "Some of those sections already belong to another block.", bad_level: "Choose category or department.",
  bad_copies: "Choose between 1 and 50 copies.", bad_gap: "The gap can't be negative.", bad_direction: "Choose a direction.", bad_angle: "Choose one of the listed directions.", angled_endcap: "End caps can only be added to gondolas on the grid (left to right, or up and down).", would_overlap: "That would run into another fixture. Shorten it, or move the other fixture first.", copy_overlaps: "A copy would land on another fixture. Use a bigger gap or another direction.",
  gondola_locked: "That gondola is locked. Unlock it first to move, turn or resize it.", sections_in_use: "A category block still covers those sections. Take them off the block first.", keep_one_section: "A gondola keeps at least one section.", unknown_gondola: "That gondola no longer exists.", not_enough_space: "There isn't enough free space there for that planogram. Pick a side with more free sections, or free some up.", unknown_placement: "That planogram is no longer on the plan.", name_taken: "Another fixture already has that name.",
  width_required: "Enter a width greater than zero.", length_required: "Enter a length greater than zero.", unknown_block: "That block no longer exists.",
};

// ------------------------------------------------------------------------------------------------------------------------------
// The drawing: pan (drag), zoom (wheel), click sections. Plan coordinates are inches with y up; the screen flips y.
function FloorCanvas({ plan, underlay, picked = new Set(), activeBlockId = null, selectedBlockIds = [], tool = "select", readOnly = false, highlightId = null, onSection, onSectionDouble, onBackground, onPoint, onBox, heat = null, onSectionEdit, onResizeEnd, onMoveGondola, onMoveBlocked, height = 560, fitKey }) {
  const wrapRef = useRef(null);
  const [size, setSize] = useState({ w: 800, h: height });
  const [view, setView] = useState({ cx: 0, cy: 0, scale: 0.2 });
  const drag = useRef(null);
  const [endPrev, setEndPrev] = useState(null); // { id, deltaIn } while a gondola's end is being dragged
  const [box, setBox] = useState(null); // rubber band while box-selecting (floor coordinates)
  const [movePrev, setMovePrev] = useState(null); // { id, dx, dy } while a gondola is being dragged
  const paths = useMemo(() => underlayPathData(underlay), [underlay]);
  const owners = useMemo(() => sectionOwners(plan), [plan.blocks]);
  const blockMap = useMemo(() => new Map((plan.blocks || []).map((b) => [b.id, b])), [plan.blocks]);
  const selectedSet = useMemo(() => new Set(selectedBlockIds), [selectedBlockIds]);
  const rects = useMemo(() => gondolaRuns(plan).map((g) => ({ g, rects: sectionRects(g) })), [plan.gondolas]);

  useEffect(() => {
    const el = wrapRef.current; if (!el) return undefined;
    const measure = () => setSize({ w: Math.max(200, el.clientWidth), h: height });
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    if (ro) ro.observe(el);
    return () => { if (ro) ro.disconnect(); };
  }, [height]);

  const fit = useCallback(() => {
    const b = planBounds(plan, 48);
    // fit to the fixtures; with none yet, fit to the drawing
    const u = !(plan.gondolas || []).length && !plan.store && (underlay?.items || []).length ? underlayBounds(underlay) : null;
    const box = u || b;
    const w = Math.max(60, box.x1 - box.x0), h = Math.max(60, box.y1 - box.y0);
    setView({ cx: (box.x0 + box.x1) / 2, cy: -(box.y0 + box.y1) / 2, scale: Math.min(size.w / w, size.h / h) * 0.95 });
  }, [plan.gondolas, plan.store, underlay, size.w, size.h]);
  // fit when a different plan opens or the drawing first arrives
  useEffect(() => { fit(); }, [fitKey, underlay, (plan.gondolas || []).length === 0, plan.store?.widthIn, plan.store?.depthIn]); // eslint-disable-line react-hooks/exhaustive-deps

  const toWorld = (clientX, clientY) => {
    const r = wrapRef.current.getBoundingClientRect();
    const mx = clientX - r.left, my = clientY - r.top;
    return { x: view.cx + (mx - size.w / 2) / view.scale, y: -(view.cy + (my - size.h / 2) / view.scale), mx, my };
  };
  useEffect(() => {
    const el = wrapRef.current; if (!el) return undefined;
    const onWheel = (e) => {
      e.preventDefault();
      const r = el.getBoundingClientRect(); const mx = e.clientX - r.left, my = e.clientY - r.top;
      const f = Math.exp(-e.deltaY * 0.0015);
      setView((v) => {
        const scale = Math.min(20, Math.max(0.01, v.scale * f));
        const wx = v.cx + (mx - size.w / 2) / v.scale, wy = v.cy + (my - size.h / 2) / v.scale;
        return { scale, cx: wx - (mx - size.w / 2) / scale, cy: wy - (my - size.h / 2) / scale };
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [size.w, size.h]);

  const wasDrag = useRef(false);
  const down = (e) => {
    if (e.button !== 0 && e.button !== 1) return;
    if (tool === "move" && !readOnly && e.button === 0 && e.target?.dataset?.gid) {
      const gid = runParentId(e.target.dataset.gid); const g = (plan.gondolas || []).find((x) => x.id === gid);
      if (g?.locked) { onMoveBlocked?.(g); return; }
      const start = toWorld(e.clientX, e.clientY); let last = { dx: 0, dy: 0 };
      wasDrag.current = false;
      const mvG = (ev) => { const w = toWorld(ev.clientX, ev.clientY); last = { dx: snapIn(w.x - start.x), dy: snapIn(w.y - start.y) }; if (last.dx || last.dy) wasDrag.current = true; setMovePrev({ id: gid, ...last }); };
      const upG = () => { window.removeEventListener("pointermove", mvG); window.removeEventListener("pointerup", upG); setMovePrev(null); if (last.dx || last.dy) onMoveGondola?.(gid, last.dx, last.dy); };
      window.addEventListener("pointermove", mvG); window.addEventListener("pointerup", upG);
      return;
    }
    if (tool === "move" && !readOnly && e.button === 0 && e.target?.dataset?.endgid) {
      const gid = e.target.dataset.endgid; const g = (plan.gondolas || []).find((x) => x.id === gid); if (!g) return;
      if (g.locked) { onMoveBlocked?.(g); return; }
      const fr = gondolaFrame(g); const start = toWorld(e.clientX, e.clientY); let last = 0; wasDrag.current = true;
      const mvE = (ev) => { const w = toWorld(ev.clientX, ev.clientY); last = (w.x - start.x) * fr.u[0] + (w.y - start.y) * fr.u[1]; setEndPrev({ id: gid, deltaIn: last }); };
      const upE = () => { window.removeEventListener("pointermove", mvE); window.removeEventListener("pointerup", upE); setEndPrev(null); if (Math.abs(last) > 1) onResizeEnd?.(gid, last); };
      window.addEventListener("pointermove", mvE); window.addEventListener("pointerup", upE);
      return;
    }
    if (tool === "analyze" && e.shiftKey && e.button === 0 && onBox) {
      const start = toWorld(e.clientX, e.clientY); let cur = null; wasDrag.current = false;
      const mvB = (ev) => { const w = toWorld(ev.clientX, ev.clientY); if (Math.abs(w.x - start.x) + Math.abs(w.y - start.y) > 6 / view.scale) { wasDrag.current = true; cur = { x0: start.x, y0: start.y, x1: w.x, y1: w.y }; setBox(cur); } };
      const upB = () => { window.removeEventListener("pointermove", mvB); window.removeEventListener("pointerup", upB); setBox(null); if (cur) onBox(cur); };
      window.addEventListener("pointermove", mvB); window.addEventListener("pointerup", upB);
      return;
    }
    const d = { x: e.clientX, y: e.clientY, cx: view.cx, cy: view.cy, moved: false };
    drag.current = d; wasDrag.current = false;
    const mv = (ev) => {
      const dx = ev.clientX - d.x, dy = ev.clientY - d.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) { d.moved = true; wasDrag.current = true; }
      if (d.moved) setView((v) => ({ ...v, cx: d.cx - dx / v.scale, cy: d.cy - dy / v.scale }));
    };
    const upH = (ev) => {
      window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", upH);
      drag.current = null;
      if (d.moved) return;
      if (ev.target && ev.target.dataset && ev.target.dataset.sec) return; // a click on a section is handled by the section
      if (tool === "select") onBackground?.();
      else { const p = toWorld(ev.clientX, ev.clientY); onPoint?.({ x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 }); }
    };
    window.addEventListener("pointermove", mv); window.addEventListener("pointerup", upH);
  };
  const zoomBy = (f) => setView((v) => ({ ...v, scale: Math.min(20, Math.max(0.01, v.scale * f)) }));

  const vbW = size.w / view.scale, vbH = size.h / view.scale;
  const px = 1 / view.scale; // one screen pixel in inches
  const showSecLabels = view.scale * 48 > 34;
  const blockBox = (b) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const sp = b.spans[0]; const g = gondolaById(plan, sp?.gondolaId); if (!g) return null;
    const rs = sectionRects(g).filter((r) => r.idx >= sp.from && r.idx <= sp.to);
    for (const r of rs) { x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y); x1 = Math.max(x1, r.x + r.w); y1 = Math.max(y1, r.y + r.h); }
    return Number.isFinite(x0) ? { x0, y0, x1, y1 } : null;
  };

  return (
    <div className="relative border border-slate-300 rounded-lg bg-white overflow-hidden print-area" style={{ height }}>
      <div ref={wrapRef} className="w-full h-full select-none" style={{ cursor: tool === "select" || tool === "analyze" ? "grab" : "crosshair", touchAction: "none" }} onPointerDown={down}>
        <svg width={size.w} height={size.h} viewBox={`${view.cx - vbW / 2} ${view.cy - vbH / 2} ${vbW} ${vbH}`} style={{ display: "block" }}>
          <g fill="none" stroke="#cbd5e1" strokeWidth={1} vectorEffect="non-scaling-stroke">
            {paths.map((p) => <path key={p.layer} d={flipPath(p.d)} stroke="#cbd5e1" strokeWidth={1} vectorEffect="non-scaling-stroke" fill="none" />)}
          </g>
          {rects.map(({ g, rects: rs }) => {
            const cold = g.kind === "cooler" || g.kind === "freezer";
            return (
              <g key={g.id} transform={movePrev && movePrev.id === runParentId(g.id) ? `translate(${movePrev.dx} ${-movePrev.dy})` : undefined}>
                {rs.map((r) => {
                  const key = secKey(g.id, r.idx), ownerId = owners.get(key), owner = ownerId ? blockMap.get(ownerId) : null;
                  const isPicked = picked.has(key), isActive = ownerId && ownerId === activeBlockId, isSel = ownerId && selectedSet.has(ownerId);
                  const Shape = r.poly ? "polygon" : "rect";
                  return (
                    <Shape key={key} data-sec={key} data-gid={g.id} {...(r.poly ? { points: r.poly.map(([px0, py0]) => `${px0},${-py0}`).join(" ") } : { x: r.x, y: -(r.y + r.h), width: r.w, height: r.h })}
                      fill={isPicked ? "#fde68a" : heat ? (heat.cells.get(key)?.color || "#e2e8f0") : owner ? owner.color || "#64748b" : cold ? "#e0f2fe" : "#f1f5f9"} fillOpacity={isPicked ? 0.95 : heat?.cells.get(key) ? 0.95 : owner ? 0.62 : 1}
                      stroke={isPicked ? "#d97706" : isActive ? "#0f172a" : isSel ? "#1d4ed8" : cold ? "#0284c7" : "#64748b"} strokeWidth={isPicked || isActive ? 2.5 : isSel ? 2 : 1} strokeDasharray={isSel && !isActive ? "5 3" : undefined} vectorEffect="non-scaling-stroke"
                      style={{ cursor: tool === "move" ? (g.locked ? "not-allowed" : "move") : "pointer" }}
                      onClick={(e) => { e.stopPropagation(); if (tool !== "move" && !wasDrag.current) onSection?.(g.id, r.idx, e); }}
                      onDoubleClick={(e) => { e.stopPropagation(); onSectionDouble?.(g.id, r.idx, e); }}
                      onContextMenu={(e) => { if (!onSectionEdit) return; e.preventDefault(); e.stopPropagation(); onSectionEdit(g.id, r.idx); }}>
                      <title>{`${g.label || KIND_LABEL[g.kind] || "Gondola"}${g.side ? " · side " + g.side : ""} · section ${r.idx + 1} · ${feetLabel(g.sections[r.idx].widthIn)}${owner ? " · " + owner.name : ""}${heat?.cells.get(key) ? " · " + heat.measure.label + ": " + heatText(heat.measure, heat.cells.get(key).value) : ""}`}</title>
                    </Shape>
                  );
                })}
                {g.locked && rs[0] && view.scale * 24 > 8 && <text x={rs[0].x + 3 * px} y={-(rs[0].y + rs[0].h) + 11 * px} fontSize={10 * px} style={{ pointerEvents: "none" }}>🔒</text>}
                {showSecLabels && rs.map((r) => (
                  <text key={"t" + r.idx} x={r.x + r.w / 2} y={-(r.y + r.h / 2)} fontSize={9 * px} textAnchor="middle" dominantBaseline="central" fill="#334155" style={{ pointerEvents: "none" }}>{feetLabel(g.sections[r.idx].widthIn)}</text>
                ))}
              </g>
            );
          })}
          {(plan.blocks || []).map((b) => {
            const box = blockBox(b); if (!box) return null;
            const wpx = (box.x1 - box.x0) * view.scale, hpx = (box.y1 - box.y0) * view.scale;
            if (Math.max(wpx, hpx) < 46) return null;
            const vertical = hpx > wpx * 1.6;
            const cx = (box.x0 + box.x1) / 2, cy = -(box.y0 + box.y1) / 2;
            return <text key={"bl" + b.id} x={cx} y={cy} fontSize={11 * px} fontWeight="700" textAnchor="middle" dominantBaseline="central" fill="#0f172a" transform={vertical ? `rotate(-90 ${cx} ${cy})` : undefined} style={{ pointerEvents: "none" }} stroke="#fff" strokeWidth={3 * px} paintOrder="stroke">{b.name}</text>;
          })}
          {view.scale > 0.12 && (plan.gondolas || []).map((g) => {
            const bx = gondolaBox(g);
            return <text key={"gl" + g.id} x={bx.x0} y={-bx.y1 - 4 * px} fontSize={9 * px} fill="#64748b" style={{ pointerEvents: "none" }}>{g.label ? g.label.slice(0, 40) : ""}</text>;
          })}
          {tool === "move" && !readOnly && (plan.gondolas || []).map((g) => {
            const fr = gondolaFrame(g); const dep = g.depthIn || 24; const len = g.sections.reduce((n, x) => n + x.widthIn, 0);
            const unit = g.sections[g.sections.length - 1]?.widthIn || 48; const n = endPrev && endPrev.id === g.id ? Math.round(endPrev.deltaIn / unit) : 0;
            const hs = 12 * px; const cx = g.x + fr.u[0] * len + fr.v[0] * dep / 2, cy = g.y + fr.u[1] * len + fr.v[1] * dep / 2;
            const dx = movePrev && movePrev.id === g.id ? movePrev.dx : 0, dy = movePrev && movePrev.id === g.id ? movePrev.dy : 0;
            const outline = n !== 0 ? gondolaFootprint(g, n * unit).map(([qx, qy]) => `${qx},${-qy}`).join(" ") : null;
            return (
              <g key={"eh" + g.id} transform={`translate(${dx} ${-dy})`}>
                {outline && <polygon points={outline} fill="none" stroke={n > 0 ? "#16a34a" : "#dc2626"} strokeWidth={2} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" style={{ pointerEvents: "none" }} />}
                <rect data-endgid={g.id} x={cx - hs / 2} y={-cy - hs / 2} width={hs} height={hs} rx={2 * px} fill={g.locked ? "#cbd5e1" : "#fff"} stroke={g.locked ? "#94a3b8" : "#0284c7"} strokeWidth={2} vectorEffect="non-scaling-stroke" style={{ cursor: g.locked ? "not-allowed" : "pointer" }}><title>{g.locked ? "Locked" : "Drag to lengthen or shorten by whole sections"}</title></rect>
                {n !== 0 && <text x={cx} y={-cy - 12 * px} fontSize={11 * px} fontWeight="700" textAnchor="middle" fill={n > 0 ? "#166534" : "#991b1b"} style={{ pointerEvents: "none" }}>{n > 0 ? `+${n}` : n} section{Math.abs(n) === 1 ? "" : "s"}</text>}
              </g>
            );
          })}
          {highlightId && (() => {
            const hg = (plan.gondolas || []).find((x) => x.id === highlightId); if (!hg) return null;
            const fp = gondolaFootprint(hg, 0); const top = Math.max(...fp.map((q) => q[1])); const mx = fp.reduce((n, q) => n + q[0], 0) / fp.length;
            return (<g style={{ pointerEvents: "none" }} data-testid="fixture-halo">
              <polygon points={fp.map(([qx, qy]) => `${qx},${-qy}`).join(" ")} fill="rgba(249,115,22,0.22)" stroke="#f97316" strokeWidth={3} vectorEffect="non-scaling-stroke" />
              {hg.label && <text x={mx} y={-top - 8 * px} fontSize={12 * px} fontWeight="700" textAnchor="middle" fill="#c2410c" stroke="#fff" strokeWidth={3 * px} paintOrder="stroke">{hg.label}</text>}
            </g>);
          })()}
          {box && <rect x={Math.min(box.x0, box.x1)} y={-Math.max(box.y0, box.y1)} width={Math.abs(box.x1 - box.x0)} height={Math.abs(box.y1 - box.y0)} fill="rgba(37,99,235,0.12)" stroke="#2563eb" strokeWidth={1.5} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" style={{ pointerEvents: "none" }} />}
          {plan.store && plan.store.widthIn > 0 && (
            <g style={{ pointerEvents: "none" }}>
              <rect x={plan.store.x} y={-(plan.store.y + plan.store.depthIn)} width={plan.store.widthIn} height={plan.store.depthIn} fill="none" stroke="#475569" strokeWidth={3} vectorEffect="non-scaling-stroke" />
              <text x={plan.store.x + plan.store.widthIn / 2} y={-(plan.store.y + plan.store.depthIn) - 6 * px} fontSize={11 * px} textAnchor="middle" fill="#475569">{fmtFt(plan.store.widthIn)}</text>
              <text transform={`translate(${plan.store.x - 6 * px} ${-(plan.store.y + plan.store.depthIn / 2)}) rotate(-90)`} fontSize={11 * px} textAnchor="middle" fill="#475569">{fmtFt(plan.store.depthIn)}</text>
            </g>
          )}
          {plan.entrance && (
            <g style={{ pointerEvents: "none" }}>
              {(() => { const d = plan.entrance.dir || "up"; const deg = { up: 0, right: 90, down: 180, left: 270 }[d]; const off = { up: [0, 22], down: [0, -14], left: [30, 4], right: [-30, 4] }[d];
                return (<>
                  <polygon transform={`translate(${plan.entrance.x} ${-plan.entrance.y}) rotate(${deg})`} points={`0,${-10 * px} ${-9 * px},${8 * px} ${9 * px},${8 * px}`} fill="#16a34a" stroke="#fff" strokeWidth={1.5 * px} />
                  <text x={plan.entrance.x + off[0] * px} y={-plan.entrance.y + off[1] * px} fontSize={10 * px} fontWeight="700" textAnchor="middle" fill="#166534">Entrance</text>
                </>); })()}
            </g>
          )}
          {(plan.flowPath || []).length > 0 && (
            <g style={{ pointerEvents: "none" }}>
              <polyline points={plan.flowPath.map((p) => `${p.x},${-p.y}`).join(" ")} fill="none" stroke="#2563eb" strokeWidth={3} strokeDasharray="8 5" vectorEffect="non-scaling-stroke" />
              {plan.flowPath.map((p, i) => <circle key={i} cx={p.x} cy={-p.y} r={4 * px} fill="#2563eb" />)}
            </g>
          )}
        </svg>
      </div>
      {heat && (
        <div className="absolute bottom-2 right-2 bg-white/90 border border-slate-200 rounded px-2 py-1 text-[10px] text-slate-600 no-print" data-testid="heat-legend">
          <div className="font-semibold">{heat.measure.label}</div>
          <div className="flex items-center gap-1.5"><span>{heatText(heat.measure, heat.min)}</span><span className="inline-block w-24 h-2 rounded" style={{ background: heat.measure.kind === "sequential" ? "linear-gradient(90deg,#e0f2fe,#0c4a6e)" : "linear-gradient(90deg,#b91c1c,#f1f5f9,#15803d)" }} /><span>{heatText(heat.measure, heat.max)}</span></div>
          {!heat.cells.size && <div className="text-amber-700">No data for this measure</div>}
          {heat.cells.size > 0 && <div className="text-slate-400">Grey: no data (empty or new)</div>}
        </div>)}
      <div className="absolute top-2 right-2 flex flex-col gap-1 no-print">
        <button className={btnCls + " !px-2"} onClick={() => zoomBy(1.4)} title="Zoom in"><ZoomIn size={14} /></button>
        <button className={btnCls + " !px-2"} onClick={() => zoomBy(1 / 1.4)} title="Zoom out"><ZoomOut size={14} /></button>
        <button className={btnCls + " !px-2"} onClick={fit} title="Fit to window"><Maximize2 size={14} /></button>
      </div>
      <div className="absolute bottom-2 left-2 text-[10px] text-slate-500 bg-white/80 rounded px-1.5 py-0.5 no-print">
        {tool === "entrance" ? "Click where shoppers enter" : tool === "flow" ? "Click along the shopper's route" : readOnly ? "Drag to pan, scroll to zoom" : tool === "analyze" ? "Click sections, shift-click a range, shift-drag a box" : tool === "move" ? "Drag a gondola to move, or drag its square end handle to lengthen or shorten it it (snaps to 6 in) · locked gondolas stay put" : "Click sections to pick them · double-click picks a whole unused gondola · drag to pan · scroll to zoom"}
      </div>
    </div>
  );
}
function flipPath(d) { // plan y is up, the screen's is down: negate every y in "M x y L x y ... Z"
  return d.replace(/([ML])(-?[\d.]+) (-?[\d.]+)/g, (_, c, x, y) => `${c}${x} ${-parseFloat(y)}`);
}
function underlayBounds(u) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const it of u.items) { const xy = it[2]; for (let i = 0; i < xy.length; i += 2) { if (xy[i] < x0) x0 = xy[i]; if (xy[i] > x1) x1 = xy[i]; if (xy[i + 1] < y0) y0 = xy[i + 1]; if (xy[i + 1] > y1) y1 = xy[i + 1]; } }
  return { x0, y0, x1, y1 };
}

// ------------------------------------------------------------------------------------------------------------------------------
// Import: read a DXF, let the Floor Planner confirm units, layers and fixtures, then save it as a blueprint.
function ImportBlueprint({ onSaved, onCancel, storeId }) {
  const textRef = useRef("");
  const [fileName, setFileName] = useState("");
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [unitsChoice, setUnitsChoice] = useState("");
  const [layers, setLayers] = useState(null);
  const [include, setInclude] = useState(new Set());
  const [over, setOver] = useState({});
  const [showUnmatched, setShowUnmatched] = useState(false);
  const [saving, setSaving] = useState(false);

  const run = (text, opts) => {
    setBusy(true); setErr("");
    setTimeout(() => {
      try {
        const r = readBlueprint(text, opts);
        setResult(r); setLayers(new Set(r.fixtureLayers)); setUnitsChoice(r.units.chosen);
        setInclude(new Set([...r.fixtures.map((f) => f.outlineId), ...((r.fixtures.length < 6 ? r.unmatchedOutlines : []) || []).filter((o) => Math.max(o.w, o.h) >= 24 && Math.min(o.w, o.h) >= 6).slice(0, 60).map((o) => o.id)])); setOver({});
        if (!r.fixtures.length && !r.outlines.length) setErr("No fixture outlines were found on the chosen layers. Choose other layers below.");
      } catch (e) { setErr("That file could not be read: " + (e?.message || e)); }
      setBusy(false);
    }, 30);
  };
  const onFile = async (e) => {
    const f = e.target.files?.[0]; if (!f) return;
    setFileName(f.name); setResult(null);
    if (/\.dwg$/i.test(f.name)) { setErr("DWG is a closed format that can't be read in the browser. In AutoCAD or Revit, export the drawing as DXF (Save As, DXF, any release) and upload that."); return; }
    if (!/\.dxf$/i.test(f.name)) { setErr("Upload a DXF file."); return; }
    const head = await f.slice(0, 64).text();
    if (/^AC10/.test(head)) { setErr("That looks like a DWG saved with a .dxf name. Export it as DXF from CAD."); return; }
    textRef.current = await f.text();
    run(textRef.current, {});
  };
  const reread = (patch) => {
    const next = { fixtureLayers: [...(patch.layers || layers)], units: patch.units || unitsChoice };
    run(textRef.current, next);
  };
  const preview = useMemo(() => {
    if (!result) return null;
    try { return blueprintFromImport(result, { name: fileName, include: [...include], overrides: over, fileName }); } catch { return null; }
  }, [result, include, over, fileName]);
  const [hot, setHot] = useState(null); // the fixture being pointed at in the list or on the drawing
  const pickOnDrawing = (gid) => { const id = runParentId(gid); setHot(id); if (unmatched.some((o) => o.id === id)) setShowUnmatched(true); setTimeout(() => { const el = document.querySelector(`[data-fixrow="${id}"]`); if (el && el.scrollIntoView) el.scrollIntoView({ block: "nearest" }); }, 0); };
  const previewPlan = useMemo(() => ({ gondolas: preview?.gondolas || [], blocks: [], placements: [] }), [preview]);

  const save = async () => {
    setSaving(true); setErr("");
    try {
      const bp = blueprintFromImport(result, { name: fileName.replace(/\.dxf$/i, ""), storeId, include: [...include], overrides: over, fileName });
      await saveBlueprint(bp, { isNew: true });
      onSaved(bp);
    } catch (e) { setErr(e.message || String(e)); setSaving(false); }
  };

  const u = result?.units;
  const unmatched = (result?.unmatchedOutlines || []).filter((o) => Math.max(o.w, o.h) >= 24 && Math.min(o.w, o.h) >= 6).sort((a, b) => Math.max(b.w, b.h) - Math.max(a.w, a.h)).slice(0, 60);
  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-lg p-4">
        <h3 className="font-bold text-slate-800 text-sm mb-1">Import the store design team's blueprint</h3>
        <p className="text-xs text-slate-500 mb-3">Export the drawing from Revit or AutoCAD as <b>DXF</b>. Tandom finds the fixtures, reads their lengths and door counts from the labels, and shows you what it found before anything is saved.</p>
        <input type="file" accept=".dxf,.dwg" onChange={onFile} className="text-sm" />
        {busy && <div className="mt-3 text-xs text-slate-500 flex items-center gap-2"><RefreshCw size={12} className="animate-spin" /> Reading the drawing…</div>}
        {err && <div className="mt-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded p-2 flex gap-2"><AlertTriangle size={14} className="shrink-0" /> {err}</div>}
      </div>

      {result && (
        <>
          <div className="bg-white border border-slate-200 rounded-lg p-4 grid md:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Drawing units</label>
              <select className={inputCls} value={unitsChoice} onChange={(e) => { setUnitsChoice(e.target.value); reread({ units: e.target.value }); }}>
                {["inches", "feet", "millimeters", "centimeters", "meters"].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
              <div className="text-[11px] text-slate-500 mt-1">
                {u.fromHeader ? `The file says it is in ${u.fromHeader}.` : u.guessed ? `The file doesn't say. The labels' lengths agree best with ${u.guessed} (${Math.round(u.guessAgreement * 100)}% of ${u.guessSamples} labelled fixtures).` : "The file doesn't say and there were too few labels to tell. Check a fixture length below."}
              </div>
            </div>
            <div>
              <label className={labelCls}>What was read</label>
              <div className="text-xs text-slate-600">{result.parsedSummary.segments.toLocaleString()} lines, {result.parsedSummary.texts} text labels, {result.parsedSummary.inserts} block references expanded.<br />{result.fixtures.length} fixtures recognised from labels, {unmatched.length} outlines with no label.</div>
            </div>
            <div className="md:col-span-2">
              <label className={labelCls}>Layers to take fixtures from</label>
              <div className="flex flex-wrap gap-x-4 gap-y-1 max-h-28 overflow-auto border border-slate-200 rounded p-2">
                {result.layers.filter((l) => l.segments > 0).slice(0, 80).map((l) => (
                  <label key={l.layer} className="text-xs flex items-center gap-1.5">
                    <input type="checkbox" checked={layers.has(l.layer)} onChange={(e) => { const n = new Set(layers); e.target.checked ? n.add(l.layer) : n.delete(l.layer); setLayers(n); }} />
                    {l.short} <span className="text-slate-400">({l.segments})</span>
                  </label>
                ))}
              </div>
              <button className={btnCls + " mt-2"} onClick={() => reread({ layers })}><RefreshCw size={12} /> Read again with these layers</button>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <h4 className="font-bold text-slate-800 text-sm mb-2">Preview ({preview?.gondolas.length || 0} fixtures will be saved)</h4>
            <FloorCanvas plan={previewPlan} underlay={preview?.underlay} readOnly height={420} fitKey={result} highlightId={hot} onSection={(gid) => pickOnDrawing(gid)} onBackground={() => setHot(null)} />
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <h4 className="font-bold text-slate-800 text-sm mb-2">Fixtures recognised from the labels</h4>
            <div className="max-h-96 overflow-auto">
              <table className="w-full text-xs">
                <thead className="text-left text-slate-500 sticky top-0 bg-white"><tr><th className="py-1 pr-2 w-8">Use</th><th className="pr-2">Label</th><th className="pr-2 w-32">Type</th><th className="pr-2 w-24">Length (ft)</th><th className="pr-2 w-16">Sections</th><th>Check</th></tr></thead>
                <tbody>
                  {result.fixtures.slice(0, 400).map((f) => {
                    const o = over[f.outlineId] || {}; const len = o.lengthIn ?? gondolaLengthIn(f.gondola);
                    const on = include.has(f.outlineId);
                    return (
                      <tr key={f.outlineId} data-fixrow={f.outlineId} onMouseEnter={() => setHot(f.outlineId)} onFocus={() => setHot(f.outlineId)} className={`border-t border-slate-100 ${on ? "" : "opacity-50"} ${hot === f.outlineId ? "bg-orange-50" : ""}`}>
                        <td className="py-1"><input type="checkbox" checked={on} onChange={(e) => { const n = new Set(include); e.target.checked ? n.add(f.outlineId) : n.delete(f.outlineId); setInclude(n); }} /></td>
                        <td className="pr-2"><input className={inputCls + " !py-0.5 !text-xs"} value={o.label ?? f.gondola.label} onChange={(e) => setOver({ ...over, [f.outlineId]: { ...o, label: e.target.value } })} /></td>
                        <td className="pr-2"><select className={inputCls + " !py-0.5 !text-xs"} value={o.kind || f.gondola.kind} onChange={(e) => setOver({ ...over, [f.outlineId]: { ...o, kind: e.target.value } })}>{GONDOLA_KINDS.map((k) => <option key={k.id} value={k.id}>{KIND_LABEL[k.id] || k.label}</option>)}</select></td>
                        <td className="pr-2"><input type="number" step="0.5" className={inputCls + " !py-0.5 !text-xs"} value={Math.round((len / 12) * 100) / 100} onChange={(e) => setOver({ ...over, [f.outlineId]: { ...o, lengthIn: Number(e.target.value) * 12 } })} /></td>
                        <td className="pr-2">{f.gondola.sections.length}</td>
                        <td>{f.notes.filter((n) => n.type === "angled").map((n, i) => <span key={"a" + i} className="text-slate-500">turned {n.angle}°{n.sides === 2 ? ", two-sided" : ""}</span>)}{f.notes.filter((n) => n.type === "doors_outline_too_short").map((n, i) => <span key={"d" + i} className="text-amber-700" title="The outline found for this fixture is too short to hold its doors, so 30 inch doors are assumed. Check its length.">{n.doors} doors: outline too short</span>)}{f.notes.filter((n) => n.type === "label_vs_drawing").map((n, i) => <span key={i} className="text-amber-700" title={`The label says ${feetLabel(n.labelIn)} but the outline measures ${feetLabel(n.drawnIn)}. The label's length is used; change it if the drawing is right.`}>label {feetLabel(n.labelIn)} vs drawing {feetLabel(n.drawnIn)}</span>)}</td>
                      </tr>
                    );
                  })}
                  {!result.fixtures.length && <tr><td colSpan={6} className="py-3 text-slate-500">No labels were matched to outlines. Try other layers, or add the unlabelled outlines below.</td></tr>}
                </tbody>
              </table>
            </div>
            {unmatched.length > 0 && (
              <div className="mt-3">
                <button className="text-xs font-semibold text-slate-600 flex items-center gap-1" onClick={() => setShowUnmatched(!showUnmatched)}>{showUnmatched ? <ChevronUp size={12} /> : <ChevronDown size={12} />} {unmatched.length} outlines had no label: add the ones that are fixtures</button>
                {showUnmatched && (
                  <table className="w-full text-xs mt-2"><tbody>
                    {unmatched.map((o) => {
                      const ov = over[o.id] || {}; const on = include.has(o.id);
                      return (
                        <tr key={o.id} data-fixrow={o.id} onMouseEnter={() => setHot(o.id)} onFocus={() => setHot(o.id)} className={`border-t border-slate-100 ${hot === o.id ? "bg-orange-50" : ""}`}>
                          <td className="py-1 w-8"><input type="checkbox" checked={on} onChange={(e) => { const n = new Set(include); e.target.checked ? n.add(o.id) : n.delete(o.id); setInclude(n); }} /></td>
                          <td className="pr-2 w-28">{feetLabel(Math.max(o.w, o.h))} × {feetLabel(Math.min(o.w, o.h))}</td>
                          <td className="pr-2"><input placeholder="Name (optional)" className={inputCls + " !py-0.5 !text-xs"} value={ov.label != null ? ov.label : (o.nearText || "")} onChange={(e) => setOver({ ...over, [o.id]: { ...ov, label: e.target.value } })} /></td>
                          <td className="w-32"><select className={inputCls + " !py-0.5 !text-xs"} value={ov.kind || (o.nearText && parseFixtureLabel(o.nearText)?.kind) || o.layerKind || "gondola"} onChange={(e) => setOver({ ...over, [o.id]: { ...ov, kind: e.target.value } })}>{GONDOLA_KINDS.map((k) => <option key={k.id} value={k.id}>{KIND_LABEL[k.id] || k.label}</option>)}</select></td>
                        </tr>
                      );
                    })}
                  </tbody></table>
                )}
              </div>
            )}
          </div>
        </>
      )}
      <div className="flex gap-2">
        <button className={btnPrimary} disabled={!result || saving || !include.size} onClick={save}>{saving ? <RefreshCw size={12} className="animate-spin" /> : <Save size={12} />} Save blueprint and continue</button>
        <button className={btnCls} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------------------------------------
function NewPlanFlow({ stores, blueprints, onCreate, onCancel }) {
  const [name, setName] = useState("");
  const [storeId, setStoreId] = useState("");
  const [eventDate, setEventDate] = useState("");
  const [source, setSource] = useState("import");
  const [bpId, setBpId] = useState("");
  const [importing, setImporting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const storeBps = blueprints.filter((b) => !storeId || !b.storeId || b.storeId === storeId);
  const create = async (bp) => {
    setBusy(true); setErr("");
    try { await onCreate({ name: name.trim() || (bp ? bp.name : "Untitled floor plan"), storeId: storeId || null, eventDate: eventDate || null, blueprint: bp }); }
    catch (e) { setErr(e.message || String(e)); setBusy(false); }
  };
  if (importing) return <ImportBlueprint storeId={storeId || null} onCancel={() => setImporting(false)} onSaved={(bp) => create(bp)} />;
  return (
    <div className="bg-white border border-slate-200 rounded-lg p-4 max-w-2xl space-y-3">
      <h3 className="font-bold text-slate-800 text-sm">New floor plan</h3>
      <div><label className={labelCls}>Name</label><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Store 12 spring reset" /></div>
      <div className="grid grid-cols-2 gap-3">
        <div><label className={labelCls}>Store</label>
          <select className={inputCls} value={storeId} onChange={(e) => setStoreId(e.target.value)}>
            <option value="">No store (a template)</option>
            {stores.map((s) => <option key={s.id} value={s.id}>{s.name || s.id}</option>)}
          </select></div>
        <div><label className={labelCls}>Takes effect on</label><input type="date" className={inputCls} value={eventDate} onChange={(e) => setEventDate(e.target.value)} /></div>
      </div>
      <div>
        <label className={labelCls}>Start from</label>
        <div className="space-y-1.5 text-sm">
          <label className="flex items-center gap-2"><input type="radio" checked={source === "import"} onChange={() => setSource("import")} /> A new blueprint from the design team (DXF)</label>
          <label className="flex items-center gap-2"><input type="radio" checked={source === "saved"} onChange={() => setSource("saved")} disabled={!blueprints.length} /> A blueprint already saved in Tandom {!blueprints.length && <span className="text-xs text-slate-400">(none yet)</span>}</label>
          {source === "saved" && <select className={inputCls + " ml-6 !w-auto"} value={bpId} onChange={(e) => setBpId(e.target.value)}><option value="">Choose…</option>{storeBps.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>}
          <label className="flex items-center gap-2"><input type="radio" checked={source === "blank"} onChange={() => setSource("blank")} /> Nothing: I'll add the gondolas by hand</label>
        </div>
      </div>
      {err && <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded p-2">{err}</div>}
      <div className="flex gap-2">
        {source === "import" && <button className={btnPrimary} onClick={() => setImporting(true)}><Upload size={12} /> Choose the DXF file</button>}
        {source === "saved" && <button className={btnPrimary} disabled={!bpId || busy} onClick={async () => { setBusy(true); try { const bp = await loadBlueprint(bpId); await create(bp); } catch (e) { setErr(e.message); setBusy(false); } }}>Create</button>}
        {source === "blank" && <button className={btnPrimary} disabled={busy} onClick={() => create(null)}>Create</button>}
        <button className={btnCls} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------------------------------------
const FP_WARNING_TYPES = [
  { id: "layout", label: "Layout", one: "layout problem", many: "layout problems" },
  { id: "links", label: "Planogram links", one: "planogram link problem", many: "planogram link problems" },
  { id: "resize", label: "Resize needed", one: "planogram needs another size", many: "planograms need another size" },
];
function FloorPlanWarningBadge({ w }) {
  if (!w || !w.total) return null;
  const parts = FP_WARNING_TYPES.filter((t) => w[t.id] > 0).map((t) => `${w[t.id]} ${w[t.id] === 1 ? t.one : t.many}`);
  return (
    <span title={parts.join("\n")} data-testid="floorplan-warning-badge" className="inline-flex items-center gap-1 text-[10px] font-semibold rounded-full px-2 py-0.5 bg-amber-100 text-amber-800 border border-amber-300">
      <AlertTriangle size={10} /> {w.total} warning{w.total !== 1 ? "s" : ""}
    </span>
  );
}

function PlanList({ rows, stores, user, onOpen, onNew, onDelete, loading, error, onReload, onRules, onFixtures, planograms = [], warnings, onCheckWarnings, checking }) {
  const storeName = (id) => (id ? (stores.find((s) => s.id === id)?.name || id) : "Template");
  const resolved = useMemo(() => resolveStatuses(rows, todayISO()), [rows]);
  const [filter, setFilter] = useState("");
  const [warnFilter, setWarnFilter] = useState("all"); // all | any | layout | links | resize (only after a check)
  const wOf = (id) => warnings?.byId?.[id];
  const shown = resolved
    .filter((p) => !filter || `${p.name} ${storeName(p.storeId)}`.toLowerCase().includes(filter.toLowerCase()))
    .filter((p) => warnFilter === "all" || !warnings || (wOf(p.id) && (warnFilter === "any" ? wOf(p.id).total > 0 : wOf(p.id)[warnFilter] > 0)));
  const flagged = warnings ? Object.values(warnings.byId).filter((w) => w.total > 0).length : 0;
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        <h2 className="text-lg font-bold text-slate-800">Floor Planning</h2>
        <input className={inputCls + " !w-56"} placeholder="Search plans or stores" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <button className={btnCls} onClick={onReload}><RefreshCw size={12} /> Refresh</button>
        <button className={btnCls} onClick={onRules}>Adjacency rules</button>
        <button className={btnCls} onClick={onFixtures}>Fixture library</button>
        <button className={btnCls} data-testid="check-floorplan-warnings" disabled={checking} onClick={onCheckWarnings} title="Looks at every floor plan that is not historical and flags the ones that need fixing. Runs only when you click.">
          {checking ? <RefreshCw size={12} className="animate-spin" /> : <AlertTriangle size={12} />} {checking ? "Checking…" : "Check for warnings"}
        </button>
        {can(user.role, "floorplan.edit") && <button className={btnPrimary + " ml-auto"} onClick={onNew}><Plus size={12} /> New floor plan</button>}
      </div>
      {error && <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded p-2">Couldn't load floor plans: {error}. If this is the first time, run the latest <code>supabase/schema.sql</code> in the Supabase SQL editor.</div>}
      {warnings && (
        <div className="flex items-center gap-1.5 flex-wrap text-xs" data-testid="floorplan-warning-bar">
          <span className="text-slate-500 mr-1">{warnings.error ? `Couldn't check: ${warnings.error}` : `Checked ${new Date(warnings.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}: ${flagged} plan${flagged !== 1 ? "s" : ""} with warnings. Historical plans are not checked.`}</span>
          {!warnings.error && [{ id: "all", label: "All" }, { id: "any", label: `With warnings (${flagged})` }, ...FP_WARNING_TYPES].map((o) => (
            <button key={o.id} onClick={() => setWarnFilter(o.id)} className={`rounded-full px-3 py-1 border font-medium ${warnFilter === o.id ? "bg-amber-500 border-amber-500 text-slate-900" : "border-slate-300 text-slate-600 hover:bg-slate-50"}`}>{o.label}</button>
          ))}
        </div>
      )}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs text-slate-500"><tr><th className="px-3 py-2">Floor plan</th><th>Store</th><th>Status</th>{warnings && <th>Warnings</th>}<th>Takes effect</th><th>Last saved</th><th /></tr></thead>
          <tbody>
            {shown.map((p) => (
              <tr key={p.id} className="border-t border-slate-100 hover:bg-slate-50 cursor-pointer" onClick={() => onOpen(p.id)}>
                <td className="px-3 py-2 font-semibold text-slate-800">{p.name}</td>
                <td>{storeName(p.storeId)}</td>
                <td><StatusBadge status={p.effectiveStatus} /></td>
                {warnings && <td>{wOf(p.id)?.total ? <FloorPlanWarningBadge w={wOf(p.id)} /> : <span className="text-slate-300">{p.status === "historical" ? "not checked" : "–"}</span>}</td>}
                <td>{p.eventDate || <span className="text-slate-400">not set</span>}</td>
                <td className="text-xs text-slate-500">{p.updatedAt ? new Date(p.updatedAt).toLocaleDateString() : ""}</td>
                <td className="pr-3 text-right">{can(user.role, "floorplan.edit") && ["wip", "historical"].includes(p.status) && <button className="text-slate-400 hover:text-red-600" title="Delete" onClick={(e) => { e.stopPropagation(); onDelete(p); }}><Trash2 size={14} /></button>}</td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={warnings ? 7 : 6} className="px-3 py-8 text-center text-slate-400 text-sm">{loading ? "Loading…" : "No floor plans yet."}</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------------------------------------
function Editor({ initial, isNew, underlay, user, stores, planograms, adjDoc, fixDoc, otherPlans = [], onLoadPlan, performance = null, products = [], productSchema = [], onFixturesChanged, onBack, onSaved }) {
  const [plan, setPlanRaw] = useState(initial);
  const [past, setPast] = useState([]);
  const [future, setFuture] = useState([]);
  const [dirty, setDirty] = useState(!!isNew);
  const [saving, setSaving] = useState(false);
  const [isNewRow, setIsNewRow] = useState(!!isNew);
  const [msg, setMsg] = useState(null); // {kind, text}
  const [picked, setPicked] = useState(new Set());
  const [asel, setAsel] = useState(new Set()); // sections chosen for analysis (any section, built or free)
  const [weeks, setWeeks] = useState(13);
  const [overlay, setOverlay] = useState(""); // measure the whole floor is coloured by
  const lastA = useRef(null);
  const [editId, setEditId] = useState(null); // gondola the Edit gondola dialog opens on
  const lastPick = useRef(null);
  const [activeId, setActiveId] = useState(null);
  const [selected, setSelected] = useState([]);
  const [tool, setTool] = useState("select");
  const [form, setForm] = useState({ name: "", level: "category" });
  const [showAdj, setShowAdj] = useState(false);
  const [dialog, setDialog] = useState(null); // null | "gondola" | "planogram"
  const eff = useMemo(() => resolveStatuses([plan], todayISO())[0].effectiveStatus, [plan.status, plan.eventDate]);
  const canEdit = canEditPlan(user, { status: eff }); // a plan that has reached Pending or Live is not edited in place
  const canApprove = canApprovePlan(user, plan);

  const setPlan = (next) => { setPast((p) => [...p.slice(-49), plan]); setFuture([]); setPlanRaw(next); setDirty(true); setMsg(null); };
  const undo = () => { if (!past.length) return; setFuture((f) => [plan, ...f]); setPlanRaw(past[past.length - 1]); setPast(past.slice(0, -1)); setDirty(true); };
  const redo = () => { if (!future.length) return; setPast((p) => [...p, plan]); setPlanRaw(future[0]); setFuture(future.slice(1)); setDirty(true); };
  const apply = (r) => { if (!r.ok) { setMsg({ kind: "err", text: ERRORS[r.error] || "That change isn't possible." }); return false; } setPlan(r.plan); return true; };
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") { setPicked(new Set()); setTool("select"); } };
    window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (!dirty) return undefined;
    const h = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", h); return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  const owners = useMemo(() => sectionOwners(plan), [plan.blocks]);
  const stats = useMemo(() => blockStats(plan), [plan]);
  const statById = useMemo(() => Object.fromEntries(stats.map((s) => [s.blockId, s])), [stats]);
  const totals = useMemo(() => totalsByName(plan), [plan]);
  const sel = useMemo(() => selectionTotals(plan, selected), [plan, selected]);
  const issues = useMemo(() => validateFloorPlan(plan).filter((i) => i.type !== "unassigned_sections"), [plan]);
  const link = useMemo(() => linkReport(plan, planograms, { today: todayISO() }), [plan, planograms]);
  const flaggedBlocks = useMemo(() => new Set([...link.issues.filter((i) => i.type !== "to_be_drafted").map((i) => i.blockId), ...link.resize.map((r) => r.blockId)]), [link]);
  const active = activeId ? blockById(plan, activeId) : null;
  const pickedRefs = useMemo(() => [...picked].map((k) => { const i = k.lastIndexOf(":"); return { gondolaId: k.slice(0, i), idx: Number(k.slice(i + 1)) }; }), [picked]);
  const pickedIn = pickedRefs.reduce((n, r) => n + (gondolaById(plan, r.gondolaId)?.sections[r.idx]?.widthIn || 0), 0);
  const pickedFree = pickedRefs.filter((r) => !owners.has(secKey(r.gondolaId, r.idx)));
  const categoryNames = useMemo(() => [...new Set([...(planograms || []).map((p) => p.category).filter(Boolean), ...(plan.blocks || []).map((b) => b.name)])].sort(), [planograms, plan.blocks]);

  const onSection = (gid, idx, e) => {
    if (tool === "analyze") {
      const key = secKey(gid, idx); const n = new Set(asel);
      if (e.shiftKey && lastA.current && lastA.current.gid === gid) { for (const r of refsForRange(plan, gid, lastA.current.idx, idx)) n.add(secKey(r.gondolaId, r.idx)); }
      else if (n.has(key)) n.delete(key); else n.add(key);
      lastA.current = { gid, idx }; setAsel(n); return;
    }
    if (tool !== "select") return;
    const key = secKey(gid, idx), ownerId = owners.get(key);
    if (ownerId && !(e.ctrlKey || e.metaKey || e.altKey)) {
      if (e.shiftKey) setSelected((s) => (s.includes(ownerId) ? s.filter((x) => x !== ownerId) : [...s, ownerId]));
      else { setActiveId(ownerId); setSelected((s) => (s.includes(ownerId) ? s : [ownerId])); }
      return;
    }
    if (!canEdit) { if (ownerId) setActiveId(ownerId); return; }
    const n = new Set(picked);
    if (e.shiftKey && lastPick.current && lastPick.current.gid === gid) {
      const [a, b] = [lastPick.current.idx, idx].sort((x, y) => x - y);
      for (let i = a; i <= b; i++) if (!owners.has(secKey(gid, i))) n.add(secKey(gid, i));
    } else if (n.has(key)) n.delete(key); else n.add(key);
    lastPick.current = { gid, idx }; setPicked(n);
  };
  const onSectionDouble = (gid) => {
    if (!canEdit || tool !== "select") return;
    const g = gondolaById(plan, gid); const n = new Set(picked);
    g.sections.forEach((_, i) => { if (!owners.has(secKey(gid, i))) n.add(secKey(gid, i)); });
    setPicked(n);
  };
  const addToAsel = (refs) => setAsel((a) => { const n = new Set(a); for (const r of refs) n.add(secKey(r.gondolaId, r.idx)); return n; });
  const aRefs = useMemo(() => [...asel].map((k) => { const i = k.lastIndexOf(":"); return { gondolaId: k.slice(0, i), idx: Number(k.slice(i + 1)) }; }).filter((r) => gondolaById(plan, r.gondolaId)), [asel, plan]);
  const canAnalyze = can(user.role, "floorplan.analyze") && !!performance;
  const productNames = useMemo(() => new Map((products || []).map((p) => [p.id, p.name || p.description || p.upc || p.id])), [products]);
  const heat = useMemo(() => {
    if (!overlay || !canAnalyze || !plan.storeId) return null;
    const all = gondolaRuns(plan).flatMap((g) => g.sections.map((_, i) => ({ gondolaId: g.id, idx: i })));
    return heatMap(plan, analyzeSelection(plan, { planograms, perf: performance, productNames, refs: all, weeks }), overlay);
  }, [overlay, canAnalyze, plan, planograms, performance, productNames, weeks]);
  const [entDir, setEntDir] = useState("up");
  const turned = useMemo(() => rotateUnderlay(underlay, plan.underlayTurns || 0), [underlay, plan.underlayTurns]);
  const doRotate = (turns) => { const r = rotateStore(plan, turns); if (!r.ok) { setMsg({ kind: "err", text: ERRORS[r.error] }); return; } setPlan(r.plan); };
  const onBackground = () => { setPicked(new Set()); setActiveId(null); setSelected([]); };
  const onPoint = (p) => {
    if (!canEdit) return;
    if (tool === "entrance") { setPlan({ ...plan, entrance: placeEntrance(plan, p, entDir) }); setTool("select"); }
    else if (tool === "flow") setPlan({ ...plan, flowPath: [...(plan.flowPath || []), p] });
  };

  const makeBlock = () => {
    const r = createBlock(plan, { name: form.name, level: form.level, refs: pickedRefs });
    if (apply(r)) { setPicked(new Set()); setActiveId(r.block.id); setSelected([r.block.id]); setForm({ ...form, name: "" }); }
  };
  const save = async () => {
    setSaving(true); setMsg(null);
    try {
      const saved = await saveFloorPlan(plan, { isNew: isNewRow });
      setIsNewRow(false); setDirty(false); setPlanRaw((p) => ({ ...p, status: saved.status, approvedBy: saved.approvedBy, createdBy: saved.createdBy, updatedAt: saved.updatedAt }));
      setMsg({ kind: "ok", text: saved.status !== plan.status ? "Saved. Editing an approved plan sends it back to Work in progress so it can be approved again." : "Saved." });
      onSaved?.({ ...plan, status: saved.status }); // the plan as saved, so the list can re-check just this one
    } catch (e) { setMsg({ kind: "err", text: e.message || String(e) }); }
    setSaving(false);
  };
  const changeStatus = async (status) => {
    if (dirty) { setMsg({ kind: "err", text: "Save your changes first." }); return; }
    if (status === "approved" && !plan.eventDate) { setMsg({ kind: "err", text: "Set the date the plan takes effect before approving it." }); return; }
    try { const r = await setFloorPlanStatus(plan.id, status); setPlanRaw((p) => ({ ...p, status: r.status, approvedBy: r.approvedBy })); setMsg({ kind: "ok", text: status === "approved" ? "Approved." : "Status changed." }); onSaved?.(r); }
    catch (e) { setMsg({ kind: "err", text: e.message || String(e) }); }
  };
  const back = () => { if (dirty && !window.confirm("You have unsaved changes. Leave without saving?")) return; onBack(); };

  // adjacency check against the grocery starter suggestions
  const store = useMemo(() => stores.find((s) => s.id === plan.storeId) || null, [stores, plan.storeId]);
  const fixtureList = useMemo(() => (fixDoc || starterFixtureDoc()).fixtures, [fixDoc]);
  const saveAsFixture = async (entry) => {
    const r = addFixture(fixDoc || starterFixtureDoc(), entry, { by: user.id });
    if (!r.ok) { setMsg({ kind: "err", text: r.error === "name_taken" ? "A library fixture already has that name." : "That fixture can't be saved." }); return; }
    try { await saveFixtureLibrary(r.doc); onFixturesChanged?.(r.doc); setMsg({ kind: "ok", text: `Saved "${r.fixture.name}" to the fixture library.` }); }
    catch (e) { setMsg({ kind: "err", text: e.message || String(e) }); }
  };
  const adjDocUse = adjDoc || starterDoc();
  const adjRules = useMemo(() => effectiveRules(adjDocUse.rules, { banner: store?.retailer, format: store?.format, storeId: plan.storeId }), [adjDocUse, store, plan.storeId]);
  const adjacency = useMemo(() => (showAdj ? scoreLayout(plan, adjRules, { groups: adjDocUse.groups }) : null), [showAdj, plan, adjRules, adjDocUse]);

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 flex-wrap no-print">
        <button className={btnCls} onClick={back}><ArrowLeft size={12} /> Floor plans</button>
        <input className={inputCls + " !w-64 !font-bold"} value={plan.name} disabled={!canEdit} onChange={(e) => setPlan({ ...plan, name: e.target.value })} />
        <select className={inputCls + " !w-48"} value={plan.storeId || ""} disabled={!canEdit} onChange={(e) => setPlan({ ...plan, storeId: e.target.value || null })}>
          <option value="">No store (template)</option>{stores.map((s) => <option key={s.id} value={s.id}>{s.name || s.id}</option>)}
        </select>
        <label className="text-xs text-slate-500 flex items-center gap-1">Takes effect <input type="date" className={inputCls + " !w-36"} value={plan.eventDate || ""} disabled={!canEdit} onChange={(e) => setPlan({ ...plan, eventDate: e.target.value || null })} /></label>
        <StatusBadge status={eff} />
        <div className="ml-auto flex items-center gap-2">
          {canEdit && <><button className={btnCls + " !px-2"} onClick={undo} disabled={!past.length} title="Undo"><Undo2 size={13} /></button><button className={btnCls + " !px-2"} onClick={redo} disabled={!future.length} title="Redo"><Redo2 size={13} /></button></>}
          {canApprove && plan.status === "wip" && <button className={btnCls} onClick={() => changeStatus("approved")}><Check size={12} /> Approve</button>}
          <Menu label="More" align="right">{(close) => (<>
            <button className={menuItemCls} onClick={() => { close(); window.print(); }}>Print</button>
            {plan.status === "approved" && (canApprove || can(user.role, "floorplan.edit")) && <button className={menuItemCls} onClick={() => { close(); changeStatus("wip"); }}>Return to work in progress</button>}
            {can(user.role, "floorplan.edit") && !["wip", "historical"].includes(plan.status) && <button className={menuItemCls} onClick={() => { close(); if (window.confirm("Retire this floor plan to Historical?")) changeStatus("historical"); }}>Retire to Historical</button>}
          </>)}</Menu>
          {canEdit && <button className={btnPrimary} onClick={save} disabled={saving || !dirty}>{saving ? <RefreshCw size={12} className="animate-spin" /> : <Save size={12} />} {dirty ? "Save" : "Saved"}</button>}
        </div>
      </div>
      {dialog === "report" && canAnalyze && <Dialog title="Space report" xl onClose={() => setDialog(null)}><ReportDialog plan={plan} planograms={planograms} performance={performance} products={products} productSchema={productSchema} stores={stores} weeks={weeks} setWeeks={setWeeks} /></Dialog>}
      {dialog === "store" && <Dialog title="Store size" onClose={() => setDialog(null)}><StoreSizeForm plan={plan} onApply={(r) => { if (!r.ok) { setMsg({ kind: "err", text: ERRORS[r.error] }); return; } setPlan(r.plan); setDialog(null); }} /></Dialog>}
      {dialog === "gondola" && <Dialog title="Add a gondola" onClose={() => setDialog(null)}><AddGondolaForm plan={plan} apply={apply} fixtures={fixtureList} fixtureSaved={!!fixDoc} onDone={() => setDialog(null)} /></Dialog>}
      {dialog === "copyblock" && <Dialog title="Copy a category block from another floor plan" onClose={() => setDialog(null)} wide><CopyBlockFromPlan plan={plan} apply={apply} otherPlans={otherPlans.filter((r) => r.id !== plan.id)} stores={stores} onLoadPlan={onLoadPlan} pickedRefs={pickedRefs} onCopied={(id) => { setActiveId(id); setDialog(null); }} /></Dialog>}
      {dialog === "editgondola" && <Dialog title="Edit a gondola" onClose={() => setDialog(null)} wide><EditGondolaDialog plan={plan} apply={apply} fixtures={fixtureList} onSaveFixture={saveAsFixture} startId={editId} onClose={() => setDialog(null)} /></Dialog>}
      {dialog === "planogram" && <Dialog title="Add a planogram to a fixture" onClose={() => setDialog(null)} wide><PlanogramPlacer plan={plan} library={link.library} pickedRefs={pickedRefs} apply={apply} bare onPlaced={(id) => { setActiveId(id); setSelected([id]); setPicked(new Set()); setDialog(null); }} /></Dialog>}
      {msg && <div className={`text-xs rounded border p-2 no-print ${msg.kind === "err" ? "text-red-700 bg-red-50 border-red-200" : "text-green-700 bg-green-50 border-green-200"}`}>{msg.text}</div>}
      {!canEdit && <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded p-2 no-print">{can(user.role, "floorplan.edit") ? `A ${STATUS_STYLE[eff]?.[0] || eff} floor plan can't be edited.` : "You can view this floor plan. Only Floor Planners edit it."}</div>}

      <div className="grid lg:grid-cols-[1fr_340px] gap-3">
        <div className="space-y-2">
          <div className="flex items-center gap-2 no-print">
            {canAnalyze && <button className={`${btnCls} ${tool === "analyze" ? "!bg-sky-50 !border-sky-400" : ""}`} title={plan.storeId ? "Select fixtures or part of a run and analyze the products on them for this store" : "Link this floor plan to a store to analyze it"} disabled={!plan.storeId} onClick={() => setTool(tool === "analyze" ? "select" : "analyze")}><TrendingUp size={12} /> {tool === "analyze" ? "Done analyzing" : "Analyze"}</button>}
            {canAnalyze && plan.storeId && <button className={btnCls} title="Space against sales for every category block, and this store against stores of the same format" onClick={() => setDialog("report")}>Report</button>}
            {canAnalyze && plan.storeId && <select className="border border-slate-300 rounded px-1.5 py-1 text-xs bg-white" value={overlay} onChange={(e) => setOverlay(e.target.value)} title="Colour every section of the floor by how its products sold in this store" aria-label="Colour the floor by"><option value="">Colour floor by…</option>{HEAT_MEASURES.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</select>}
            {canEdit && (
              <>
                <button className={btnPrimary} onClick={() => setDialog("gondola")}><Plus size={12} /> Add gondola</button>
                <button className={btnPrimary} onClick={() => setDialog("planogram")}><Plus size={12} /> Add planogram</button>
                <button className={btnCls} onClick={() => { setEditId(pickedRefs[0] ? runParentId(pickedRefs[0].gondolaId) : null); setDialog("editgondola"); }}><Pencil size={12} /> Edit gondola</button>
                <button className={btnCls} onClick={() => setDialog("copyblock")}><Copy size={12} /> Copy block from a plan</button>
                <button className={`${btnCls} ${tool === "move" ? "!bg-amber-50 !border-amber-400" : ""}`} onClick={() => setTool(tool === "move" ? "select" : "move")}><Move size={12} /> {tool === "move" ? "Done moving" : "Move gondolas"}</button>
                <Menu label="Store">{(close) => (<>
                  <button className={menuItemCls} onClick={() => { close(); setDialog("store"); }}>{plan.store ? "Change store size…" : "Set store size…"}</button>
                  <button className={menuItemCls} onClick={() => { close(); doRotate(1); }}>Turn store 90° left</button>
                  <button className={menuItemCls} onClick={() => { close(); doRotate(-1); }}>Turn store 90° right</button>
                </>)}</Menu>
                <Menu label="Entrance and route">{(close) => (<>
                  <button className={menuItemCls} onClick={() => { close(); setTool(tool === "entrance" ? "select" : "entrance"); }}>{plan.entrance ? "Move entrance" : "Mark entrance"}</button>
                  <div className="px-3 py-1 text-[11px] text-slate-500">Shoppers walk in going{plan.store ? " (set by the wall you click)" : ""}:</div>
                  <div className="px-3 pb-1 flex gap-1">{ENTRANCE_DIRS.map((d) => <button key={d} className={`${btnCls} !px-2 ${(plan.entrance?.dir || entDir) === d ? "!bg-green-50 !border-green-400" : ""}`} onClick={() => { setEntDir(d); const r = setEntranceDir(plan, d); if (r.ok) setPlan(r.plan); }}>{ENTRANCE_LABEL[d]}</button>)}</div>
                  <button className={menuItemCls} onClick={() => { close(); setTool(tool === "flow" ? "select" : "flow"); }}>{tool === "flow" ? "Done drawing route" : "Draw shopper route"}</button>
                  <button className={menuItemCls} disabled={!(plan.flowPath || []).length} onClick={() => { close(); setPlan({ ...plan, flowPath: plan.flowPath.slice(0, -1) }); }}>Remove last route point</button>
                  <button className={menuItemCls} disabled={!(plan.flowPath || []).length} onClick={() => { close(); setPlan({ ...plan, flowPath: [] }); }}>Clear route</button>
                </>)}</Menu>
                {(tool === "entrance" || tool === "flow") && <button className={btnCls + " !bg-green-50 !border-green-400"} onClick={() => setTool("select")}>{tool === "flow" ? "Done drawing route" : "Cancel"}</button>}
              </>
            )}
            <span className="ml-auto text-xs text-slate-500">{(plan.gondolas || []).length} gondolas · {fmtFt(totals.totalIn)} of shelf · {fmtFt(totals.unassignedIn)} not yet in a block</span>
          </div>
          <FloorCanvas onMoveGondola={(id, dx, dy) => apply(moveGondola(plan, id, dx, dy))} onMoveBlocked={() => setMsg({ kind: "err", text: ERRORS.gondola_locked })} plan={plan} underlay={turned} picked={tool === "analyze" ? asel : picked} heat={heat} onBox={(b) => addToAsel(refsInBox(plan, b))} onSectionEdit={canEdit ? (gid) => { setEditId(runParentId(gid)); setDialog("editgondola"); } : undefined} onResizeEnd={(id, d) => { const r = resizeGondolaEnd(plan, id, d); if (r.ok && !r.changed) return; apply(r); }} activeBlockId={activeId} selectedBlockIds={selected} tool={tool} readOnly={!canEdit} onSection={onSection} onSectionDouble={onSectionDouble} onBackground={onBackground} onPoint={onPoint} fitKey={plan.id} height={620} />
          {(plan.gondolas || []).length === 0 && <div className="text-xs text-slate-500">This plan has no gondolas yet. Use Add gondola above to place one.</div>}
        </div>

        <div className="space-y-3 no-print">
          {tool === "analyze" && canAnalyze && <AnalysisPanel plan={plan} planograms={planograms} performance={performance} products={products} refs={aRefs} weeks={weeks} setWeeks={setWeeks} select={{ add: addToAsel, clear: () => setAsel(new Set()), set: (r) => setAsel(new Set(r.map((x) => secKey(x.gondolaId, x.idx)))) }} onDone={() => setTool("select")} />}
          {canEdit && (
            <div className="bg-white border border-slate-200 rounded-lg p-3">
              <h4 className="font-bold text-slate-800 text-sm mb-1">New category block</h4>
              {picked.size === 0 ? <p className="text-xs text-slate-500">Click sections on the drawing to pick them (shift-click picks a run). A block can run onto the next gondola. Its length is the sections you pick, which is the fixed space.</p> : (
                <div className="space-y-2">
                  <div className="text-xs text-slate-700"><b>{picked.size}</b> sections picked · <b>{fmtFt(pickedIn)}</b>{pickedFree.length < picked.size && <span className="text-amber-700"> · {picked.size - pickedFree.length} already in a block</span>}</div>
                  <input className={inputCls} list="fp-cats" placeholder="Category or department name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                  <datalist id="fp-cats">{categoryNames.map((c) => <option key={c} value={c} />)}</datalist>
                  <div className="flex gap-2">
                    <select className={inputCls} value={form.level} onChange={(e) => setForm({ ...form, level: e.target.value })}>{BLOCK_LEVELS.map((l) => <option key={l} value={l}>{l === "category" ? "Category" : "Department"}</option>)}</select>
                    <button className={btnPrimary} onClick={makeBlock} disabled={!form.name.trim() || pickedFree.length !== picked.size}>Create</button>
                  </div>
                  <div className="flex gap-2 flex-wrap">
                    {active && <button className={btnCls} disabled={pickedFree.length !== picked.size} onClick={() => { if (apply(addSectionsToBlock(plan, active.id, pickedRefs))) setPicked(new Set()); }}>Add to {active.name}</button>}
                    {active && pickedRefs.some((r) => owners.get(secKey(r.gondolaId, r.idx)) === active.id) && <button className={btnCls} onClick={() => { if (apply(removeSectionsFromBlock(plan, active.id, pickedRefs))) setPicked(new Set()); }}>Take out of {active.name}</button>}
                    <button className={btnCls} onClick={() => setPicked(new Set())}>Clear</button>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-lg p-3">
            <h4 className="font-bold text-slate-800 text-sm mb-2">Category blocks ({plan.blocks.length})</h4>
            <div className="max-h-64 overflow-auto -mx-1">
              {plan.blocks.map((b) => {
                const s = statById[b.id] || {};
                return (
                  <div key={b.id} className={`flex items-center gap-2 px-1 py-1 rounded cursor-pointer text-xs ${activeId === b.id ? "bg-amber-50" : "hover:bg-slate-50"}`} onClick={() => { setActiveId(b.id); }}>
                    <input type="checkbox" checked={selected.includes(b.id)} onClick={(e) => e.stopPropagation()} onChange={(e) => setSelected(e.target.checked ? [...selected, b.id] : selected.filter((x) => x !== b.id))} title="Include in the group total" />
                    <span className="w-3 h-3 rounded-sm shrink-0" style={{ background: b.color }} />
                    <span className="font-semibold text-slate-800 truncate flex-1">{b.name}</span>
                    {s.overflowIn > 0.01 && <span className="text-red-600" title="Planograms are wider than the block">over {fmtFt(s.overflowIn)}</span>}
                    {flaggedBlocks.has(b.id) && <span className="text-amber-600" title="Something about its planograms needs a look"><AlertTriangle size={12} /></span>}
                    {s.wraps && <span className="text-slate-400" title="A planogram runs onto the next gondola">wraps</span>}
                    <span className="text-slate-500 w-14 text-right">{fmtFt(s.lengthIn || 0)}</span>
                  </div>
                );
              })}
              {!plan.blocks.length && <div className="text-xs text-slate-400 py-2">None yet.</div>}
            </div>
            {selected.length > 0 && (
              <div className="mt-2 pt-2 border-t border-slate-100 text-xs text-slate-700">
                <b>{sel.count}</b> block{sel.count === 1 ? "" : "s"} selected: <b>{fmtFt(sel.totalIn)}</b> of fixed space · planograms {fmtFt(sel.planogramIn)} · {sel.overflowIn > 0.01 ? <span className="text-red-600">over by {fmtFt(sel.overflowIn)}</span> : <span>{fmtFt(sel.leftoverIn)} left</span>}
              </div>
            )}
          </div>

          {active && <BlockDetail adjRules={adjRules} adjGroups={adjDocUse.groups} plan={plan} block={active} stat={statById[active.id]} planograms={planograms} link={link} canEdit={canEdit} apply={apply} onDeleted={() => { setActiveId(null); setSelected((s) => s.filter((x) => x !== active.id)); }} />}

          <div className="bg-white border border-slate-200 rounded-lg p-3">
            <h4 className="font-bold text-slate-800 text-sm mb-2">Space by category</h4>
            <table className="w-full text-xs"><tbody>
              {totals.rows.map((r, i) => <tr key={i} className="border-t border-slate-100"><td className="py-0.5"><span className="inline-block w-2.5 h-2.5 rounded-sm mr-1.5 align-middle" style={{ background: r.color }} />{r.name}{r.space === "cold" && <span className="ml-1 text-sky-600">cold</span>}</td><td className="text-right text-slate-500">{r.level === "department" ? "dept" : ""}</td><td className="text-right font-semibold">{fmtFt(r.lengthIn)}</td></tr>)}
              <tr className="border-t border-slate-200"><td className="py-0.5 text-slate-500">Not in a block</td><td /><td className="text-right text-slate-500">{fmtFt(totals.unassignedIn)}</td></tr>
            </tbody></table>
          </div>

          <PlanogramLinkPanel plan={plan} link={link} canEdit={canEdit} apply={apply} onPick={(id) => setActiveId(id)} />

          {issues.length > 0 && (
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-900 space-y-1">
              <div className="font-bold flex items-center gap-1"><AlertTriangle size={12} /> Checks</div>
              {issues.slice(0, 8).map((i, k) => <div key={k}>{describeIssue(i, plan)}</div>)}
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-lg p-3">
            <label className="flex items-center gap-2 text-sm font-bold text-slate-800"><input type="checkbox" checked={showAdj} onChange={(e) => setShowAdj(e.target.checked)} /> Check neighbours</label>
            <p className="text-[11px] text-slate-500 mt-1">Scores the layout against your adjacency rules for this store (what sits next to what){adjDoc ? "" : ", using the grocery starter suggestions until rules are saved"}. Guidelines only; nothing is blocked.</p>
            {adjacency && (
              <div className="mt-2 text-xs">
                <div>Score: <b>{adjacency.normalized ?? "n/a"}</b>{adjacency.normalized !== null && " / 100"} · {adjacency.good} good · {adjacency.against} against</div>
                {adjacency.pairs.filter((p) => p.against).slice(0, 6).map((p, i) => <div key={i} className="text-red-700">{p.a} next to {p.b} ({p.scope.replace("_", " ")})</div>)}
                {adjacency.pairs.filter((p) => p.good).slice(0, 4).map((p, i) => <div key={i} className="text-green-700">{p.a} with {p.b}</div>)}
                {!adjacency.pairs.length && <div className="text-slate-500 mt-1">No block names match a rule yet.</div>}
              </div>
            )}
          </div>

          {canEdit && <GondolaPanel plan={plan} apply={apply} fixtures={fixtureList} onSaveFixture={saveAsFixture} />}
        </div>
      </div>
    </div>
  );
}

function describeIssue(i, plan) {
  const g = (id) => gondolaById(plan, id)?.label || "a gondola";
  const b = (id) => blockById(plan, id)?.name || "a block";
  switch (i.type) {
    case "planograms_exceed_block": return `${b(i.blockId)}: planograms are ${fmtFt(i.overflowIn)} wider than the block.`;
    case "section_mismatch": return `${b(i.blockId)}: a planogram section doesn't match the physical section width.`;
    case "section_in_two_blocks": return `A section of ${g(i.gondolaId)} is in two blocks.`;
    case "unknown_gondola": return `${b(i.blockId)} points at a gondola that was removed.`;
    case "bad_span": return `${b(i.blockId)} has sections that don't exist.`;
    default: return i.type;
  }
}

const LINK_TEXT = {
  planogram_resized: (i) => `The planogram is now ${fmtFt(i.libraryIn)} in your library; it was placed at ${fmtFt(i.placedIn)}.`,
  planogram_missing: () => "This planogram is no longer in your library.",
  planogram_retired: () => "This planogram is Historical.",
  planogram_not_ready: (i) => `It is ${i.planogramStatus === "wip" ? "still in progress" : `only ${i.planogramStatus}`}${i.planogramDate ? ` (event ${i.planogramDate})` : ""} and won't be live by the floor plan's ${i.planDate}.`,
  door_count_mismatch: (i) => `The planogram has ${i.planogramDoors} doors but sits on ${i.blockDoors}.`,
  not_linked: () => "Not linked to a planogram.",
};
const describeLinkIssue = (i) => (LINK_TEXT[i.type] ? LINK_TEXT[i.type](i) : i.type);
const STATUS_CLS = { live: "bg-emerald-50 text-emerald-700 border-emerald-300", pending: "bg-slate-100 text-slate-600 border-slate-300", approved: "bg-blue-50 text-blue-700 border-blue-300", wip: "bg-violet-50 text-violet-700 border-violet-300", historical: "bg-slate-100 text-slate-400 border-slate-200" };
function PlanogramBadge({ l }) {
  if (!l || !l.library) return null;
  return <span className={`ml-1.5 text-[10px] px-1 py-px rounded border ${STATUS_CLS[l.library.status] || ""}`} title={l.library.eventDate ? `Event ${l.library.eventDate}` : "No event date"}>{l.library.status}{l.library.eventDate ? ` · ${l.library.eventDate}` : ""}</span>;
}

// A dialog over the page (Escape or the cross closes it). Used for the Add gondola and Add planogram forms, so they don't sit in the side column.
function Dialog({ title, onClose, children, wide = false, xl = false }) {
  useEffect(() => { const k = (e) => { if (e.key === "Escape") onClose(); }; window.addEventListener("keydown", k, true); return () => window.removeEventListener("keydown", k, true); }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 bg-slate-900/30 flex items-start justify-center pt-16 px-3 no-print" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`bg-white rounded-lg shadow-xl border border-slate-200 w-full ${xl ? "max-w-5xl" : wide ? "max-w-2xl" : "max-w-lg"} max-h-[78vh] overflow-auto`}>
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-100 sticky top-0 bg-white z-10"><h3 className="font-bold text-slate-800 text-sm">{title}</h3><button className="text-slate-400 hover:text-slate-700" onClick={onClose} title="Close"><X size={16} /></button></div>
        <div className="p-4">{children}</div>
      </div>
    </div>
  );
}
// A small drop-down of less used actions: keeps the toolbars short.
function Menu({ label, children, align = "left" }) {
  const [open, setOpen] = useState(false); const ref = useRef(null);
  useEffect(() => { if (!open) return undefined; const h = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); }; window.addEventListener("mousedown", h); return () => window.removeEventListener("mousedown", h); }, [open]);
  return (
    <div className="relative" ref={ref}>
      <button className={btnCls} onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open}>{label} <ChevronDown size={11} /></button>
      {open && <div role="menu" className={`absolute z-30 mt-1 min-w-44 bg-white border border-slate-200 rounded-lg shadow-lg py-1 ${align === "right" ? "right-0" : "left-0"}`}>{children(() => setOpen(false))}</div>}
    </div>
  );
}
const menuItemCls = "block w-full text-left text-xs px-3 py-1.5 hover:bg-slate-50 disabled:opacity-40";

// Put a planogram from the library straight onto a fixture: pick a side (or click the section to start at), pick the planogram.
// The category block and the placement are made together, sized to the planogram.
function PlanogramPlacer({ plan, library, pickedRefs, apply, onPlaced, bare = false }) {
  const [runId, setRunId] = useState("");
  const [q, setQ] = useState("");
  const spans = useMemo(() => freeSpans(plan), [plan]);
  const runsWithSpace = useMemo(() => { const m = new Map(); for (const sp of spans) { const cur = m.get(sp.runId) || { runId: sp.runId, label: sp.label, side: sp.side, widthIn: 0, count: 0 }; cur.widthIn += sp.widthIn; cur.count += sp.count; m.set(sp.runId, cur); } return [...m.values()]; }, [spans]);
  const start = useMemo(() => { const r = [...pickedRefs].sort((a, b) => a.idx - b.idx)[0]; return r || null; }, [pickedRefs]);
  const target = start ? start.gondolaId : (runsWithSpace.find((r) => r.runId === runId) ? runId : runsWithSpace[0]?.runId || "");
  const tg = target ? gondolaById(plan, target) : null;
  const rows = useMemo(() => {
    const ql = q.toLowerCase().trim();
    return (library || []).filter((p) => p.status !== "historical" && (!ql || `${p.name} ${p.category}`.toLowerCase().includes(ql))).slice(0, 40).map((p) => {
      if (!target) return { p, fit: null };
      if (start) { const f = planFit(plan, target, start.idx, p); return { p, fit: f.enough ? { ok: true, startIdx: start.idx, note: `fits from section ${start.idx + 1}` } : { ok: false, note: `needs ${fmtFt(f.shortIn)} more from section ${start.idx + 1}` } }; }
      const f = firstFit(plan, target, p); return { p, fit: f ? { ok: true, startIdx: f.startIdx, note: `fits from section ${f.startIdx + 1}` } : { ok: false, note: "no free stretch big enough" } };
    });
  }, [library, q, target, start, plan]);
  return (
    <div className={bare ? "space-y-2" : "bg-white border border-slate-200 rounded-lg p-3 space-y-2"}>
      {!bare && <h4 className="font-bold text-slate-800 text-sm">Place a planogram on a fixture</h4>}
      {!runsWithSpace.length ? <p className="text-xs text-slate-500">Every section is already on a block. Free some up, or add a gondola, to place more planograms.</p> : (
        <>
          {start
            ? <p className="text-xs text-slate-700">Starting at the section you picked: <b>{tg?.label || "Gondola"}{tg?.side ? ` side ${tg.side}` : ""}, section {start.idx + 1}</b>. Clear your picks to choose a side instead.</p>
            : <div><label className={labelCls}>Side to place it on</label><select className={inputCls} value={target} onChange={(e) => setRunId(e.target.value)}>{runsWithSpace.map((r) => <option key={r.runId} value={r.runId}>{r.label}{r.side ? ` · side ${r.side}` : ""} · {fmtFt(r.widthIn)} free in {r.count} section{r.count === 1 ? "" : "s"}</option>)}</select></div>}
          <input className={inputCls} placeholder="Search planograms by name or category" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="max-h-56 overflow-auto divide-y divide-slate-100">
            {rows.map(({ p, fit }) => (
              <div key={p.id} className="flex items-center gap-2 py-1 text-xs">
                <div className="flex-1 min-w-0"><div className="font-semibold text-slate-800 truncate">{p.name}</div>
                  <div className="text-slate-500 truncate">{p.category || "no category"} · {fmtFt(p.widthIn)}{p.doors > 1 ? ` · ${p.doors} sections` : ""} · {p.status}{fit && <span className={fit.ok ? " text-green-700" : " text-amber-700"}> · {fit.note}</span>}</div></div>
                <button className={btnCls + " !py-0.5"} disabled={!fit || !fit.ok} onClick={() => { const r = placePlanogram(plan, p, { runId: target, startIdx: fit.startIdx }); if (apply(r)) onPlaced?.(r.block.id); }}>Place</button>
              </div>))}
            {!rows.length && <div className="text-xs text-slate-400 py-2">{(library || []).length ? "No planogram matches." : "No planograms are available to you yet."}</div>}
          </div>
          <p className="text-[10px] text-slate-400">The block takes just enough free sections to hold the planogram (a cooler takes one door per planogram section) and is named after its category.</p>
        </>
      )}
    </div>
  );
}

// Copy a category block, with the planograms on it, from another floor plan onto free sections of this one.
function CopyBlockFromPlan({ plan, apply, otherPlans, stores, onLoadPlan, pickedRefs, onCopied }) {
  const [srcId, setSrcId] = useState("");
  const [src, setSrc] = useState(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [runId, setRunId] = useState("");
  const [q, setQ] = useState("");
  const storeName = (id) => (stores || []).find((x) => x.id === id)?.name || "";
  const spans = useMemo(() => freeSpans(plan), [plan]);
  const runs = useMemo(() => { const m = new Map(); for (const sp of spans) { const c = m.get(sp.runId) || { runId: sp.runId, label: sp.label, side: sp.side, widthIn: 0 }; c.widthIn += sp.widthIn; m.set(sp.runId, c); } return [...m.values()]; }, [spans]);
  const start = useMemo(() => [...pickedRefs].sort((a, b) => a.idx - b.idx)[0] || null, [pickedRefs]);
  const target = start ? start.gondolaId : (runs.find((r) => r.runId === runId) ? runId : runs[0]?.runId || "");
  const choose = async (id) => {
    setSrcId(id); setSrc(null); setErr(""); if (!id) return; setBusy(true);
    try { setSrc(await onLoadPlan(id)); } catch (e) { setErr(e.message || String(e)); }
    setBusy(false);
  };
  const rows = useMemo(() => {
    if (!src || !target) return [];
    const ql = q.toLowerCase().trim();
    return (src.blocks || []).filter((b) => !ql || b.name.toLowerCase().includes(ql)).map((b) => {
      const size = blockSize(src, b);
      const n = (src.placements || []).filter((x) => x.blockId === b.id).length;
      const r = copyBlockFromPlan(plan, src, b.id, { runId: target, startIdx: start ? start.idx : null });
      return { b, size, n, ok: r.ok, note: r.ok ? `fits from section ${(r.fit.idx[0] ?? 0) + 1}${Math.abs(r.widthDiffIn) > 1 ? (r.widthDiffIn > 0 ? `, ${fmtFt(r.widthDiffIn)} spare` : "") : ""}` : "not enough free space here" };
    });
  }, [src, target, start, plan, q]);
  return (
    <div className="space-y-2">
      <div><label className={labelCls}>Copy from floor plan</label>
        <select className={inputCls} value={srcId} onChange={(e) => choose(e.target.value)}><option value="">Choose a floor plan…</option>{otherPlans.map((r) => <option key={r.id} value={r.id}>{r.name}{storeName(r.storeId) ? ` · ${storeName(r.storeId)}` : ""} · {r.status}</option>)}</select></div>
      {busy && <p className="text-xs text-slate-500">Loading…</p>}
      {err && <p className="text-xs text-red-700">{err}</p>}
      {src && !runs.length && <p className="text-xs text-slate-500">Every section here is already on a block. Free some up, or add a gondola, first.</p>}
      {src && runs.length > 0 && (
        <>
          {start
            ? <p className="text-xs text-slate-700">Starting at the section you picked. Clear your picks to choose a side instead.</p>
            : <div><label className={labelCls}>Put it on this side</label><select className={inputCls} value={target} onChange={(e) => setRunId(e.target.value)}>{runs.map((r) => <option key={r.runId} value={r.runId}>{r.label}{r.side ? ` · side ${r.side}` : ""} · {fmtFt(r.widthIn)} free</option>)}</select></div>}
          <input className={inputCls} placeholder="Search blocks by name" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="max-h-56 overflow-auto divide-y divide-slate-100">
            {rows.map(({ b, size, n, ok, note }) => (
              <div key={b.id} className="flex items-center gap-2 py-1 text-xs">
                <span className="w-3 h-3 rounded-sm shrink-0" style={{ background: b.color || "#cbd5e1" }} />
                <div className="flex-1 min-w-0"><div className="font-semibold text-slate-800 truncate">{b.name}</div>
                  <div className="text-slate-500 truncate">{fmtFt(size.widthIn)} · {size.sections} section{size.sections === 1 ? "" : "s"} · {n} planogram{n === 1 ? "" : "s"}<span className={ok ? " text-green-700" : " text-amber-700"}> · {note}</span></div></div>
                <button className={btnCls + " !py-0.5"} disabled={!ok} onClick={() => { const r = copyBlockFromPlan(plan, src, b.id, { runId: target, startIdx: start ? start.idx : null }); if (apply(r)) onCopied?.(r.block.id); }}>Copy</button>
              </div>))}
            {!rows.length && <div className="text-xs text-slate-400 py-2">That floor plan has no category blocks.</div>}
          </div>
          <p className="text-[10px] text-slate-400">The copy keeps the name, colour and planograms. It takes just enough free sections to match the original width (a cooler takes one door per original section). The other floor plan is not changed.</p>
        </>
      )}
    </div>
  );
}

const heatText = (m, v) => (v == null || !Number.isFinite(v) ? "–" : m.fmt === "money" ? "$" + Math.round(v).toLocaleString() : m.fmt === "pct" ? Math.round(v) + "%" : m.fmt === "index" ? String(Math.round(v * 100)) : (v >= 0 ? "+" : "") + Math.round(v) + "%");
const money = (n) => (n == null || !Number.isFinite(n) ? "–" : "$" + Math.round(n).toLocaleString());
const num1 = (n) => (n == null || !Number.isFinite(n) ? "–" : (Math.round(n * 10) / 10).toLocaleString());
const trendTxt = (t) => (t == null ? "new" : `${t >= 0 ? "+" : ""}${Math.round(t)}%`);
// Select part of the floor and see how the products on it performed for this store.
function AnalysisPanel({ plan, planograms, performance, products, refs, weeks, setWeeks, select, onDone }) {
  const [gid, setGid] = useState(""); const [kind, setKind] = useState(""); const [blk, setBlk] = useState("");
  const names = useMemo(() => new Map((products || []).map((p) => [p.id, p.name || p.description || p.upc || p.id])), [products]);
  const a = useMemo(() => (refs.length ? analyzeSelection(plan, { planograms, perf: performance, productNames: names, refs, weeks }) : null), [plan, planograms, performance, names, refs, weeks]);
  const kinds = useMemo(() => [...new Set((plan.gondolas || []).map((g) => g.kind || "gondola"))], [plan.gondolas]);
  const gOpts = (plan.gondolas || []).map((g) => ({ id: g.id, label: g.label || KIND_LABEL[g.kind] || "Gondola", two: isDoubleSided(g) }));
  const gsel = gid || gOpts[0]?.id || "";
  const gTwo = gOpts.find((g) => g.id === gsel)?.two;
  const download = () => { const blob = new Blob([analysisToCsv(a)], { type: "text/csv" }); const url = URL.createObjectURL(blob); const el = document.createElement("a"); el.href = url; el.download = `${plan.name || "floor-plan"}-selection.csv`; el.click(); URL.revokeObjectURL(url); };
  const t = a?.ok ? a.totals : null;
  const maxSec = a?.ok ? Math.max(1, ...a.sections.map((s) => s.salesPerFt)) : 1;
  return (
    <div className="bg-white border border-sky-200 rounded-lg p-3 space-y-2" data-testid="analysis-panel">
      <div className="flex items-center justify-between"><h4 className="font-bold text-slate-800 text-sm">Analyze a selection</h4><button className={btnCls + " !py-0.5"} onClick={onDone}>Done</button></div>
      <p className="text-[11px] text-slate-500">Click sections on the drawing, shift-click to pick a run along a side, shift-drag to draw a box. Or add by choice:</p>
      <div className="grid grid-cols-[1fr_auto] gap-1.5 items-center text-xs">
        <select className={inputCls + " !py-0.5 !text-xs"} value={gsel} onChange={(e) => setGid(e.target.value)}>{gOpts.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}</select>
        <div className="flex gap-1">
          {gTwo ? (<><button className={btnCls + " !py-0.5"} onClick={() => select.add(refsForGondola(plan, gsel, "A"))}>Side A</button><button className={btnCls + " !py-0.5"} onClick={() => select.add(refsForGondola(plan, gsel, "B"))}>Side B</button></>) : null}
          <button className={btnCls + " !py-0.5"} onClick={() => select.add(refsForGondola(plan, gsel, "both"))}>{gTwo ? "Both" : "Add"}</button>
          <button className={btnCls + " !py-0.5"} title="This gondola and the gondolas facing it across the aisle" onClick={() => select.add(refsForAisle(plan, gsel))}>Aisle</button>
        </div>
        <select className={inputCls + " !py-0.5 !text-xs"} value={kind} onChange={(e) => setKind(e.target.value)}><option value="">All of one type…</option>{kinds.map((k) => <option key={k} value={k}>{KIND_LABEL[k] || k}</option>)}</select>
        <button className={btnCls + " !py-0.5"} disabled={!kind} onClick={() => select.add(refsForKind(plan, kind))}>Add</button>
        <select className={inputCls + " !py-0.5 !text-xs"} value={blk} onChange={(e) => setBlk(e.target.value)}><option value="">A category block…</option>{(plan.blocks || []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
        <button className={btnCls + " !py-0.5"} disabled={!blk} onClick={() => select.add(refsForBlock(plan, blk))}>Add</button>
      </div>
      <div className="flex items-center gap-2 text-xs">
        <span className="text-slate-600"><b>{refs.length}</b> section{refs.length === 1 ? "" : "s"} selected</span>
        <button className="underline text-slate-500 disabled:opacity-40" disabled={!refs.length} onClick={select.clear}>Clear</button>
        <span className="ml-auto text-slate-500">Last</span>
        <select className="border border-slate-300 rounded px-1 py-0.5 text-xs" value={weeks} onChange={(e) => setWeeks(Number(e.target.value))}>{[4, 13, 26, 52].map((w) => <option key={w} value={w}>{w} weeks</option>)}</select>
      </div>
      {!refs.length && <p className="text-xs text-slate-500">Nothing selected yet.</p>}
      {a && !a.ok && <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded p-2">{a.error === "no_store" ? "This floor plan isn't linked to a store." : "There is no sales data for this store yet."}</p>}
      {t && (
        <>
          <p className="text-[10px] text-slate-400">Weeks ending {a.window.cur.start} to {a.window.cur.end}, compared with the {a.window.weeks} weeks before. Feet are as placed on the floor plan. A planogram counts only from its event date: a block whose planogram went in recently is scaled to the full period, and shown as too new to judge when fewer than 4 weeks count.</p>
          <div className="grid grid-cols-3 gap-1.5 text-center">
            {[["Sales", money(t.sales), `${trendTxt(t.trendPct)} vs before`], ["Profit", money(t.profit), `${num1(t.marginPct)}% margin`], ["Space", fmtFt(t.feet * 12), `${num1(t.shareOfSpace * 100)}% of the plan`], ["Sales / ft", money(t.salesPerFt), `plan ${money(a.planSalesPerFt)}`], ["Profit / ft", money(t.profitPerFt), ""], ["Index", t.index == null ? "–" : num1(t.index * 100), "100 = plan average"]].map(([l, v, sub]) => (
              <div key={l} className="border border-slate-200 rounded p-1.5"><div className="text-[10px] uppercase text-slate-400">{l}</div><div className="text-sm font-bold text-slate-800">{v}</div><div className="text-[10px] text-slate-500">{sub}</div></div>))}
          </div>
          {a.emptyFeet > 0 && <p className="text-[11px] text-amber-700">{fmtFt(a.emptyFeet * 12)} of the selection has no planogram on it.</p>}
          {a.estimate && <p className="text-[11px] text-amber-700">Some figures are estimates: a planogram's sections don't line up with the physical sections, or its width differs from the floor plan, so its sales are shared by width.</p>}
          {a.unknownPlacements > 0 && <p className="text-[11px] text-amber-700">{a.unknownPlacements} placement{a.unknownPlacements === 1 ? " has" : "s have"} no planogram in the library, so no products.</p>}
          {a.placements.length > 0 && (
            <div className="overflow-auto max-h-48"><table className="w-full text-[11px]"><thead><tr className="text-left text-slate-400"><th className="font-semibold">Planogram</th><th className="text-right font-semibold">Feet</th><th className="text-right font-semibold">Sales</th><th className="text-right font-semibold">$/ft</th><th className="text-right font-semibold">Index</th><th className="text-right font-semibold">Trend</th></tr></thead>
              <tbody>{a.placements.map((p) => (<tr key={p.placementId} className="border-t border-slate-100"><td className="py-0.5 pr-1 truncate max-w-[9rem]" title={`${p.name} · ${p.blockName}`}>{p.name || p.blockName}{p.partial ? <span className={p.tooNew ? "text-sky-700" : "text-slate-400"} title={`This planogram went in ${p.eventDate}, so only ${p.weeksOnShelf} of the ${a.window.weeks} weeks count${p.tooNew ? ". That is too few to judge it yet." : ". Its sales are scaled to the full period."}`}> new · {p.weeksOnShelf} wk</span> : null}{p.estimate ? <span className="text-amber-600" title="Estimate"> ~</span> : null}</td><td className="text-right">{num1(p.feet)}</td><td className="text-right">{money(p.sales)}</td><td className="text-right">{money(p.salesPerFt)}</td><td className="text-right">{p.index == null ? "–" : num1(p.index * 100)}</td><td className="text-right">{trendTxt(p.trendPct)}</td></tr>))}</tbody></table></div>)}
          {a.sections.length > 1 && (
            <div><div className="text-[10px] font-semibold uppercase text-slate-400 mb-0.5">Sales per foot, section by section</div>
              <div className="space-y-0.5 max-h-40 overflow-auto">{a.sections.map((s) => (<div key={s.key} className="flex items-center gap-1.5 text-[10px]"><span className="w-24 truncate text-slate-500" title={`${s.label}${s.side ? ` side ${s.side}` : ""} section ${s.idx + 1}`}>{s.label}{s.side ? ` ${s.side}` : ""} · {s.idx + 1}</span><div className="flex-1 bg-slate-100 rounded h-2.5"><div className="h-2.5 rounded bg-sky-500" style={{ width: `${Math.max(1, (s.salesPerFt / maxSec) * 100)}%` }} /></div><span className="w-12 text-right text-slate-600">{money(s.salesPerFt)}</span></div>))}</div></div>)}
          {(a.best.length > 0 || a.noSales.length > 0) && (
            <div className="grid grid-cols-2 gap-2 text-[11px]">
              <div><div className="font-semibold text-slate-500">Best sellers</div>{a.best.map((p) => <div key={p.productId} className="flex justify-between gap-1"><span className="truncate">{p.name}</span><span className="text-slate-500">{money(p.sales)}</span></div>)}</div>
              <div><div className="font-semibold text-slate-500">Slowest</div>{a.worst.map((p) => <div key={p.productId} className="flex justify-between gap-1"><span className="truncate">{p.name}</span><span className="text-slate-500">{money(p.sales)}</span></div>)}</div>
              {a.noSales.length > 0 && <div className="col-span-2"><div className="font-semibold text-amber-700">No sales in this period ({a.noSales.length})</div><div className="text-slate-600">{a.noSales.slice(0, 12).map((p) => p.name).join(", ")}{a.noSales.length > 12 ? ", …" : ""}</div></div>}
            </div>)}
          <button className={btnCls + " !py-0.5"} onClick={download}><Download size={11} /> Download table (CSV)</button>
          <p className="text-[10px] text-slate-400">A product's sales are shared across every place it sits on this floor plan, so nothing is counted twice. Index compares sales per foot with the average for the products on this plan.</p>
        </>)}
    </div>
  );
}

// Space against sales for the whole floor plan, by category block, and this store against stores of the same format.
const CALL_TXT = { under: ["Under-spaced", "bg-green-100 text-green-800"], over: ["Over-spaced", "bg-amber-100 text-amber-800"], ok: ["In balance", "bg-slate-100 text-slate-600"], no_data: ["No planogram", "bg-slate-100 text-slate-400"], too_new: ["Too new to judge", "bg-sky-100 text-sky-800"] };
function ReportDialog({ plan, planograms, performance, products, productSchema, stores, weeks, setWeeks }) {
  const [tab, setTab] = useState("space");
  const [sameRetailer, setSameRetailer] = useState(false);
  const names = useMemo(() => new Map((products || []).map((p) => [p.id, p.name || p.description || p.upc || p.id])), [products]);
  const catField = useMemo(() => (productSchema || []).find((f) => String(f.label).trim().toLowerCase() === "category")?.id, [productSchema]);
  const catOf = useMemo(() => { const m = new Map((products || []).map((p) => [p.id, (catField && p.attributes?.[catField]) || ""])); return (pid) => m.get(pid) || ""; }, [products, catField]);
  const a = useMemo(() => { const all = gondolaRuns(plan).flatMap((g) => g.sections.map((_, i) => ({ gondolaId: g.id, idx: i }))); return analyzeSelection(plan, { planograms, perf: performance, productNames: names, refs: all, weeks }); }, [plan, planograms, performance, names, weeks]);
  const rep = useMemo(() => (a?.ok ? spaceReport(plan, a) : null), [plan, a]);
  const fc = useMemo(() => (a?.ok ? formatCompare(plan, { stores, perf: performance, win: a.window, categoryOf: catOf, spaceRows: rep?.rows || [], sameRetailer }) : null), [plan, a, stores, performance, catOf, rep, sameRetailer]);
  const save = (text, name) => { const blob = new Blob([text], { type: "text/csv" }); const url = URL.createObjectURL(blob); const el = document.createElement("a"); el.href = url; el.download = `${plan.name || "floor-plan"}-${name}.csv`; el.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
  if (!plan.storeId) return <p className="text-sm text-slate-600">Link this floor plan to a store first. The report uses that store's sales.</p>;
  if (!a?.ok) return <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded p-2">There is no sales data for this store yet.</p>;
  const pct = (x) => (x == null ? "–" : `${num1(x * 100)}%`);
  return (
    <div className="space-y-3" data-testid="report-dialog">
      <div className="flex items-center gap-2 text-xs flex-wrap">
        <button className={`${btnCls} ${tab === "space" ? "!bg-sky-50 !border-sky-400" : ""}`} onClick={() => setTab("space")}>Space against sales</button>
        <button className={`${btnCls} ${tab === "format" ? "!bg-sky-50 !border-sky-400" : ""}`} onClick={() => setTab("format")}>Against the same format</button>
        <span className="ml-auto text-slate-500">Last</span>
        <select className="border border-slate-300 rounded px-1 py-0.5 text-xs" value={weeks} onChange={(e) => setWeeks(Number(e.target.value))}>{[4, 13, 26, 52].map((w) => <option key={w} value={w}>{w} weeks</option>)}</select>
      </div>
      <p className="text-[11px] text-slate-400">Weeks ending {a.window.cur.start} to {a.window.cur.end}, compared with the {a.window.weeks} weeks before. Feet are as placed on the floor plan.</p>
      {tab === "space" && rep && (
        <>
          <p className="text-xs text-slate-600">Index is a block's share of sales divided by its share of space, times 100. At {rep.limits.under} or more it earns more than the space it has; at {rep.limits.over} or less it holds more space than it earns. "Feet to match" shows where the same total would put each block if space followed sales. It is a guide for a conversation, not a recommendation: it ignores fixtures, adjacency and what a block is for.</p>
          {(rep.underspaced.length > 0 || rep.overspaced.length > 0) && (
            <div className="grid sm:grid-cols-2 gap-2 text-xs">
              <div className="border border-green-200 bg-green-50 rounded p-2"><div className="font-semibold text-green-800">Under-spaced</div>{rep.underspaced.length ? rep.underspaced.map((r) => <div key={r.name} className="flex justify-between"><span>{r.name}</span><span>index {Math.round(r.index)} · +{num1(r.balanceFt)} ft</span></div>) : <div className="text-slate-500">None</div>}</div>
              <div className="border border-amber-200 bg-amber-50 rounded p-2"><div className="font-semibold text-amber-800">Over-spaced</div>{rep.overspaced.length ? rep.overspaced.map((r) => <div key={r.name} className="flex justify-between"><span>{r.name}</span><span>index {Math.round(r.index)} · {num1(r.balanceFt)} ft</span></div>) : <div className="text-slate-500">None</div>}</div>
            </div>)}
          <div className="overflow-auto"><table className="w-full text-xs"><thead><tr className="text-left text-slate-400">{["Category block", "Feet", "% space", "Sales", "% sales", "Index", "", "Feet to match", "Sales / ft", "Margin", "Trend"].map((h, i) => <th key={i} className={`font-semibold pb-1 ${i > 0 && i !== 6 ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
            <tbody>{rep.rows.map((r) => (<tr key={r.name} className="border-t border-slate-100">
              <td className="py-1 pr-2 font-medium">{r.name}{r.blocks > 1 ? <span className="text-slate-400 font-normal"> ({r.blocks} blocks)</span> : null}{r.partial ? <span className={r.tooNew ? "text-sky-700" : "text-slate-400"} title={`A planogram in this block went in recently (${r.newestDate}); only ${r.weeksOnShelf} of ${a.window.weeks} weeks count, scaled to the full period.`}> new · {r.weeksOnShelf} wk</span> : null}{r.estimate ? <span className="text-amber-700" title="Part of this is an estimate: planogram sections do not line up with the physical sections"> ~</span> : null}</td>
              <td className="text-right">{num1(r.feet)}</td><td className="text-right">{pct(r.shareSpace)}</td><td className="text-right">{money(r.sales)}</td><td className="text-right">{pct(r.shareSales)}</td>
              <td className="text-right font-semibold">{r.index == null ? "–" : Math.round(r.index)}</td>
              <td className="pl-2"><span className={`px-1.5 py-0.5 rounded text-[10px] ${CALL_TXT[r.call][1]}`}>{CALL_TXT[r.call][0]}</span></td>
              <td className="text-right">{r.balanceFt == null ? "–" : `${r.balanceFt > 0 ? "+" : ""}${num1(r.balanceFt)}`}</td><td className="text-right">{money(r.salesPerFt)}</td><td className="text-right">{num1(r.marginPct)}%</td><td className="text-right">{trendTxt(r.trendPct)}</td>
            </tr>))}</tbody>
            <tfoot><tr className="border-t border-slate-300 font-semibold"><td className="py-1">Total</td><td className="text-right">{num1(rep.totalFeet)}</td><td /><td className="text-right">{money(rep.totalSales)}</td><td colSpan={7} /></tr></tfoot></table></div>
          <button className={btnCls + " !py-0.5"} onClick={() => save(spaceReportToCsv(rep), "space-report")}><Download size={11} /> Download table (CSV)</button>
        </>)}
      {tab === "format" && fc && (
        <>
          {!fc.ok && (
            <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded p-2">{fc.error === "no_format" ? `${fc.store?.name || "This store"} has no format set in the Store Library, so there is nothing to compare it with.` : fc.error === "few_peers" ? `Only ${fc.peers} other ${fc.store.format} store${fc.peers === 1 ? " has" : "s have"} sales in these weeks. A comparison needs at least ${fc.minPeers}.` : fc.error === "no_store" ? "This floor plan's store is not in the Store Library." : "There is no sales data for this store in these weeks."}</p>)}
          {fc.ok && (
            <>
              <div className="flex items-center gap-3 text-xs flex-wrap"><span className="text-slate-600"><b>{fc.store.name}</b> against the average of <b>{fc.peers}</b> other {fc.format} stores that sold in these weeks.</span>
                {(stores || []).some((s) => s.retailer) && <label className="flex items-center gap-1 text-slate-500"><input type="checkbox" checked={sameRetailer} onChange={(e) => setSameRetailer(e.target.checked)} /> Same banner only</label>}</div>
              <p className="text-xs text-slate-600">Each store's sales are split by category, so size does not matter: it shows how much of its business each category is here compared with stores like it. A category well below its peers may be under-ranged or under-spaced; well above may be a local strength. It does not say why.</p>
              <div className="overflow-auto"><table className="w-full text-xs"><thead><tr className="text-left text-slate-400">{["Category", "Sales", "% of this store", "% format average", "Difference", "", "% of space", "Feet"].map((h, i) => <th key={i} className={`font-semibold pb-1 ${i > 0 && i !== 5 ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
                <tbody>{fc.rows.map((r) => { const d = r.diffPts; const w = Math.min(50, Math.abs(d) * 2.5); return (<tr key={r.category} className="border-t border-slate-100">
                  <td className="py-1 pr-2 font-medium">{r.category}</td><td className="text-right">{money(r.sales)}</td><td className="text-right">{pct(r.shareSales)}</td><td className="text-right">{pct(r.formatShare)}</td>
                  <td className={`text-right font-semibold ${d > 1 ? "text-green-700" : d < -1 ? "text-red-700" : "text-slate-500"}`}>{d > 0 ? "+" : ""}{num1(d)} pts</td>
                  <td className="w-28 px-2"><div className="relative h-2 bg-slate-100 rounded"><div className="absolute top-0 bottom-0 w-px bg-slate-400 left-1/2" /><div className={`absolute top-0 bottom-0 rounded ${d >= 0 ? "bg-green-500" : "bg-red-500"}`} style={d >= 0 ? { left: "50%", width: `${w}%` } : { right: "50%", width: `${w}%` }} /></div></td>
                  <td className="text-right">{pct(r.shareSpace)}</td><td className="text-right">{r.feet == null ? "–" : num1(r.feet)}</td></tr>); })}</tbody></table></div>
              <button className={btnCls + " !py-0.5"} onClick={() => save(formatCompareToCsv(fc), "format-compare")}><Download size={11} /> Download table (CSV)</button>
            </>)}
        </>)}
    </div>
  );
}

// Floor plan against the planogram library: which planograms are linked, what changed, and what needs resizing (the list that feeds reset drafting).
function PlanogramLinkPanel({ plan, link, canEdit, apply, onPick }) {
  const [open, setOpen] = useState(true);
  if (!link.total) return null;
  const resized = link.counts.planogram_resized || 0;
  const flags = link.issues.filter((i) => i.type !== "to_be_drafted");
  const csv = () => {
    const rows = [["Block", "Planogram", "Now (ft)", "Needs (ft)", "Reason", "Size exists", "Nearest library size"]].concat(link.resize.map((r) => [r.blockName, r.planogramName, (r.fromIn / 12).toFixed(2), (r.toIn / 12).toFixed(2), r.reason === "block_longer" ? "block longer" : "block shorter", r.toBeDrafted ? "no, to be drafted" : "yes", r.options[0] ? `${r.options[0].name} (${(r.options[0].widthIn / 12).toFixed(2)} ft)` : ""]));
    const text = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" })); a.download = `${(plan.name || "floor-plan").replace(/\W+/g, "-")}-planograms-to-resize.csv`; a.click();
  };
  return (
    <div className="bg-white border border-slate-200 rounded-lg p-3 no-print">
      <button className="w-full flex items-center justify-between font-bold text-slate-800 text-sm" onClick={() => setOpen(!open)}>
        <span>Planograms <span className="font-normal text-slate-500">· {link.linked} of {link.total} linked{flags.length ? ` · ${flags.length} to look at` : ""}{link.resize.length ? ` · ${link.resize.length} to resize` : ""}</span></span>
        {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
      </button>
      {open && (
        <div className="mt-2 space-y-2 text-xs">
          {canEdit && resized > 0 && <button className={btnCls} onClick={() => apply({ ok: true, plan: syncPlacementsFromLibrary(plan, link.library).plan })}><RefreshCw size={12} /> Update {resized} from the library</button>}
          {flags.length === 0 && link.resize.length === 0 && <div className="text-slate-500">Every planogram on this plan is linked, the right size and ready.</div>}
          {flags.slice(0, 12).map((i, k) => (
            <div key={k} className="text-amber-900 bg-amber-50 border border-amber-200 rounded px-1.5 py-1">
              <button className="font-semibold underline" onClick={() => onPick(i.blockId)}>{(plan.blocks.find((b) => b.id === i.blockId) || {}).name || "Block"}</button>{i.name ? ` · ${i.name}` : ""}: {describeLinkIssue(i)}
            </div>
          ))}
          {flags.length > 12 && <div className="text-slate-400">and {flags.length - 12} more</div>}
          {link.resize.length > 0 && (
            <div>
              <div className="font-semibold text-slate-700 mb-1">Planograms that need resizing</div>
              <table className="w-full"><tbody>
                {link.resize.map((r) => (
                  <tr key={r.placementId} className="border-t border-slate-100 align-top">
                    <td className="py-0.5 pr-2"><button className="underline" onClick={() => onPick(r.blockId)}>{r.blockName}</button></td>
                    <td className="pr-2 text-slate-500">{fmtFt(r.fromIn)} → {fmtFt(r.toIn)}</td>
                    <td className={r.toBeDrafted ? "text-amber-700" : "text-emerald-700"}>{r.toBeDrafted ? "to be drafted" : "size exists"}</td>
                  </tr>
                ))}
              </tbody></table>
              <button className={btnCls + " mt-1"} onClick={csv}><Download size={12} /> Download the list</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function BlockDetail({ adjRules = [], adjGroups = {}, plan, block, stat, planograms, link, canEdit, apply, onDeleted }) {
  const [search, setSearch] = useState("");
  const [manual, setManual] = useState({ name: "", ft: "" });
  const pls = (plan.placements || []).filter((p) => p.blockId === block.id);
  const lib = useMemo(() => link?.library || [], [link]);
  const linkByPl = useMemo(() => Object.fromEntries((link?.links || []).map((l) => [l.placementId, l])), [link]);
  const doorIssues = (link?.doors || []).filter((d) => d.blockId === block.id);
  const resize = (link?.resize || []).find((r) => r.blockId === block.id);
  const neighbours = useMemo(() => neighboursOfBlock(plan, block.id, adjRules, adjGroups), [plan, block.id, adjRules, adjGroups]);
  const wanted = useMemo(() => { const have = new Set(neighbours.map((n) => n.name.toLowerCase())); return wantedNeighbours(adjRules, adjGroups, block.name).filter((w) => !have.has(w.category.toLowerCase())); }, [neighbours, adjRules, adjGroups, block.name]);
  const q = (search || block.name).toLowerCase();
  const matches = lib.filter((p) => `${p.name} ${p.category}`.toLowerCase().includes(q)).slice(0, 12);
  return (
    <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-2">
      <div className="flex items-center gap-2"><span className="w-3 h-3 rounded-sm" style={{ background: block.color }} />
        <input className={inputCls + " !font-bold"} value={block.name} disabled={!canEdit} onChange={(e) => apply(updateBlock(plan, block.id, { name: e.target.value }))} />
        {canEdit && <button className="text-slate-400 hover:text-red-600" title="Delete block" onClick={() => { if (window.confirm(`Delete ${block.name}? Its planograms are taken off the plan; the sections become free.`)) { apply(deleteBlock(plan, block.id)); onDeleted(); } }}><Trash2 size={14} /></button>}
      </div>
      <div className="grid grid-cols-3 gap-2">
        <div><label className={labelCls}>Level</label><select className={inputCls} value={block.level} disabled={!canEdit} onChange={(e) => apply(updateBlock(plan, block.id, { level: e.target.value }))}>{BLOCK_LEVELS.map((l) => <option key={l} value={l}>{l === "category" ? "Category" : "Department"}</option>)}</select></div>
        <div><label className={labelCls}>Role</label><select className={inputCls} value={block.role || ""} disabled={!canEdit} onChange={(e) => apply(updateBlock(plan, block.id, { role: e.target.value || undefined }))}><option value="">None</option>{ROLE_TAGS.map((r) => <option key={r} value={r}>{r}</option>)}</select></div>
        <div><label className={labelCls}>Colour</label><input type="color" className="w-full h-8 border border-slate-300 rounded" value={block.color || "#64748b"} disabled={!canEdit} onChange={(e) => apply(updateBlock(plan, block.id, { color: e.target.value }))} /></div>
      </div>
      <div className="text-xs text-slate-600">{stat ? `${fmtFt(stat.lengthIn)} (${stat.sectionCount} sections) · planograms ${fmtFt(stat.planogramIn)} · ` : ""}{stat?.overflowIn > 0.01 ? <span className="text-red-600">over by {fmtFt(stat.overflowIn)}</span> : <span>{fmtFt(stat?.leftoverIn || 0)} left</span>}</div>
      {(neighbours.length > 0 || wanted.length > 0) && (
        <div className="text-[11px] space-y-0.5">
          <label className={labelCls}>Next to this block</label>
          {neighbours.map((n) => (
            <div key={n.blockId + n.scope} className={n.verdict === "against" ? "text-red-700" : n.verdict === "good" ? "text-green-700" : "text-slate-500"}>
              {n.verdict === "against" ? "✕" : n.verdict === "good" ? "✓" : "•"} {n.name} <span className="text-slate-400">({n.scope.replace("_", " ")})</span>{n.verdict === "no_rule" && " · no rule"}{n.note && ` · ${n.note}`}
            </div>))}
          {wanted.length > 0 && <div className="text-slate-500">Would like nearby: {wanted.map((w) => w.category).join(", ")}</div>}
        </div>
      )}
      <div>
        <label className={labelCls}>Planograms on this block, left to right</label>
        {pls.map((p, i) => (
          <div key={p.id} className="flex items-center gap-1.5 text-xs py-0.5">
            <span className="flex-1 truncate">{p.name || "Planogram"}{p.exists === false && <span className="ml-1 text-amber-700">to be drafted</span>}<PlanogramBadge l={linkByPl[p.id]} /></span>
            <input type="number" step="0.5" className={inputCls + " !w-16 !py-0.5 !text-xs"} value={Math.round((p.widthIn / 12) * 100) / 100} disabled={!canEdit} onChange={(e) => apply(updatePlacement(plan, p.id, { widthIn: Number(e.target.value) * 12 }))} /> <span className="text-slate-400">ft</span>
            {canEdit && <><button disabled={i === 0} className="text-slate-400 hover:text-slate-700 disabled:opacity-30" onClick={() => apply(movePlacement(plan, p.id, -1))}><ChevronUp size={13} /></button><button disabled={i === pls.length - 1} className="text-slate-400 hover:text-slate-700 disabled:opacity-30" onClick={() => apply(movePlacement(plan, p.id, 1))}><ChevronDown size={13} /></button><button className="text-slate-400 hover:text-red-600" onClick={() => apply(unplacePlanogram(plan, p.id))}><X size={13} /></button></>}
          </div>
        ))}
        {!pls.length && <div className="text-xs text-slate-400">None yet.</div>}
        {pls.map((p) => { const l = linkByPl[p.id]; return l && l.issues.filter((i) => i.type !== "to_be_drafted").length ? (
          <div key={p.id} className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-1.5 py-1 mt-1">
            <b>{p.name || "Planogram"}</b>: {l.issues.filter((i) => i.type !== "to_be_drafted").map((i) => describeLinkIssue(i)).join(" ")}
            {canEdit && l.issues.some((i) => i.type === "planogram_resized") && <button className="ml-2 underline" onClick={() => apply({ ok: true, plan: syncPlacementsFromLibrary(plan, link.library, p.id).plan })}>Update from library</button>}
          </div>) : null; })}
        {doorIssues.map((d, i) => <div key={i} className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-1.5 py-1 mt-1">{describeLinkIssue(d)}</div>)}
        {resize && (
          <div className="text-[11px] text-slate-700 bg-slate-50 border border-slate-200 rounded px-1.5 py-1 mt-1">
            {resize.reason === "block_longer" ? `The block is ${fmtFt(stat?.lengthIn || 0)}, longer than its planogram.` : `The planograms are ${fmtFt(stat?.overflowIn || 0)} wider than the block.`} The planogram needs to go from {fmtFt(resize.fromIn)} to {fmtFt(resize.toIn)}.{" "}
            {resize.toBeDrafted ? <span className="text-amber-700">No planogram of that size exists yet; this will be a request to draft one.</span> : <span>A planogram of that size exists.</span>}
            {canEdit && resize.options.slice(0, 3).map((o) => <button key={o.id} className="ml-2 underline" onClick={() => apply(replacePlacementPlanogram(plan, resize.placementId, o))}>Use {o.name} ({fmtFt(o.widthIn)})</button>)}
          </div>
        )}
      </div>
      {canEdit && (
        <div className="border-t border-slate-100 pt-2 space-y-1.5">
          <label className={labelCls}>Add a planogram from your library</label>
          <input className={inputCls} placeholder={`Search (showing matches for "${block.name}")`} value={search} onChange={(e) => setSearch(e.target.value)} />
          <div className="max-h-32 overflow-auto">
            {matches.map((p) => <button key={p.id} className="w-full text-left text-xs px-1.5 py-1 hover:bg-slate-50 rounded flex justify-between gap-2" onClick={() => apply(addPlacement(plan, { blockId: block.id, planogramId: p.id, name: p.name, widthIn: p.widthIn, sectionWidthsIn: p.sectionWidthsIn }))}><span className="truncate">{p.name} <span className="text-slate-400">{p.status}</span></span><span className="text-slate-500 shrink-0">{fmtFt(p.widthIn)}{p.doors > 1 && block && ` · ${p.doors} sections`}</span></button>)}
            {!matches.length && <div className="text-xs text-slate-400 px-1.5">{lib.length ? "No planogram matches." : "No planograms are available to you yet."}</div>}
          </div>
          <label className={labelCls}>Or add a size to be drafted</label>
          <div className="flex gap-1.5">
            <input className={inputCls} placeholder="Name" value={manual.name} onChange={(e) => setManual({ ...manual, name: e.target.value })} />
            <input type="number" step="0.5" className={inputCls + " !w-20"} placeholder="ft" value={manual.ft} onChange={(e) => setManual({ ...manual, ft: e.target.value })} />
            <button className={btnCls} disabled={!(Number(manual.ft) > 0)} onClick={() => { if (apply(addPlacement(plan, { blockId: block.id, name: manual.name || `${block.name} ${manual.ft} ft`, widthIn: Number(manual.ft) * 12, exists: false }))) setManual({ name: "", ft: "" }); }}>Add</button>
          </div>
        </div>
      )}
    </div>
  );
}

// Everything for editing one gondola: lock, turn, sides, sections, replicate, size and position. Used in the Gondolas panel and in the Edit gondola dialog.
function GondolaEditor({ plan, apply, g, fixtures = [], onSaveFixture }) {
  const [repOpen, setRepOpen] = useState(false);
  const [capOpen, setCapOpen] = useState(false);
  const [cap, setCap] = useState({ end: "far", width: 48, depth: 24 });
  const [rep, setRep] = useState({ copies: 3, direction: "right", gapFt: 6 });
  return (
    <div className="mt-1 space-y-1.5">
      <div className="flex items-center gap-1.5 flex-wrap">
        <button className={btnCls + " !py-0.5 " + (g.locked ? "!bg-amber-50 !border-amber-400" : "")} title={g.locked ? "Unlock so it can be moved, turned or resized" : "Lock so it can't be moved, turned or resized"} onClick={() => apply(setGondolaLocked(plan, g.id, !g.locked))}>{g.locked ? <Lock size={11} /> : <Unlock size={11} />} {g.locked ? "Locked" : "Lock"}</button>
        <button className={btnCls + " !py-0.5"} disabled={g.locked} title="Quarter turn, staying in place" onClick={() => apply(rotateGondola(plan, g.id))}><RotateCw size={11} /> Turn</button>
        <button className={btnCls + " !py-0.5 " + (isDoubleSided(g) ? "!bg-sky-50 !border-sky-300" : "")} disabled={g.locked} title="Shelving on both sides of the gondola. Each side has its own sections and category blocks." onClick={() => apply(setGondolaSides(plan, g.id, !isDoubleSided(g)))}>{isDoubleSided(g) ? "Two sides" : "One side"}</button>
        <button className={btnCls + " !py-0.5 " + (capOpen ? "!bg-sky-50 !border-sky-300" : "")} title="Add an end cap across one or both ends" onClick={() => setCapOpen(!capOpen)}><Plus size={11} /> End cap</button>
        <button className={btnCls + " !py-0.5"} disabled={g.locked} title="Add a section at the far end of side A" onClick={() => apply(addSectionsToGondola(plan, g.id, { count: 1, widthIn: g.sections[g.sections.length - 1]?.widthIn || 48 }))}><Plus size={11} /> Section</button>
        <button className={btnCls + " !py-0.5"} disabled={g.locked || g.sections.length < 2} title="Remove the last section" onClick={() => apply(removeSectionsFromGondola(plan, g.id, 1))}><Trash2 size={11} /> Section</button>
        <button className={btnCls + " !py-0.5 " + (repOpen ? "!bg-sky-50 !border-sky-300" : "")} title="Make copies in a row, with a gap between them" onClick={() => setRepOpen(!repOpen)}><Copy size={11} /> Replicate</button>
        <button className={btnCls + " !py-0.5"} title="Save this gondola's type, sections, depth, height and sides as a library fixture" onClick={() => { const name = window.prompt("Name for the library fixture", g.label || "Fixture"); if (name) onSaveFixture?.(fixtureFromGondola(g, name)); }}>Save as fixture</button>
        {capOpen && (
          <div className="w-full flex items-end gap-1.5 flex-wrap bg-sky-50 border border-sky-200 rounded p-1.5" data-testid="endcap-form">
            <label className="text-[10px] text-slate-500">Which end<select className="border border-slate-300 rounded px-1 py-0.5 text-xs block" value={cap.end} onChange={(e) => setCap({ ...cap, end: e.target.value })}><option value="far">Far end</option><option value="near">Near end</option><option value="both">Both ends</option></select></label>
            <label className="text-[10px] text-slate-500">Width across (in)<input type="number" min="6" className="w-16 border border-slate-300 rounded px-1 py-0.5 text-xs block" value={cap.width} onChange={(e) => setCap({ ...cap, width: e.target.value })} /></label>
            <label className="text-[10px] text-slate-500">Depth (in)<input type="number" min="6" className="w-16 border border-slate-300 rounded px-1 py-0.5 text-xs block" value={cap.depth} onChange={(e) => setCap({ ...cap, depth: e.target.value })} /></label>
            <button className={btnCls + " !py-0.5"} onClick={() => { const r = addEndCap(plan, g.id, { end: cap.end, widthIn: Number(cap.width), depthIn: Number(cap.depth) }); apply(r); if (r.ok) setCapOpen(false); }}>Add end cap</button>
            <span className="text-[10px] text-slate-500 w-full">Centred across the gondola's width. On a turned gondola the cap turns with it. The far end is the end the sections count toward.</span>
          </div>
        )}
        {repOpen && (
          <div className="w-full flex items-end gap-1.5 flex-wrap bg-sky-50 border border-sky-200 rounded p-1.5" data-testid="replicate-form">
            <label className="text-[10px] text-slate-500">Copies<input type="number" min="1" max="50" className="w-14 border border-slate-300 rounded px-1 py-0.5 text-xs block" value={rep.copies} onChange={(e) => setRep({ ...rep, copies: e.target.value })} /></label>
            <label className="text-[10px] text-slate-500">Direction<select className="border border-slate-300 rounded px-1 py-0.5 text-xs block" value={rep.direction} onChange={(e) => setRep({ ...rep, direction: e.target.value })}><option value="right">To the right</option><option value="left">To the left</option><option value="up">Up</option><option value="down">Down</option></select></label>
            <label className="text-[10px] text-slate-500">Gap (ft), aisle<input type="number" step="0.5" min="0" className="w-16 border border-slate-300 rounded px-1 py-0.5 text-xs block" value={rep.gapFt} onChange={(e) => setRep({ ...rep, gapFt: e.target.value })} /></label>
            <button className={btnCls + " !py-0.5"} onClick={() => { const r = replicateGondola(plan, g.id, { copies: rep.copies, direction: rep.direction, gapIn: Number(rep.gapFt) * 12 }); apply(r); if (r.ok) setRepOpen(false); }}>Make copies</button>
            <span className="text-[10px] text-slate-500 w-full">Copies keep the type, sections, depth, height and sides. They start unlocked and empty (no blocks or planograms).</span>
          </div>
        )}
        {g.locked && <span className="text-[10px] text-amber-700">Locked: position, direction and size are fixed.</span>}
        {g.fixtureId && (() => { const e = fixtures.find((x) => x.id === g.fixtureId); const d = fixtureDifferences(g, e); return !d.length ? <span className="text-[10px] text-slate-400">From library: {e.name}</span> : d[0].type === "fixture_missing" ? <span className="text-[10px] text-amber-700">Its library fixture was removed.</span> : (
          <span className="text-[10px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-1.5 py-0.5">Differs from library "{e.name}" ({d.map((x) => ({ sections: "sections", depth: "depth", height: "height", kind: "type", sides: "sides" }[x.type])).join(", ")}) <button className="underline ml-1 disabled:opacity-40" disabled={g.locked} onClick={() => apply(applyFixtureToGondola(plan, g.id, e))}>Update from library</button></span>); })()}
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <input className={inputCls + " !py-0.5 !text-xs col-span-2"} value={g.label} placeholder="Name" onChange={(e) => apply(updateGondola(plan, g.id, { label: e.target.value }))} />
        <select className={inputCls + " !py-0.5 !text-xs"} value={g.kind} onChange={(e) => apply(updateGondola(plan, g.id, { kind: e.target.value }))}>{GONDOLA_KINDS.map((k) => <option key={k.id} value={k.id}>{KIND_LABEL[k.id] || k.label}</option>)}</select>
        <select className={inputCls + " !py-0.5 !text-xs"} value={String(g.angle === 270 ? 90 : g.angle || 0)} disabled={g.locked} title="Direction the gondola runs" onChange={(e) => apply(setGondolaAngle(plan, g.id, e.target.value))}>{ANGLES.map((a) => <option key={a} value={a}>{ANGLE_LABEL[a]}</option>)}</select>
        <label className="text-[10px] text-slate-500">Left edge (ft)<input type="number" step="0.5" disabled={g.locked} className={inputCls + " !py-0.5 !text-xs"} value={Math.round((g.x / 12) * 100) / 100} onChange={(e) => apply(updateGondola(plan, g.id, { x: Number(e.target.value) * 12 }))} /></label>
        <label className="text-[10px] text-slate-500">Depth (in)<input type="number" step="1" disabled={g.locked} className={inputCls + " !py-0.5 !text-xs"} value={g.depthIn || 24} onChange={(e) => apply(updateGondola(plan, g.id, { depthIn: e.target.value }))} /></label>
        <label className="text-[10px] text-slate-500">Height (in)<input type="number" step="1" disabled={g.locked} className={inputCls + " !py-0.5 !text-xs"} value={g.heightIn || 66} onChange={(e) => apply(updateGondola(plan, g.id, { heightIn: e.target.value }))} /></label>
        <label className="text-[10px] text-slate-500">Bottom edge (ft)<input type="number" step="0.5" disabled={g.locked} className={inputCls + " !py-0.5 !text-xs"} value={Math.round((g.y / 12) * 100) / 100} onChange={(e) => apply(updateGondola(plan, g.id, { y: Number(e.target.value) * 12 }))} /></label>
      </div>
      {[["", g.sections, g.id], ...(isDoubleSided(g) ? [["B", g.sectionsB, g.id + "~B"]] : [])].map(([tag, list, runId]) => (
        <div key={runId} className="space-y-1">
          {isDoubleSided(g) && <div className="flex items-center gap-1.5 text-[10px] font-semibold text-slate-500">Side {tag || "A"} <span className="font-normal text-slate-400">{tag ? "far edge" : "near edge"}</span>
            <button className="underline font-normal disabled:opacity-40" disabled={g.locked} onClick={() => apply(addSectionsToGondola(plan, runId, { count: 1, widthIn: list[list.length - 1]?.widthIn || 48 }))}>+ section</button>
            <button className="underline font-normal disabled:opacity-40" disabled={g.locked || list.length < 2} onClick={() => apply(removeSectionsFromGondola(plan, runId, 1))}>− section</button></div>}
          <div className="flex flex-wrap gap-1">{list.map((s, i) => <label key={s.id} className="flex items-center gap-0.5 text-[10px] text-slate-500">{i + 1}<input type="number" disabled={g.locked} className="w-12 border border-slate-300 rounded px-1 py-0.5 text-xs disabled:bg-slate-50" value={Math.round(s.widthIn * 10) / 10} onChange={(e) => apply(setSectionWidth(plan, runId, i, e.target.value))} /></label>)}</div>
        </div>))}
      <div className="text-[10px] text-slate-400">Section widths in inches. A cooler door is a section.</div>
    </div>
  );
}

// Copy a group of gondolas together (a pair of aisles and their end caps), a set-width apart.
function CopySet({ plan, apply, startId }) {
  const [open, setOpen] = useState(false);
  const [ids, setIds] = useState(new Set([startId]));
  const [rep, setRep] = useState({ copies: 1, direction: "right", gapFt: 8 });
  const list = (plan.gondolas || []);
  return (
    <div className="border-t border-slate-100 pt-1.5">
      <button className={btnCls + " !py-0.5 " + (open ? "!bg-sky-50 !border-sky-300" : "")} title="Copy several gondolas together as one set" onClick={() => setOpen(!open)}><Copy size={11} /> Copy several gondolas together</button>
      {open && (
        <div className="mt-1.5 bg-sky-50 border border-sky-200 rounded p-1.5 space-y-1.5" data-testid="copyset-form">
          <div className="max-h-32 overflow-auto grid grid-cols-2 gap-x-2">{list.map((x) => <label key={x.id} className="flex items-center gap-1 text-xs text-slate-700"><input type="checkbox" checked={ids.has(x.id)} onChange={(e) => { const n = new Set(ids); e.target.checked ? n.add(x.id) : n.delete(x.id); setIds(n); }} /><span className="truncate">{x.label || KIND_LABEL[x.kind] || "Gondola"}</span></label>)}</div>
          <div className="flex items-end gap-1.5 flex-wrap">
            <label className="text-[10px] text-slate-500">Copies<input type="number" min="1" max="50" className="w-14 border border-slate-300 rounded px-1 py-0.5 text-xs block" value={rep.copies} onChange={(e) => setRep({ ...rep, copies: e.target.value })} /></label>
            <label className="text-[10px] text-slate-500">Direction<select className="border border-slate-300 rounded px-1 py-0.5 text-xs block" value={rep.direction} onChange={(e) => setRep({ ...rep, direction: e.target.value })}><option value="right">To the right</option><option value="left">To the left</option><option value="up">Up the screen</option><option value="down">Down the screen</option></select></label>
            <label className="text-[10px] text-slate-500">Gap (ft)<input type="number" step="0.5" min="0" className="w-16 border border-slate-300 rounded px-1 py-0.5 text-xs block" value={rep.gapFt} onChange={(e) => setRep({ ...rep, gapFt: e.target.value })} /></label>
            <button className={btnCls + " !py-0.5"} disabled={!ids.size} onClick={() => { const r = replicateGondolaSet(plan, [...ids], { copies: rep.copies, direction: rep.direction, gapIn: Number(rep.gapFt) * 12 }); apply(r); if (r.ok) setOpen(false); }}>Make copies</button>
          </div>
          <span className="text-[10px] text-slate-500">The set is copied as a block: each copy sits one set-width plus the gap from the last. Copies start unlocked and empty.</span>
        </div>)}
    </div>
  );
}

// Pick a gondola and edit it. Starts on the gondola of a section picked on the drawing, if any.
function EditGondolaDialog({ plan, apply, fixtures, onSaveFixture, startId, onClose }) {
  const list = plan.gondolas || [];
  const [id, setId] = useState(startId && list.some((g) => g.id === startId) ? startId : list[0]?.id || "");
  const g = list.find((x) => x.id === id) || list[0];
  if (!g) return <p className="text-xs text-slate-500">This plan has no gondolas yet. Use Add gondola first.</p>;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <select className={inputCls + " !py-1 !text-sm flex-1"} value={g.id} onChange={(e) => setId(e.target.value)}>{list.map((x) => <option key={x.id} value={x.id}>{x.label || KIND_LABEL[x.kind] || "Gondola"} · {KIND_LABEL[x.kind] || x.kind} · {fmtFt(gondolaLengthIn(x))}{x.locked ? " · locked" : ""}</option>)}</select>
        <button className={btnCls + " !text-red-700"} disabled={!!g.locked} title={g.locked ? "Unlock it first" : "Remove this gondola and any blocks on it"} onClick={() => { if (window.confirm("Remove this gondola and any blocks on it?")) { const r = removeGondola(plan, g.id); if (apply(r)) { const rest = list.filter((x) => x.id !== g.id); if (rest.length) setId(rest[0].id); else onClose(); } } }}><Trash2 size={12} /> Delete</button>
      </div>
      <p className="text-[10px] text-slate-400">Tip: right-click a gondola on the drawing to open it here. Lengthen or shorten one by dragging the square handle at its end (use Move gondolas).</p>
      <GondolaEditor key={g.id} plan={plan} apply={apply} g={g} fixtures={fixtures} onSaveFixture={onSaveFixture} />
      <CopySet key={"set" + g.id} plan={plan} apply={apply} startId={g.id} />
    </div>
  );
}

function StoreSizeForm({ plan, onApply }) {
  const st = plan.store;
  const [w, setW] = useState(st ? String(Math.round((st.widthIn / 12) * 100) / 100) : "");
  const [d, setD] = useState(st ? String(Math.round((st.depthIn / 12) * 100) / 100) : "");
  const [x, setX] = useState(st ? String(Math.round((st.x / 12) * 100) / 100) : "");
  const [y, setY] = useState(st ? String(Math.round((st.y / 12) * 100) / 100) : "");
  const num = (v) => (v === "" ? NaN : Number(v));
  const field = (label, v, set, hint) => (<label className="block text-xs text-slate-600">{label}<input type="number" className={inputCls + " mt-0.5"} value={v} onChange={(e) => set(e.target.value)} placeholder={hint} /></label>);
  return (
    <div className="space-y-3 w-96 max-w-full">
      <p className="text-xs text-slate-600">The outside walls as a rectangle, in feet. Width runs left to right on the screen, depth runs up it. Click the entrance on a wall and it faces inward.</p>
      <div className="grid grid-cols-2 gap-2">{field("Width (ft)", w, setW, "200")}{field("Depth (ft)", d, setD, "300")}</div>
      <details className="text-xs text-slate-600"><summary className="cursor-pointer">Position (optional)</summary>
        <div className="grid grid-cols-2 gap-2 mt-2">{field("Left wall at x (ft)", x, setX, "automatic")}{field("Bottom wall at y (ft)", y, setY, "automatic")}</div>
        <p className="mt-1 text-slate-500">Left empty, the outline starts at the bottom left of the fixtures, or at 0,0 on an empty plan.</p>
      </details>
      <div className="flex gap-2 justify-end">
        {st && <button className={btnCls} onClick={() => onApply(setStoreSize(plan, {}))}>Remove outline</button>}
        <button className={btnPrimary} disabled={!(num(w) > 0 && num(d) > 0)} onClick={() => onApply(setStoreSize(plan, { widthIn: num(w) * 12, depthIn: num(d) * 12, x: x === "" ? undefined : num(x) * 12, y: y === "" ? undefined : num(y) * 12 }))}>Set size</button>
      </div>
    </div>
  );
}

function GondolaPanel({ plan, apply, fixtures = [], onSaveFixture }) {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(null);
  return (
    <div className="bg-white border border-slate-200 rounded-lg p-3">
      <button className="w-full flex items-center justify-between font-bold text-slate-800 text-sm" onClick={() => setOpen(!open)}>Gondolas ({(plan.gondolas || []).length}) {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}</button>
      {open && (
        <div className="mt-2 space-y-2">
          <div className="max-h-48 overflow-auto">
            {(plan.gondolas || []).map((g) => (
              <div key={g.id} className="text-xs border-t border-slate-100 py-1">
                <div className="flex items-center gap-2"><button className="flex-1 text-left truncate" onClick={() => setExpanded(expanded === g.id ? null : g.id)}>{g.label || KIND_LABEL[g.kind] || "Gondola"} <span className="text-slate-400">{KIND_LABEL[g.kind]} · {isDoubleSided(g) ? `${g.sections.length} + ${g.sectionsB.length} sections, 2 sides` : `${g.sections.length} sections`}</span></button><span className="text-slate-500">{fmtFt(gondolaLengthIn(g))}</span><button className="text-slate-400 hover:text-red-600" onClick={() => window.confirm("Remove this gondola and any blocks on it?") && apply(removeGondola(plan, g.id))}><Trash2 size={12} /></button></div>
                {expanded === g.id && (
                  <GondolaEditor plan={plan} apply={apply} g={g} fixtures={fixtures} onSaveFixture={onSaveFixture} />
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// The two ways to add a gondola: from the fixture library, or by typing its size. Used in the Add gondola dialog.
function AddGondolaForm({ plan, apply, fixtures = [], fixtureSaved = false, onDone }) {
  const [fixId, setFixId] = useState("");
  const [f, setF] = useState({ label: "", kind: "gondola", ft: "", sectionFt: "4", x: "", y: "", angle: "0", double: false });
  const freeSpot = () => { const b = planBounds(plan, 0); return (plan.gondolas || []).length ? { x: Math.round(b.x0), y: Math.round(b.y1 + 60) } : { x: 0, y: 0 }; };
  return (
    <div className="space-y-3">
          <div className="border-t border-slate-100 pt-2 space-y-1.5">
            <label className={labelCls}>Add from the fixture library{!fixtureSaved && <span className="normal-case font-normal text-amber-700"> (suggested fixtures until you save your own)</span>}</label>
            <div className="flex gap-1.5">
              <select className={inputCls} value={fixId} onChange={(e) => setFixId(e.target.value)}><option value="">Choose a fixture…</option>{fixtures.map((x) => <option key={x.id} value={x.id}>{x.name} · {feetLabel(entryLengthIn(x))}</option>)}</select>
              <button className={btnCls} disabled={!fixId} onClick={() => { const e = fixtures.find((x) => x.id === fixId); if (!e) return; const p = freeSpot(); if (apply(addGondola(plan, gondolaSpecFromFixture(e, { x: p.x, y: p.y, label: f.label })))) setFixId(""); onDone?.(); }}><Plus size={12} /> Place</button>
            </div>
            <p className="text-[10px] text-slate-400">Placed in free space below the drawing; move it with Move gondolas or type its position. Manage the library from the Floor Planning list.</p>
          </div>
          <div className="border-t border-slate-100 pt-2 grid grid-cols-2 gap-2">
            <input className={inputCls + " col-span-2"} placeholder="Name (e.g. Aisle 4)" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} />
            <select className={inputCls} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{GONDOLA_KINDS.map((k) => <option key={k.id} value={k.id}>{KIND_LABEL[k.id] || k.label}</option>)}</select>
            <select className={inputCls} value={f.angle} onChange={(e) => setF({ ...f, angle: e.target.value })}>{ANGLES.map((a) => <option key={a} value={a}>{a === 0 ? "Runs left to right" : a === 90 ? "Runs up and down" : ANGLE_LABEL[a]}</option>)}</select>
            <input type="number" className={inputCls} placeholder="Length (ft)" value={f.ft} onChange={(e) => setF({ ...f, ft: e.target.value })} />
            <input type="number" className={inputCls} placeholder="Section (ft)" value={f.sectionFt} onChange={(e) => setF({ ...f, sectionFt: e.target.value })} />
            <label className="col-span-2 flex items-center gap-2 text-xs text-slate-600"><input type="checkbox" checked={!!f.double} onChange={(e) => setF({ ...f, double: e.target.checked })} /> Shelving on both sides</label>
            <button className={btnCls + " col-span-2 justify-center"} disabled={!(Number(f.ft) > 0)} onClick={() => { const p = freeSpot(); if (apply(addGondola(plan, { label: f.label, kind: f.kind, lengthIn: Number(f.ft) * 12, sectionIn: Number(f.sectionFt) * 12 || 48, x: p.x, y: p.y, doubleSided: !!f.double, angle: Number(f.angle), depthIn: f.kind === "cooler" || f.kind === "freezer" ? 36 : 24 }))) setF({ ...f, label: "", ft: "" }); onDone?.(); }}><Plus size={12} /> Add gondola</button>
          </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------------------------------------
export default function FloorPlanningModule({ role, userId, stores = [], planograms = [], performance = null, products = [], productSchema = [] }) {
  const user = useMemo(() => ({ role, id: userId }), [role, userId]);
  const [view, setView] = useState("list"); // list | new | editor | rules
  const [fixDoc, setFixDoc] = useState(null); // saved fixture library (null: none saved yet, starter fixtures are offered)
  const [adjDoc, setAdjDoc] = useState(null); // saved adjacency rules (null: none saved yet, starter suggestions apply)
  const [rows, setRows] = useState([]);
  const [blueprints, setBlueprints] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [opened, setOpened] = useState(null); // { plan, underlay, isNew }
  const [openErr, setOpenErr] = useState("");
  const [warnings, setWarnings] = useState(null); // { at, byId, error } after "Check for warnings"; nothing is checked until asked
  const [checking, setChecking] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    const [a, b] = await Promise.all([loadFloorPlanList(), loadBlueprintList()]);
    setRows(a.rows); setBlueprints(b.rows); setError(a.ok ? "" : a.error || "unknown error"); setLoading(false);
  }, []);
  useEffect(() => { reload(); }, [reload]);
  useEffect(() => { loadAdjacency().then(setAdjDoc).catch(() => {}); loadFixtureLibrary().then(setFixDoc).catch(() => {}); }, []);

  const checkWarnings = async () => {
    setChecking(true);
    try {
      const r = await loadFloorPlansForRequests(); // every plan that is not historical, in full: one read, only when asked
      if (!r.ok) { setWarnings({ at: Date.now(), byId: {}, error: r.error || "the plans could not be loaded" }); return; }
      const today = todayISO();
      const byId = {};
      for (const plan of r.rows) { try { byId[plan.id] = floorPlanWarnings(plan, planograms, { today }); } catch (e) { /* an unreadable plan shows no flag */ } }
      setWarnings({ at: Date.now(), byId });
    } finally { setChecking(false); }
  };
  const open = async (id) => {
    setOpenErr("");
    try {
      const plan = await loadFloorPlan(id);
      let underlay = null;
      if (plan.blueprintId) { try { underlay = (await loadBlueprint(plan.blueprintId)).underlay || null; } catch (e) { /* the plan still opens without its drawing */ } }
      setOpened({ plan, underlay, isNew: false }); setView("editor");
    } catch (e) { setOpenErr(e.message || String(e)); }
  };
  const create = async ({ name, storeId, eventDate, blueprint }) => {
    const plan = newFloorPlan({ name, storeId, eventDate, blueprint });
    await saveFloorPlan(plan, { isNew: true }); // saved straight away so it has a home and a link
    setOpened({ plan: { ...plan, status: "wip", createdBy: userId }, underlay: blueprint?.underlay || null, isNew: false }); setView("editor"); reload();
  };
  const del = async (p) => {
    if (!window.confirm(`Delete "${p.name}"? This can't be undone.`)) return;
    try { await deleteFloorPlan(p.id); reload(); } catch (e) { setOpenErr(e.message || String(e)); }
  };

  if (!role || !(can(role, "floorplan.view"))) return <div className="text-sm text-slate-500">Your role doesn't include Floor Planning.</div>;
  return (
    <div>
      {openErr && <div className="mb-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded p-2">{openErr}</div>}
      {view === "list" && <PlanList rows={rows} stores={stores} user={user} loading={loading} error={error} onReload={reload} onOpen={open} onNew={() => setView("new")} onDelete={del} onRules={() => setView("rules")} onFixtures={() => setView("fixtures")} planograms={planograms} warnings={warnings} onCheckWarnings={checkWarnings} checking={checking} />}
      {view === "fixtures" && <FixtureLibrary role={role} userId={userId} onBack={() => setView("list")} onChanged={setFixDoc} />}
      {view === "rules" && <AdjacencyRules role={role} userId={userId} stores={stores} onBack={() => setView("list")} onChanged={setAdjDoc} />}
      {view === "new" && <NewPlanFlow stores={stores} blueprints={blueprints} onCreate={create} onCancel={() => setView("list")} />}
      {view === "editor" && opened && <Editor key={opened.plan.id} initial={opened.plan} isNew={opened.isNew} underlay={opened.underlay} user={user} stores={stores} planograms={planograms} adjDoc={adjDoc} fixDoc={fixDoc} otherPlans={rows} onLoadPlan={loadFloorPlan} performance={performance} products={products} productSchema={productSchema} onFixturesChanged={setFixDoc} onBack={() => { setView("list"); setOpened(null); reload(); }} onSaved={(saved) => { reload(); setWarnings((w) => (w && !w.error && saved?.id && w.byId[saved.id] !== undefined ? { ...w, byId: { ...w.byId, [saved.id]: floorPlanWarnings(saved, planograms, { today: todayISO() }) } } : w)); }} />}
    </div>
  );
}
