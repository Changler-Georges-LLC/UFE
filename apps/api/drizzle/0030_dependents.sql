CREATE TABLE "dependent_categories" (
	"dependent_id" uuid NOT NULL,
	"category_account_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dependent_categories_dependent_id_category_account_id_pk" PRIMARY KEY("dependent_id","category_account_id")
);
--> statement-breakpoint
CREATE TABLE "dependents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"name" text NOT NULL,
	"relationship" text NOT NULL,
	"note" text,
	"archived_at" timestamp with time zone,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dependents_name_present" CHECK (length(btrim("dependents"."name")) > 0),
	CONSTRAINT "dependents_relationship_known" CHECK ("dependents"."relationship" in ('child', 'parent', 'grandparent', 'sibling', 'other_relative', 'other'))
);
--> statement-breakpoint
ALTER TABLE "dependent_categories" ADD CONSTRAINT "dependent_categories_dependent_id_dependents_id_fk" FOREIGN KEY ("dependent_id") REFERENCES "public"."dependents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dependent_categories" ADD CONSTRAINT "dependent_categories_category_account_id_accounts_id_fk" FOREIGN KEY ("category_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dependents" ADD CONSTRAINT "dependents_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dependents" ADD CONSTRAINT "dependents_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "dependent_categories_category_key" ON "dependent_categories" USING btree ("category_account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "dependents_idempotency_key" ON "dependents" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "dependents_space_idx" ON "dependents" USING btree ("space_id");