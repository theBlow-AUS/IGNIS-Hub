import type { AreaItemKind, SceneData } from "@workspace/scene-core";

type Obj = Record<string, any>;
const LINKED: [string, AreaItemKind][] = [
  ["mediaItems", "media"], ["photoLog", "photo"], ["sketches", "sketch"],
  ["structuralModels", "model"], ["transcriptions", "transcript"],
];

const items = (snapshot: Obj, key: string): Obj[] => (Array.isArray(snapshot[key]) ? snapshot[key] : []);
const linkedItems = (snapshot: Obj): { item: Obj; kind: AreaItemKind }[] => [
  ...LINKED.flatMap(([key, kind]) => items(snapshot, key).map((item) => ({ item, kind }))),
  ...(snapshot.structuralModel ? [{ item: { id: "case-model", ...snapshot.structuralModel }, kind: "model" as const }] : []),
];

/**
 * Area links on captured items. A link to an area the case does not have is
 * refused, the capture link of a stored item never changes (moves are appended
 * to the scene instead), and assisting investigators move only their own items.
 */
export function guardAreaLinks(previous: Obj | undefined, next: Obj, role: string, badgeId: string): void {
  const scene = next.scene as SceneData | undefined;
  const areas = new Set((scene?.areas ?? []).map((a) => a.id));
  const before = new Map(previous ? linkedItems(previous).map(({ item, kind }) => [`${kind}:${item.id}`, item]) : []);
  for (const { item, kind } of linkedItems(next)) {
    const old = before.get(`${kind}:${item.id}`);
    if (old && old.areaId !== item.areaId) throw new Error("An item's capture area cannot be rewritten; record a move instead.");
    if (item.areaId !== undefined && !old && !areas.has(item.areaId)) throw new Error("An item points to an area this case does not have.");
  }
  const toolbox = (snapshot: Obj | undefined): Obj[] => (snapshot?.toolbox?.records ?? []);
  const storedNodes = new Map(toolbox(previous).map((r) => [r.id, r.links?.nodeId]));
  for (const record of toolbox(next)) {
    const nodeId = record.links?.nodeId;
    if (nodeId && nodeId !== storedNodes.get(record.id) && !areas.has(nodeId)) {
      throw new Error("A measurement points to an area this case does not have.");
    }
  }
  if (role !== "assisting") return;
  const known = new Set(((previous?.scene as SceneData | undefined)?.moves ?? []).map((m) => m.id));
  const authors = new Map<string, string | undefined>([
    ...linkedItems(next).map(({ item, kind }) => [`${kind}:${item.id}`, item.authorBadgeId ?? item.photographerBadgeId] as [string, string | undefined]),
    ...toolbox(next).map((r) => [`toolbox:${r.id}`, r.authorBadgeId] as [string, string | undefined]),
  ]);
  for (const move of scene?.moves ?? []) {
    if (!known.has(move.id) && authors.get(`${move.kind}:${move.itemId}`) !== badgeId) {
      throw new Error("Assisting investigators can only move their own items.");
    }
  }
}

