CREATE TABLE "asset_valuations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "asset_valuations_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"asset_id" uuid NOT NULL,
	"valued_on" date NOT NULL,
	"amount_minor" bigint NOT NULL,
	"basis" text NOT NULL,
	"note" text,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_valuations_amount_not_negative" CHECK ("asset_valuations"."amount_minor" >= 0),
	CONSTRAINT "asset_valuations_basis_known" CHECK ("asset_valuations"."basis" in ('estimate', 'purchase_document', 'appraisal'))
);
--> statement-breakpoint
CREATE TABLE "assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"description" text NOT NULL,
	"category" text NOT NULL,
	"acquired_on" date NOT NULL,
	"cost_minor" bigint,
	"note" text,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assets_description_present" CHECK (length(btrim("assets"."description")) > 0),
	CONSTRAINT "assets_category_known" CHECK ("assets"."category" in ('real_estate', 'vehicle', 'equipment', 'electronics', 'furniture', 'jewelry', 'other')),
	CONSTRAINT "assets_cost_not_negative" CHECK ("assets"."cost_minor" is null or "assets"."cost_minor" >= 0)
);
--> statement-breakpoint
CREATE TABLE "valuation_evidence" (
	"valuation_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"attached_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "valuation_evidence_valuation_id_document_id_pk" PRIMARY KEY("valuation_id","document_id")
);
--> statement-breakpoint
ALTER TABLE "asset_valuations" ADD CONSTRAINT "asset_valuations_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_valuations" ADD CONSTRAINT "asset_valuations_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "valuation_evidence" ADD CONSTRAINT "valuation_evidence_valuation_id_asset_valuations_id_fk" FOREIGN KEY ("valuation_id") REFERENCES "public"."asset_valuations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "valuation_evidence" ADD CONSTRAINT "valuation_evidence_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "valuation_evidence" ADD CONSTRAINT "valuation_evidence_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "asset_valuations_idempotency_key" ON "asset_valuations" USING btree ("asset_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "asset_valuations_asset_idx" ON "asset_valuations" USING btree ("asset_id","valued_on");--> statement-breakpoint
CREATE UNIQUE INDEX "assets_idempotency_key" ON "assets" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "assets_space_idx" ON "assets" USING btree ("space_id");--> statement-breakpoint
-- Hand-written: valuations and their evidence are history — never changed or removed.
CREATE TRIGGER asset_valuations_immutable BEFORE UPDATE OR DELETE ON asset_valuations
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE TRIGGER valuation_evidence_immutable BEFORE UPDATE OR DELETE ON valuation_evidence
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
