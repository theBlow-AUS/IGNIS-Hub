/**
 * Cases, backups and snapshots written before the scene model kept area and
 * cause answers in case-level sections. They are not converted. Stored cases
 * keep those answers; older portable copies that hold them are refused.
 */
export const SUPERSEDED_SECTION_IDS = [
  "room_fire_damage", "structure_origin_areas", "bush_origin_areas", "bush_ia_coords", "sector_ext_damage",
  "ext_damage_general", "int_damage_general", "property_info", "ind_transport", "mobile_vehicle", "mobile_fire",
  "cause", "cause_analysis", "wildfire_ignition", "bush_ign_sources",
] as const;

/** Sections whose answers later moved onto areas or into the evidence register. */
export const MOVED_SECTION_IDS = [
  "elec_appliances", "smoke_alarm_det", "circuit_breakers", "ext_doors_windows", "energy_storage_systems",
  "excavation", "detection_suppression", "electrical_appliances", "evidence",
] as const;

export const OLDER_COPY_MESSAGE =
  "This copy was made by an earlier development version that recorded rooms, equipment, evidence and causes differently. " +
  "It cannot be opened by this version. Nothing on this device has been changed.";

const answered = (v: unknown) => v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && v.length === 0);

export function isSupersededCopy(value: unknown): boolean {
  const c = value as { scene?: unknown; navTree?: { rooms?: unknown[]; wildfireOrigins?: unknown[] }; formSections?: unknown };
  if (!c || typeof c !== "object") return false;
  const holds = (ids: readonly string[]) => Array.isArray(c.formSections) && c.formSections.some((s) =>
    ids.includes(s?.id) && ((s.repeatRows?.length ?? 0) > 0 || (s.fields ?? []).some((f: { id?: string; value?: unknown }) =>
      // CCTV is still asked of the case; it simply has its own section now.
      !String(f?.id).startsWith("cctv_") && answered(f?.value))));
  if (holds(MOVED_SECTION_IDS)) return true;
  if (c.scene !== undefined) return false;
  if (c.navTree?.rooms?.length || c.navTree?.wildfireOrigins?.length) return true;
  return holds(SUPERSEDED_SECTION_IDS);
}

export function assertCurrentCopy(value: unknown): void {
  if (isSupersededCopy(value)) throw new Error(OLDER_COPY_MESSAGE);
}
