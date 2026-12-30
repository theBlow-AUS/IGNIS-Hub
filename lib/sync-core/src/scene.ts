import { assertCurrentCopy, guardScene, validateScene, type SceneData } from "@workspace/scene-core";
import { guardAreaLinks } from "./areaLinks";

type Snapshot = Record<string, unknown>;

/** Structure and links only, for a case being published for the first time. */
export function admitNewScene(snapshot: Snapshot): void {
  delete snapshot.sceneSync;
  assertCurrentCopy(snapshot);
  if (snapshot.scene !== undefined) validateScene(snapshot.scene);
  guardAreaLinks(undefined, snapshot, "lead", "");
}

/**
 * Full-snapshot writes obey the same role rules as the app. The stored case is
 * never changed here; a refused write leaves it exactly as it was.
 */
export function guardSceneSnapshot(previous: Snapshot, next: Snapshot, role: string, badgeId: string): void {
  delete next.sceneSync;
  if (next.scene === undefined) {
    // A sender without the scene has no authority to erase it.
    if (previous.scene !== undefined) next.scene = previous.scene;
    guardAreaLinks(previous, next, role, badgeId);
    return;
  }
  const toolbox = next.toolbox as { records?: { deletedAt?: number; links?: { nodeId?: string } }[] } | undefined;
  guardScene(previous.scene as SceneData | undefined, next.scene, role, badgeId,
    (toolbox?.records ?? []).filter((r) => !r.deletedAt).map((r) => r.links?.nodeId));
  guardAreaLinks(previous, next, role, badgeId);
}
