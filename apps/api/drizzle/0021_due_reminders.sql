CREATE TABLE "due_reminders" (
	"user_id" uuid NOT NULL,
	"space_id" uuid NOT NULL,
	"item_key" text NOT NULL,
	"kind" text NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "due_reminders_user_id_item_key_kind_pk" PRIMARY KEY("user_id","item_key","kind"),
	CONSTRAINT "due_reminders_kind_known" CHECK ("due_reminders"."kind" in ('soon', 'late'))
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "due_reminders" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "due_reminders" ADD CONSTRAINT "due_reminders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "due_reminders" ADD CONSTRAINT "due_reminders_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;