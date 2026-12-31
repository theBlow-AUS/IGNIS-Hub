/**
 * Invites (which connect a device) and join codes (which ask for one case):
 * who may still use one, and what to tell a device that holds a dead one. Only
 * hashes are stored. These lifetimes belong to the Hub alone.
 */
import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import {
  DEFAULT_CODE_HOURS, DEFAULT_POLICY, LIFETIME_HOURS, randomBytes, SETUP_CODE_TTL_MS, toBase64Url,
  type CaseCode, type CodeKind, type HubPolicy,
} from "@workspace/hub-core";
import { sha256Hex } from "./files";
import type { HubDatabase, HubStore } from "./store";
import {
  hubCodeUsesTable, hubDevicesTable, hubJoinCodesTable, hubMembersTable, hubSetupCodesTable, sharedCasesTable,
} from "./schema";

type Tx = Parameters<Parameters<HubDatabase["transaction"]>[0]>[0];
type Invite = typeof hubSetupCodesTable.$inferSelect;
export type Problem = { code: string; error: string };

const HOUR = 60 * 60 * 1000;
export const isLifetime = (hours: unknown): hours is number => (LIFETIME_HOURS as readonly unknown[]).includes(hours);
export const policyOf = (store: HubStore): HubPolicy => ({ ...DEFAULT_POLICY, ...store.settings.policy });

export const hasUsed = async (tx: Tx | HubDatabase, digest: string, deviceId: string) => (await tx.select().from(hubCodeUsesTable)
  .where(and(eq(hubCodeUsesTable.digest, digest), eq(hubCodeUsesTable.deviceId, deviceId)))).length > 0;
export const recordUse = (tx: Tx, digest: string, deviceId: string) =>
  tx.insert(hubCodeUsesTable).values({ digest, deviceId, usedAt: Date.now() }).onConflictDoNothing();

/** Why a device that has not used this invite cannot use it now. */
export async function inviteProblem(tx: Tx | HubDatabase, invite: Invite): Promise<Problem | null> {
  if (invite.kind === "one") {
    if (invite.usedBy) return { code: "CODE_INVALID", error: "This setup code was already used. Show a new QR code on the Hub." };
    return invite.expiresAt <= Date.now() ? { code: "CODE_INVALID", error: "This setup code has expired. Show a new QR code on the Hub." } : null;
  }
  if (invite.cancelledAt !== null) return { code: "INVITE_CANCELLED", error: "This invite was cancelled. Ask the Hub administrator for a new one." };
  if (invite.expiresAt <= Date.now()) return { code: "INVITE_EXPIRED", error: "This invite has expired. Ask the Hub administrator for a new one." };
  if (invite.maxDevices !== null && (await tx.select().from(hubCodeUsesTable)
    .where(eq(hubCodeUsesTable.digest, invite.digest))).length >= invite.maxDevices) {
    return { code: "INVITE_FULL", error: "This invite has reached its limit of devices. Ask the Hub administrator for a new one." };
  }
  return null;
}

export type InviteRequest =
  | { kind: "one" }
  | { kind: "team"; label: string; hours: number; maxDevices: number | null; autoApprove: boolean };

/** Returns the code itself once; only its hash is kept. */
export async function createInvite(store: HubStore, request: InviteRequest) {
  if (request.kind === "team") {
    if (!isLifetime(request.hours)) throw new Error("Choose a lifetime from the list.");
    if (request.maxDevices !== null && !(Number.isInteger(request.maxDevices) && request.maxDevices >= 1 && request.maxDevices <= 1000)) {
      throw new Error("The limit is a whole number from 1 to 1000, or empty for no limit.");
    }
    if (request.autoApprove && !policyOf(store).leadApproval) {
      throw new Error("Leads do not approve group codes, so this computer must approve each device. Turn lead approval on first.");
    }
  }
  const code = toBase64Url(randomBytes(18));
  const now = Date.now();
  const expiresAt = now + (request.kind === "one" ? SETUP_CODE_TTL_MS : request.hours * HOUR);
  await store.db.insert(hubSetupCodesTable).values({
    digest: sha256Hex(code), expiresAt, createdAt: now, kind: request.kind,
    ...(request.kind === "team" && {
      label: request.label.trim().slice(0, 80) || "Team invite", maxDevices: request.maxDevices, autoApprove: request.autoApprove,
    }),
  });
  return { code, expiresAt };
}

/** Team invites that can still admit a device, or did until recently. */
export async function listInvites(store: HubStore) {
  const invites = await store.db.select().from(hubSetupCodesTable).where(eq(hubSetupCodesTable.kind, "team"))
    .orderBy(desc(hubSetupCodesTable.createdAt));
  const uses = await store.db.select().from(hubCodeUsesTable);
  return invites.map((invite) => ({ ...invite, joined: uses.filter((u) => u.digest === invite.digest).length }));
}

/** Stops new devices only. */
export const cancelInvite = (store: HubStore, digest: string) => store.db.update(hubSetupCodesTable)
  .set({ cancelledAt: Date.now() }).where(and(eq(hubSetupCodesTable.digest, digest), eq(hubSetupCodesTable.kind, "team")));

