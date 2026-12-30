/** One validator for local persistence, import and server admission. */
import { AREA_KINDS } from "./terms";
import {
  DETERMINATION_FIELDS, EVIDENCE_REFERENCE_FIELDS, EVIDENCE_STATUSES, EVIDENCE_TEXT_FIELDS, EVIDENCE_TYPES,
  REVIEW_ITEM_TYPES, REVIEW_ROLES, SCENE_LIMITS, type SceneData,
} from "./types";

type Obj = Record<string, unknown>;
const fail = (message: string): never => { throw new Error(`Invalid scene: ${message}.`); };
const object = (v: unknown): Obj =>
  v && typeof v === "object" && !Array.isArray(v) ? v as Obj : fail("expected an object");
const text = (v: unknown, max: number = SCENE_LIMITS.text, required = false): string =>
  typeof v === "string" && v.length <= max && (!required || v.trim()) ? v : fail("missing or oversized text");
const num = (v: unknown, min = -8.64e15, max = 8.64e15): number =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : fail("invalid number");
const list = (v: unknown, max: number): unknown[] =>
  Array.isArray(v) && v.length <= max ? v : fail("missing list or limit exceeded");

function actor(v: unknown): void {
  const a = object(v);
  text(a.id, 200, true); text(a.name, 200);
  if (a.badgeId !== undefined) text(a.badgeId, 200);
  if (a.deviceId !== undefined) text(a.deviceId, 200);
}

function point(v: unknown): void {
  const p = object(v);
  num(p.latitude, -90, 90); num(p.longitude, -180, 180);
  if (p.accuracy !== undefined && p.accuracy !== null) num(p.accuracy, 0);
}

function item(v: unknown, ids: Set<string>): Obj {
  const o = object(v);
  const id = text(o.id, 200, true);
  if (ids.has(id)) fail("duplicate ID");
  ids.add(id);
  actor(o.createdBy); num(o.createdAt); num(o.updatedAt); num(o.order, 0);
  if (o.edited !== undefined) {
    const stamps = object(o.edited);
    if (Object.keys(stamps).length > SCENE_LIMITS.values) fail("too many edit times");
    for (const [key, raw] of Object.entries(stamps)) {
      text(key, 100, true);
      const stamp = object(raw);
      num(stamp.at);
      if (stamp.by !== undefined) actor(stamp.by);
    }
  }
  if (o.archived !== undefined) {
    const a = object(o.archived);
    num(a.at); actor(a.by); text(a.reason, SCENE_LIMITS.text, true); text(a.batch, 200, true);
  }
  return o;
}

function answers(o: Obj): void {
  const values = object(o.values), authors = object(o.authors);
  if (Object.keys(values).length > SCENE_LIMITS.values) fail("too many answers");
  for (const [key, value] of Object.entries(values)) {
    text(key, 100, true);
    if (value === null || typeof value === "boolean") continue;
    if (typeof value === "string") text(value);
    else if (typeof value === "number") num(value, -Number.MAX_VALUE, Number.MAX_VALUE);
    else if (Array.isArray(value)) list(value, 100).forEach((x) => text(x));
    else point(value);
  }
  if (Object.keys(authors).length > SCENE_LIMITS.values) fail("too many attributions");
  for (const author of Object.values(authors)) text(author, 200);
}

function history(v: unknown, ids: Set<string>): void {
  const entries = list(v, SCENE_LIMITS.history);
  if (!entries.length) fail("a finding needs a status");
  for (const raw of entries) {
    const e = object(raw);
    const id = text(e.id, 200, true);
    if (ids.has(id)) fail("duplicate ID");
    ids.add(id);
    if (!["possible", "supported", "ruled_out"].includes(e.status as string)) fail("unknown status");
    text(e.reason); actor(e.by); num(e.at);
    if (e.status !== "possible" && !(e.reason as string).trim()) fail("a reason is required for supported and ruled out");
  }
}

