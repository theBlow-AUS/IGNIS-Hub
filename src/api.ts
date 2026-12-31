/**
 * The requests a connected device may make. Paths and replies match the existing
 * server, so the app uses the same queues and conflict review for both.
 * Never log anything from a case here.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import {
  CHUNK_BYTES, DEFAULT_CODE_HOURS, deviceIdFor, isPhotoRef, MAX_PHOTO_BYTES, namedSha256, toBase64Url, type PhotoFile,
} from "@workspace/hub-core";
import {
  admitCaseWrite, admitNewScene, admitWeatherTimeBasis, decideOperation, digestShareToken, generateShareToken,
  OPERATION_ID_PATTERN, preserveServerDocuments, resolveCollaboratorRole,
  sanitizeServerOwnedSnapshotFields, stableJson,
} from "@workspace/sync-core";
import {
  cancelCaseCode, hasUsed, inviteProblem, isAdminApproved, isLifetime, joinProblem, listCaseCodes, policyOf, recordUse,
} from "./codes";
import { sha256Hex, type PhotoStore } from "./files";
import { readLogo } from "./organisation";
import type { HubStore } from "./store";
import {
  caseActivityLogTable, caseVersionsTable, hubDevicesTable, hubMembersTable, hubPhotosTable,
  hubJoinCodesTable, hubSetupCodesTable, sharedCasesTable, syncOperationsTable,
} from "./schema";

export type HubRequest = { method: string; path: string; headers: Record<string, string>; body: Uint8Array };
export type HubReply = { status: number; json?: unknown; bytes?: Uint8Array };
type Tx = Parameters<Parameters<HubStore["db"]["transaction"]>[0]>[0];
type Device = typeof hubDevicesTable.$inferSelect;
type Json = Record<string, any>;

const reply = (status: number, json: unknown): HubReply => ({ status, json });
const refused = (status: number, code: string, error: string) => reply(status, { code, error });
const NOT_MEMBER = refused(403, "account_not_approved", "This device does not have access to the case.");
const VIEW_ONLY = refused(403, "account_not_approved", "View-only investigators cannot change the case.");

const body = (request: HubRequest): Json => {
  try {
    const value = JSON.parse(new TextDecoder().decode(request.body)) as Json;
    return value && typeof value === "object" ? value : {};
  } catch { return {}; }
};
const text = (value: unknown, max = 120): string => (typeof value === "string" ? value.trim().slice(0, max) : "");

const membership = async (tx: Tx, caseId: string, deviceId: string) =>
  (await tx.select().from(hubMembersTable).where(and(
    eq(hubMembersTable.caseId, caseId), eq(hubMembersTable.deviceId, deviceId), eq(hubMembersTable.status, "approved"))))[0];

const members = (tx: Tx, caseId: string) => tx.select({
  deviceId: hubMembersTable.deviceId, role: hubMembersTable.role, status: hubMembersTable.status,
  requestedAt: hubMembersTable.requestedAt, name: hubDevicesTable.name, badgeId: hubDevicesTable.badgeId,
  deviceName: hubDevicesTable.deviceName, deviceStatus: hubDevicesTable.status,
}).from(hubMembersTable).innerJoin(hubDevicesTable, eq(hubDevicesTable.deviceId, hubMembersTable.deviceId))
  .where(eq(hubMembersTable.caseId, caseId));

const approvedOthers = (rows: Awaited<ReturnType<typeof members>>) =>
  rows.filter((r) => r.status === "approved" && r.role !== "lead" && r.deviceStatus === "approved")
    .map((r) => ({ name: r.name, investigatorName: r.name, badgeId: r.badgeId, role: r.role, joinedAt: r.requestedAt, deviceId: r.deviceId }));

const log = (tx: Tx, caseId: string, device: Device, actionType: string) => tx.insert(caseActivityLogTable).values({
  caseId, investigatorName: device.name, badgeId: device.badgeId, actionType, fieldRef: device.deviceId, createdAt: Date.now(),
});

/** Which device first added each photo or log entry; kept by the Hub once set. */
function stampDevices(stored: Json, incoming: Json, deviceId: string): void {
  for (const key of ["mediaItems", "photoLog"]) {
    if (!Array.isArray(incoming[key])) continue;
    const known = new Map<string, Json>((Array.isArray(stored[key]) ? stored[key] : []).map((i: Json) => [i.id, i]));
    incoming[key] = incoming[key].map((item: Json) => {
      const old = known.get(item?.id);
      const { addedByDeviceId: _claimed, ...rest } = item ?? {};
      const by = old ? old.addedByDeviceId : deviceId;
      return by ? { ...rest, addedByDeviceId: by } : rest;
    });
  }
}

