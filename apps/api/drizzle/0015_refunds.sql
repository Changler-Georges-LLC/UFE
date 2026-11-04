CREATE TABLE "refund_lines" (
	"refund_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"category_account_id" uuid NOT NULL,
	"amount_minor" bigint NOT NULL,
	CONSTRAINT "refund_lines_refund_id_line_no_pk" PRIMARY KEY("refund_id","line_no"),
	CONSTRAINT "refund_lines_amount_positive" CHECK ("refund_lines"."amount_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "refunds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"spend_id" uuid,
	"payee" text,
	"refunded_on" date NOT NULL,
	"deposit_account_id" uuid NOT NULL,
	"total_minor" bigint NOT NULL,
	"note" text,
	"entry_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "refunds_total_positive" CHECK ("refunds"."total_minor" > 0),
	CONSTRAINT "refunds_payee_present" CHECK ("refunds"."payee" is null or length(btrim("refunds"."payee")) > 0)
);
--> statement-breakpoint
ALTER TABLE "refund_lines" ADD CONSTRAINT "refund_lines_refund_id_refunds_id_fk" FOREIGN KEY ("refund_id") REFERENCES "public"."refunds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refund_lines" ADD CONSTRAINT "refund_lines_category_account_id_accounts_id_fk" FOREIGN KEY ("category_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_spend_id_spends_id_fk" FOREIGN KEY ("spend_id") REFERENCES "public"."spends"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_deposit_account_id_accounts_id_fk" FOREIGN KEY ("deposit_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "refund_lines_one_per_category" ON "refund_lines" USING btree ("refund_id","category_account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "refunds_idempotency_key" ON "refunds" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "refunds_entry" ON "refunds" USING btree ("entry_id");--> statement-breakpoint
CREATE INDEX "refunds_spend_idx" ON "refunds" USING btree ("spend_id");--> statement-breakpoint
CREATE INDEX "refunds_space_date_idx" ON "refunds" USING btree ("space_id","refunded_on");--> statement-breakpoint
-- Hand-written: a refund is history; a wrong one is corrected by reversing its entry.
CREATE TRIGGER refunds_immutable BEFORE UPDATE OR DELETE ON refunds
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE TRIGGER refund_lines_immutable BEFORE UPDATE OR DELETE ON refund_lines
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
-- Hand-written: INV-14. A refund's lines sum exactly to its total, checked at commit.
CREATE FUNCTION ufe_assert_refund_adds_up(p_refund_id uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_total bigint;
  v_lines numeric;
  v_count integer;
BEGIN
  SELECT total_minor INTO v_total FROM refunds WHERE id = p_refund_id;
  SELECT count(*), coalesce(sum(amount_minor), 0) INTO v_count, v_lines FROM refund_lines WHERE refund_id = p_refund_id;
  IF v_total IS NULL OR v_count = 0 OR v_lines <> v_total THEN
    RAISE EXCEPTION 'refund % lines % do not sum to its total %', p_refund_id, v_lines, v_total
      USING ERRCODE = 'UF010';
  END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION ufe_check_refund_from_refund() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM ufe_assert_refund_adds_up(NEW.id);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION ufe_check_refund_from_line() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM ufe_assert_refund_adds_up(NEW.refund_id);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER refunds_add_up
  AFTER INSERT ON refunds DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ufe_check_refund_from_refund();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER refund_lines_add_up
  AFTER INSERT ON refund_lines DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ufe_check_refund_from_line();
