CREATE TABLE "notification_preferences" (
	"user_id" uuid NOT NULL,
	"subject_space_id" uuid NOT NULL,
	"category" text NOT NULL,
	"mode" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "notification_preferences_user_id_subject_space_id_category_pk" PRIMARY KEY("user_id","subject_space_id","category"),
	CONSTRAINT "notification_preferences_category_known" CHECK ("notification_preferences"."category" in ('due', 'documents', 'plan', 'members')),
	CONSTRAINT "notification_preferences_mode_known" CHECK ("notification_preferences"."mode" in ('instant', 'digest', 'off')),
	CONSTRAINT "notification_preferences_plan_on" CHECK (not ("notification_preferences"."category" = 'plan' and "notification_preferences"."mode" = 'off'))
);
--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_known";--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "delivery" text DEFAULT 'instant' NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "digest_id" uuid;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_delivery_known" CHECK ("notifications"."delivery" in ('instant', 'digest'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_known" CHECK ("notifications"."kind" in ('obligation_due', 'promise_due', 'document_expiring', 'trial_ending', 'charge_failed', 'member_joined', 'digest'));