/** The photos a stored case names, each with the only content accepted for it. */
function namedPhotos(snapshot: Json): Map<string, string> {
  const photos = new Map<string, string>();
  const add = (ref: string, uri: unknown) => { const sha = namedSha256(uri); if (sha) photos.set(ref, sha); };
  for (const item of snapshot.mediaItems ?? []) if (item?.type === "photo") add(`media:${item.id}`, item.uri);
  for (const entry of snapshot.photoLog ?? []) {
    add(`photo:${entry.id}:marked`, entry.imageUri);
    add(`photo:${entry.id}:original`, entry.originalImageUri);
  }
  return photos;
}

/** An original, once stored, is never pointed at a different file or dropped from its entry. */
function replacesOriginal(stored: Json, incoming: Json, confirmed: Map<string, string>): boolean {
  const before = new Map<string, Json>((stored.photoLog ?? []).map((e: Json) => [e.id, e]));
  return (incoming.photoLog ?? []).some((entry: Json) => {
    const old = before.get(entry?.id)?.originalImageUri;
    // Also covers an entry that was deleted and added again under the same ID.
    const known = namedSha256(old) ?? confirmed.get(`photo:${entry?.id}:original`);
    if (known) return namedSha256(entry?.originalImageUri) !== known;
    // A name without a SHA-256 may only be replaced by one that has it.
    return !!old && entry?.originalImageUri !== old && !namedSha256(entry?.originalImageUri);
  });
}

function photoFile(value: Json): PhotoFile | null {
  const size = Number(value?.size);
  if (!isPhotoRef(value?.ref) || !/^[0-9a-f]{64}$/.test(value.sha256) || !Number.isSafeInteger(size) || size < 1
    || size > MAX_PHOTO_BYTES || !/^[a-z0-9]{1,5}$/.test(value.ext)) return null;
  return { ref: value.ref, sha256: value.sha256, size, ext: value.ext };
}

const ENROL_FAILURES_PER_MINUTE = 10;

