import { createHash, randomBytes } from "node:crypto";

export const SHARE_TOKEN_TTL_MS = 72 * 60 * 60 * 1000;

/** A 256-bit base64url credential; callers must retain the complete value. */
export function generateShareToken(): string {
  return randomBytes(32).toString("base64url");
}

/** One-way lookup key. Never send this digest to a share recipient. */
export function digestShareToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function isShareTokenExpired(createdAt: number, now = Date.now()): boolean {
  return now >= createdAt + SHARE_TOKEN_TTL_MS;
}

export function isLegacyShareToken(token: string): boolean {
  return /^[A-Z0-9]{6}$/i.test(token);
}

export function hasLinkedBadge(linkedBadgeId: string | null, claimedBadgeId: string): boolean {
  return linkedBadgeId !== null && linkedBadgeId === claimedBadgeId;
}

export function isShareCredentialActive(
  createdAt: number,
  revokedAt: number | null,
  now = Date.now(),
): boolean {
  return revokedAt === null && !isShareTokenExpired(createdAt, now);
}

export function isHandoverClaimable(
  allowedRole: string,
  createdAt: number,
  revokedAt: number | null,
  now = Date.now(),
): boolean {
  return allowedRole.startsWith("lead:")
    && isShareCredentialActive(createdAt, revokedAt, now);
}

export function isShareCredentialRevocable(allowedRole: string): boolean {
  return allowedRole.startsWith("lead:")
    || allowedRole === "assisting"
    || allowedRole === "view_only";
}

/**
 * Recipients may voluntarily choose read-only access, but may never elevate
 * beyond the role encoded by the issuer. Lead is reserved for handover logic.
 */
export function resolveCollaboratorRole(
  allowedRole: string,
  requestedRole: "view_only" | "assisting" | "lead",
): "view_only" | "assisting" {
  if (allowedRole === "view_only" || requestedRole === "view_only") return "view_only";
  return "assisting";
}