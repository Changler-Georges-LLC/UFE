CREATE TABLE "feedback" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"category" text NOT NULL,
	"message" text NOT NULL,
	"page" text,
	"locale" text NOT NULL,
	"contact_allowed" boolean NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "feedback_category" CHECK ("feedback"."category" in ('problem', 'idea', 'question', 'praise')),
	CONSTRAINT "feedback_message" CHECK (length(btrim("feedback"."message")) between 1 and 2000),
	CONSTRAINT "feedback_page" CHECK ("feedback"."page" is null or ("feedback"."page" ~ '^/[^?#]*$' and length("feedback"."page") <= 200)),
	CONSTRAINT "feedback_locale" CHECK ("feedback"."locale" in ('es', 'en', 'fr'))
);
--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "feedback_user_idx" ON "feedback" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "feedback_created_idx" ON "feedback" USING btree ("created_at");