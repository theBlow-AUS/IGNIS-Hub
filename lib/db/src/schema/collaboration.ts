import { pgTable, serial, text, jsonb, bigint, unique, index } from "drizzle-orm/pg-core";

export const sharedCasesTable = pgTable("shared_cases", {
  id: serial("id").primaryKey(),
  caseId: text("case_id").notNull(),
  shareToken: text("share_token").notNull().unique(),
  leadName: text("lead_name").notNull(),
  leadBadgeId: text("lead_badge_id").notNull(),
  allowedRole: text("allowed_role").notNull().default("assisting"),
  caseSnapshot: jsonb("case_snapshot").notNull(),
  version: bigint("version", { mode: "number" }).notNull().default(0),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  revokedAt: bigint("revoked_at", { mode: "number" }),
}, (table) => [index("shared_cases_case_id").on(table.caseId)]);

/** One authoritative synchronized snapshot/version per case, independent of share credentials. */
export const caseVersionsTable = pgTable("case_versions", {
  caseId: text("case_id").primaryKey(),
  caseSnapshot: jsonb("case_snapshot").notNull(),
  version: bigint("version", { mode: "number" }).notNull().default(0),
  leadBadgeId: text("lead_badge_id").notNull(),
  leadName: text("lead_name").notNull(),
});

export const caseCollaboratorsTable = pgTable("case_collaborators", {
  id: serial("id").primaryKey(),
  shareToken: text("share_token").notNull(),
  investigatorName: text("investigator_name").notNull(),
  badgeId: text("badge_id").notNull(),
  role: text("role").notNull(),
  joinedAt: bigint("joined_at", { mode: "number" }).notNull(),
});

export const caseActivityLogTable = pgTable("case_activity_log", {
  id: serial("id").primaryKey(),
  caseId: text("case_id").notNull(),
  investigatorName: text("investigator_name").notNull(),
  badgeId: text("badge_id").notNull(),
  actionType: text("action_type").notNull(),
  fieldRef: text("field_ref"),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
});

/**
 * Per-entry photo log image store for collaborator hydration.
 *
 * When a lead pushes a snapshot, photo log images that exist as local
 * `file://` URIs are uploaded here so collaborators without a cloud-sync
 * provider configured can still see them after pulling the case.
 *
 * The cloud-sync path (OneDrive / Google Drive / Dropbox) remains the fast
 * path; this table is the always-available fallback.
 */
export const casePhotoLogImagesTable = pgTable(
  "case_photo_log_images",
  {
    id: serial("id").primaryKey(),
    caseId: text("case_id").notNull(),
    entryId: text("entry_id").notNull(),
    /** "marked" = annotated primary image; "original" = un-marked source. */
    flavour: text("flavour").notNull(),
    /** Base64-encoded image bytes. */
    imageData: text("image_data").notNull(),
    mimeType: text("mime_type"),
    uploadedAt: bigint("uploaded_at", { mode: "number" }).notNull(),
  },
  (table) => [
    unique("case_photo_log_images_unique").on(
      table.caseId,
      table.entryId,
      table.flavour,
    ),
  ],
);

/** Durable idempotency ledger for snapshot and document mutations. */
export const syncOperationsTable = pgTable(
  "case_sync_operations",
  {
    id: serial("id").primaryKey(),
    operationId: text("operation_id").notNull().unique(),
    caseId: text("case_id").notNull(),
    badgeId: text("badge_id").notNull(),
    requestHash: text("request_hash").notNull(),
    response: jsonb("response").notNull(),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
  },
);

export type SharedCase = typeof sharedCasesTable.$inferSelect;

export type CaseCollaborator = typeof caseCollaboratorsTable.$inferSelect;

export type CaseActivityLog = typeof caseActivityLogTable.$inferSelect;

export type CasePhotoLogImage = typeof casePhotoLogImagesTable.$inferSelect;
