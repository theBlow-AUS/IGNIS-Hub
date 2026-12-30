/**
 * Pure scene edits. Each returns a new scene; nothing is linked by position.
 * Callers validate the result (and apply role rules) before saving it.
 */
import { AREA_KINDS, AREA_TEMPLATES, areaStream } from "./terms";
import {
  DETERMINATION_FIELDS, emptyScene,
  type AreaKind, type ExaminationStatus, type FindingStatus, type FireRelationship, type Ignition,
  type OriginFinding, type SceneActor, type SceneAnswers, type SceneArea, type SceneData, type SceneFire,
  type SceneItem, type SceneStream, type SceneValue, type StatusEntry,
} from "./types";

export type SceneContext = { actor: SceneActor; now: number; newId: () => string };
export type SceneCollection = "areas" | "fires" | "findings" | "ignitions";

export const STREAM_ORDER: SceneStream[] = ["structure", "mobile", "wildfire", "general"];

const nextOrder = (items: { order: number }[]) => items.reduce((max, i) => Math.max(max, i.order + 1), 0);
const base = (ctx: SceneContext, order: number): SceneItem =>
  ({ id: ctx.newId(), createdBy: ctx.actor, createdAt: ctx.now, updatedAt: ctx.now, order });

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? "") === JSON.stringify(b ?? "");

/** Records when these details changed. A value set to what it already was is not a change. */
export function stamped<T extends SceneItem>(
  before: T, after: T, ctx: SceneContext, keys: Iterable<string>, read: (item: T, key: string) => unknown, signed = false,
): T {
  const changed = [...keys].filter((key) => !same(read(before, key), read(after, key)));
  if (!changed.length) return after;
  return { ...after, edited: { ...before.edited, ...Object.fromEntries(changed.map((key) => [key, signed ? { at: ctx.now, by: ctx.actor } : { at: ctx.now }])) } };
}
const property = (item: object, key: string) => (item as Record<string, unknown>)[key];

/** Details that can be known before anyone arrives, and names and tags. Answering these examines nothing. */
const BEFOREHAND = /^(prop_|Trans(Make|Model|Year|Rego|Vin|Type|FuelType)$|veh_(colour|odometer|last_service|recent_repairs|recovery_location)$|Room(Type|TypeOther|Level)$|BushPtCoords$)/;
export const startsExamination = (fieldId: string, value: SceneValue | undefined) =>
  !BEFOREHAND.test(fieldId) && value !== undefined && value !== null && value !== "" && !(Array.isArray(value) && !value.length);

