/** Itemised evidence, its custody log, and where captured items belong. */
import {
  EVIDENCE_TEXT_FIELDS, type AreaItemKind, type AreaMove, type CustodyEntry, type EvidenceItem,
  type SceneActor, type SceneData,
} from "./types";
import { stamped, type SceneContext } from "./ops";

export const evidenceItems = (scene: SceneData | undefined): EvidenceItem[] =>
  [...(scene?.evidence ?? [])].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));

/** Keeps two investigators working offline from both creating "1". */
export function exhibitPrefix(actor: SceneActor): string {
  const badge = (actor.badgeId ?? "").replace(/[^A-Za-z0-9]/g, "").slice(0, 12);
  const initials = actor.name.split(/\s+/).map((part) => part[0] ?? "").join("").replace(/[^A-Za-z]/g, "").slice(0, 4);
  return (badge || initials || "X").toUpperCase();
}

/** The next number for this investigator, counting archived items so none is reused. */
export function suggestExhibit(scene: SceneData | undefined, actor: SceneActor): string {
  const prefix = exhibitPrefix(actor);
  const used = (scene?.evidence ?? []).map((e) => e.exhibit.startsWith(`${prefix}-`) ? Number(e.exhibit.slice(prefix.length + 1)) : 0);
  return `${prefix}-${Math.max(0, ...used.filter(Number.isFinite)) + 1}`;
}

const sameNumber = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Items sharing an exhibit number, for the investigators to resolve. Nothing is renumbered for them. */
export function duplicateExhibitIds(scene: SceneData | undefined): Set<string> {
  const groups = new Map<string, string[]>();
  for (const e of scene?.evidence ?? []) {
    const key = e.exhibit.trim().toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), e.id]);
  }
  return new Set([...groups.values()].filter((ids) => ids.length > 1).flat());
}

export type EvidenceChanges = Partial<Omit<EvidenceItem, "id" | "createdBy" | "createdAt" | "updatedAt" | "order" | "archived" | "custody">>;

export function addEvidence(
  scene: SceneData, ctx: SceneContext, input: EvidenceChanges = {},
): { scene: SceneData; id: string } {
  const items = scene.evidence ?? [];
  const item: EvidenceItem = {
    id: ctx.newId(), createdBy: ctx.actor, createdAt: ctx.now, updatedAt: ctx.now, order: items.length,
    exhibit: suggestExhibit(scene, ctx.actor), type: "physical", description: "", status: "observed",
    photoIds: [], custody: [],
  };
  const next = { ...scene, evidence: [...items, item] };
  return { scene: updateEvidence(next, ctx, item.id, input), id: item.id };
}

function change(scene: SceneData, id: string, apply: (item: EvidenceItem) => EvidenceItem): SceneData {
  if (!scene.evidence?.some((e) => e.id === id)) throw new Error("That evidence item no longer exists.");
  return { ...scene, evidence: scene.evidence.map((e) => e.id === id ? apply(e) : e) };
}

export function updateEvidence(scene: SceneData, ctx: SceneContext, id: string, changes: EvidenceChanges): SceneData {
  return change(scene, id, (item) => {
    const next: Record<string, unknown> = { ...item, ...changes, updatedAt: ctx.now };
    for (const [key, value] of Object.entries(changes)) if (value === undefined || value === "" && key !== "description") delete next[key];
    const result = next as unknown as EvidenceItem;
    if (changes.exhibit !== undefined) {
      if (!changes.exhibit.trim()) throw new Error("An evidence item needs an exhibit number.");
      if (!sameNumber(changes.exhibit, item.exhibit)
        && scene.evidence!.some((e) => e.id !== id && e.archived && sameNumber(e.exhibit, changes.exhibit!))) {
        throw new Error("That number belonged to an archived item and cannot be used again.");
      }
    }
    return stamped(item, result, ctx, Object.keys(changes), (e, key) => (e as unknown as Record<string, unknown>)[key]);
  });
}

