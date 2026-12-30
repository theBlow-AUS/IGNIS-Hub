/** Bias review records: answers that merge one by one, and an append-only log. */
import { currentStatus, stamped, type SceneContext } from "./ops";
import type {
  ReviewItem, ReviewItemType, ReviewLogEntry, ReviewVersion, SceneData, SceneValue, StatusEntry,
} from "./types";

/** The single records have fixed IDs and no owner: each answer carries its own author. */
export const SHARED_RECORD_ACTOR = { id: "case", name: "" };
export const reviewItemId = (type: "impression" | "influences" | "opinion", targetId?: string) =>
  type === "opinion" ? `opinion:${targetId}` : `review:${type}`;

/** A finding or ignition that is still an opinion about origin or cause. */
export const isLive = (item: { archived?: unknown; history: StatusEntry[] }) =>
  !item.archived && currentStatus(item).status !== "ruled_out";

function answered(item: ReviewItem, ctx: SceneContext, field: string, value: SceneValue | undefined): ReviewItem {
  const values = { ...item.values }, authors = { ...item.authors };
  if (value === undefined || value === null || value === "" || (Array.isArray(value) && !value.length)) delete values[field];
  else values[field] = value;
  if (ctx.actor.badgeId) authors[field] = ctx.actor.badgeId;
  return stamped(item, { ...item, values, authors, updatedAt: ctx.now }, ctx, [field], (i, key) => i.values[key], true);
}

/** Answers whose earlier wording is kept. */
export const VERSIONED_FIELDS: Partial<Record<ReviewItemType, string[]>> = {
  info: ["said", "from", "received", "confirmation"],
  impression: ["text"],
};
const storedVersions = (item: ReviewItem, field: string) =>
  (item.versions ?? []).filter((v) => v.field === field).sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
const shortHash = (text: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16);
};

/** The current wording if it has not been saved to the history yet. */
function pendingVersion(item: ReviewItem, field: string): ReviewVersion | undefined {
  const value = item.values[field];
  const text = typeof value === "string" ? value : "";
  const last = storedVersions(item, field).at(-1);
  if (last ? last.text === text : !text) return undefined;
  const stamp = item.edited?.[field] ?? { at: item.updatedAt, by: item.createdBy };
  // The same edit saved on two devices is one version.
  const id = `${field}:${stamp.at}:${shortHash(text)}`;
  return item.versions?.some((v) => v.id === id) ? undefined : { id, field, text, at: stamp.at, by: stamp.by ?? item.createdBy };
}

/** Every wording of one answer, oldest first, including one not yet saved to the history. */
export function versionsOf(item: ReviewItem, field: string): ReviewVersion[] {
  const pending = pendingVersion(item, field);
  return [...storedVersions(item, field), ...(pending ? [pending] : [])].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
}

/** Adds the current wording to the history. Returns the same item if there is nothing to add. */
export function withVersions(item: ReviewItem): ReviewItem {
  const added = (VERSIONED_FIELDS[item.type] ?? []).flatMap((field) => pendingVersion(item, field) ?? []);
  return added.length ? { ...item, versions: [...(item.versions ?? []), ...added] } : item;
}

/** Saves wording to the history when a field is left. Unchanged scenes are returned as they are. */
export function commitVersions(scene: SceneData, id: string): SceneData {
  const item = scene.reviewItems?.find((i) => i.id === id);
  if (!item) return scene;
  const next = withVersions(item);
  return next === item ? scene : { ...scene, reviewItems: scene.reviewItems!.map((i) => i.id === id ? next : i) };
}

/** Sets one answer on a single record, creating the record the first time. */
export function setReviewAnswer(
  scene: SceneData, ctx: SceneContext, type: "impression" | "influences" | "opinion",
  field: string, value: SceneValue | undefined, targetId?: string,
): SceneData {
  const id = reviewItemId(type, targetId);
  const items = scene.reviewItems ?? [];
  const found = items.find((i) => i.id === id) ?? {
    id, type, ...(targetId ? { targetId } : {}), createdBy: SHARED_RECORD_ACTOR, createdAt: 0, updatedAt: ctx.now,
    order: 0, values: {}, authors: {},
  };
  return { ...scene, reviewItems: [...items.filter((i) => i.id !== id), answered(found, ctx, field, value)] };
}

