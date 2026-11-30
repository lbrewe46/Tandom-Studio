// Order list: what a store needs to order for the sets coming to it. Pure functions (no React, no database) so the browser and the
// Node tests run the same code.
//
// For each PENDING planogram assigned to the store, the items "needed" are the products on that planogram that are not on the
// version it replaces (the live planogram in the same family). With no earlier version every item on it is new.
// Quantity is the number of units the planogram holds for the item: facings x high x deep, plus any cap units, summed over its
// placements. It is an estimate of shelf fill, not a forecast, and rounds up to whole cases when the product has a case pack.

const unitsOfPlacement = (pl) => {
  const n = (v) => Math.max(1, Math.round(Number(v) || 1));
  const wide = n(pl.facings), deep = n(pl.deep);
  const out = [{ productId: pl.productId, units: wide * n(pl.high) * deep }];
  const capCount = pl.cap ? Math.round(Number(pl.cap.count) || 0) : 0;
  if (capCount > 0 && pl.cap.productId !== "") out.push({ productId: pl.cap.productId || pl.productId, units: wide * capCount * deep });
  return out;
};

export function productUnitsOnPlanogram(planogram) {
  const units = new Map();
  (planogram?.sections || []).forEach((sec) => (sec.fixtures || []).forEach((fx) => (fx.placements || []).forEach((pl) => {
    if (!pl.productId) return;
    unitsOfPlacement(pl).forEach((u) => { if (u.productId) units.set(u.productId, (units.get(u.productId) || 0) + u.units); });
  })));
  return units;
}

export function buildStoreOrderList({ storeId, planograms, products, statusOf, predecessorOf, today }) {
  const productById = new Map((products || []).map((p) => [p.id, p]));
  const sets = [];
  (planograms || []).forEach((pg) => {
    if (!(pg.storeIds || []).includes(storeId)) return;
    if ((statusOf ? statusOf(pg) : pg.status) !== "pending") return;
    const exec = pg.execution?.[storeId]?.status;
    if (exec === "completed" || exec === "rejected") return;
    const prev = predecessorOf ? predecessorOf(pg) : null;
    const had = new Set(prev ? productUnitsOnPlanogram(prev).keys() : []);
    const lines = [];
    productUnitsOnPlanogram(pg).forEach((units, productId) => {
      if (had.has(productId)) return;
      const product = productById.get(productId);
      if (product?.isPlaceholder) return; // a "?" box from a photo import is not an item to order
      const cp = Math.round(Number(product?.casePack) || 0);
      lines.push({
        productId, name: product?.name || "Unknown product", product, units,
        casePack: cp >= 1 ? cp : null, cases: cp >= 1 ? Math.ceil(units / cp) : null,
        ordered: !!pg.orderChecks?.[storeId]?.[productId],
      });
    });
    if (lines.length === 0) return;
    lines.sort((a, b) => a.name.localeCompare(b.name));
    sets.push({ planogramId: pg.id, planogramName: pg.name, eventDate: pg.eventDate || "", category: pg.category || "", firstSet: !prev, overdue: !!(today && pg.eventDate && pg.eventDate < today), lines });
  });
  sets.sort((a, b) => (a.eventDate || "9999").localeCompare(b.eventDate || "9999"));
  return { sets, totalLines: sets.reduce((t, s) => t + s.lines.length, 0), outstanding: sets.reduce((t, s) => t + s.lines.filter((l) => !l.ordered).length, 0) };
}
