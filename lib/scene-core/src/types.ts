/** Scene model: physical areas, fire events, origin findings and ignitions. */

export type SceneStream = "wildfire" | "structure" | "mobile" | "general";

export type AreaKind =
  | "structure" | "external" | "room" | "hallway" | "roof_void" | "subfloor" | "other_space"
  | "motor_vehicle" | "caravan" | "vessel" | "machinery"
  | "exterior" | "engine_compartment" | "passenger_compartment" | "cargo_compartment" | "underbody"
  | "accommodation" | "exterior_deck" | "cabin" | "engine_fuel_compartment" | "bilge"
  | "power_unit" | "operator_station" | "hydraulics" | "attachments"
  | "goa" | "soa" | "ia"
  | "general";

export type SceneValue = string | number | boolean | string[] | { latitude: number; longitude: number; accuracy?: number } | null;
export type SceneActor = { id: string; name: string; badgeId?: string; /** Stable ID of the device that made the entry. The name is as typed, not verified. */ deviceId?: string };

export type EditStamp = { at: number; by?: SceneActor };
export type SceneItem = {
  id: string;
  createdBy: SceneActor;
  createdAt: number;
  updatedAt: number;
  order: number;
  /** When each answer or detail last changed; review entries also record who. */
  edited?: Record<string, EditStamp>;
  /** Archived items are hidden and restorable, never destroyed. */
  archived?: { at: number; by: SceneActor; reason: string; batch: string };
};

/** Form answers, plus the badge that last wrote each one (own-entry rule). */
export type SceneAnswers = { values: Record<string, SceneValue>; authors: Record<string, string> };

export type SceneListEntry = SceneItem & SceneAnswers;

export type ExaminationStatus = "not_started" | "in_progress" | "examined" | "no_access";

export type SceneArea = SceneItem & SceneAnswers & {
  kind: AreaKind;
  parentId: string | null;
  label: string;
  status: ExaminationStatus;
  noAccessReason?: string;
  /** When anything was first recorded here, and when the status was last set. */
  startedAt?: number;
  statusAt?: number;
  /** Doors, windows, walls, outlets, damage sectors. */
  lists: Record<string, SceneListEntry[]>;
};

export type FireRelationship =
  | { type: "not_determined"; basis?: string }
  | { type: "separate_ignition"; basis?: string }
  | { type: "spread_from"; fireId: string; basis?: string };

export type SceneFire = SceneItem & {
  label: string;
  stream: SceneStream;
  notes: string;
  areaIds: string[];
  relationship: FireRelationship;
};

export type FindingStatus = "possible" | "supported" | "ruled_out";

/** Append-only. The newest entry is the current status. */
export type StatusEntry = { id: string; status: FindingStatus; reason: string; by: SceneActor; at: number };

export type OriginFinding = SceneItem & {
  fireId: string;
  areaId: string;
  /** The three-dimensional space and its boundaries. */
  description: string;
  history: StatusEntry[];
};

export type Ignition = SceneItem & SceneAnswers & {
  fireId: string;
  originId?: string;
  areaId?: string;
  label: string;
  point?: { latitude: number; longitude: number; accuracy?: number };
  /** Local reference or measurement. The precise point is always optional. */
  reference?: string;
  history: StatusEntry[];
};

export const EVIDENCE_TYPES = {
  physical: "Physical item", debris: "Debris / fire debris", liquid: "Liquid", electrical: "Electrical / appliance",
  swab: "Swab", comparison: "Comparison sample", digital: "Digital / CCTV", document: "Document", other: "Other",
} as const;
export const EVIDENCE_STATUSES = {
  observed: "Observed only", photographed: "Photographed in place", collected: "Collected",
  released: "Released", returned: "Returned", destroyed: "Destroyed",
} as const;
export type EvidenceType = keyof typeof EVIDENCE_TYPES;
export type EvidenceStatus = keyof typeof EVIDENCE_STATUSES;

/** Append-only. A mistake is corrected by a further entry that names the one it corrects. */
export type CustodyEntry = {
  id: string; from: string; to: string; when: string; purpose: string; place: string;
  sealCondition: string; notes: string; corrects?: string; by: SceneActor; at: number;
};

