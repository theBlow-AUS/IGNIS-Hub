/**
 * Merge by permanent ID. Additions from both sides survive and status histories
 * are combined. With a `base` (the last copy both sides agreed on) a change made
 * on one side only is taken; a value changed on both sides keeps the local
 * answer and is returned for conflict review. Without a base, any two differing
 * answers go to review.
 */
import {
  DETERMINATION_FIELDS, emptyScene, EVIDENCE_REFERENCE_FIELDS, EVIDENCE_TEXT_FIELDS,
  type AreaMove, type SceneData, type SceneValue,
} from "./types";
import { effectiveArea } from "./evidence";
import { VERSIONED_FIELDS, withVersions } from "./review";
import { areaPath } from "./ops";
import { validateScene } from "./schema";

export type SceneConflict = { key: string; label: string; yours: unknown; theirs: unknown };
export type SceneMerge = { scene: SceneData; conflicts: SceneConflict[]; added: number; changed: boolean };

type Obj = Record<string, any>;
const canonical = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v as Obj).filter((k) => (v as Obj)[k] !== undefined).sort().map((k) => `${k}:${canonical((v as Obj)[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "";
};
const blank = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);

/** Every item and list entry in a scene, by permanent ID. */
function index(scene: SceneData | undefined): Map<string, Obj> {
  const items = new Map<string, Obj>();
  if (!scene) return items;
  for (const item of [...scene.areas, ...scene.fires, ...scene.findings, ...scene.ignitions, ...(scene.evidence ?? []), ...(scene.reviewItems ?? [])] as Obj[]) {
    items.set(item.id, item);
    for (const entries of Object.values((item.lists ?? {}) as Record<string, Obj[]>)) {
      for (const entry of entries) items.set(entry.id, entry);
    }
  }
  return items;
}

export function mergeScene(
  local: SceneData | undefined,
  incoming: SceneData | undefined,
  accepted: (key: string) => boolean = () => false,
  base?: SceneData,
): SceneMerge {
  const mine = local ?? emptyScene();
  if (!incoming) return { scene: mine, conflicts: [], added: 0, changed: false };
  validateScene(incoming);
  const agreed = index(base);
  const conflicts: SceneConflict[] = [];
  let added = 0;

  /** `was` is the agreed value; `known` says whether an agreed copy exists. */
  const pick = (key: string, label: string, yours: unknown, theirs: unknown, known: boolean, was: unknown, emptyValue?: unknown): unknown => {
    if (canonical(yours) === canonical(theirs)) return yours;
    if (known) {
      if (canonical(yours) === canonical(was)) return theirs;
      if (canonical(theirs) === canonical(was)) return yours;
    } else {
      if (blank(theirs) || theirs === emptyValue) return yours;
      if (blank(yours) || yours === emptyValue) return theirs;
    }
    conflicts.push({ key, label, yours, theirs });
    return accepted(key) ? theirs : yours;
  };

  function mergeAnswers(key: string, label: string, yours: Obj, theirs: Obj, probableRule: boolean) {
    const before = agreed.get(yours.id);
    const values: Record<string, SceneValue> = { ...yours.values };
    const authors: Record<string, string> = { ...yours.authors };
    for (const field of new Set([...Object.keys(yours.values), ...Object.keys(theirs.values)])) {
      const value = theirs.values[field] as SceneValue | undefined;
      const rival = probableRule && value === "Probable" && values[field] !== "Probable"
        && (DETERMINATION_FIELDS as readonly string[]).includes(field)
        ? DETERMINATION_FIELDS.find((id) => id !== field && values[id] === "Probable" && theirs.values[id] !== "Probable") : undefined;
      let next: unknown;
      if (rival) {
        const conflictKey = `${key}:${field}`;
        conflicts.push({ key: conflictKey, label: `${label} → Probable determination`, yours: rival, theirs: field });
        if (!accepted(conflictKey)) continue;
        delete values[rival];
        next = value;
      } else {
        next = pick(`${key}:${field}`, `${label} → ${field}`, values[field], value, !!before, before?.values[field]);
      }
      if (next !== values[field]) {
        if (next === undefined) delete values[field];
        else values[field] = next as SceneValue;
        if (theirs.authors?.[field]) authors[field] = theirs.authors[field];
      }
    }
    return { values, authors };
  }

  function mergeItems<T extends Obj>(yours: T[], theirs: T[], combine: (a: T, b: T) => T): T[] {
    const byId = new Map(yours.map((i) => [i.id, i]));
    const incomingIds = new Set(theirs.map((i) => i.id));
    // Removed on their side and untouched here: honour the removal.
    for (const item of yours) {
      const before = agreed.get(item.id);
      if (before && !incomingIds.has(item.id) && canonical(before) === canonical(item)) byId.delete(item.id);
    }
    for (const item of theirs) {
      const existing = byId.get(item.id);
      if (existing) byId.set(item.id, combine(existing, item));
      else {
        const before = agreed.get(item.id);
        if (before && canonical(before) === canonical(item)) continue; // removed here
        byId.set(item.id, item);
        added++;
      }
    }
    return [...byId.values()];
  }

  const history = (a: Obj[], b: Obj[]) =>
    [...new Map([...a, ...b].map((e) => [e.id, e])).values()].sort((x, y) => x.at - y.at || x.id.localeCompare(y.id));

  function scalars(key: string, label: string, yours: Obj, theirs: Obj, names: [string, string, unknown?][]) {
    const before = agreed.get(yours.id);
    const out: Obj = { ...yours, updatedAt: Math.max(yours.updatedAt, theirs.updatedAt) };
    if (yours.edited || theirs.edited) {
      // Each detail keeps the later of the two edit times.
      out.edited = { ...yours.edited };
      for (const [key, stamp] of Object.entries((theirs.edited ?? {}) as Record<string, { at: number }>)) {
        if (!out.edited[key] || stamp.at > out.edited[key].at) out.edited[key] = stamp;
      }
    }
    for (const [name, title, emptyValue] of names) {
      const value = pick(`${key}:${name}`, `${label} → ${title}`, yours[name], theirs[name], !!before, before?.[name], emptyValue);
      if (value === undefined) delete out[name]; else out[name] = value;
    }
    if (canonical(yours.archived) !== canonical(theirs.archived)) {
      const theyChanged = !before || canonical(before.archived) !== canonical(theirs.archived);
      const iChanged = !!before && canonical(before.archived) !== canonical(yours.archived);
      if (before && theyChanged && !iChanged) {
        if (theirs.archived) out.archived = theirs.archived; else delete out.archived;
      } else if (theyChanged && theirs.archived) {
        // Without an agreed copy, archiving is always put to review.
        const conflictKey = `${key}:archived`;
        conflicts.push({ key: conflictKey, label: `${label} → Archived`, yours: yours.archived?.reason ?? "Not archived", theirs: theirs.archived.reason });
        if (accepted(conflictKey)) out.archived = theirs.archived;
      }
    }
    return out;
  }

  /** Earliest start and latest status time; both are only ever added to. */
  const times = (a: Obj, b: Obj): Obj => ({
    ...(a.startedAt ?? b.startedAt) !== undefined ? { startedAt: Math.min(a.startedAt ?? b.startedAt, b.startedAt ?? a.startedAt) } : {},
    ...(a.statusAt ?? b.statusAt) !== undefined ? { statusAt: Math.max(a.statusAt ?? 0, b.statusAt ?? 0) } : {},
  });
  const scene: SceneData = {
    schemaVersion: 1,
    areas: mergeItems(mine.areas, incoming.areas, (a, b) => {
      const key = `areas:${a.id}`, label = a.label;
      const lists: Obj = { ...a.lists };
      for (const [listId, entries] of Object.entries(b.lists)) {
        lists[listId] = mergeItems(a.lists[listId] ?? [], entries, (x, y) => ({
          ...(scalars(`${key}:${listId}:${x.id}`, `${label} → ${listId}`, x, y, []) as typeof x),
          ...mergeAnswers(`${key}:${listId}:${x.id}`, `${label} → ${listId}`, x, y, false),
        }));
      }
      return {
        ...(scalars(key, label, a, b, [["label", "Name"], ["status", "Examination status", "not_started"], ["noAccessReason", "No access reason"], ["parentId", "Parent area"]]) as typeof a),
        ...mergeAnswers(key, label, a, b, false),
        ...times(a, b),
        lists: lists as typeof a.lists,
      };
    }),
    fires: mergeItems(mine.fires, incoming.fires, (a, b) => {
      const before = agreed.get(a.id);
      const unset = (r: Obj) => r.type === "not_determined" && !r.basis;
      const relationship = !before && unset(a.relationship) ? b.relationship
        : !before && unset(b.relationship) ? a.relationship
          : pick(`fires:${a.id}:relationship`, `${a.label} → Relationship`, a.relationship, b.relationship, !!before, before?.relationship) as typeof a.relationship;
      // Area links: additions from either side survive; an agreed link removed on one side stays removed.
      const was = new Set<string>(before?.areaIds ?? []);
      const areaIds = [...new Set([...a.areaIds, ...b.areaIds])]
        .filter((id) => !was.has(id) || (a.areaIds.includes(id) && b.areaIds.includes(id)));
      return {
        ...(scalars(`fires:${a.id}`, a.label, a, b, [["label", "Name"], ["stream", "Stream"], ["notes", "Notes"]]) as typeof a),
        areaIds,
        relationship,
      };
    }),
    findings: mergeItems(mine.findings, incoming.findings, (a, b) => ({
      ...(scalars(`findings:${a.id}`, "Origin finding", a, b, [["areaId", "Area"], ["description", "Description"]]) as typeof a),
      history: history(a.history, b.history) as typeof a.history,
    })),
    ignitions: mergeItems(mine.ignitions, incoming.ignitions, (a, b) => ({
      ...(scalars(`ignitions:${a.id}`, a.label, a, b, [["label", "Name"], ["areaId", "Area"], ["originId", "Origin finding"], ["point", "Point"], ["reference", "Reference"]]) as typeof a),
      ...mergeAnswers(`ignitions:${a.id}`, a.label, a, b, true),
      history: history(a.history, b.history) as typeof a.history,
    })),
  };
  const custody = (a: Obj[], b: Obj[]) =>
    [...new Map([...b, ...a].map((e) => [e.id, e])).values()].sort((x, y) => x.at - y.at || x.id.localeCompare(y.id));
  if (mine.evidence || incoming.evidence) {
    scene.evidence = mergeItems(mine.evidence ?? [], incoming.evidence ?? [], (a, b) => {
      const names: [string, string, unknown?][] = [
        ["exhibit", "Exhibit number"], ["type", "Type"], ["status", "Status", "observed"], ["description", "Description"],
        ["gps", "GPS"], ...[...EVIDENCE_TEXT_FIELDS, ...EVIDENCE_REFERENCE_FIELDS].map((key): [string, string] => [key, key]),
      ];
      const before = agreed.get(a.id);
      const was = new Set<string>(before?.photoIds ?? []);
      return {
        ...(scalars(`evidence:${a.id}`, `Evidence ${a.exhibit}`, a, b, names) as typeof a),
        photoIds: [...new Set([...a.photoIds, ...b.photoIds])].filter((id) => !was.has(id) || (a.photoIds.includes(id) && b.photoIds.includes(id))),
        custody: custody(a.custody, b.custody) as typeof a.custody,
      };
    });
  }
  if (mine.moves || incoming.moves) {
    const moves = new Map<string, AreaMove>([...(incoming.moves ?? []), ...(mine.moves ?? [])].map((m) => [m.id, m]));
    scene.moves = [...moves.values()].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
    const known = new Set((base?.moves ?? []).map((m) => m.id));
    const theirIds = new Set((incoming.moves ?? []).map((m) => m.id));
    const where = (area: string | null) => area ? areaPath(scene, area) || "Area not found" : "Not assigned to an area";
    for (const last of new Map((incoming.moves ?? []).map((m) => [`${m.kind}:${m.itemId}`, m])).values()) {
      const { kind, itemId } = last;
      const forItem = (m: AreaMove) => m.kind === kind && m.itemId === itemId;
      const ownNew = (mine.moves ?? []).some((m) => forItem(m) && (base ? !known.has(m.id) : !theirIds.has(m.id)));
      const theirNew = !base || (incoming.moves ?? []).some((m) => forItem(m) && !known.has(m.id));
      if (!ownNew || !theirNew) continue;
      const yours = effectiveArea(mine, kind, itemId, undefined);
      const theirs = effectiveArea(incoming, kind, itemId, undefined);
      if (yours === theirs) continue;
      const key = `moves:${kind}:${itemId}`;
      conflicts.push({ key, label: "Area of a captured item", yours: where(yours), theirs: where(theirs) });
      // The history keeps both moves; a further entry states which one stands.
      const latest = scene.moves!.filter(forItem).at(-1)!;
      const choice = accepted(key) ? theirs : yours;
      if (latest.to !== choice) {
        const by = (mine.moves ?? []).filter(forItem).at(-1)!.by;
        scene.moves!.push({ id: `keep:${latest.id}`.slice(0, 200), kind, itemId, from: latest.to, to: choice, by, at: latest.at + 1 });
      }
    }
  }

  if (mine.reviewItems || incoming.reviewItems) {
    scene.reviewItems = mergeItems(mine.reviewItems ?? [], incoming.reviewItems ?? [], (a, b) => {
      const before = agreed.get(a.id);
      // Where both sides reworded an answer, neither wording is lost.
      const clashed = (VERSIONED_FIELDS[a.type] ?? []).some((f) => a.values[f] !== b.values[f]
        && (!before || (a.values[f] !== before.values[f] && b.values[f] !== before.values[f])));
      const [x, y] = clashed ? [withVersions(a), withVersions(b)] : [a, b];
      const merged = {
        ...(scalars(`reviewItems:${a.id}`, "Bias review", x, y, []) as typeof a),
        ...mergeAnswers(`reviewItems:${a.id}`, "Bias review", x, y, false),
      };
      // The edit time follows whichever answer was kept.
      for (const field of Object.keys(merged.edited ?? {})) {
        if (x.values[field] === y.values[field]) continue;
        const stamp = merged.values[field] === y.values[field] ? y.edited?.[field] : x.edited?.[field];
        if (stamp) merged.edited![field] = stamp;
      }
      const versions = new Map([...(y.versions ?? []), ...(x.versions ?? [])].map((v) => [v.id, v]));
      if (versions.size) merged.versions = [...versions.values()].sort((m, n) => m.at - n.at || m.id.localeCompare(n.id));
      return merged;
    });
  }
  if (mine.reviewLog || incoming.reviewLog) {
    // Entries are never edited, so both sides' entries are simply combined.
    const log = new Map([...(incoming.reviewLog ?? []), ...(mine.reviewLog ?? [])].map((e) => [e.id, e]));
    scene.reviewLog = [...log.values()].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  }

  // Refuse a combination that would break links (for example two-way fire spread).
  validateScene(scene);
  return { scene, conflicts, added, changed: canonical(scene) !== canonical(mine) };
}
