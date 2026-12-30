/** Tables only the Hub needs. Case data itself uses the shared schema in lib/db. */
import { bigint, pgTable, serial, text, unique } from "drizzle-orm/pg-core";

export * from "../../lib/db/src/schema/collaboration";

export const hubDevicesTable = pgTable("hub_devices", {
  deviceId: text("device_id").primaryKey(),
  publicKey: text("public_key").notNull(),
  name: text("name").notNull(),
  badgeId: text("badge_id").notNull(),
  deviceName: text("device_name").notNull(),
  status: text("status").notNull(), // pending | approved | removed
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  lastSeenAt: bigint("last_seen_at", { mode: "number" }).notNull(),
});

/** Membership is by device key, never by a typed name or badge number. */
export const hubMembersTable = pgTable("hub_members", {
  id: serial("id").primaryKey(),
  caseId: text("case_id").notNull(),
  deviceId: text("device_id").notNull(),
  role: text("role").notNull(), // lead | assisting | view_only
  status: text("status").notNull(), // pending | approved | declined | removed
  codeDigest: text("code_digest"),
  requestedAt: bigint("requested_at", { mode: "number" }).notNull(),
}, (table) => [unique("hub_members_case_device").on(table.caseId, table.deviceId)]);

export const hubSetupCodesTable = pgTable("hub_setup_codes", {
  digest: text("digest").primaryKey(),
  expiresAt: bigint("expires_at", { mode: "number" }).notNull(),
  usedBy: text("used_by"),
});

export const hubSeenRequestsTable = pgTable("hub_seen_requests", {
  id: text("id").primaryKey(),
  at: bigint("at", { mode: "number" }).notNull(),
});

/** A row exists only once the file has been verified and moved into place. */
export const hubPhotosTable = pgTable("hub_photos", {
  id: serial("id").primaryKey(),
  caseId: text("case_id").notNull(),
  ref: text("ref").notNull(),
  sha256: text("sha256").notNull(),
  size: bigint("size", { mode: "number" }).notNull(),
  ext: text("ext").notNull(),
  confirmedAt: bigint("confirmed_at", { mode: "number" }).notNull(),
}, (table) => [unique("hub_photos_case_ref").on(table.caseId, table.ref)]);
