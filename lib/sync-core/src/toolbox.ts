import { validateToolbox } from "@workspace/toolbox-core";
type Obj = Record<string, any>;
const object = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const canonical = (v: unknown, sourceRow = false): string => {
  if (Array.isArray(v)) return `[${v.map(item => canonical(item, sourceRow)).join(",")}]`;
  if (object(v)) return `{${Object.keys(v).filter(k => v[k] !== undefined && (sourceRow || !["rawMediaUri", "originalUri", "certificateUri"].includes(k))).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k], sourceRow || k === "originalRow")}`).join(",")}}`;
  return JSON.stringify(v) ?? "undefined";
};
const immutable = ["tool", "source", "authorId", "authorName", "authorBadgeId", "capturedAt", "utcOffsetMinutes", "device", "values", "location", "bearing", "incline", "calculation", "session", "instrument", "imported"];

/** Full-snapshot clients must obey the same own-record/CAS rules as the UI. */
export function guardToolboxSnapshot(previous: Obj, next: Obj, role: string, badgeId: string): void {
  if (previous.toolbox !== undefined) validateToolbox(previous.toolbox);
  if (next.toolbox !== undefined) validateToolbox(next.toolbox);
  if (next.toolbox === undefined) {
    // An older client has no authority to delete a newer client's measurements.
    if (previous.toolbox !== undefined) next.toolbox = previous.toolbox;
    return;
  }
  const data = next.toolbox;
  if (!object(data) || data.schemaVersion !== 1 || !Array.isArray(data.records) || !Array.isArray(data.instruments) || data.records.length > 300 || data.instruments.length > 100 || Buffer.byteLength(JSON.stringify(data)) > 3 * 1024 * 1024) throw new Error("Invalid Toolbox snapshot or size limit.");
  const prior = new Map<string, Obj>((previous.toolbox?.records ?? []).map((r: Obj) => [r.id, r]));
  const ids = new Set<string>();
  for (const record of data.records) {
    if (!object(record) || typeof record.id !== "string" || !record.id || ids.has(record.id) || !Number.isSafeInteger(record.revision) || record.revision < 1 || !Array.isArray(record.history) || record.history.length > 20 || !Array.isArray(record.values) || record.values.length > 64 || record.values.some((v: Obj) => !object(v) || !Number.isFinite(v.value))) throw new Error("Malformed Toolbox record.");
    ids.add(record.id);
    const old = prior.get(record.id);
    if (old && canonical(old) === canonical(record)) continue;
    if (role === "view_only" || role === "assisting" && (record.authorId !== `badge:${badgeId}` || record.authorBadgeId !== badgeId || old && old.authorId !== record.authorId)) throw new Error("You may only change your own attributed Toolbox records.");
    const validHistory = record.history.length === record.revision - 1 && record.history.every((r: Obj, i: number) => object(r) && r.revision === i + 1 && immutable.every(k => canonical(r[k]) === canonical(record[k])));
    if (!validHistory) throw new Error("Toolbox revision lineage is invalid.");
    if (!old) {
      continue;
    }
    if (old.deletedAt || record.revision <= old.revision || immutable.some(k => canonical(old[k]) !== canonical(record[k]))) throw new Error("Toolbox originals cannot be replaced; preserve prior revisions.");
    const { history, ...oldRevision } = old;
    if (canonical(record.history.slice(0, old.revision)) !== canonical([...history, oldRevision])) throw new Error("Toolbox revision history was altered.");
  }
  for (const id of prior.keys()) if (!ids.has(id)) throw new Error("Remove a Toolbox record with a retained tombstone, not by erasing its history.");
  const instruments = new Map<string, Obj>((previous.toolbox?.instruments ?? []).map((i: Obj) => [i.id, i]));
  const instrumentIds = new Set<string>();
  for (const entry of data.instruments) {
    if (!object(entry) || typeof entry.id !== "string" || instrumentIds.has(entry.id) || entry.calibrationStatus !== "unverified") throw new Error("Invalid instrument register.");
    instrumentIds.add(entry.id);
    const old = instruments.get(entry.id);
    if (old && canonical(old) === canonical(entry)) continue;
    if (old && entry.authorId !== old.authorId) throw new Error("An instrument's original attribution cannot be replaced.");
    if (role === "view_only" || role === "assisting" && entry.authorId !== `badge:${badgeId}`) throw new Error("You cannot revise another investigator's instrument.");
    if (old && entry.revision !== old.revision + 1) throw new Error("Instrument revision conflict.");
  }
  for (const id of instruments.keys()) if (!instrumentIds.has(id)) throw new Error("Retain instruments referenced by saved measurements.");
}
