// How a floor plan or blueprint is kept in the database: a few columns for finding and permissions, the rest in one JSON column.
const COLUMNS = ["id", "storeId", "name", "status", "eventDate", "blueprintId", "createdBy", "approvedBy", "approvedAt", "updatedAt", "createdAt", "effectiveStatus", "version"];

export function planToRow(plan) {
  const data = {};
  for (const [k, v] of Object.entries(plan)) if (!COLUMNS.includes(k)) data[k] = v;
  return { id: plan.id, store_id: plan.storeId || null, name: plan.name || "Untitled floor plan", status: plan.status || "wip", event_date: plan.eventDate || null, blueprint_id: plan.blueprintId || null, data };
}
export function planFromRow(row) {
  return {
    ...(row.data || {}), id: row.id, storeId: row.store_id || null, name: row.name, status: row.status, eventDate: row.event_date || null, blueprintId: row.blueprint_id || null,
    createdBy: row.created_by || null, approvedBy: row.approved_by || null, approvedAt: row.approved_at || null, updatedAt: row.updated_at || null, createdAt: row.created_at || null,
    gondolas: row.data?.gondolas || [], blocks: row.data?.blocks || [], placements: row.data?.placements || [], paths: row.data?.paths || [],
  };
}
export function blueprintToRow(bp) {
  const { id, storeId, name, ...rest } = bp;
  return { id, store_id: storeId || null, name: name || "Blueprint", data: rest };
}
export function blueprintFromRow(row) {
  return { ...(row.data || {}), id: row.id, storeId: row.store_id || null, name: row.name, updatedAt: row.updated_at || null, gondolas: row.data?.gondolas || [] };
}
// Plan list rows come without their big JSON; this keeps what the list shows.
export const planListColumns = "id, store_id, name, status, event_date, blueprint_id, created_by, approved_by, approved_at, updated_at";
export function planSummaryFromRow(row) {
  return { id: row.id, storeId: row.store_id || null, name: row.name, status: row.status, eventDate: row.event_date || null, blueprintId: row.blueprint_id || null, createdBy: row.created_by || null, approvedBy: row.approved_by || null, updatedAt: row.updated_at || null };
}