/** The label of the team invite each device last used. */
export async function invitesByDevice(store: HubStore): Promise<Map<string, string>> {
  const rows = await store.db.select({ deviceId: hubCodeUsesTable.deviceId, label: hubSetupCodesTable.label, kind: hubSetupCodesTable.kind })
    .from(hubCodeUsesTable).innerJoin(hubSetupCodesTable, eq(hubSetupCodesTable.digest, hubCodeUsesTable.digest))
    .orderBy(hubCodeUsesTable.usedAt);
  return new Map(rows.map((r) => [r.deviceId, r.kind === "team" ? r.label : "One-device code"]));
}

/** Saves the policy. Turning lead approval off turns automatic approval off on invites that already exist. */
export async function savePolicy(store: HubStore, policy: HubPolicy): Promise<number> {
  if (!isLifetime(policy.maxGroupHours)) throw new Error("Choose a lifetime from the list.");
  let changed = 0;
  if (!policy.leadApproval) {
    changed = (await store.db.update(hubSetupCodesTable).set({ autoApprove: false })
      .where(eq(hubSetupCodesTable.autoApprove, true)).returning()).length;
  }
  store.settings.policy = policy;
  store.saveSettings();
  return changed;
}

type Shared = typeof sharedCasesTable.$inferSelect;
type Join = typeof hubJoinCodesTable.$inferSelect;

/** A group code never outlives the administrator's current limit. */
export function joinExpiry(store: HubStore, shared: Shared, join: Join | undefined): number {
  if (!join) return shared.createdAt + DEFAULT_CODE_HOURS * HOUR;
  return join.kind === "group" ? Math.min(join.expiresAt, shared.createdAt + policyOf(store).maxGroupHours * HOUR) : join.expiresAt;
}

export function joinProblem(store: HubStore, shared: Shared, join: Join | undefined): Problem | null {
  if (join?.cancelledAt != null) return { code: "CODE_CANCELLED", error: "The lead cancelled this join code. Ask for a new one." };
  if (join?.kind === "group" && !policyOf(store).groupCodes) {
    return { code: "CODE_CANCELLED", error: "Group codes have been turned off on this Hub. Ask the lead for a new code." };
  }
  if (joinExpiry(store, shared, join) <= Date.now()) return { code: "CODE_EXPIRED", error: "This join code has expired. Ask the lead for a new one." };
  if (shared.revokedAt !== null) return { code: "CODE_USED", error: "This join code was already used. Ask the lead for a new one." };
  return null;
}

export async function listCaseCodes(store: HubStore, tx: Tx, caseId: string): Promise<CaseCode[]> {
  const shared = await tx.select().from(sharedCasesTable).where(eq(sharedCasesTable.caseId, caseId)).orderBy(desc(sharedCasesTable.createdAt));
  if (!shared.length) return [];
  const digests = shared.map((s) => s.shareToken);
  const joins = await tx.select().from(hubJoinCodesTable).where(inArray(hubJoinCodesTable.digest, digests));
  const uses = await tx.select().from(hubCodeUsesTable).where(inArray(hubCodeUsesTable.digest, digests));
  const members = await tx.select().from(hubMembersTable).where(and(eq(hubMembersTable.caseId, caseId), isNotNull(hubMembersTable.codeDigest)));
  return shared.map((code) => {
    const join = joins.find((j) => j.digest === code.shareToken);
    const used = new Set(uses.filter((u) => u.digest === code.shareToken).map((u) => u.deviceId));
    // Codes from an earlier Hub have no record of use; the member row names them.
    for (const m of members) if (m.codeDigest === code.shareToken) used.add(m.deviceId);
    const count = (status: string) => members.filter((m) => used.has(m.deviceId) && m.status === status).length;
    const problem = joinProblem(store, code, join);
    return {
      id: code.shareToken, kind: (join?.kind ?? "one") as CodeKind,
      role: code.allowedRole === "view_only" ? "view_only" : "assisting",
      createdAt: code.createdAt, expiresAt: joinExpiry(store, code, join),
      state: !problem ? "open" : problem.code === "CODE_USED" ? "used" : problem.code === "CODE_EXPIRED" ? "expired" : "cancelled",
      joined: count("approved"), waiting: count("pending"),
    };
  });
}

export async function cancelCaseCode(tx: Tx, caseId: string, digest: string): Promise<boolean> {
  const [code] = await tx.select().from(sharedCasesTable)
    .where(and(eq(sharedCasesTable.caseId, caseId), eq(sharedCasesTable.shareToken, digest)));
  if (!code) return false;
  const now = Date.now();
  await tx.insert(hubJoinCodesTable).values({ digest, caseId, kind: "one", expiresAt: code.createdAt + DEFAULT_CODE_HOURS * HOUR, cancelledAt: now })
    .onConflictDoUpdate({ target: hubJoinCodesTable.digest, set: { cancelledAt: now } });
  return true;
}

export const isAdminApproved = async (tx: Tx, deviceId: string) =>
  (await tx.select().from(hubDevicesTable).where(eq(hubDevicesTable.deviceId, deviceId)))[0]?.approvedBy === "admin";