/** Text answers of an evidence item. Laboratory results are kept as reported and never interpreted. */
export const EVIDENCE_TEXT_FIELDS = [
  "position", "collectedBy", "collectedAt", "method", "container", "sealNumber",
  "labName", "labReference", "labDate", "labTests", "labResult", "labResultDate",
] as const;
export const EVIDENCE_REFERENCE_FIELDS = ["areaId", "fireId", "ignitionId", "applianceId", "comparisonOfId", "labReportId"] as const;

export type EvidenceItem = SceneItem
  & Partial<Record<(typeof EVIDENCE_TEXT_FIELDS)[number], string>>
  & Partial<Record<(typeof EVIDENCE_REFERENCE_FIELDS)[number], string>>
  & {
    exhibit: string;
    type: EvidenceType;
    description: string;
    status: EvidenceStatus;
    gps?: { latitude: number; longitude: number; accuracy?: number };
    photoIds: string[];
    custody: CustodyEntry[];
  };

export type AreaItemKind = "media" | "photo" | "sketch" | "model" | "transcript" | "toolbox" | "evidence";

/**
 * One move of a captured item between areas. Append-only: the item and its file
 * are never edited, and the newest entry says where the item now belongs.
 */
export type AreaMove = {
  id: string; kind: AreaItemKind; itemId: string; from: string | null; to: string | null; by: SceneActor; at: number;
};

/**
 * Bias review answers. "info" and "alternative" are repeat entries; "opinion"
 * (one per finding or ignition), "impression" and "influences" are single
 * records with a fixed ID, so two devices filling one in merge answer by answer.
 */
export const REVIEW_ITEM_TYPES = ["info", "impression", "opinion", "alternative", "influences"] as const;
export type ReviewItemType = (typeof REVIEW_ITEM_TYPES)[number];
/** One saved wording of an answer. Append-only; the answer itself stays in `values`. */
export type ReviewVersion = { id: string; field: string; text: string; at: number; by: SceneActor };
export type ReviewItem = SceneItem & SceneAnswers & { type: ReviewItemType; targetId?: string; versions?: ReviewVersion[] };

export const REVIEW_ROLES = { investigator: "Investigator review", administrative: "Administrative review", technical: "Technical review" } as const;
export type ReviewRole = keyof typeof REVIEW_ROLES;
/** What a review saw: one line per opinion or supporting answer, with a fingerprint of it. */
export type ReviewedItem = { key: string; label: string; hash: string };

/** Append-only, like a custody entry. A correction is a further entry. */
export type ReviewLogEntry = { id: string; at: number; by: SceneActor } & (
  | { kind: "check"; key: string; label?: string; state?: string; decision: "resolved" | "noted" | "reopened"; reason: string }
  | { kind: "leaving_mark"; key: string; label?: string; state?: string; decision: "not_needed" | "cannot" | "reopened"; reason: string }
  | {
    kind: "review"; role: ReviewRole; stage?: "on_scene" | "report_preparation" | "reviewer"; statement: string;
    openItems: string[]; reviewed: ReviewedItem[]; documentation?: string; interest?: string; outcome?: string;
  }
  | { kind: "leaving"; outstanding: string[]; note: string }
);

export type SceneData = {
  schemaVersion: 1;
  areas: SceneArea[];
  fires: SceneFire[];
  findings: OriginFinding[];
  ignitions: Ignition[];
  /** Absent on scenes written before the evidence register. */
  evidence?: EvidenceItem[];
  moves?: AreaMove[];
  reviewItems?: ReviewItem[];
  reviewLog?: ReviewLogEntry[];
};

export const SCENE_LIMITS = {
  areas: 500, fires: 50, findings: 500, ignitions: 500, listEntries: 200,
  values: 200, history: 100, text: 8192, label: 200, bytes: 2 * 1024 * 1024,
  evidence: 1000, custody: 200, moves: 5000, photos: 200,
  reviewItems: 3000, reviewLog: 3000, reviewed: 3000, versions: 1000,
} as const;

export const emptyScene = (): SceneData => ({ schemaVersion: 1, areas: [], fires: [], findings: [], ignitions: [] });

/** Only one of these may be "Probable" within one ignition. */
export const DETERMINATION_FIELDS = ["AccidentalDetermination", "IncendDetermination", "NaturalDetermination"] as const;