export function createApi(store: HubStore, photos: PhotoStore) {
  const { db } = store;

  async function enrol(deviceKey: Uint8Array, request: HubRequest): Promise<HubReply> {
    const input = body(request);
    const name = text(input.name), badgeId = text(input.badge, 60), deviceName = text(input.deviceName) || "Device";
    if (!name || !badgeId) return refused(400, "INVALID", "Enter your name and badge number.");
    const deviceId = deviceIdFor(deviceKey);
    return db.transaction(async (tx) => {
      const [existing] = await tx.select().from(hubDevicesTable).where(eq(hubDevicesTable.deviceId, deviceId));
      const digest = sha256Hex(text(input.setupCode, 200));
      // Locked, so two devices cannot both take the last place on an invite.
      const [code] = await tx.select().from(hubSetupCodesTable).where(eq(hubSetupCodesTable.digest, digest)).for("update");
      if (!code) return refused(403, "CODE_INVALID", "This setup code is not valid. Show a new QR code on the Hub.");
      const used = code.usedBy === deviceId || await hasUsed(tx, digest, deviceId);
      /** With the name and badge the Hub holds, which entry ownership is decided by. */
      const answer = (status: string) => reply(200, { deviceId, status, name: existing?.name ?? name, badgeId: existing?.badgeId ?? badgeId });
      // A repeat from the same device means its first reply was lost.
      if (used && existing) {
        // A code used before the device was removed does not bring it back.
        return existing.status === "removed" ? refused(403, "DEVICE_REMOVED", "This device was removed from the Hub.")
          : answer(existing.status);
      }
      const problem = await inviteProblem(tx, code);
      if (problem) return refused(403, problem.code, problem.error);
      const automatic = code.kind === "team" && code.autoApprove && policyOf(store).leadApproval;
      // A team invite does not spend a place on a device already connected.
      if (code.kind === "team" && existing && existing.status !== "removed" && !(existing.status === "pending" && automatic)) {
        return answer(existing.status);
      }
      if (code.kind === "one") await tx.update(hubSetupCodesTable).set({ usedBy: deviceId }).where(eq(hubSetupCodesTable.digest, digest));
      await recordUse(tx, digest, deviceId);
      const approval = automatic ? { status: "approved", approvedBy: "invite" } : { status: "pending", approvedBy: "admin" };
      if (!existing) {
        await tx.insert(hubDevicesTable).values({
          deviceId, publicKey: toBase64Url(deviceKey), name, badgeId, deviceName, ...approval,
          createdAt: Date.now(), lastSeenAt: Date.now(),
        });
        return answer(approval.status);
      }
      // A removed device may ask again with a new code, and always waits for the administrator.
      if (existing.status === "removed") {
        await tx.update(hubDevicesTable).set({ status: "pending", approvedBy: "admin" }).where(eq(hubDevicesTable.deviceId, deviceId));
        return answer("pending");
      }
      if (existing.status === "pending" && automatic) {
        await tx.update(hubDevicesTable).set(approval).where(eq(hubDevicesTable.deviceId, deviceId));
        return answer("approved");
      }
      return answer(existing.status);
    });
  }

  async function publish(device: Device, request: HubRequest): Promise<HubReply> {
    const input = body(request);
    // Another code for a case the Hub already holds needs only its ID.
    const caseId = text(input.caseSnapshot?.id ?? input.caseId, 200);
    if (!caseId) return refused(400, "INVALID", "A case is required.");
    const snapshot = input.caseSnapshot ? sanitizeServerOwnedSnapshotFields(input.caseSnapshot) as Json : null;
    if (snapshot) {
      try { admitWeatherTimeBasis(undefined, snapshot); admitNewScene(snapshot); }
      catch (error) { return refused(422, "INVALID", (error as Error).message); }
      stampDevices({}, snapshot, device.deviceId);
    }
    const role = input.allowedRole === "view_only" ? "view_only" : input.allowedRole === "lead" ? null : "assisting";
    if (!role) return refused(400, "UNSUPPORTED", "Lead handover is not available through a Hub yet.");
    const kind = input.kind === "group" ? "group" : "one";
    const hours = input.lifetimeHours ?? DEFAULT_CODE_HOURS;
    if (!isLifetime(hours)) return refused(400, "INVALID", "Choose a lifetime from the list.");
    if (kind === "group") {
      const policy = policyOf(store);
      if (!policy.groupCodes) return refused(403, "GROUP_CODES_OFF", "The Hub administrator has turned group codes off.");
      if (hours > policy.maxGroupHours) return refused(400, "LIFETIME_TOO_LONG", "That is longer than the Hub administrator allows for a group code.");
    }
    const token = generateShareToken(), now = Date.now(), expiresAt = now + hours * 60 * 60 * 1000;
    return db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${caseId}, 1))`);
      let [authority] = await tx.select().from(caseVersionsTable).where(eq(caseVersionsTable.caseId, caseId)).for("update");
      const created = !authority;
      if (!authority) {
        if (!snapshot) return refused(404, "NOT_ON_HUB", "This case is not on the Hub yet. Share it first.");
        [authority] = await tx.insert(caseVersionsTable).values({
          caseId, caseSnapshot: snapshot, version: 0, leadBadgeId: device.badgeId, leadName: device.name,
        }).returning();
        await tx.insert(hubMembersTable).values({ caseId, deviceId: device.deviceId, role: "lead", status: "approved", requestedAt: now });
        await log(tx, caseId, device, "case_published");
      } else if ((await membership(tx, caseId, device.deviceId))?.role !== "lead") {
        return NOT_MEMBER;
      }
      await tx.insert(sharedCasesTable).values({
        caseId, shareToken: digestShareToken(token), leadName: authority.leadName, leadBadgeId: authority.leadBadgeId,
        allowedRole: role, caseSnapshot: {}, version: 0, createdAt: now,
      });
      await tx.insert(hubJoinCodesTable).values({ digest: digestShareToken(token), caseId, kind, expiresAt });
      return reply(200, {
        shareToken: token, caseId, version: authority.version, allowedRole: role, expiresAt, kind,
        // The stored case is returned only when this request's copy became it.
        created, ...(created ? { caseSnapshot: authority.caseSnapshot as Json } : {}),
      });
    });
  }

  /**
   * Asks for a case with a code, and repeats until answered. Nothing about the
   * case is returned before approval.
   */
  async function join(device: Device, token: string, request: HubRequest): Promise<HubReply> {
    const digest = digestShareToken(token);
    return db.transaction(async (tx) => {
      const [code] = await tx.select().from(sharedCasesTable).where(eq(sharedCasesTable.shareToken, digest)).for("update");
      if (!code) return refused(404, "CODE_INVALID", "This join code is not valid. Ask the lead for a new one.");
      const [shape] = await tx.select().from(hubJoinCodesTable).where(eq(hubJoinCodesTable.digest, digest));
      let [member] = await tx.select().from(hubMembersTable).where(and(
        eq(hubMembersTable.caseId, code.caseId), eq(hubMembersTable.deviceId, device.deviceId))).for("update");
      const mine = member?.codeDigest === digest || member?.role === "lead";
      if (!mine) {
        const problem = joinProblem(store, code, shape);
        if (problem) return refused(404, problem.code, problem.error);
        if (member?.status === "approved") return refused(409, "ALREADY_MEMBER", "This device already has the case.");
        const role = resolveCollaboratorRole(code.allowedRole, body(request).role === "view_only" ? "view_only" : "assisting");
        // Without the lead, only a first request from a device an administrator
        // approved: one approval always remains, and a removal is never undone.
        const automatic = shape?.kind === "group" && !policyOf(store).leadApproval && !member
          && await isAdminApproved(tx, device.deviceId)
          && !(await members(tx, code.caseId)).some((r) => r.status === "approved" && r.badgeId === device.badgeId);
        const values = { role, status: automatic ? "approved" : "pending", codeDigest: digest, requestedAt: Date.now() };
        if (member) await tx.update(hubMembersTable).set(values).where(eq(hubMembersTable.id, member.id));
        else await tx.insert(hubMembersTable).values({ caseId: code.caseId, deviceId: device.deviceId, ...values });
        await recordUse(tx, digest, device.deviceId);
        if (shape?.kind !== "group") await tx.update(sharedCasesTable).set({ revokedAt: Date.now() }).where(eq(sharedCasesTable.id, code.id));
        await log(tx, code.caseId, device, automatic ? "joined_by_group_code" : "join_requested");
        if (!automatic) return reply(202, { pending: true, leadName: code.leadName });
        [member] = await tx.select().from(hubMembersTable).where(and(
          eq(hubMembersTable.caseId, code.caseId), eq(hubMembersTable.deviceId, device.deviceId)));
      }
      if (member!.status === "pending") return reply(202, { pending: true, leadName: code.leadName });
      if (member!.status !== "approved") return refused(403, "JOIN_DECLINED", "The lead investigator did not approve this request.");
      const [authority] = await tx.select().from(caseVersionsTable).where(eq(caseVersionsTable.caseId, code.caseId));
      const rows = await members(tx, code.caseId);
      return reply(200, {
        role: member!.role, version: authority.version,
        collaborators: approvedOthers(rows),
        caseSnapshot: {
          ...(authority.caseSnapshot as object), shareRole: member!.role,
          leadInvestigator: { name: authority.leadName, badgeId: authority.leadBadgeId },
          collaborators: approvedOthers(rows),
        },
      });
    });
  }

  async function write(device: Device, caseId: string, request: HubRequest): Promise<HubReply> {
    const operationId = (request.headers["x-ignis-operation-id"] ?? "").toLowerCase();
    const base = request.headers["x-ignis-base-version"] ?? "";
    if (!operationId || !base) return refused(428, "SYNC_PRECONDITION_REQUIRED", "A version is required.");
    if (!OPERATION_ID_PATTERN.test(operationId) || !/^\d{1,12}$/.test(base)) return refused(400, "INVALID", "Invalid sync operation.");
    const input = body(request);
    if (input.caseSnapshot?.id !== caseId) return refused(400, "INVALID", "The case does not match.");
    const requestHash = sha256Hex(stableJson({ path: request.path, baseVersion: Number(base), body: input }));
    return db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${operationId}, 0))`);
      const [authority] = await tx.select().from(caseVersionsTable).where(eq(caseVersionsTable.caseId, caseId)).for("update");
      const member = await membership(tx, caseId, device.deviceId);
      if (!authority || !member) return NOT_MEMBER;
      if (member.role === "view_only") return VIEW_ONLY;
      const [prior] = await tx.select().from(syncOperationsTable).where(eq(syncOperationsTable.operationId, operationId));
      const decision = decideOperation(prior, { caseId, badgeId: device.deviceId, requestHash, baseVersion: Number(base) }, authority.version);
      // Includes what the Hub stored from it, even if the case has changed since.
      if (decision === "replay") return reply(200, prior.response);
      if (decision === "reused") return reply(409, { code: "OPERATION_ID_REUSED" });
      if (decision === "conflict") {
        return reply(409, { code: "SYNC_CONFLICT", currentVersion: authority.version, currentSnapshot: authority.caseSnapshot });
      }
      const stored = authority.caseSnapshot as Json;
      const incoming = preserveServerDocuments(stored, sanitizeServerOwnedSnapshotFields(input.caseSnapshot) as Json) as Json;
      stampDevices(stored, incoming, device.deviceId);
      const originals = new Map((await tx.select().from(hubPhotosTable).where(eq(hubPhotosTable.caseId, caseId)))
        .filter((p) => p.ref.endsWith(":original")).map((p) => [p.ref, p.sha256]));
      if (replacesOriginal(stored, incoming, originals)) {
        return refused(422, "ORIGINAL_PHOTO", "An original photo cannot be replaced or removed. Add a new Photo Log entry instead.");
      }
      const admitted = admitCaseWrite(stored, incoming, member.role, device.badgeId);
      if (!admitted.ok) return refused(422, "REFUSED", admitted.error);
      const version = authority.version + (admitted.changed ? 1 : 0);
      if (admitted.changed) {
        await tx.update(caseVersionsTable).set({ caseSnapshot: admitted.snapshot, version }).where(eq(caseVersionsTable.caseId, caseId));
        await log(tx, caseId, device, "snapshot_updated");
      }
      // What the Hub now holds, which can differ from what was sent. A device
      // settles each send before the next, so only its latest copy is kept.
      const response = { success: true, version, caseSnapshot: admitted.snapshot };
      await tx.update(syncOperationsTable).set({ response: sql`${syncOperationsTable.response} - 'caseSnapshot'` })
        .where(and(eq(syncOperationsTable.caseId, caseId), eq(syncOperationsTable.badgeId, device.deviceId)));
      await tx.insert(syncOperationsTable).values({ operationId, caseId, badgeId: device.deviceId, requestHash, response, createdAt: Date.now() });
      return reply(200, response);
    });
  }

  async function photoRoutes(device: Device, caseId: string, action: string, request: HubRequest, query: URLSearchParams): Promise<HubReply> {
    const state = await db.transaction(async (tx) => ({
      member: await membership(tx, caseId, device.deviceId),
      authority: (await tx.select().from(caseVersionsTable).where(eq(caseVersionsTable.caseId, caseId)))[0],
      confirmed: await tx.select().from(hubPhotosTable).where(eq(hubPhotosTable.caseId, caseId)),
    }));
    const { member, authority, confirmed } = state;
    if (!member || !authority) return NOT_MEMBER;
    const wanted = namedPhotos(authority.caseSnapshot as Json);
    const current = (p: { ref: string; sha256: string }) => wanted.get(p.ref) === p.sha256;
    const byRef = new Map(confirmed.map((p) => [p.ref, p]));

    if (action === "photos" && request.method === "GET") {
      return reply(200, { photos: confirmed.filter(current).map(({ ref, sha256, size, ext }) => ({ ref, sha256, size, ext })) });
    }
    if (action === "photos/chunk" && request.method === "GET") {
      const photo = byRef.get(query.get("ref") ?? "");
      const offset = Number(query.get("offset"));
      if (!photo || !current(photo) || (query.has("sha256") && query.get("sha256") !== photo.sha256) || !Number.isSafeInteger(offset) || offset < 0) return refused(404, "NOT_FOUND", "Photo not found.");
      return { status: 200, bytes: await photos.read(caseId, photo.sha256, offset, Math.min(CHUNK_BYTES, photo.size - offset)) };
    }
    if (member.role === "view_only") return VIEW_ONLY;

    const confirm = async (file: PhotoFile) => {
      const values = { sha256: file.sha256, size: file.size, ext: file.ext, confirmedAt: Date.now() };
      await db.insert(hubPhotosTable).values({ caseId, ref: file.ref, ...values })
        .onConflictDoUpdate({ target: [hubPhotosTable.caseId, hubPhotosTable.ref], set: values });
    };
    if (action === "photos/status" && request.method === "POST") {
      const files = (Array.isArray(body(request).files) ? body(request).files as Json[] : []).slice(0, 5000);
      const results: Json[] = [];
      for (const raw of files) {
        const file = photoFile(raw);
        if (!file) continue;
        if (wanted.get(file.ref) !== file.sha256) {
          results.push({ ref: file.ref, sha256: file.sha256, received: 0, complete: false, code: "CASE_FIRST" });
          continue;
        }
        const held = await photos.received(caseId, file.sha256, file.size);
        // Covers a restart between the file being moved into place and recorded.
        if (held.complete && byRef.get(file.ref)?.sha256 !== file.sha256) await confirm(file);
        results.push({ ref: file.ref, sha256: file.sha256, ...held });
      }
      return reply(200, { files: results });
    }
    if (action === "photos/chunk" && request.method === "PUT") {
      const file = photoFile({
        ref: query.get("ref"), sha256: query.get("sha256"), size: query.get("size"), ext: query.get("ext"),
      });
      const offset = Number(query.get("offset"));
      if (!file || !Number.isSafeInteger(offset) || offset < 0 || request.body.length > CHUNK_BYTES) {
        return refused(400, "INVALID", "Invalid photo piece.");
      }
      if (wanted.get(file.ref) !== file.sha256) return refused(409, "CASE_FIRST", "Sync the case details before this photo.");
      const result = await photos.append(caseId, file.sha256, file.size, offset, request.body);
      if ("damaged" in result) return refused(422, "PHOTO_DAMAGED", "The photo did not arrive intact and will be sent again.");
      if (result.complete) await confirm(file);
      return reply(200, result);
    }
    return refused(404, "NOT_FOUND", "Not available on this Hub.");
  }

  let failedEnrolments: number[] = [];

  /**
   * Refuses, without writing anything, a request from a key the Hub does not
   * know. Enrolment is let through only with a setup code that can work, so
   * wrong guesses are limited and a good code is never locked out.
   */
  async function refuseUnknown(deviceKey: Uint8Array, request: HubRequest): Promise<HubReply | null> {
    const deviceId = deviceIdFor(deviceKey);
    if (request.path === "/enrol" && request.method === "POST") {
      const [code] = await db.select().from(hubSetupCodesTable)
        .where(eq(hubSetupCodesTable.digest, sha256Hex(text(body(request).setupCode, 200))));
      if (code) {
        if (code.usedBy === deviceId || await hasUsed(db, code.digest, deviceId)) return null;
        const problem = await inviteProblem(db, code);
        if (!problem) return null;
        // Told why only because it holds the real code. Nothing is stored.
        if (code.kind === "team") return refused(403, problem.code, problem.error);
      }
      const now = Date.now();
      failedEnrolments = failedEnrolments.filter((at) => now - at < 60_000);
      if (failedEnrolments.length >= ENROL_FAILURES_PER_MINUTE) {
        return refused(429, "TOO_MANY_ATTEMPTS", "Too many wrong setup codes. Wait a minute and try again.");
      }
      failedEnrolments.push(now);
      return code ? refused(403, "CODE_INVALID", (await inviteProblem(db, code))!.error)
        : refused(403, "CODE_INVALID", "This setup code is not valid. Show a new QR code on the Hub.");
    }
    const [device] = await db.select().from(hubDevicesTable).where(eq(hubDevicesTable.deviceId, deviceId));
    if (!device || device.publicKey !== toBase64Url(deviceKey)) return refused(403, "DEVICE_UNKNOWN", "This device is not connected to the Hub.");
    return device.status === "removed" ? refused(403, "DEVICE_REMOVED", "This device was removed from the Hub.") : null;
  }

  async function isApproved(deviceKey: Uint8Array): Promise<boolean> {
    const [device] = await db.select().from(hubDevicesTable).where(eq(hubDevicesTable.deviceId, deviceIdFor(deviceKey)));
    return device?.status === "approved";
  }

  /** `deviceKey` has already been proven by the sealed message. */
  async function handle(deviceKey: Uint8Array, request: HubRequest): Promise<HubReply> {
    const [path, search] = request.path.split("?");
    const query = new URLSearchParams(search);
    let parts: string[];
    try { parts = path.split("/").filter(Boolean).map(decodeURIComponent); }
    catch { return refused(400, "INVALID", "Invalid path."); }
    if (path === "/enrol" && request.method === "POST") return enrol(deviceKey, request);

    const [device] = await db.select().from(hubDevicesTable).where(eq(hubDevicesTable.deviceId, deviceIdFor(deviceKey)));
    if (!device || device.publicKey !== toBase64Url(deviceKey)) return refused(403, "DEVICE_UNKNOWN", "This device is not connected to the Hub.");
    if (device.status === "removed") return refused(403, "DEVICE_REMOVED", "This device was removed from the Hub.");
    await db.update(hubDevicesTable).set({ lastSeenAt: Date.now() }).where(eq(hubDevicesTable.deviceId, device.deviceId));
    if (path === "/me") return reply(200, { deviceId: device.deviceId, status: device.status, name: device.name, badgeId: device.badgeId });
    if (device.status !== "approved") return refused(403, "DEVICE_PENDING", "Waiting for this device to be approved on the Hub computer.");

    if (parts[0] !== "api") return refused(404, "NOT_FOUND", "Not available on this Hub.");
    if (path === "/api/collaboration/status") return reply(200, { available: true });
    if (path === "/api/hub/organisation" && request.method === "GET") {
      const logo = readLogo(store);
      // The picture itself only when the device does not already hold it.
      return reply(200, {
        name: store.settings.name,
        logo: logo ? { type: logo.type, sha256: logo.sha256, ...(query.get("logo") !== logo.sha256 && { data: logo.bytes.toString("base64") }) } : null,
      });
    }
    if (path === "/api/hub/policy" && request.method === "GET") return reply(200, policyOf(store));
    if (parts[1] !== "cases") return refused(404, "NOT_FOUND", "Not available on this Hub.");
    const [, , first, second, third] = parts;
    if (first === "publish" && request.method === "POST") return publish(device, request);
    if (first === "join" && second && request.method === "POST") return join(device, second, request);
    const caseId = first;
    if (!caseId || !second) return refused(404, "NOT_FOUND", "Not available on this Hub.");
    if (second === "snapshot" && request.method === "PUT") return write(device, caseId, request);
    if (second === "photos") return photoRoutes(device, caseId, third ? `photos/${third}` : "photos", request, query);

    return db.transaction(async (tx) => {
      const member = await membership(tx, caseId, device.deviceId);
      const [authority] = await tx.select().from(caseVersionsTable).where(eq(caseVersionsTable.caseId, caseId)).for("update");
      if (!member || !authority) return NOT_MEMBER;
      const rows = await members(tx, caseId);
      if (second === "snapshot" && request.method === "GET") {
        const [last] = await tx.select().from(caseActivityLogTable).where(eq(caseActivityLogTable.caseId, caseId))
          .orderBy(desc(caseActivityLogTable.createdAt)).limit(1);
        // What became of a send this device had no reply to, if it was stored.
        const asked = query.get("operation");
        const [sent] = asked ? await tx.select().from(syncOperationsTable).where(and(
          eq(syncOperationsTable.operationId, asked.toLowerCase()), eq(syncOperationsTable.caseId, caseId),
          eq(syncOperationsTable.badgeId, device.deviceId))) : [];
        const stored = sent?.response as Json | undefined;
        return reply(200, {
          caseSnapshot: authority.caseSnapshot, version: authority.version, updatedAt: last?.createdAt ?? 0, role: member.role,
          ...(stored?.caseSnapshot ? { operation: { version: stored.version, caseSnapshot: stored.caseSnapshot } } : {}),
        });
      }
      if (second === "collaborators" && request.method === "GET") {
        return reply(200, { leadName: authority.leadName, leadBadgeId: authority.leadBadgeId, collaborators: approvedOthers(rows) });
      }
      if (second === "activity" && request.method === "GET") return reply(200, { entries: [] });
      if (second === "share-codes" && request.method === "GET") return reply(200, { codes: [] });
      if (member.role !== "lead") return refused(403, "account_not_approved", "Only the lead investigator can manage who has the case.");
      if (second === "invite-codes" && !third && request.method === "GET") {
        return reply(200, { codes: await listCaseCodes(store, tx, caseId) });
      }
      if (second === "invite-codes" && third && request.method === "POST" && body(request).decision === "cancel") {
        if (!await cancelCaseCode(tx, caseId, third)) return refused(404, "NOT_FOUND", "That code is no longer there.");
        await log(tx, caseId, device, "code_cancelled");
        return reply(200, { state: "cancelled" });
      }
      if (second === "members" && !third && request.method === "GET") {
        return reply(200, { members: rows.filter((r) => r.status === "pending" || r.status === "approved") });
      }
      if (second === "members" && third && request.method === "POST") {
        const target = rows.find((r) => r.deviceId === third && r.role !== "lead");
        if (!target) return refused(404, "NOT_FOUND", "That request is no longer there.");
        const decision = body(request).decision;
        const status = decision === "approve" && target.status === "pending" && target.deviceStatus === "approved" ? "approved"
          : decision === "decline" && target.status === "pending" ? "declined"
          : decision === "remove" ? "removed" : null;
        if (!status) return refused(409, "INVALID", "That choice is not available for this request.");
        // Entry ownership is decided by badge number, so two members cannot share one.
        if (status === "approved" && rows.some((r) => r.status === "approved" && r.deviceId !== third && r.badgeId === target.badgeId)) {
          return refused(409, "BADGE_IN_USE", "Another device on this case already uses that badge number.");
        }
        await tx.update(hubMembersTable).set({ status })
          .where(and(eq(hubMembersTable.caseId, caseId), eq(hubMembersTable.deviceId, third)));
        await log(tx, caseId, device, `member_${status}`);
        return reply(200, { status });
      }
      return refused(404, "NOT_FOUND", "Not available on this Hub.");
    });
  }

  return { handle, refuseUnknown, isApproved };
}
