CREATE TABLE "hub_code_uses" (
	"id" serial PRIMARY KEY NOT NULL,
	"digest" text NOT NULL,
	"device_id" text NOT NULL,
	"used_at" bigint NOT NULL,
	CONSTRAINT "hub_code_uses_once" UNIQUE("digest","device_id")
);
--> statement-breakpoint
CREATE TABLE "hub_join_codes" (
	"digest" text PRIMARY KEY NOT NULL,
	"case_id" text NOT NULL,
	"kind" text NOT NULL,
	"expires_at" bigint NOT NULL,
	"cancelled_at" bigint
);
--> statement-breakpoint
ALTER TABLE "hub_devices" ADD COLUMN "approved_by" text DEFAULT 'admin' NOT NULL;--> statement-breakpoint
ALTER TABLE "hub_setup_codes" ADD COLUMN "kind" text DEFAULT 'one' NOT NULL;--> statement-breakpoint
ALTER TABLE "hub_setup_codes" ADD COLUMN "label" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "hub_setup_codes" ADD COLUMN "max_devices" integer;--> statement-breakpoint
ALTER TABLE "hub_setup_codes" ADD COLUMN "auto_approve" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "hub_setup_codes" ADD COLUMN "created_at" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "hub_setup_codes" ADD COLUMN "cancelled_at" bigint;