export function validateScene(data: unknown): asserts data is SceneData {
  const d = object(data);
  if (d.schemaVersion !== 1) fail("unsupported scene schema");
  if (JSON.stringify(data).length > SCENE_LIMITS.bytes) fail("size limit reached");
  const ids = new Set<string>();

  const areas = list(d.areas, SCENE_LIMITS.areas).map((raw) => item(raw, ids));
  const areaById = new Map(areas.map((a) => [a.id as string, a]));
  for (const a of areas) {
    const kind = AREA_KINDS[a.kind as keyof typeof AREA_KINDS];
    if (!kind || !Object.prototype.hasOwnProperty.call(AREA_KINDS, a.kind as string)) fail("unknown area type");
    text(a.label, SCENE_LIMITS.label, true);
    if (!["not_started", "in_progress", "examined", "no_access"].includes(a.status as string)) fail("unknown examination status");
    if (a.status === "no_access") text(a.noAccessReason, SCENE_LIMITS.text, true);
    else if (a.noAccessReason !== undefined) text(a.noAccessReason);
    answers(a);
    for (const key of ["startedAt", "statusAt"]) if (a[key] !== undefined) num(a[key]);
    for (const entries of Object.values(object(a.lists))) {
      for (const raw of list(entries, SCENE_LIMITS.listEntries)) answers(item(raw, ids));
    }
    if (a.parentId === null) {
      if (!kind.parents.includes(null)) fail(`${kind.label} needs a parent area`);
    } else {
      const parent = areaById.get(a.parentId as string) ?? fail("area parent does not exist");
      if (!kind.parents.includes(parent.kind as never)) fail(`${kind.label} cannot sit under that parent`);
    }
  }
  for (const a of areas) {
    const seen = new Set<unknown>();
    for (let current: Obj | undefined = a; current; current = areaById.get(current.parentId as string)) {
      if (seen.has(current.id)) fail("area parent cycle");
      seen.add(current.id);
    }
  }

  const fires = list(d.fires, SCENE_LIMITS.fires).map((raw) => item(raw, ids));
  const fireById = new Map(fires.map((f) => [f.id as string, f]));
  for (const f of fires) {
    text(f.label, SCENE_LIMITS.label, true); text(f.notes);
    if (!["wildfire", "structure", "mobile", "general"].includes(f.stream as string)) fail("unknown stream");
    for (const areaId of list(f.areaIds, SCENE_LIMITS.areas)) {
      if (!areaById.has(areaId as string)) fail("fire links to a missing area");
    }
    const r = object(f.relationship);
    if (!["not_determined", "separate_ignition", "spread_from"].includes(r.type as string)) fail("unknown fire relationship");
    if (r.basis !== undefined) text(r.basis);
    if (r.type === "spread_from") {
      if (r.fireId === f.id) fail("a fire cannot spread from itself");
      if (!fireById.has(r.fireId as string)) fail("fire spread from a missing fire");
    }
  }
  for (const f of fires) {
    const seen = new Set<unknown>();
    let current: Obj | undefined = f;
    while (current) {
      if (seen.has(current.id)) fail("fire spread cycle");
      seen.add(current.id);
      const r = current.relationship as Obj;
      current = r.type === "spread_from" ? fireById.get(r.fireId as string) : undefined;
    }
  }

  const findings = list(d.findings, SCENE_LIMITS.findings).map((raw) => item(raw, ids));
  const findingById = new Map(findings.map((f) => [f.id as string, f]));
  for (const f of findings) {
    if (!fireById.has(f.fireId as string)) fail("origin finding without a fire");
    if (!areaById.has(f.areaId as string)) fail("origin finding without an area");
    text(f.description);
    history(f.history, ids);
  }

  // Evidence links are checked when written; a link that no longer resolves must
  // stay readable ("Area not found") rather than make the case unopenable.
  for (const raw of d.evidence === undefined ? [] : list(d.evidence, SCENE_LIMITS.evidence)) {
    const e = item(raw, ids);
    text(e.exhibit, SCENE_LIMITS.label, true); text(e.description);
    if (!Object.prototype.hasOwnProperty.call(EVIDENCE_TYPES, e.type as string)) fail("unknown evidence type");
    if (!Object.prototype.hasOwnProperty.call(EVIDENCE_STATUSES, e.status as string)) fail("unknown evidence status");
    for (const key of EVIDENCE_TEXT_FIELDS) if (e[key] !== undefined) text(e[key]);
    for (const key of EVIDENCE_REFERENCE_FIELDS) if (e[key] !== undefined) text(e[key], 200, true);
    if (e.gps !== undefined) point(e.gps);
    list(e.photoIds, SCENE_LIMITS.photos).forEach((id) => text(id, 200, true));
    for (const rawEntry of list(e.custody, SCENE_LIMITS.custody)) {
      const c = object(rawEntry);
      const id = text(c.id, 200, true);
      if (ids.has(id)) fail("duplicate ID");
      ids.add(id);
      for (const key of ["from", "to", "when", "purpose", "place", "sealCondition", "notes"]) text(c[key]);
      if (c.corrects !== undefined) text(c.corrects, 200, true);
      actor(c.by); num(c.at);
    }
  }
  for (const raw of d.moves === undefined ? [] : list(d.moves, SCENE_LIMITS.moves)) {
    const m = object(raw);
    const id = text(m.id, 200, true);
    if (ids.has(id)) fail("duplicate ID");
    ids.add(id);
    if (!["media", "photo", "sketch", "model", "transcript", "toolbox", "evidence"].includes(m.kind as string)) fail("unknown item type");
    text(m.itemId, 200, true); actor(m.by); num(m.at);
    for (const key of ["from", "to"]) if (m[key] !== null) text(m[key], 200, true);
  }

  for (const raw of d.reviewItems === undefined ? [] : list(d.reviewItems, SCENE_LIMITS.reviewItems)) {
    const r = item(raw, ids);
    if (!(REVIEW_ITEM_TYPES as readonly string[]).includes(r.type as string)) fail("unknown review entry");
    if (r.targetId !== undefined) text(r.targetId, 200, true);
    if (r.type === "opinion" || r.type === "impression" || r.type === "influences") {
      const expected = r.type === "opinion" ? `opinion:${text(r.targetId, 200, true)}` : `review:${r.type}`;
      if (r.id !== expected || (r.createdBy as Obj).id !== "case") fail("misidentified review record");
    }
    answers(r);
    const versionIds = new Set<string>();
    for (const raw of r.versions === undefined ? [] : list(r.versions, SCENE_LIMITS.versions)) {
      const v = object(raw);
      const versionId = text(v.id, 200, true);
      if (versionIds.has(versionId)) fail("duplicate ID");
      versionIds.add(versionId);
      text(v.field, 100, true); text(v.text); num(v.at); actor(v.by);
    }
  }
  for (const raw of d.reviewLog === undefined ? [] : list(d.reviewLog, SCENE_LIMITS.reviewLog)) {
    const e = object(raw);
    const id = text(e.id, 200, true);
    if (ids.has(id)) fail("duplicate ID");
    ids.add(id); actor(e.by); num(e.at);
    const one = (value: unknown, allowed: string[]) => { if (!allowed.includes(value as string)) fail("unknown review value"); };
    if (e.kind === "check" || e.kind === "leaving_mark") {
      text(e.key, 500, true); text(e.reason);
      if (e.label !== undefined) text(e.label);
      if (e.state !== undefined) text(e.state, 100);
      one(e.decision, e.kind === "check" ? ["resolved", "noted", "reopened"] : ["not_needed", "cannot", "reopened"]);
      if (e.decision !== "resolved" && e.decision !== "reopened") text(e.reason, SCENE_LIMITS.text, true);
    } else if (e.kind === "review") {
      one(e.role, Object.keys(REVIEW_ROLES));
      if (e.stage !== undefined) one(e.stage, ["on_scene", "report_preparation", "reviewer"]);
      text((e.by as Obj).name, 200, true); text(e.statement, SCENE_LIMITS.text, true);
      list(e.openItems, SCENE_LIMITS.reviewed).forEach((x) => text(x));
      for (const seen of list(e.reviewed, SCENE_LIMITS.reviewed)) {
        const s = object(seen);
        text(s.key, 500, true); text(s.label, 500); text(s.hash, 100, true);
      }
      for (const key of ["documentation", "interest", "outcome"]) if (e[key] !== undefined) text(e[key]);
    } else if (e.kind === "leaving") {
      list(e.outstanding, SCENE_LIMITS.reviewed).forEach((x) => text(x));
      text(e.note);
    } else fail("unknown review entry");
  }

  for (const i of list(d.ignitions, SCENE_LIMITS.ignitions).map((raw) => item(raw, ids))) {
    if (!fireById.has(i.fireId as string)) fail("ignition without a fire");
    if (i.areaId !== undefined && !areaById.has(i.areaId as string)) fail("ignition in a missing area");
    if (i.originId !== undefined) {
      const origin = findingById.get(i.originId as string) ?? fail("ignition linked to a missing origin finding");
      if (origin.fireId !== i.fireId) fail("ignition linked to another fire's origin finding");
    }
    text(i.label, SCENE_LIMITS.label, true);
    if (i.point !== undefined) point(i.point);
    if (i.reference !== undefined) text(i.reference);
    answers(i);
    history(i.history, ids);
    if (DETERMINATION_FIELDS.filter((id) => (i.values as Obj)[id] === "Probable").length > 1) {
      fail("only one determination may be Probable within one ignition");
    }
  }
}
