/** Device-only record of the last agreed scene and unreviewed differences. */
import { mergeScene, type SceneConflict } from "./merge";
import type { SceneData } from "./types";

export type SceneSync = { base?: SceneData; theirs?: SceneData; conflicts: SceneConflict[] };

/** Applies a server copy to the local scene without discarding unpushed work. */
export function receiveScene(
  local: SceneData | undefined, sync: SceneSync | undefined, incoming: SceneData | undefined,
): { scene: SceneData | undefined; sceneSync: SceneSync | undefined } {
  if (!incoming) return { scene: local, sceneSync: sync };
  if (!local) return { scene: incoming, sceneSync: { base: incoming, conflicts: [] } };
  const merge = mergeScene(local, incoming, () => false, sync?.base);
  // Earlier unreviewed differences stay listed while both values still differ.
  const found = new Map(merge.conflicts.map((c) => [c.key, c]));
  for (const old of sync?.conflicts ?? []) {
    if (!found.has(old.key) && mergeScene(local, incoming).conflicts.some((c) => c.key === old.key)) found.set(old.key, old);
  }
  const conflicts = [...found.values()];
  return {
    scene: merge.scene,
    sceneSync: { base: incoming, conflicts, ...(conflicts.length ? { theirs: incoming } : {}) },
  };
}

/** Records the investigator's choice for one difference. */
export function resolveSceneConflict(
  scene: SceneData, sync: SceneSync, key: string, useTheirs: boolean,
): { scene: SceneData; sceneSync: SceneSync } {
  const next = useTheirs && sync.theirs ? mergeScene(scene, sync.theirs, (k) => k === key).scene : scene;
  const conflicts = sync.conflicts.filter((c) => c.key !== key);
  return {
    scene: next,
    sceneSync: { base: sync.base, conflicts, ...(conflicts.length ? { theirs: sync.theirs } : {}) },
  };
}