/** Siblings in their explicit order; ties fall back to creation, then ID. */
export function inOrder<T extends SceneItem>(items: T[]): T[] {
  return [...items].sort((a, b) => a.order - b.order || a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}
export const active = <T extends SceneItem>(items: T[]): T[] => inOrder(items.filter((i) => !i.archived));

/** Short stems where the kind label would read badly with a number. */
export const NAME_STEMS: Partial<Record<AreaKind, string>> = {
  motor_vehicle: "Vehicle", caravan: "Caravan", machinery: "Machinery", goa: "GOA",
};

/** A default, editable name. Top-level areas and rooms are numbered from the first one. */
function defaultLabel(scene: SceneData, kind: AreaKind, parentId: string | null): string {
  const used = new Set(scene.areas.filter((a) => a.parentId === parentId).map((a) => a.label));
  const stem = NAME_STEMS[kind] ?? AREA_KINDS[kind].label;
  const numbered = parentId === null || kind === "room";
  let next = numbered ? `${stem} 1` : stem;
  for (let n = 2; used.has(next); n++) next = `${stem} ${n}`;
  return next;
}

export function addArea(
  scene: SceneData, ctx: SceneContext,
  input: { kind: AreaKind; parentId?: string | null; label?: string; template?: boolean },
): { scene: SceneData; id: string } {
  const parentId = input.parentId ?? null;
  const area: SceneArea = {
    ...base(ctx, nextOrder(scene.areas.filter((a) => a.parentId === parentId))),
    kind: input.kind,
    parentId,
    label: input.label?.trim() || defaultLabel(scene, input.kind, parentId),
    status: "not_started",
    values: {}, authors: {}, lists: {},
  };
  let next: SceneData = { ...scene, areas: [...scene.areas, area] };
  const parts = input.template === false ? [] : AREA_TEMPLATES[input.kind] ?? [];
  // A new structure starts with its External area.
  for (const kind of input.kind === "structure" && input.template !== false ? ["external" as const] : parts) {
    next = addArea(next, ctx, { kind, parentId: area.id }).scene;
  }
  return { scene: next, id: area.id };
}

export function addFire(
  scene: SceneData, ctx: SceneContext, input: { stream: SceneStream; label?: string },
): { scene: SceneData; id: string } {
  const fire: SceneFire = {
    ...base(ctx, nextOrder(scene.fires)),
    label: input.label?.trim() || `Fire ${scene.fires.length + 1}`,
    stream: input.stream,
    notes: "",
    areaIds: [],
    relationship: { type: "not_determined" },
  };
  return { scene: { ...scene, fires: [...scene.fires, fire] }, id: fire.id };
}

const status = (ctx: SceneContext, value: FindingStatus, reason: string): StatusEntry =>
  ({ id: ctx.newId(), status: value, reason: reason.trim(), by: ctx.actor, at: ctx.now });

export function addFinding(
  scene: SceneData, ctx: SceneContext, input: { fireId: string; areaId: string; description?: string },
): { scene: SceneData; id: string } {
  const finding: OriginFinding = {
    ...base(ctx, nextOrder(scene.findings.filter((f) => f.fireId === input.fireId))),
    fireId: input.fireId,
    areaId: input.areaId,
    description: input.description ?? "",
    history: [status(ctx, "possible", "")],
  };
  return { scene: { ...scene, findings: [...scene.findings, finding] }, id: finding.id };
}

export function addIgnition(
  scene: SceneData, ctx: SceneContext,
  input: { fireId: string; areaId?: string; originId?: string; label?: string },
): { scene: SceneData; id: string } {
  const siblings = scene.ignitions.filter((i) => i.fireId === input.fireId);
  const ignition: Ignition = {
    ...base(ctx, nextOrder(siblings)),
    fireId: input.fireId,
    ...(input.areaId ? { areaId: input.areaId } : {}),
    ...(input.originId ? { originId: input.originId } : {}),
    label: input.label?.trim() || `Ignition ${siblings.length + 1}`,
    values: {}, authors: {},
    history: [status(ctx, "possible", "")],
  };
  return { scene: { ...scene, ignitions: [...scene.ignitions, ignition] }, id: ignition.id };
}

function patch<K extends SceneCollection>(
  scene: SceneData, collection: K, id: string, change: (item: SceneData[K][number]) => SceneData[K][number],
): SceneData {
  if (!scene[collection].some((i) => i.id === id)) throw new Error("That scene item no longer exists.");
  return { ...scene, [collection]: (scene[collection] as SceneData[K][number][]).map((i) => i.id === id ? change(i) : i) };
}

export function updateArea(
  scene: SceneData, ctx: SceneContext, id: string,
  changes: Partial<Pick<SceneArea, "label" | "status" | "noAccessReason" | "order">> & { status?: ExaminationStatus },
): SceneData {
  return patch(scene, "areas", id, (a) => ({
    ...a, ...changes, updatedAt: ctx.now,
    // `statusAt` marks a status the investigator chose, including choosing to leave it Not started.
    ...(changes.status ? { statusAt: ctx.now } : {}),
    ...(changes.status && changes.status !== a.status && changes.status !== "not_started" ? { startedAt: a.startedAt ?? ctx.now } : {}),
  }));
}

export function updateFire(
  scene: SceneData, ctx: SceneContext, id: string,
  changes: Partial<Pick<SceneFire, "label" | "stream" | "notes" | "areaIds" | "order">> & { relationship?: FireRelationship },
): SceneData {
  return patch(scene, "fires", id, (f) => ({ ...f, ...changes, updatedAt: ctx.now }));
}

export function updateFinding(
  scene: SceneData, ctx: SceneContext, id: string,
  changes: Partial<Pick<OriginFinding, "areaId" | "description" | "order">>,
): SceneData {
  return patch(scene, "findings", id, (f) => stamped<OriginFinding>(f, { ...f, ...changes, updatedAt: ctx.now }, ctx, Object.keys(changes), property));
}

export function updateIgnition(
  scene: SceneData, ctx: SceneContext, id: string,
  changes: Partial<Pick<Ignition, "label" | "areaId" | "originId" | "point" | "reference" | "order">>,
): SceneData {
  return patch(scene, "ignitions", id, (i) => {
    const next = { ...i, ...changes, updatedAt: ctx.now };
    for (const key of ["areaId", "originId", "point", "reference"] as const) {
      if (next[key] === undefined || next[key] === "") delete next[key];
    }
    return stamped<Ignition>(i, next, ctx, Object.keys(changes), property);
  });
}

/** Appends a status; earlier entries are never overwritten. */
export function addStatus(
  scene: SceneData, ctx: SceneContext, collection: "findings" | "ignitions", id: string,
  value: FindingStatus, reason: string,
): SceneData {
  if (value !== "possible" && !reason.trim()) throw new Error("Give a reason for supported or ruled out.");
  return patch(scene, collection, id, (i) => ({ ...i, updatedAt: ctx.now, history: [...i.history, status(ctx, value, reason)] }));
}

export function currentStatus(item: { history: StatusEntry[] }): StatusEntry {
  return item.history.reduce((latest, e) => e.at > latest.at || (e.at === latest.at && e.id > latest.id) ? e : latest);
}

export function permitsProbable(values: Record<string, unknown>, fieldId: string, next: unknown): boolean {
  return next !== "Probable" || !(DETERMINATION_FIELDS as readonly string[]).includes(fieldId)
    || !DETERMINATION_FIELDS.some((id) => id !== fieldId && values[id] === "Probable");
}

function answered<T extends SceneAnswers>(item: T, ctx: SceneContext, fieldId: string, value: SceneValue | undefined): T {
  const values = { ...item.values }, authors = { ...item.authors };
  if (value === undefined || value === "" || (Array.isArray(value) && value.length === 0) || value === null) delete values[fieldId];
  else values[fieldId] = value;
  if (ctx.actor.badgeId) authors[fieldId] = ctx.actor.badgeId;
  return stamped(item as T & SceneItem, { ...item, values, authors } as T & SceneItem, ctx, [fieldId], (i, key) => (i as unknown as SceneAnswers).values[key]);
}

/** Sets one form answer on an area or ignition. */
export function setAnswer(
  scene: SceneData, ctx: SceneContext, collection: "areas" | "ignitions", id: string,
  fieldId: string, value: SceneValue | undefined,
): SceneData {
  return patch(scene, collection, id, (item) => {
    if (collection === "ignitions" && !permitsProbable(item.values, fieldId, value)) {
      throw new Error("Only one cause category can be Probable within one ignition.");
    }
    const started = collection === "areas" && startsExamination(fieldId, value) ? { startedAt: (item as SceneArea).startedAt ?? ctx.now } : {};
    return { ...answered(item, ctx, fieldId, value), ...started, updatedAt: ctx.now };
  });
}

export function addListEntry(scene: SceneData, ctx: SceneContext, areaId: string, listId: string): SceneData {
  return patch(scene, "areas", areaId, (a) => ({
    ...a,
    updatedAt: ctx.now,
    lists: { ...a.lists, [listId]: [...(a.lists[listId] ?? []), { ...base(ctx, nextOrder(a.lists[listId] ?? [])), values: {}, authors: {} }] },
  }));
}

export function setListAnswer(
  scene: SceneData, ctx: SceneContext, areaId: string, listId: string, entryId: string,
  fieldId: string, value: SceneValue | undefined,
): SceneData {
  return patch(scene, "areas", areaId, (a) => ({
    ...a,
    updatedAt: ctx.now,
    ...(startsExamination(fieldId, value) ? { startedAt: a.startedAt ?? ctx.now } : {}),
    lists: { ...a.lists, [listId]: (a.lists[listId] ?? []).map((e) =>
      e.id === entryId ? { ...answered(e, ctx, fieldId, value), updatedAt: ctx.now } : e) },
  }));
}

export function archiveListEntry(
  scene: SceneData, ctx: SceneContext, areaId: string, listId: string, entryId: string, reason: string,
): SceneData {
  if (!reason.trim()) throw new Error("Give a reason for archiving.");
  return patch(scene, "areas", areaId, (a) => ({
    ...a,
    updatedAt: ctx.now,
    lists: { ...a.lists, [listId]: (a.lists[listId] ?? []).map((e) => e.id === entryId
      ? { ...e, updatedAt: ctx.now, archived: { at: ctx.now, by: ctx.actor, reason: reason.trim(), batch: ctx.newId() } } : e) },
  }));
}

export function descendantIds(scene: SceneData, areaId: string): string[] {
  const children = scene.areas.filter((a) => a.parentId === areaId);
  return children.flatMap((c) => [c.id, ...descendantIds(scene, c.id)]);
}

export type Impact = {
  answers: number; childAreas: string[]; findings: number; ignitions: number;
  fires: string[]; toolboxLinks: number; empty: boolean;
};

/** What removing or archiving an item would affect. Only an empty item may be removed. */
export function impactOf(
  scene: SceneData, collection: SceneCollection, id: string, toolboxNodeIds: (string | undefined)[] = [],
): Impact {
  const areaIds = collection === "areas" ? new Set([id, ...descendantIds(scene, id)]) : new Set<string>();
  const areas = scene.areas.filter((a) => areaIds.has(a.id));
  const findings = scene.findings.filter((f) =>
    areaIds.has(f.areaId) || (collection === "fires" && f.fireId === id) || (collection === "findings" && f.id === id));
  const findingIds = new Set(findings.map((f) => f.id));
  const ignitions = scene.ignitions.filter((i) =>
    (i.areaId && areaIds.has(i.areaId)) || (i.originId && findingIds.has(i.originId))
    || (collection === "fires" && i.fireId === id) || (collection === "ignitions" && i.id === id));
  const fires = collection === "areas" ? scene.fires.filter((f) => f.areaIds.some((a) => areaIds.has(a))).map((f) => f.label) : [];
  const answers =
    areas.reduce((n, a) => n + Object.keys(a.values).length
      + Object.values(a.lists).reduce((m, l) => m + l.length, 0) + (a.status !== "not_started" ? 1 : 0), 0)
    + (collection === "ignitions" ? ignitions.reduce((n, i) =>
      n + Object.keys(i.values).length + (i.originId ? 1 : 0) + (/^Ignition \d+$/.test(i.label) ? 0 : 1) + (i.point ? 1 : 0) + (i.reference ? 1 : 0) + (i.history.length > 1 ? 1 : 0), 0) : 0)
    + (collection === "findings" ? findings.reduce((n, f) => n + (f.description ? 1 : 0) + (f.history.length > 1 ? 1 : 0), 0) : 0)
    + (collection === "fires" ? scene.fires.filter((f) => f.id === id)
      .reduce((n, f) => n + (f.notes ? 1 : 0) + f.areaIds.length + (f.relationship.type !== "not_determined" ? 1 : 0), 0) : 0);
  const childAreas = areas.filter((a) => a.id !== id).map((a) => a.label);
  // `toolboxNodeIds` lists the areas captured items point at; evidence and moves are read from the scene.
  const toolboxLinks = toolboxNodeIds.filter((n) => n && areaIds.has(n)).length
    + (scene.evidence ?? []).filter((e) => e.areaId && areaIds.has(e.areaId)).length
    + (scene.moves ?? []).filter((m) => m.to && areaIds.has(m.to)).length;
  const otherFindings = collection === "findings" ? 0 : findings.length;
  const otherIgnitions = collection === "ignitions" ? 0 : ignitions.length;
  const spreadFrom = collection === "fires"
    && scene.fires.some((f) => f.relationship.type === "spread_from" && f.relationship.fireId === id);
  return {
    answers, childAreas, findings: otherFindings, ignitions: otherIgnitions, fires, toolboxLinks,
    empty: !answers && !childAreas.length && !otherFindings && !otherIgnitions && !fires.length && !toolboxLinks && !spreadFrom,
  };
}

/** Removes an EMPTY item. Anything else must be archived. */
export function removeEmpty(
  scene: SceneData, collection: SceneCollection, id: string, toolboxNodeIds: (string | undefined)[] = [],
): SceneData {
  if (!impactOf(scene, collection, id, toolboxNodeIds).empty) {
    throw new Error("This holds records. Archive it with a reason instead.");
  }
  return { ...scene, [collection]: scene[collection].filter((i) => i.id !== id) };
}

/** Archives an item with everything that hangs off it, so nothing is left pointing at a hidden item. */
export function archive(
  scene: SceneData, ctx: SceneContext, collection: SceneCollection, id: string, reason: string,
): SceneData {
  if (!reason.trim()) throw new Error("Give a reason for archiving.");
  const areaIds = new Set(collection === "areas" ? [id, ...descendantIds(scene, id)] : []);
  const findingIds = new Set(scene.findings.filter((f) =>
    areaIds.has(f.areaId) || (collection === "fires" && f.fireId === id) || (collection === "findings" && f.id === id))
    .map((f) => f.id));
  const stamp = { at: ctx.now, by: ctx.actor, reason: reason.trim(), batch: ctx.newId() };
  const mark = <T extends SceneItem>(items: T[], hit: (item: T) => boolean): T[] =>
    items.map((i) => !i.archived && hit(i) ? { ...i, updatedAt: ctx.now, archived: stamp } : i);
  return {
    ...scene,
    areas: mark(scene.areas, (a) => areaIds.has(a.id)),
    fires: mark(scene.fires, (f) => collection === "fires" && f.id === id),
    findings: mark(scene.findings, (f) => findingIds.has(f.id)),
    ignitions: mark(scene.ignitions, (i) => (collection === "fires" && i.fireId === id)
      || (collection === "ignitions" && i.id === id)
      || !!(i.areaId && areaIds.has(i.areaId)) || !!(i.originId && findingIds.has(i.originId))),
  };
}

/** Restores one archive action, including the parents needed to see the item. */
export function restore(scene: SceneData, ctx: SceneContext, batch: string): SceneData {
  const unmark = <T extends SceneItem>(items: T[]): T[] => items.map((i) => {
    if (i.archived?.batch !== batch) return i;
    const { archived: _archived, ...rest } = i;
    return { ...rest, updatedAt: ctx.now } as T;
  });
  return {
    ...scene,
    areas: unmark(scene.areas).map((a) => ({ ...a, lists: Object.fromEntries(Object.entries(a.lists).map(([k, v]) => [k, unmark(v)])) })),
    fires: unmark(scene.fires),
    findings: unmark(scene.findings),
    ignitions: unmark(scene.ignitions),
  };
}

/** Active areas as the case tree lists them: by stream, each followed by its children. */
export function areaTree(scene: SceneData): { area: SceneArea; depth: number }[] {
  const walk = (areas: SceneArea[], depth: number): { area: SceneArea; depth: number }[] =>
    areas.flatMap((area) => [{ area, depth }, ...walk(active(scene.areas.filter((a) => a.parentId === area.id)), depth + 1)]);
  const roots = active(scene.areas.filter((a) => a.parentId === null));
  return walk(STREAM_ORDER.flatMap((stream) => roots.filter((a) => areaStream(a.kind) === stream)), 0);
}

/** The name shown for an area: numbered when a sibling, archived or not, has the same one. */
export function areaName(scene: SceneData, area: SceneArea): string {
  const key = (a: SceneArea) => a.label.trim().toLowerCase();
  const same = scene.areas.filter((a) => a.parentId === area.parentId && key(a) === key(area))
    .sort((a, b) => a.createdAt - b.createdAt || a.order - b.order || a.id.localeCompare(b.id));
  return same.length > 1 ? `${area.label} (${same.findIndex((a) => a.id === area.id) + 1})` : area.label;
}

/** Display path such as "Structure · Kitchen". */
export function areaPath(scene: SceneData, areaId: string | undefined): string {
  const names: string[] = [];
  const seen = new Set<string>();
  let area = scene.areas.find((a) => a.id === areaId);
  while (area && !seen.has(area.id)) {
    seen.add(area.id);
    names.unshift(areaName(scene, area));
    area = scene.areas.find((a) => a.id === area!.parentId);
  }
  return names.join(" · ");
}

/** One line per ignition, derived; different causes never collapse into one. */
export function causeSummary(scene: SceneData): { ignitionId: string; fire: string; ignition: string; area: string; status: FindingStatus; cause: string }[] {
  return active(scene.fires).flatMap((fire) => active(scene.ignitions.filter((i) => i.fireId === fire.id)).map((i) => ({
    ignitionId: i.id,
    fire: fire.label,
    ignition: i.label,
    area: areaPath(scene, i.areaId ?? scene.findings.find((f) => f.id === i.originId)?.areaId),
    status: currentStatus(i).status,
    cause: String(i.values.cause_classification ?? "Not recorded"),
  })));
}

/** A new case starts with one fire and one top-level area suited to its primary type. */
export function initialScene(ctx: SceneContext, investigationType: string): SceneData {
  const kind: AreaKind = /wildfire|wildland|bush/i.test(investigationType) ? "goa"
    : /transport|mobile|vehicle/i.test(investigationType) ? "motor_vehicle"
    : /structur/i.test(investigationType) ? "structure" : "general";
  const withArea = addArea(emptyScene(), ctx, { kind }).scene;
  return addFire(withArea, ctx, { stream: areaStream(kind) }).scene;
}

/** True while the starting fire and area are still untouched. */
export function isPristineScene(scene: SceneData): boolean {
  return !scene.findings.length && !scene.ignitions.length && scene.fires.length <= 1
    && !scene.reviewItems?.length && !scene.reviewLog?.length
    && scene.fires.every((f) => !f.notes && !f.areaIds.length && !f.archived && f.relationship.type === "not_determined")
    && scene.areas.filter((a) => a.parentId === null).length <= 1
    && scene.areas.every((a) => !a.archived && a.status === "not_started" && !Object.keys(a.values).length
      && !Object.values(a.lists).some((l) => l.length));
}
