CREATE TABLE "hub_devices" (
	"device_id" text PRIMARY KEY NOT NULL,
	"public_key" text NOT NULL,
	"name" text NOT NULL,
	"badge_id" text NOT NULL,
	"device_name" text NOT NULL,
	"status" text NOT NULL,
	"created_at" bigint NOT NULL,
	"last_seen_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hub_members" (
	"id" serial PRIMARY KEY NOT NULL,
	"case_id" text NOT NULL,
	"device_id" text NOT NULL,
	"role" text NOT NULL,
	"status" text NOT NULL,
	"code_digest" text,
	"requested_at" bigint NOT NULL,
	CONSTRAINT "hub_members_case_device" UNIQUE("case_id","device_id")
);
--> statement-breakpoint
CREATE TABLE "hub_photos" (
	"id" serial PRIMARY KEY NOT NULL,
	"case_id" text NOT NULL,
	"ref" text NOT NULL,
	"sha256" text NOT NULL,
	"size" bigint NOT NULL,
	"ext" text NOT NULL,
	"confirmed_at" bigint NOT NULL,
	CONSTRAINT "hub_photos_case_ref" UNIQUE("case_id","ref")
);
--> statement-breakpoint
CREATE TABLE "hub_seen_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hub_setup_codes" (
	"digest" text PRIMARY KEY NOT NULL,
	"expires_at" bigint NOT NULL,
	"used_by" text
);
--> statement-breakpoint
CREATE TABLE "case_activity_log" (
	"id" serial PRIMARY KEY NOT NULL,
	"case_id" text NOT NULL,
	"investigator_name" text NOT NULL,
	"badge_id" text NOT NULL,
	"action_type" text NOT NULL,
	"field_ref" text,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "case_collaborators" (
	"id" serial PRIMARY KEY NOT NULL,
	"share_token" text NOT NULL,
	"investigator_name" text NOT NULL,
	"badge_id" text NOT NULL,
	"role" text NOT NULL,
	"joined_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "case_photo_log_images" (
	"id" serial PRIMARY KEY NOT NULL,
	"case_id" text NOT NULL,
	"entry_id" text NOT NULL,
	"flavour" text NOT NULL,
	"image_data" text NOT NULL,
	"mime_type" text,
	"uploaded_at" bigint NOT NULL,
	CONSTRAINT "case_photo_log_images_unique" UNIQUE("case_id","entry_id","flavour")
);
--> statement-breakpoint
CREATE TABLE "case_versions" (
	"case_id" text PRIMARY KEY NOT NULL,
	"case_snapshot" jsonb NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	"lead_badge_id" text NOT NULL,
	"lead_name" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shared_cases" (
	"id" serial PRIMARY KEY NOT NULL,
	"case_id" text NOT NULL,
	"share_token" text NOT NULL,
	"lead_name" text NOT NULL,
	"lead_badge_id" text NOT NULL,
	"allowed_role" text DEFAULT 'assisting' NOT NULL,
	"case_snapshot" jsonb NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	"created_at" bigint NOT NULL,
	"revoked_at" bigint,
	CONSTRAINT "shared_cases_share_token_unique" UNIQUE("share_token")
);
--> statement-breakpoint
CREATE TABLE "case_sync_operations" (
	"id" serial PRIMARY KEY NOT NULL,
	"operation_id" text NOT NULL,
	"case_id" text NOT NULL,
	"badge_id" text NOT NULL,
	"request_hash" text NOT NULL,
	"response" jsonb NOT NULL,
	"created_at" bigint NOT NULL,
	CONSTRAINT "case_sync_operations_operation_id_unique" UNIQUE("operation_id")
);
--> statement-breakpoint
CREATE INDEX "shared_cases_case_id" ON "shared_cases" USING btree ("case_id");