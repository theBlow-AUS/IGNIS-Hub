/** Version, idempotency and admission rules for replacing a shared case snapshot. */
import { guardSceneSnapshot } from "./scene";
import { admitWeatherTimeBasis, sanitizeServerOwnedSnapshotFields } from "./snapshot";
import { guardToolboxSnapshot } from "./toolbox";

type Snapshot = Record<string, unknown>;

export const OPERATION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().map((key) =>
      `${JSON.stringify(key)}:${stableJson(object[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function sameJson(left: unknown, right: unknown): boolean {
  return stableJson(left) === stableJson(right);
}

type PriorOperation = { caseId: string; badgeId: string; requestHash: string };

/** A repeated operation ID replays only the identical request from the same member. */
export function decideOperation(
  prior: PriorOperation | undefined,
  request: { caseId: string; badgeId: string; requestHash: string; baseVersion: number },
  currentVersion: number,
): "replay" | "reused" | "conflict" | "apply" {
  if (prior) {
    return prior.caseId === request.caseId && prior.badgeId === request.badgeId
      && prior.requestHash === request.requestHash ? "replay" : "reused";
  }
  return currentVersion !== request.baseVersion ? "conflict" : "apply";
}

/**
 * The snapshot to store, or why it is refused. Custody, moves and review entries
 * can only be added to; view-only members cannot change anything.
 */
export function admitCaseWrite(
  stored: unknown, incoming: unknown, role: string, badgeId: string,
): { ok: true; snapshot: Snapshot; changed: boolean } | { ok: false; error: string } {
  const previous = stored as Snapshot;
  const next = sanitizeServerOwnedSnapshotFields(incoming) as Snapshot;
  try {
    guardToolboxSnapshot(previous, next, role, badgeId);
    admitWeatherTimeBasis(previous as { weatherTimeBasis?: unknown }, next);
    guardSceneSnapshot(previous, next, role, badgeId);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Invalid case update" };
  }
  const changed = !sameJson(previous, next);
  if (changed && role === "view_only") return { ok: false, error: "View-only collaborators cannot change the case." };
  return { ok: true, snapshot: next, changed };
}
