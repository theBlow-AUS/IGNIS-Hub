/**
 * Role and integrity rules for replacing one scene with another. Used by the
 * app before saving and by the server on admission. It never edits `previous`.
 */
import { impactOf, type SceneCollection } from "./ops";
import { validateScene } from "./schema";
import { SAME_PERSON_MESSAGE, selfTechnicalReview, SHARED_RECORD_ACTOR } from "./review";
import { emptyScene, type ReviewLogEntry, type SceneData } from "./types";

type Obj = Record<string, any>;
const canonical = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v as Obj).filter((k) => (v as Obj)[k] !== undefined).sort().map((k) => `${k}:${canonical((v as Obj)[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "";
};
const denied = (message: string): never => { throw new Error(message); };

export function guardScene(
  previous: SceneData | undefined,
  next: unknown,
  role: string,
  badgeId: string | undefined,
  toolboxNodeIds: (string | undefined)[] = [],
): asserts next is SceneData {
  validateScene(next);
  const before = previous ?? emptyScene();
  if (canonical(before) === canonical(next)) return;
  if (role === "view_only") denied("View-only collaborators cannot change the scene.");
  const assisting = role === "assisting";
  const own = (item: Obj) => !!badgeId && item.createdBy.badgeId === badgeId;

  function compare(oldItem: Obj | undefined, item: Obj) {
    if (!oldItem) {
      const shared = item.createdBy.id === SHARED_RECORD_ACTOR.id && !!item.type;
      if (assisting && !own(item) && !shared) denied("You can only add records under your own name.");
      if (assisting && shared && Object.values(item.authors as Record<string, string>).some((a) => a !== badgeId)) {
        denied("Your entries must carry your own name.");
      }
      for (const entry of item.history ?? []) {
        if (assisting && entry.by.badgeId !== badgeId) denied("Status entries must carry your own name.");
      }
      return;
    }
    if (canonical(oldItem.createdBy) !== canonical(item.createdBy) || oldItem.createdAt !== item.createdAt) {
      denied("A record's original attribution cannot be replaced.");
    }
    if (oldItem.history) {
      const current = new Map((item.history as Obj[]).map((e) => [e.id, e]));
      for (const entry of oldItem.history as Obj[]) {
        if (canonical(current.get(entry.id)) !== canonical(entry)) denied("Status history cannot be altered or removed.");
      }
      const known = new Set((oldItem.history as Obj[]).map((e) => e.id));
      for (const entry of item.history as Obj[]) {
        if (assisting && !known.has(entry.id) && entry.by.badgeId !== badgeId) denied("Status entries must carry your own name.");
      }
    }
    if (!assisting) return;
    if (oldItem.values) {
      for (const key of new Set([...Object.keys(oldItem.values), ...Object.keys(item.values)])) {
        if (canonical(oldItem.values[key]) === canonical(item.values[key])) continue;
        const author = oldItem.authors[key];
        if (author && author !== badgeId) denied("Assisting investigators can only edit their own entries.");
        if (item.authors[key] !== badgeId) denied("Your entries must carry your own name.");
      }
      for (const [key, author] of Object.entries(item.authors)) {
        if (author !== oldItem.authors[key] && author !== badgeId) denied("Entry attribution cannot be reassigned.");
      }
    }
    // Everything else about another investigator's record is theirs to change.
    const core = ({ values, authors, edited, versions, history, updatedAt, lists, areaIds, startedAt, statusAt, ...rest }: Obj) => rest;
    if (!own(oldItem)) {
      if (canonical(core(oldItem)) !== canonical(core(item))) denied("Assisting investigators can only edit their own entries.");
      if ((oldItem.areaIds ?? []).some((id: string) => !item.areaIds.includes(id))) {
        denied("Assisting investigators can only edit their own entries.");
      }
    }
  }

  const areaIds = new Set((next.areas as Obj[]).map((a) => a.id));
  const targets: Record<string, Set<string>> = {
    areaId: areaIds,
    fireId: new Set((next.fires as Obj[]).map((f) => f.id)),
    ignitionId: new Set((next.ignitions as Obj[]).map((i) => i.id)),
    applianceId: new Set((next.areas as Obj[]).flatMap((a) => Object.values(a.lists as Record<string, Obj[]>).flat().map((e) => e.id))),
    comparisonOfId: new Set((next.evidence ?? []).map((e) => e.id)),
  };
  const kept = (old: Obj[] | undefined, current: Obj[] | undefined, message: string) => {
    const byId = new Map((current ?? []).map((e) => [e.id, e]));
    for (const entry of old ?? []) if (canonical(byId.get(entry.id)) !== canonical(entry)) denied(message);
  };

  // Evidence is archived, never erased; its custody log and area moves are append-only.
  const evidenceNow = new Map(((next.evidence ?? []) as Obj[]).map((e) => [e.id, e]));
  const evidenceBefore = new Map(((before.evidence ?? []) as Obj[]).map((e) => [e.id, e]));
  for (const id of evidenceBefore.keys()) if (!evidenceNow.has(id)) denied("Evidence items are archived, never deleted.");
  for (const item of evidenceNow.values()) {
    const old = evidenceBefore.get(item.id);
    for (const [key, known] of Object.entries(targets)) {
      if (item[key] && item[key] !== old?.[key] && !known.has(item[key])) denied("Evidence points to a record that does not exist.");
    }
    if (old) kept(old.custody, item.custody, "Custody entries cannot be altered or removed.");
    const known = new Set((old?.custody ?? []).map((c: Obj) => c.id));
    for (const entry of item.custody as Obj[]) {
      if (assisting && !known.has(entry.id) && entry.by.badgeId !== badgeId) denied("Custody entries must carry your own name.");
    }
    if (!old) {
      if (assisting && !own(item)) denied("You can only add records under your own name.");
      continue;
    }
    if (canonical(old.createdBy) !== canonical(item.createdBy) || old.createdAt !== item.createdAt) denied("A record's original attribution cannot be replaced.");
    if (old.exhibit !== item.exhibit && [...evidenceNow.values()].some((e) => e.id !== item.id && e.archived && e.exhibit.toLowerCase() === item.exhibit.toLowerCase())) {
      denied("An archived item's number cannot be used again.");
    }
    if (old.areaId !== item.areaId) denied("An item's capture area cannot be rewritten; record a move instead.");
    const content = ({ custody, updatedAt, ...rest }: Obj) => rest;
    if (assisting && !own(old) && canonical(content(old)) !== canonical(content(item))) denied("Assisting investigators can only edit their own entries.");
  }
  kept(before.moves, next.moves, "The move history cannot be altered or removed.");
  const moved = new Set((before.moves ?? []).map((m) => m.id));
  for (const move of next.moves ?? []) {
    if (moved.has(move.id)) continue;
    if (move.to && !areaIds.has(move.to)) denied("An item was moved to an area that does not exist.");
    if (assisting && move.by.badgeId !== badgeId) denied("Moves must carry your own name.");
  }

  // Bias review: entries are archived, never erased; the log is append-only.
  const reviewNow = new Map(((next.reviewItems ?? []) as Obj[]).map((i) => [i.id, i]));
  for (const old of (before.reviewItems ?? []) as Obj[]) if (!reviewNow.has(old.id)) denied("Records can be archived, not erased.");
  const reviewBefore = new Map(((before.reviewItems ?? []) as Obj[]).map((i) => [i.id, i]));
  for (const item of reviewNow.values()) {
    const old = reviewBefore.get(item.id);
    compare(old, item);
    kept(old?.versions, item.versions, "Saved wording cannot be altered or removed.");
    if (!assisting) continue;
    const saved = new Set((old?.versions ?? []).map((v: Obj) => v.id));
    for (const version of (item.versions ?? []) as Obj[]) {
      // Their own wording, or the wording already stored being moved into the history.
      const stored = old && (old.values[version.field] ?? "") === version.text;
      if (!saved.has(version.id) && version.by.badgeId !== badgeId && !stored) denied("Saved wording must carry your own name.");
    }
  }
  kept(before.reviewLog as Obj[] | undefined, next.reviewLog as Obj[] | undefined, "Review and leaving entries cannot be altered or removed.");
  const logged = new Set((before.reviewLog ?? []).map((e) => e.id));
  for (const entry of (next.reviewLog ?? []) as ReviewLogEntry[]) {
    if (logged.has(entry.id)) continue;
    if (assisting && entry.by.badgeId !== badgeId) denied("Review entries must carry your own name.");
    if (selfTechnicalReview(next.reviewLog!, entry)) denied(SAME_PERSON_MESSAGE);
  }

  for (const collection of ["areas", "fires", "findings", "ignitions"] as SceneCollection[]) {
    const incoming = new Map((next[collection] as Obj[]).map((i) => [i.id, i]));
    for (const oldItem of before[collection] as Obj[]) {
      const item = incoming.get(oldItem.id);
      if (!item) {
        if (!impactOf(before, collection, oldItem.id, toolboxNodeIds).empty) {
          denied("Records can be archived, not erased.");
        }
        if (assisting && !own(oldItem)) denied("Assisting investigators can only remove their own entries.");
        continue;
      }
      if (collection === "areas") {
        for (const [listId, entries] of Object.entries(oldItem.lists as Record<string, Obj[]>)) {
          for (const entry of entries) {
            const found = (item.lists[listId] ?? []).find((e: Obj) => e.id === entry.id);
            if (!found) denied("Records can be archived, not erased.");
          }
        }
        for (const [listId, entries] of Object.entries(item.lists as Record<string, Obj[]>)) {
          for (const entry of entries) compare((oldItem.lists[listId] ?? []).find((e: Obj) => e.id === entry.id), entry);
        }
      }
    }
    const old = new Map((before[collection] as Obj[]).map((i) => [i.id, i]));
    for (const item of next[collection] as Obj[]) compare(old.get(item.id), item);
  }
}
