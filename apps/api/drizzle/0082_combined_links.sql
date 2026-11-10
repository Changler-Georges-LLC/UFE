CREATE TABLE "combined_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"household_entity_id" uuid NOT NULL,
	"household_account_id" uuid NOT NULL,
	"business_entity_id" uuid NOT NULL,
	"business_account_id" uuid NOT NULL,
	"description" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "combined_links_description" CHECK (length(btrim("combined_links"."description")) > 0)
);
--> statement-breakpoint
ALTER TABLE "combined_links" ADD CONSTRAINT "combined_links_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "combined_links" ADD CONSTRAINT "combined_links_household_entity_id_spaces_id_fk" FOREIGN KEY ("household_entity_id") REFERENCES "public"."spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "combined_links" ADD CONSTRAINT "combined_links_household_account_id_accounts_id_fk" FOREIGN KEY ("household_account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "combined_links" ADD CONSTRAINT "combined_links_business_entity_id_spaces_id_fk" FOREIGN KEY ("business_entity_id") REFERENCES "public"."spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "combined_links" ADD CONSTRAINT "combined_links_business_account_id_accounts_id_fk" FOREIGN KEY ("business_account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "combined_links_owner_idx" ON "combined_links" USING btree ("owner_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "combined_links_pair" ON "combined_links" USING btree ("owner_user_id","household_account_id","business_account_id");