export function addReviewItem(
  scene: SceneData, ctx: SceneContext, type: "info" | "alternative",
  values: Record<string, SceneValue> = {}, targetId?: string,
): { scene: SceneData; id: string } {
  const items = scene.reviewItems ?? [];
  let item: ReviewItem = {
    id: ctx.newId(), type, ...(targetId ? { targetId } : {}), createdBy: ctx.actor, createdAt: ctx.now, updatedAt: ctx.now,
    order: items.length, values: {}, authors: {},
  };
  for (const [field, value] of Object.entries(values)) item = answered(item, ctx, field, value);
  return { scene: { ...scene, reviewItems: [...items, item] }, id: item.id };
}

function change(scene: SceneData, id: string, apply: (item: ReviewItem) => ReviewItem): SceneData {
  if (!scene.reviewItems?.some((i) => i.id === id)) throw new Error("That review entry no longer exists.");
  return { ...scene, reviewItems: scene.reviewItems.map((i) => i.id === id ? apply(i) : i) };
}

export const setReviewItemAnswer = (scene: SceneData, ctx: SceneContext, id: string, field: string, value: SceneValue | undefined) =>
  change(scene, id, (item) => answered(item, ctx, field, value));

export function archiveReviewItem(scene: SceneData, ctx: SceneContext, id: string, reason: string): SceneData {
  if (!reason.trim()) throw new Error("Give a reason for archiving.");
  return change(scene, id, (i) => ({ ...i, updatedAt: ctx.now, archived: { at: ctx.now, by: ctx.actor, reason: reason.trim(), batch: ctx.newId() } }));
}

export const reviewItems = (scene: SceneData | undefined, type: ReviewItemType, targetId?: string): ReviewItem[] =>
  (scene?.reviewItems ?? []).filter((i) => i.type === type && !i.archived && (targetId === undefined || i.targetId === targetId))
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));

export const reviewLog = (scene: SceneData | undefined): ReviewLogEntry[] =>
  [...(scene?.reviewLog ?? [])].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));

type ReviewEntry = Extract<ReviewLogEntry, { kind: "review" }>;
type Who = { id: string; badgeId?: string };
const samePerson = (a: Who, b: Who) => (a.id !== "local" && a.id === b.id) || (!!a.badgeId && a.badgeId === b.badgeId)
  || (a.id === "local" && b.id === "local");

export const SAME_PERSON_MESSAGE = "The person who recorded the investigator review cannot record the technical review.";

/** True when this entry would let one person review their own opinions. */
export function selfTechnicalReview(log: ReviewLogEntry[], entry: ReviewLogEntry): boolean {
  if (entry.kind !== "review" || entry.role === "administrative") return false;
  const other = entry.role === "technical" ? "investigator" : "technical";
  return log.some((e) => e.kind === "review" && e.id !== entry.id && (e as ReviewEntry).role === other && samePerson(e.by, entry.by));
}

type Input<T> = T extends unknown ? Omit<T, "id" | "at" | "by"> : never;
export type ReviewLogInput = Input<ReviewLogEntry>;

export function addLog(scene: SceneData, ctx: SceneContext, input: ReviewLogInput): SceneData {
  if ((input.kind === "check" || input.kind === "leaving_mark") && input.decision !== "resolved"
    && input.decision !== "reopened" && !input.reason.trim()) throw new Error("Give a reason.");
  if (input.kind === "review") {
    if (!ctx.actor.name.trim()) throw new Error("Add your name before recording a review.");
    if (!input.statement.trim()) throw new Error("Write a short statement for the review.");
  }
  const entry = { ...input, id: ctx.newId(), at: ctx.now, by: ctx.actor } as ReviewLogEntry;
  if (selfTechnicalReview(scene.reviewLog ?? [], entry)) throw new Error(SAME_PERSON_MESSAGE);
  return { ...scene, reviewLog: [...(scene.reviewLog ?? []), entry] };
}

type Decision = Extract<ReviewLogEntry, { decision: string }>;

/** Every decision recorded against a check or leaving line, oldest first. */
export const decisionsFor = (scene: SceneData | undefined, kind: "check" | "leaving_mark", key: string): Decision[] =>
  reviewLog(scene).filter((e): e is Decision => e.kind === kind && (e as Decision).key === key);

/**
 * The decision that still applies: the latest one, unless it was reopened or
 * was made against a record that has since changed.
 */
export function decisionFor(scene: SceneData | undefined, kind: "check" | "leaving_mark", key: string, state: string): Decision | undefined {
  const latest = decisionsFor(scene, kind, key).at(-1);
  return latest && latest.decision !== "reopened" && latest.state === state ? latest : undefined;
}
