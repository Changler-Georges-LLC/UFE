CREATE TABLE "ecf_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"sale_id" uuid NOT NULL,
	"generation" integer NOT NULL,
	"encf" text NOT NULL,
	"ecf_type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"idempotency_key" text NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ecf_documents_generation" CHECK ("ecf_documents"."generation" >= 1),
	CONSTRAINT "ecf_documents_encf" CHECK ("ecf_documents"."encf" ~ '^E(31|32|44|45|46)[0-9]{10}$' and substr("ecf_documents"."encf", 2, 2) = "ecf_documents"."ecf_type")
);
--> statement-breakpoint
CREATE TABLE "ecf_transitions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"from_state" text,
	"to_state" text NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_user_id" uuid,
	"attempt" integer,
	"submission_key" text,
	"partner_reference" text,
	"code" text,
	"message" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ecf_transitions_seq_from" CHECK (("ecf_transitions"."seq" = 1) = ("ecf_transitions"."from_state" is null)),
	CONSTRAINT "ecf_transitions_legal" CHECK (("ecf_transitions"."from_state" is null and "ecf_transitions"."to_state" = 'draft') or ("ecf_transitions"."from_state" = 'draft' and "ecf_transitions"."to_state" = 'signed') or ("ecf_transitions"."from_state" = 'signed' and "ecf_transitions"."to_state" = 'submitted') or ("ecf_transitions"."from_state" in ('submitted', 'contingent') and "ecf_transitions"."to_state" in ('accepted', 'rejected')) or ("ecf_transitions"."from_state" = 'submitted' and "ecf_transitions"."to_state" = 'contingent')),
	CONSTRAINT "ecf_transitions_actor" CHECK (("ecf_transitions"."actor_kind" = 'user') = ("ecf_transitions"."actor_user_id" is not null) and "ecf_transitions"."actor_kind" in ('user', 'partner')),
	CONSTRAINT "ecf_transitions_submission" CHECK (("ecf_transitions"."to_state" = 'submitted') = ("ecf_transitions"."attempt" is not null and "ecf_transitions"."submission_key" is not null) and ("ecf_transitions"."attempt" is null or "ecf_transitions"."attempt" >= 1))
);
--> statement-breakpoint
ALTER TABLE "ecf_documents" ADD CONSTRAINT "ecf_documents_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ecf_documents" ADD CONSTRAINT "ecf_documents_sale_id_sales_id_fk" FOREIGN KEY ("sale_id") REFERENCES "public"."sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ecf_documents" ADD CONSTRAINT "ecf_documents_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ecf_transitions" ADD CONSTRAINT "ecf_transitions_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ecf_transitions" ADD CONSTRAINT "ecf_transitions_document_id_ecf_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."ecf_documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ecf_transitions" ADD CONSTRAINT "ecf_transitions_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ecf_documents_idempotency" ON "ecf_documents" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "ecf_documents_sale_generation" ON "ecf_documents" USING btree ("sale_id","generation");--> statement-breakpoint
CREATE UNIQUE INDEX "ecf_transitions_seq" ON "ecf_transitions" USING btree ("document_id","seq");--> statement-breakpoint
-- Hand-written: INV-22 — an issued document and its moves are never changed; a correction is a new document.
CREATE TRIGGER ecf_documents_immutable BEFORE UPDATE OR DELETE ON ecf_documents FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE TRIGGER ecf_transitions_immutable BEFORE UPDATE OR DELETE ON ecf_transitions FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
SELECT ufe_audit_attach('ecf_documents', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('ecf_transitions', '', 'space_id', 'id');
