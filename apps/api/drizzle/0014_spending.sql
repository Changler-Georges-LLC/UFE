CREATE TABLE "documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"sha256" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"filename" text NOT NULL,
	"content" "bytea" NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "documents_sha256_hex" CHECK ("documents"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "documents_size_matches" CHECK ("documents"."size_bytes" = octet_length("documents"."content") and "documents"."size_bytes" > 0),
	CONSTRAINT "documents_type_allowed" CHECK ("documents"."content_type" in ('image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf'))
);
--> statement-breakpoint
CREATE TABLE "spend_attachments" (
	"spend_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"attached_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "spend_attachments_spend_id_document_id_pk" PRIMARY KEY("spend_id","document_id")
);
--> statement-breakpoint
CREATE TABLE "spend_lines" (
	"spend_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"category_account_id" uuid NOT NULL,
	"amount_minor" bigint NOT NULL,
	CONSTRAINT "spend_lines_spend_id_line_no_pk" PRIMARY KEY("spend_id","line_no"),
	CONSTRAINT "spend_lines_amount_positive" CHECK ("spend_lines"."amount_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "spends" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"payee" text,
	"spent_on" date NOT NULL,
	"payment_account_id" uuid NOT NULL,
	"total_minor" bigint NOT NULL,
	"note" text,
	"entry_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "spends_total_positive" CHECK ("spends"."total_minor" > 0),
	CONSTRAINT "spends_payee_present" CHECK ("spends"."payee" is null or length(btrim("spends"."payee")) > 0)
);
--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spend_attachments" ADD CONSTRAINT "spend_attachments_spend_id_spends_id_fk" FOREIGN KEY ("spend_id") REFERENCES "public"."spends"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spend_attachments" ADD CONSTRAINT "spend_attachments_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spend_attachments" ADD CONSTRAINT "spend_attachments_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spend_lines" ADD CONSTRAINT "spend_lines_spend_id_spends_id_fk" FOREIGN KEY ("spend_id") REFERENCES "public"."spends"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spend_lines" ADD CONSTRAINT "spend_lines_category_account_id_accounts_id_fk" FOREIGN KEY ("category_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spends" ADD CONSTRAINT "spends_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spends" ADD CONSTRAINT "spends_payment_account_id_accounts_id_fk" FOREIGN KEY ("payment_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spends" ADD CONSTRAINT "spends_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spends" ADD CONSTRAINT "spends_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "documents_content_address" ON "documents" USING btree ("space_id","sha256");--> statement-breakpoint
CREATE UNIQUE INDEX "spend_lines_one_per_category" ON "spend_lines" USING btree ("spend_id","category_account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "spends_idempotency_key" ON "spends" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "spends_entry" ON "spends" USING btree ("entry_id");--> statement-breakpoint
CREATE INDEX "spends_space_date_idx" ON "spends" USING btree ("space_id","spent_on");--> statement-breakpoint
-- Hand-written: INV-15 and the ledger rule — documents, purchases, their lines and attachments are history.
CREATE TRIGGER documents_immutable BEFORE UPDATE OR DELETE ON documents
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE TRIGGER spends_immutable BEFORE UPDATE OR DELETE ON spends
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE TRIGGER spend_lines_immutable BEFORE UPDATE OR DELETE ON spend_lines
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE TRIGGER spend_attachments_immutable BEFORE UPDATE OR DELETE ON spend_attachments
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
-- Hand-written: INV-14. A purchase's lines sum exactly to its total, checked at commit.
CREATE FUNCTION ufe_assert_spend_adds_up(p_spend_id uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_total bigint;
  v_lines numeric;
  v_count integer;
BEGIN
  SELECT total_minor INTO v_total FROM spends WHERE id = p_spend_id;
  SELECT count(*), coalesce(sum(amount_minor), 0) INTO v_count, v_lines FROM spend_lines WHERE spend_id = p_spend_id;
  IF v_total IS NULL OR v_count = 0 OR v_lines <> v_total THEN
    RAISE EXCEPTION 'spend % lines % do not sum to its total %', p_spend_id, v_lines, v_total
      USING ERRCODE = 'UF009';
  END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION ufe_check_spend_from_spend() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM ufe_assert_spend_adds_up(NEW.id);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION ufe_check_spend_from_line() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM ufe_assert_spend_adds_up(NEW.spend_id);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER spends_add_up
  AFTER INSERT ON spends DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ufe_check_spend_from_spend();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER spend_lines_add_up
  AFTER INSERT ON spend_lines DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ufe_check_spend_from_line();
