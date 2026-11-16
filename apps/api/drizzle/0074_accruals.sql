CREATE TABLE "accrual_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"description" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"counter_account_id" uuid NOT NULL,
	"money_account_id" uuid,
	"recognized_on" date NOT NULL,
	"opening_entry_id" uuid,
	"first_month" text NOT NULL,
	"months" integer NOT NULL,
	"settled_on" date,
	"actual_minor" bigint,
	"difference_minor" bigint,
	"payment_account_id" uuid,
	"reversal_entry_id" uuid,
	"actual_entry_id" uuid,
	"difference_note" text,
	"difference_noted_at" timestamp with time zone,
	"difference_noted_by" uuid,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accrual_items_kind_known" CHECK ("accrual_items"."kind" in ('accrual', 'prepayment', 'deferred_income')),
	CONSTRAINT "accrual_items_description" CHECK (length(btrim("accrual_items"."description")) > 0),
	CONSTRAINT "accrual_items_amount" CHECK ("accrual_items"."amount_minor" > 0),
	CONSTRAINT "accrual_items_month" CHECK ("accrual_items"."first_month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "accrual_items_months" CHECK ("accrual_items"."months" between 1 and 120),
	CONSTRAINT "accrual_items_money" CHECK (("accrual_items"."kind" = 'accrual') = ("accrual_items"."money_account_id" is null) and ("accrual_items"."kind" = 'accrual') = ("accrual_items"."opening_entry_id" is null)),
	CONSTRAINT "accrual_items_settlement" CHECK (("accrual_items"."settled_on" is null) = ("accrual_items"."actual_minor" is null) and ("accrual_items"."settled_on" is null) = ("accrual_items"."difference_minor" is null) and ("accrual_items"."settled_on" is null or "accrual_items"."kind" = 'accrual')),
	CONSTRAINT "accrual_items_actual" CHECK ("accrual_items"."actual_minor" is null or "accrual_items"."actual_minor" >= 0),
	CONSTRAINT "accrual_items_payment" CHECK ((coalesce("accrual_items"."actual_minor", 0) > 0) = ("accrual_items"."payment_account_id" is not null) and (coalesce("accrual_items"."actual_minor", 0) > 0) = ("accrual_items"."actual_entry_id" is not null)),
	CONSTRAINT "accrual_items_note" CHECK (("accrual_items"."difference_note" is null) = ("accrual_items"."difference_noted_at" is null) and ("accrual_items"."difference_note" is null or "accrual_items"."settled_on" is not null))
);
--> statement-breakpoint
CREATE TABLE "accrual_releases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"period" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"entry_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accrual_releases_month_format" CHECK ("accrual_releases"."period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "accrual_releases_amount" CHECK ("accrual_releases"."amount_minor" > 0)
);
--> statement-breakpoint
ALTER TABLE "accrual_items" ADD CONSTRAINT "accrual_items_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accrual_items" ADD CONSTRAINT "accrual_items_counter_account_id_accounts_id_fk" FOREIGN KEY ("counter_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accrual_items" ADD CONSTRAINT "accrual_items_money_account_id_accounts_id_fk" FOREIGN KEY ("money_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accrual_items" ADD CONSTRAINT "accrual_items_opening_entry_id_journal_entries_id_fk" FOREIGN KEY ("opening_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accrual_items" ADD CONSTRAINT "accrual_items_payment_account_id_accounts_id_fk" FOREIGN KEY ("payment_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accrual_items" ADD CONSTRAINT "accrual_items_reversal_entry_id_journal_entries_id_fk" FOREIGN KEY ("reversal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accrual_items" ADD CONSTRAINT "accrual_items_actual_entry_id_journal_entries_id_fk" FOREIGN KEY ("actual_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accrual_items" ADD CONSTRAINT "accrual_items_difference_noted_by_users_id_fk" FOREIGN KEY ("difference_noted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accrual_items" ADD CONSTRAINT "accrual_items_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accrual_releases" ADD CONSTRAINT "accrual_releases_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accrual_releases" ADD CONSTRAINT "accrual_releases_item_id_accrual_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."accrual_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accrual_releases" ADD CONSTRAINT "accrual_releases_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accrual_releases" ADD CONSTRAINT "accrual_releases_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "accrual_items_idempotency_key" ON "accrual_items" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "accrual_items_space_idx" ON "accrual_items" USING btree ("space_id");--> statement-breakpoint
CREATE UNIQUE INDEX "accrual_releases_month" ON "accrual_releases" USING btree ("item_id","period");--> statement-breakpoint
CREATE UNIQUE INDEX "accrual_releases_entry" ON "accrual_releases" USING btree ("entry_id");--> statement-breakpoint
-- US-119: every business already in the books gets the accrual accounts the template now includes, at the first
-- free code from the template's — the template key, not the code, is how the schedules find them.
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, visibility, owner_user_id, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_' || t.type),
       (SELECT c::text FROM generate_series(t.code::int, t.code::int + 49) c
         WHERE NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.code = c::text) ORDER BY c LIMIT 1),
       t.type, t.key, false, 'space', s.owner_user_id, s.functional_currency, now()
FROM spaces s
CROSS JOIN (VALUES ('prepaid_expenses', '1450', 'asset'), ('accrued_liabilities', '2300', 'liability'), ('deferred_income', '2400', 'liability')) AS t(key, code, type)
WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = t.key);
--> statement-breakpoint
-- FR-275: a month's release is history, and an item's releases never come to more than its amount.
CREATE TRIGGER accrual_releases_immutable BEFORE UPDATE OR DELETE ON accrual_releases FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE FUNCTION ufe_accrual_release_within() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_amount bigint;
  v_released bigint;
BEGIN
  SELECT amount_minor INTO v_amount FROM accrual_items WHERE id = NEW.item_id AND space_id = NEW.space_id;
  SELECT coalesce(sum(amount_minor), 0) INTO v_released FROM accrual_releases WHERE item_id = NEW.item_id;
  IF v_amount IS NULL OR v_released + NEW.amount_minor > v_amount THEN
    RAISE EXCEPTION 'releases of % would exceed its amount', NEW.item_id USING ERRCODE = 'UF018';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER accrual_releases_within BEFORE INSERT ON accrual_releases FOR EACH ROW EXECUTE FUNCTION ufe_accrual_release_within();
--> statement-breakpoint
-- FR-276: what an item is never changes; its bill is recorded once, and its difference explained once.
CREATE FUNCTION ufe_accrual_item_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'an accrual item is never deleted' USING ERRCODE = 'UF018';
  END IF;
  IF NEW.space_id IS DISTINCT FROM OLD.space_id OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.description IS DISTINCT FROM OLD.description
     OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor OR NEW.counter_account_id IS DISTINCT FROM OLD.counter_account_id
     OR NEW.money_account_id IS DISTINCT FROM OLD.money_account_id OR NEW.recognized_on IS DISTINCT FROM OLD.recognized_on
     OR NEW.opening_entry_id IS DISTINCT FROM OLD.opening_entry_id OR NEW.first_month IS DISTINCT FROM OLD.first_month
     OR NEW.months IS DISTINCT FROM OLD.months OR NEW.actor_user_id IS DISTINCT FROM OLD.actor_user_id
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key OR NEW.request_hash IS DISTINCT FROM OLD.request_hash
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR (OLD.settled_on IS NOT NULL AND (NEW.settled_on IS DISTINCT FROM OLD.settled_on OR NEW.actual_minor IS DISTINCT FROM OLD.actual_minor
         OR NEW.difference_minor IS DISTINCT FROM OLD.difference_minor OR NEW.payment_account_id IS DISTINCT FROM OLD.payment_account_id
         OR NEW.reversal_entry_id IS DISTINCT FROM OLD.reversal_entry_id OR NEW.actual_entry_id IS DISTINCT FROM OLD.actual_entry_id))
     OR (OLD.difference_note IS NOT NULL AND (NEW.difference_note IS DISTINCT FROM OLD.difference_note OR NEW.difference_noted_at IS DISTINCT FROM OLD.difference_noted_at
         OR NEW.difference_noted_by IS DISTINCT FROM OLD.difference_noted_by)) THEN
    RAISE EXCEPTION 'an accrual item is fixed; its bill and its explanation are each recorded once' USING ERRCODE = 'UF018';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER accrual_items_guard BEFORE UPDATE OR DELETE ON accrual_items FOR EACH ROW EXECUTE FUNCTION ufe_accrual_item_guard();
--> statement-breakpoint
SELECT ufe_audit_attach('accrual_items', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('accrual_releases', '', 'space_id', 'item_id');
