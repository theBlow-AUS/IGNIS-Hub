/** One definition of each discipline's vocabulary, used by the UI and reports. */
import type { AreaKind, SceneData, SceneStream, Ignition, SceneArea } from "./types";

export const AREA_KINDS: Record<AreaKind, { label: string; stream: SceneStream; parents: (AreaKind | null)[] }> = (() => {
  const entry = (label: string, stream: SceneStream, ...parents: (AreaKind | null)[]) => ({ label, stream, parents });
  return {
    structure: entry("Structure", "structure", null),
    external: entry("External", "structure", "structure"),
    room: entry("Room", "structure", "structure"),
    hallway: entry("Hallway", "structure", "structure"),
    roof_void: entry("Roof void", "structure", "structure"),
    subfloor: entry("Subfloor", "structure", "structure"),
    other_space: entry("Other space", "structure", "structure"),
    motor_vehicle: entry("Motor vehicle", "mobile", null),
    caravan: entry("Caravan / motorhome", "mobile", null),
    vessel: entry("Vessel", "mobile", null),
    machinery: entry("Machinery / plant", "mobile", null),
    exterior: entry("Exterior", "mobile", "motor_vehicle", "caravan", "machinery"),
    engine_compartment: entry("Engine compartment", "mobile", "motor_vehicle", "caravan"),
    passenger_compartment: entry("Passenger compartment / interior", "mobile", "motor_vehicle", "caravan"),
    cargo_compartment: entry("Cargo compartment", "mobile", "motor_vehicle", "caravan"),
    underbody: entry("Underbody", "mobile", "motor_vehicle", "caravan", "machinery"),
    accommodation: entry("Accommodation", "mobile", "caravan", "vessel"),
    exterior_deck: entry("Exterior / deck", "mobile", "vessel"),
    cabin: entry("Cabin", "mobile", "vessel"),
    engine_fuel_compartment: entry("Engine and fuel compartment", "mobile", "vessel"),
    bilge: entry("Bilge", "mobile", "vessel"),
    power_unit: entry("Engine / power unit", "mobile", "machinery"),
    operator_station: entry("Operator station", "mobile", "machinery"),
    hydraulics: entry("Hydraulics", "mobile", "machinery"),
    attachments: entry("Attachments / working end", "mobile", "machinery"),
    goa: entry("General Origin Area (GOA)", "wildfire", null),
    soa: entry("Specific Origin Area (SOA)", "wildfire", "goa"),
    ia: entry("Ignition Area (IA)", "wildfire", "soa"),
    general: entry("General area", "general", null, "general"),
  };
})();

/** Parts created with a new vehicle. Investigators can add or remove them. */
export const AREA_TEMPLATES: Partial<Record<AreaKind, AreaKind[]>> = {
  motor_vehicle: ["exterior", "engine_compartment", "passenger_compartment", "cargo_compartment", "underbody"],
  caravan: ["exterior", "engine_compartment", "passenger_compartment", "cargo_compartment", "underbody", "accommodation"],
  vessel: ["exterior_deck", "cabin", "accommodation", "engine_fuel_compartment", "bilge"],
  machinery: ["exterior", "power_unit", "operator_station", "hydraulics", "attachments", "underbody"],
};

export const STREAM_LABELS: Record<SceneStream, string> = {
  wildfire: "Wildfire", structure: "Structure", mobile: "Mobile property", general: "General",
};

export const EXAMINATION_LABELS = {
  not_started: "Not started", in_progress: "In progress", examined: "Examined", no_access: "No access",
} as const;

export const FINDING_STATUS_LABELS = { possible: "Possible", supported: "Supported", ruled_out: "Ruled out" } as const;

export const areaStream = (kind: AreaKind): SceneStream => AREA_KINDS[kind].stream;

/** The AREA decides the term, so one fire can carry wildfire and structural wording. */
export function originTerm(kind: AreaKind): string {
  if (kind === "goa" || kind === "soa" || kind === "ia") return AREA_KINDS[kind].label;
  return areaStream(kind) === "mobile" ? "Compartment/Area of Origin" : "Area of Origin";
}

export const pointTerm = (stream: SceneStream): string =>
  stream === "wildfire" ? "Ignition Point" : "Point of Origin";

export function ignitionStream(scene: SceneData, ignition: Pick<Ignition, "areaId" | "originId" | "fireId">): SceneStream {
  const areaId = ignition.areaId ?? scene.findings.find((f) => f.id === ignition.originId)?.areaId;
  const area: SceneArea | undefined = scene.areas.find((a) => a.id === areaId);
  return area ? areaStream(area.kind) : scene.fires.find((f) => f.id === ignition.fireId)?.stream ?? "general";
}

export const SEPARATE_FIRE_REMINDER =
  "Before treating this as a separate ignition, consider whether it could result from fire spread, " +
  "falling or burning material, collapse, embers or spotting, utilities, or suppression activity " +
  "(see NFPA 921 23.2.1).";
