CREATE TABLE "memberships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memberships_role_known" CHECK ("memberships"."role" in ('owner', 'administrator', 'contributor', 'viewer', 'professional', 'support')),
	CONSTRAINT "memberships_status_known" CHECK ("memberships"."status" in ('active', 'removed'))
);
--> statement-breakpoint
CREATE TABLE "spaces" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"name" text,
	"owner_user_id" uuid NOT NULL,
	"functional_currency" text DEFAULT 'DOP' NOT NULL,
	"timezone" text DEFAULT 'America/Santo_Domingo' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "spaces_kind_known" CHECK ("spaces"."kind" in ('personal', 'household', 'business')),
	CONSTRAINT "spaces_named_unless_personal" CHECK ("spaces"."kind" = 'personal' or "spaces"."name" is not null),
	CONSTRAINT "spaces_currency_iso" CHECK ("spaces"."functional_currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "active_space_id" uuid;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spaces" ADD CONSTRAINT "spaces_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "memberships_space_user_key" ON "memberships" USING btree ("space_id","user_id");--> statement-breakpoint
CREATE INDEX "memberships_user_idx" ON "memberships" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "spaces_one_personal_per_user" ON "spaces" USING btree ("owner_user_id") WHERE "spaces"."kind" = 'personal';--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_active_space_id_spaces_id_fk" FOREIGN KEY ("active_space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Hand-written: FR-004 backfill. Every account that existed before spaces gets its personal space.
INSERT INTO "spaces" ("kind", "owner_user_id", "created_at")
SELECT 'personal', u."id", u."created_at"
FROM "users" u
WHERE NOT EXISTS (SELECT 1 FROM "spaces" s WHERE s."owner_user_id" = u."id" AND s."kind" = 'personal');--> statement-breakpoint
INSERT INTO "memberships" ("space_id", "user_id", "role", "created_at")
SELECT s."id", s."owner_user_id", 'owner', s."created_at"
FROM "spaces" s
WHERE s."kind" = 'personal'
  AND NOT EXISTS (SELECT 1 FROM "memberships" m WHERE m."space_id" = s."id" AND m."user_id" = s."owner_user_id");
