CREATE TABLE "holds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"account_id" uuid,
	"name" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"expires_on" date NOT NULL,
	"released_at" timestamp with time zone,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "holds_amount_positive" CHECK ("holds"."amount_minor" > 0),
	CONSTRAINT "holds_name_present" CHECK (length(btrim("holds"."name")) > 0)
);
--> statement-breakpoint
ALTER TABLE "holds" ADD CONSTRAINT "holds_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "holds" ADD CONSTRAINT "holds_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "holds" ADD CONSTRAINT "holds_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "holds_idempotency_key" ON "holds" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "holds_space_idx" ON "holds" USING btree ("space_id","expires_on");