CREATE TABLE "onboarding_progress" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"path" text NOT NULL,
	"space_id" uuid NOT NULL,
	"step" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	"dismissed_at" timestamp with time zone,
	CONSTRAINT "onboarding_path_known" CHECK ("onboarding_progress"."path" in ('personal', 'household', 'business')),
	CONSTRAINT "onboarding_step_known" CHECK ("onboarding_progress"."step" in ('money', 'income', 'commitments', 'done')),
	CONSTRAINT "onboarding_done_when_completed" CHECK (("onboarding_progress"."completed_at" is null) or "onboarding_progress"."step" = 'done')
);
--> statement-breakpoint
ALTER TABLE "onboarding_progress" ADD CONSTRAINT "onboarding_progress_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_progress" ADD CONSTRAINT "onboarding_progress_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;