type DocumentItem = { id: string; type: string; [key: string]: unknown };

function documents(snapshot: unknown): DocumentItem[] {
  if (!snapshot || typeof snapshot !== "object") return [];
  const media = (snapshot as { mediaItems?: unknown }).mediaItems;
  if (!Array.isArray(media)) return [];
  return media.filter((item): item is DocumentItem =>
    item !== null && typeof item === "object" && item.type === "document" && typeof item.id === "string",
  );
}

export function documentDelta(previous: unknown, next: unknown) {
  const before = documents(previous);
  const after = documents(next);
  const oldIds = new Set(before.map((item) => item.id));
  const nextIds = new Set(after.map((item) => item.id));
  return {
    addedIds: after.filter((item) => !oldIds.has(item.id)).map((item) => item.id),
    removedIds: before.filter((item) => !nextIds.has(item.id)).map((item) => item.id),
  };
}

/** Use inside a row-locked transaction so independent writers cannot clobber each other. */
export function applyDocumentOperations(
  snapshot: { mediaItems?: unknown[] },
  additions: DocumentItem[],
  removedIds: string[],
) {
  const removed = new Set(removedIds);
  const items = Array.isArray(snapshot.mediaItems) ? snapshot.mediaItems : [];
  const kept = items.filter((item) =>
    !item || typeof item !== "object" || !removed.has((item as { id?: string }).id ?? ""));
  const known = new Set(kept.map((item) => (item as { id?: string } | null)?.id));
  return { ...snapshot, mediaItems: [
    ...kept,
    ...additions.filter((item) => !known.has(item.id)),
  ] };
}

/** General snapshot saves must not revert documents committed by another device. */
export function preserveServerDocuments(
  server: { mediaItems?: unknown[] },
  incoming: { mediaItems?: unknown[] },
) {
  const ownMedia = Array.isArray(incoming.mediaItems) ? incoming.mediaItems : [];
  return {
    ...incoming,
    mediaItems: [
      ...ownMedia.filter((item) => !item || typeof item !== "object"
        || (item as { type?: string }).type !== "document"),
      ...documents(server),
    ],
  };
}