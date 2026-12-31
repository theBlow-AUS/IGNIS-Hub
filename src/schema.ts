/** Tables only the Hub needs. Case data itself uses the shared schema in lib/db. */
import { bigint, boolean, integer, pgTable, serial, text, unique } from "drizzle-orm/pg-core";

export * from "../lib/db/src/schema/collaboration";

export const hubDevicesTable = pgTable("hub_devices", {
  deviceId: text("device_id").primaryKey(),
  publicKey: text("public_key").notNull(),
  name: text("name").notNull(),
  badgeId: text("badge_id").notNull(),
  deviceName: text("device_name").notNull(),
  status: text("status").notNull(), // pending | approved | removed
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  lastSeenAt: bigint("last_seen_at", { mode: "number" }).notNull(),
  /** "invite" if a team invite approved it with nobody looking. */
  approvedBy: text("approved_by").notNull().default("admin"),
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
  usedBy: text("used_by"), // one-device codes only
  kind: text("kind").notNull().default("one"), // one | team
  label: text("label").notNull().default(""),
  maxDevices: integer("max_devices"),
  autoApprove: boolean("auto_approve").notNull().default(false),
  createdAt: bigint("created_at", { mode: "number" }).notNull().default(0),
  cancelledAt: bigint("cancelled_at", { mode: "number" }),
});

/** Which devices used which invite or join code; once each. */
export const hubCodeUsesTable = pgTable("hub_code_uses", {
  id: serial("id").primaryKey(),
  digest: text("digest").notNull(),
  deviceId: text("device_id").notNull(),
  usedAt: bigint("used_at", { mode: "number" }).notNull(),
}, (table) => [unique("hub_code_uses_once").on(table.digest, table.deviceId)]);

/**
 * The Hub's own lifetime and kind for a join code. A code with no row here was
 * made by an earlier Hub: one person, 72 hours.
 */
export const hubJoinCodesTable = pgTable("hub_join_codes", {
  digest: text("digest").primaryKey(),
  caseId: text("case_id").notNull(),
  kind: text("kind").notNull(), // one | group
  expiresAt: bigint("expires_at", { mode: "number" }).notNull(),
  cancelledAt: bigint("cancelled_at", { mode: "number" }),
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
