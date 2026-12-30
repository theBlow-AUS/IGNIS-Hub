const SERVER_OWNED_SNAPSHOT_FIELDS = new Set([
  "shareToken",
  "shareTokenExpiresAt",
  "shareRole",
  "leadInvestigator",
  "collaborators",
]);

/**
 * Remove server-owned collaboration metadata from client snapshots before
 * persistence or when returning API snapshots. Apply recursively so a client
 * cannot hide a raw credential in nested snapshot data.
 */
export function sanitizeServerOwnedSnapshotFields<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((entry) => sanitizeServerOwnedSnapshotFields(entry)) as T;
  }
  if (!value || typeof value !== "object") return value;

  const cleaned: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!SERVER_OWNED_SNAPSHOT_FIELDS.has(key)) {
      cleaned[key] = sanitizeServerOwnedSnapshotFields(entry);
    }
  }
  return cleaned as T;
}
const TIME_BASIS_STRINGS = [
  "timeZoneId", "utcOffset", "incidentInstantUtc", "modelHourUtc",
  "readingDate", "readingTime", "incidentDate", "incidentTime",
] as const;

/**
 * Admit the case's weather time provenance. A sender that omits it cannot erase
 * it; a malformed one is rejected. It never alters recorded weather values.
 */
export function admitWeatherTimeBasis(
  authority: { weatherTimeBasis?: unknown } | undefined,
  incoming: Record<string, unknown>,
): void {
  const basis = incoming.weatherTimeBasis;
  if (basis === undefined) {
    if (authority?.weatherTimeBasis !== undefined) incoming.weatherTimeBasis = authority.weatherTimeBasis;
    return;
  }
  const record = (basis && typeof basis === "object" ? basis : {}) as Record<string, unknown>;
  const values = record.values;
  if (!Number.isInteger(record.version)
    || !TIME_BASIS_STRINGS.every((key) => typeof record[key] === "string" && (record[key] as string).length <= 100)
    || !Number.isFinite(record.lat) || !Number.isFinite(record.lon) || !Number.isFinite(record.fetchedAt)
    || !values || typeof values !== "object" || Array.isArray(values)
    || !Object.values(values).every((v) => typeof v === "string" || typeof v === "number")
    || JSON.stringify(basis).length > 20_000) {
    throw new Error("Invalid weather time basis");
  }
}
