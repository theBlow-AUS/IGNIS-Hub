import { TOOLBOX_LIMITS, type ToolboxData } from "./types";

type Obj = Record<string, unknown>;
const fail = (message: string): never => { throw new Error(`Invalid Toolbox data: ${message}.`); };
function object(v: unknown): Obj {
  if (!v || typeof v !== "object" || Array.isArray(v)) return fail("expected an object");
  return v as Obj;
}
function text(v: unknown, max = 8192, required = false): string {
  if (typeof v !== "string" || v.length > max || required && !v.trim()) return fail("missing or oversized text/provenance");
  return v;
}
function number(v: unknown, min = -Number.MAX_VALUE, max = Number.MAX_VALUE): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) return fail("invalid finite measurement/timing");
  return v;
}
function integer(v: unknown, min = 1, max = Number.MAX_SAFE_INTEGER): number {
  const n = number(v, min, max); if (!Number.isSafeInteger(n)) return fail("invalid revision"); return n;
}
function bool(v: unknown): void { if (typeof v !== "boolean") fail("expected a boolean"); }
function list(v: unknown, max: number): unknown[] {
  if (!Array.isArray(v) || v.length > max) return fail("missing list or recording/sample budget exceeded");
  return v;
}
function strings(v: unknown, max = 100): void { list(v, max).forEach(x => text(x)); }
function optionalText(o: Obj, keys: string[], max = 8192): void { for (const k of keys) if (o[k] !== undefined) text(o[k], max); }
function timestamp(v: unknown): void { number(v, -8.64e15, 8.64e15); }
function values(v: unknown): void {
  for (const item of list(v, 64)) { const q = object(item); text(q.label, 500); text(q.unit, 50, true); number(q.value); }
}
function instrument(v: unknown): void {
  const i = object(v); text(i.id, 200, true); text(i.authorId, 200, true); integer(i.revision);
  text(i.name, 500, true); text(i.unit, 50, true); timestamp(i.updatedAt);
  for (const k of ["kind", "make", "model", "serial"]) text(i[k], 500);
  optionalText(i, ["resolution", "uncertainty", "certificateMediaId", "certificateCaseId", "certificateUri"]);
  if (i.calibrationStatus !== "unverified") fail("calibration must remain unverified");
  for (const k of ["calibrationDate", "calibrationDue"]) if (i[k] !== undefined) {
    const date = text(i[k], 10);
    if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date)) fail("invalid calibration date");
  }
  if (i.rangeMin !== undefined) number(i.rangeMin);
  if (i.rangeMax !== undefined) number(i.rangeMax);
  if (typeof i.rangeMin === "number" && typeof i.rangeMax === "number" && i.rangeMin > i.rangeMax) fail("invalid instrument range");
}
function audio(v: unknown): void {
  const a = object(v), rate = number(a.sampleRate, 4000, 192000), duration = number(a.durationSeconds, Number.MIN_VALUE, 60.1);
  const start = number(a.analysisWindowStartSeconds, 0, duration);
  number(a.analysisWindowDurationSeconds, Number.MIN_VALUE, duration - start + 1 / rate);
  number(a.waveformStartSeconds, 0, duration); number(a.frequencyResolutionHz, Number.MIN_VALUE, rate);
  number(a.peakRelative, 0, 1); bool(a.clipped);
  if (a.dominantHz !== null) number(a.dominantHz, 0, rate / 2);
  if (a.medianCadenceSeconds !== null) number(a.medianCadenceSeconds, Number.MIN_VALUE, duration);
  list(a.waveform, 128).forEach(x => number(x, -1, 1));
  for (const bin of list(a.spectrum, 128)) { const b = object(bin); number(b.hz, 0, rate / 2); number(b.relative, 0, 1); }
  let previous = -1;
  for (const onset of list(a.pulseOnsetsSeconds, 600)) previous = number(onset, Math.max(0, previous), duration);
  strings(a.warnings);
}
function reading(v: unknown): Obj {
  const r = object(v);
  if (r.schemaVersion !== 1) fail("unsupported record schema");
  text(r.id, 200, true); integer(r.revision, 1, TOOLBOX_LIMITS.revisions + 1);
  if (!["incline", "bearing", "notebook", "calculator", "acoustic", "magnetic", "instrument"].includes(r.tool as string) ||
      !["phone-measured", "manually entered", "imported", "calculated"].includes(r.source as string)) fail("unsupported tool or source");
  text(r.authorId, 200, true); text(r.authorName, 500); optionalText(r, ["authorBadgeId"], 200);
  timestamp(r.capturedAt); timestamp(r.updatedAt); number(r.utcOffsetMinutes, -1440, 1440);
  text(r.title, 500, true); text(r.notes); text(r.method); optionalText(r, ["material"]);
  bool(r.includeInReport); strings(r.quality); values(r.values);
  const d = object(r.device); text(d.platform, 100, true); text(d.model, 500, true);
  if (d.validation !== "unverified") fail("unverified device provenance is required");
  const links = object(r.links); optionalText(links, ["nodeId", "locationLabel", "referencePoint"]);
  if (links.mediaIds !== undefined) strings(links.mediaIds, 500);
  if (r.deletedAt !== undefined) timestamp(r.deletedAt);
  if (r.location !== undefined) {
    const l = object(r.location); number(l.latitude, -90, 90); number(l.longitude, -180, 180); timestamp(l.timestamp);
    if (l.accuracy !== undefined) number(l.accuracy, 0);
  }
  if (r.bearing !== undefined) {
    const b = object(r.bearing); number(b.degrees, 0, 360 - Number.EPSILON * 256); number(b.ageMs, 0); text(b.convention);
    if (!["true", "magnetic", "unknown"].includes(b.reference as string)) fail("invalid north reference");
    if (b.accuracy !== undefined) number(b.accuracy, 0);
  }
  if (r.incline !== undefined) { const i = object(r.incline); number(i.rawDegrees); number(i.referenceDegrees); text(i.axis); bool(i.stable); }
  if (r.calculation !== undefined) {
    const c = object(r.calculation); if (c.version !== 1) fail("unknown calculation version"); text(c.formula, 8192, true); values(c.inputs);
  }
  if (r.session !== undefined) {
    const s = object(r.session); number(s.durationMs, 0, TOOLBOX_LIMITS.durationMs + 5000); bool(s.interrupted); text(s.coordinateConvention);
    optionalText(s, ["rawMediaId", "rawMediaUri"]);
    for (const k of ["startedAt", "endedAt"]) if (s[k] !== undefined) timestamp(s[k]);
    for (const k of ["requestedRateHz", "effectiveRateHz"]) if (s[k] !== undefined) number(s[k], 0, 10000);
    if (s.channel !== undefined && !["OS-calibrated", "uncalibrated"].includes(s.channel as string)) fail("unknown magnetic channel");
    if (s.reference !== undefined) { const ref = object(s.reference); for (const k of ["x", "y", "z"]) number(ref[k]); }
    let elapsed = -1;
    if (s.samples !== undefined) for (const sample of list(s.samples, TOOLBOX_LIMITS.samples)) {
      const p = object(sample); elapsed = number(p.elapsedMs, Math.max(0, elapsed), TOOLBOX_LIMITS.durationMs + 1000);
      for (const k of ["x", "y", "z"]) number(p[k]);
    }
    if (s.audio !== undefined) audio(s.audio);
  }
  if (r.instrument !== undefined) instrument(r.instrument);
  if (r.imported !== undefined) {
    const i = object(r.imported); text(i.originalMediaId, 200, true); text(i.filename, 500, true);
    text(i.claimedTime); text(i.claimedLocation); timestamp(i.importedAt); optionalText(i, ["originalUri"]);
    const row = object(i.originalRow);
    if (Object.keys(row).length > 32) fail("oversized original source row");
    for (const [key, cell] of Object.entries(row)) { text(key, 8192); text(cell); }
  }
  return r;
}
/** One schema and one set of budgets for local persistence AND server admission.
 * Authorization/immutable lineage remain additional requirements, not substitutes. */
export function validateToolbox(data: unknown): asserts data is ToolboxData {
  const d = object(data);
  if (d.schemaVersion !== 1) fail("unsupported Toolbox schema");
  if (JSON.stringify(data).length * 3 > TOOLBOX_LIMITS.metadataBytes) fail("metadata budget reached; cannot safely round-trip");
  const records = list(d.records, TOOLBOX_LIMITS.records), ids = new Set<string>();
  for (const item of records) {
    const r = reading(item), id = r.id as string;
    if (ids.has(id)) fail("duplicate record ID"); ids.add(id);
    const history = list(r.history, TOOLBOX_LIMITS.revisions);
    if (history.length !== (r.revision as number) - 1) fail("invalid revision history");
    history.forEach((item, index) => {
      const h = reading(item);
      if (h.id !== id || h.revision !== index + 1 || h.history !== undefined) fail("invalid original revision history");
    });
  }
  const instruments = new Set<string>();
  for (const item of list(d.instruments, TOOLBOX_LIMITS.instruments)) {
    instrument(item); const id = object(item).id as string;
    if (instruments.has(id)) fail("duplicate instrument register entry"); instruments.add(id);
  }
}