export function archiveEvidence(scene: SceneData, ctx: SceneContext, id: string, reason: string): SceneData {
  if (!reason.trim()) throw new Error("Give a reason for archiving.");
  return change(scene, id, (item) => ({ ...item, updatedAt: ctx.now, archived: { at: ctx.now, by: ctx.actor, reason: reason.trim(), batch: ctx.newId() } }));
}

export type CustodyInput = Omit<CustodyEntry, "id" | "by" | "at">;

export function addCustody(scene: SceneData, ctx: SceneContext, id: string, input: CustodyInput): SceneData {
  if (!input.from.trim() && !input.to.trim()) throw new Error("Say who the item passed from or to.");
  return change(scene, id, (item) => {
    if (input.corrects && !item.custody.some((e) => e.id === input.corrects)) throw new Error("The corrected entry no longer exists.");
    const entry: CustodyEntry = { ...input, id: ctx.newId(), by: ctx.actor, at: ctx.now };
    if (!entry.corrects) delete entry.corrects;
    return { ...item, updatedAt: ctx.now, custody: [...item.custody, entry] };
  });
}

export const isCollected = (item: EvidenceItem) => !["observed", "photographed"].includes(item.status);

/** Plain statements of what the log does not show. They never block work. */
export function custodyGaps(item: EvidenceItem): string[] {
  const corrected = new Set(item.custody.map((e) => e.corrects).filter(Boolean));
  const log = item.custody.filter((e) => !corrected.has(e.id)).sort((a, b) => a.when.localeCompare(b.when) || a.at - b.at);
  const gaps: string[] = [];
  if (isCollected(item) && !log.length) gaps.push("Collected, but no custodian is recorded.");
  log.forEach((entry, i) => {
    if (!entry.to.trim()) gaps.push(`Entry ${i + 1} does not say who received the item.`);
    const before = log[i - 1];
    if (before && before.to.trim() && entry.from.trim() && !sameNumber(before.to, entry.from)) {
      gaps.push(`Entry ${i + 1} is from ${entry.from}, but the item was last recorded with ${before.to}.`);
    }
    if (before && !entry.from.trim()) gaps.push(`Entry ${i + 1} does not say who handed the item over.`);
  });
  return gaps;
}

/** Every evidence text answer, for validation and merge. */
export const EVIDENCE_TEXT = EVIDENCE_TEXT_FIELDS;

const newest = (a: AreaMove, b: AreaMove) => b.at - a.at || b.id.localeCompare(a.id);

export function movesFor(scene: SceneData | undefined, kind: AreaItemKind, itemId: string): AreaMove[] {
  return (scene?.moves ?? []).filter((m) => m.kind === kind && m.itemId === itemId).sort((a, b) => -newest(a, b));
}

/** Where an item now belongs: its latest move, else where it was captured. */
export function effectiveArea(scene: SceneData | undefined, kind: AreaItemKind, itemId: string, captured: string | undefined): string | null {
  const history = movesFor(scene, kind, itemId);
  return history.length ? history[history.length - 1]!.to : captured ?? null;
}

/** Appends one move per item that is not already there. The items themselves are untouched. */
export function moveItems(
  scene: SceneData, ctx: SceneContext, items: { kind: AreaItemKind; itemId: string; captured?: string }[], to: string | null,
): SceneData {
  if (to && !scene.areas.some((a) => a.id === to)) throw new Error("That area no longer exists.");
  const added: AreaMove[] = [];
  for (const item of items) {
    const from = effectiveArea(scene, item.kind, item.itemId, item.captured);
    if (from === to) continue;
    const latest = movesFor(scene, item.kind, item.itemId).at(-1);
    added.push({ id: ctx.newId(), kind: item.kind, itemId: item.itemId, from, to, by: ctx.actor, at: Math.max(ctx.now, (latest?.at ?? 0) + 1) });
  }
  return added.length ? { ...scene, moves: [...(scene.moves ?? []), ...added] } : scene;
}
