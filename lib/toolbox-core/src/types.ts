/** First-party measurement records. Device availability never implies accuracy. */
export type ToolboxSource = "phone-measured" | "manually entered" | "imported" | "calculated";
export type ToolboxTool = "incline" | "bearing" | "notebook" | "calculator" | "acoustic" | "magnetic" | "instrument";
export type ToolboxValue = { label: string; value: number; unit: string };
export type ToolboxLink = { nodeId?: string; locationLabel?: string; referencePoint?: string; mediaIds?: string[] };
export type ToolboxInstrument = {
  id: string; revision: number; authorId: string; name: string; kind: string;
  make: string; model: string; serial: string; unit: string; rangeMin?: number; rangeMax?: number;
  resolution?: string; uncertainty?: string; calibrationDate?: string; calibrationDue?: string;
  certificateMediaId?: string; certificateCaseId?: string; certificateUri?: string;
  calibrationStatus: "unverified"; updatedAt: number;
};
export type ToolboxSample = { elapsedMs: number; x: number; y: number; z: number };
export type ToolboxAudioAnalysis = {
  analysisWindowStartSeconds: number; analysisWindowDurationSeconds: number; waveformStartSeconds: number;
  sampleRate: number; durationSeconds: number; frequencyResolutionHz: number;
  dominantHz: number | null; peakRelative: number; clipped: boolean;
  waveform: number[]; spectrum: { hz: number; relative: number }[];
  pulseOnsetsSeconds: number[]; medianCadenceSeconds: number | null; warnings: string[];
};
export type ToolboxReading = {
  schemaVersion: 1; id: string; revision: number; tool: ToolboxTool; source: ToolboxSource;
  authorId: string; authorName: string; authorBadgeId?: string; capturedAt: number; utcOffsetMinutes: number;
  updatedAt: number; title: string; notes: string; method: string; material?: string; links: ToolboxLink;
  values: ToolboxValue[]; quality: string[]; includeInReport: boolean;
  device: { platform: string; model: string; validation: "unverified" };
  location?: { latitude: number; longitude: number; accuracy?: number; timestamp: number };
  bearing?: { degrees: number; reference: "true" | "magnetic" | "unknown"; accuracy?: number; ageMs: number; convention: string };
  incline?: { rawDegrees: number; referenceDegrees: number; axis: string; stable: boolean };
  calculation?: { formula: string; version: 1; inputs: ToolboxValue[] };
  session?: {
    startedAt?: number; endedAt?: number; durationMs: number; interrupted: boolean;
    samples?: ToolboxSample[]; reference?: { x: number; y: number; z: number };
    channel?: "OS-calibrated" | "uncalibrated"; coordinateConvention: string;
    audio?: ToolboxAudioAnalysis; rawMediaId?: string; rawMediaUri?: string; requestedRateHz?: number; effectiveRateHz?: number;
  };
  instrument?: ToolboxInstrument;
  imported?: { originalMediaId: string; originalUri?: string; filename: string; claimedTime: string; claimedLocation: string; importedAt: number; originalRow: Record<string, string> };
  /** Immutable original plus prior full revisions, including before logical removal. */
  history: Omit<ToolboxReading, "history">[];
  deletedAt?: number;
};
export type ToolboxData = { schemaVersion: 1; records: ToolboxReading[]; instruments: ToolboxInstrument[] };
export type ToolboxCommand =
  | { kind: "adopt"; record: ToolboxReading }
  | { kind: "batch"; records: ToolboxReading[] }
  | { kind: "save"; record: ToolboxReading; expectedRevision?: number }
  | { kind: "remove"; id: string; expectedRevision: number }
  | { kind: "instrument"; instrument: ToolboxInstrument; expectedRevision?: number };
export type ToolboxActor = { id: string; name: string; badgeId?: string; role: "lead" | "assisting" | "view_only" };
export const emptyToolbox = (): ToolboxData => ({ schemaVersion: 1, records: [], instruments: [] });
export const TOOLBOX_LIMITS = { records: 300, instruments: 100, revisions: 20, samples: 1200, durationMs: 60_000, fileBytes: 8 * 1024 * 1024, metadataBytes: 3 * 1024 * 1024 } as const;
export const TOOLBOX_SAFETY = "Supplementary observations only. Phone sensors are not validated instruments. Do not use an ordinary phone in a potentially explosive atmosphere or use these tools to decide whether a scene is safe.";
