/** Names and shapes shared by the app and the Hub. */
import { fromBase64Url, toBase64Url } from "./encoding";

export const HUB_PATH = "/hub/v1";
export const DEFAULT_PORT = 8787;
export const DEFAULT_ADMIN_PORT = 8788;
export const SETUP_CODE_TTL_MS = 10 * 60 * 1000;
export const JOIN_CODE_TTL_MS = 72 * 60 * 60 * 1000;
/** The lifetimes offered for invites and join codes. The Hub refuses any other. */
export const LIFETIME_HOURS = [6, 12, 24, 72, 168, 336, 504] as const;
export const DEFAULT_CODE_HOURS = 72;
export const lifetimeLabel = (hours: number) => (hours <= 24 ? `${hours} hours` : `${hours / 24} days`);
export type CodeKind = "one" | "group";
/** What the Hub administrator allows. */
export type HubPolicy = { groupCodes: boolean; maxGroupHours: number; leadApproval: boolean };
export const DEFAULT_POLICY: HubPolicy = { groupCodes: true, maxGroupHours: 504, leadApproval: true };
/** A join code as the case lead sees it. `id` is not the code and cannot be used as one. */
export type CaseCode = {
  id: string; kind: CodeKind; role: "assisting" | "view_only"; createdAt: number; expiresAt: number;
  state: "open" | "expired" | "cancelled" | "used"; joined: number; waiting: number;
};
/** Small enough that a dropped connection costs little. */
export const CHUNK_BYTES = 256 * 1024;
export const MAX_PHOTO_BYTES = 40 * 1024 * 1024;
/** Stored in a case's share field to say it syncs with a Hub and never elsewhere. */
export const HUB_SHARE_PREFIX = "hub:";

export type PairingDetails = {
  v: 1;
  /** Hub public key, base64url. */
  k: string;
  /** Addresses on the local network, tried first. */
  a: string[];
  /** Public HTTPS address through Tailscale Funnel, if set. */
  t?: string;
  /** One-time setup code. */
  c: string;
  n: string;
};

export type HubAddressUpdate = { local: string[]; internet?: string | null };

const PAIR_PREFIX = "ignishub://pair?d=";

export function pairingLink(details: PairingDetails): string {
  return PAIR_PREFIX + toBase64Url(new TextEncoder().encode(JSON.stringify(details)));
}

const address = (url: unknown, protocols: string[]) =>
  typeof url === "string" && url.length < 200 && protocols.some((protocol) => url.startsWith(protocol));

/** Validates address updates using the same limits and schemes as a pairing link. */
export function parseHubAddressUpdate(value: unknown): HubAddressUpdate {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("This Ignis Hub address update is not valid.");
  }
  const update = value as Record<string, unknown>;
  if (!Array.isArray(update.local) || update.local.length > 8
    || !update.local.every((url) => address(url, ["http://", "https://"]))) {
    throw new Error("This Ignis Hub address update is not valid.");
  }
  const hasInternet = Object.hasOwn(update, "internet");
  if (hasInternet && update.internet !== null && !address(update.internet, ["https://"])) {
    throw new Error("This Ignis Hub address update is not valid.");
  }
  return { local: [...update.local] as string[], ...(hasInternet ? { internet: update.internet as string | null } : {}) };
}

export function parsePairingLink(text: string): PairingDetails {
  const link = text.trim();
  if (!link.startsWith(PAIR_PREFIX)) throw new Error("This is not an Ignis Hub link.");
  let value: PairingDetails;
  try {
    value = JSON.parse(new TextDecoder().decode(fromBase64Url(link.slice(PAIR_PREFIX.length)))) as PairingDetails;
  } catch {
    throw new Error("The Ignis Hub link is incomplete. Copy the whole link and try again.");
  }
  if (value?.v !== 1 || typeof value.k !== "string" || fromBase64Url(value.k).length !== 32 || typeof value.c !== "string"
    || !Array.isArray(value.a) || value.a.length > 8 || !value.a.every((url) => address(url, ["http://", "https://"]))
    || (value.t !== undefined && !address(value.t, ["https://"]))) {
    throw new Error("This Ignis Hub link is not valid.");
  }
  return value;
}

/** A photo's permanent name within a case, independent of any device's file path. */
export type PhotoRef = `media:${string}` | `photo:${string}:marked` | `photo:${string}:original`;
export const isPhotoRef = (value: unknown): value is PhotoRef =>
  typeof value === "string" && value.length <= 300 && /^(media:[^:]+|photo:[^:]+:(marked|original))$/.test(value);

/** The SHA-256 a stored case names a photo by, from `missing-media:media-<sha256>.<ext>`. */
export const namedSha256 = (uri: unknown): string | null =>
  typeof uri === "string" ? /^missing-media:media-([0-9a-f]{64})\.[a-z0-9]{1,5}$/i.exec(uri)?.[1]?.toLowerCase() ?? null : null;

export type PhotoFile = { ref: PhotoRef; sha256: string; size: number; ext: string };
