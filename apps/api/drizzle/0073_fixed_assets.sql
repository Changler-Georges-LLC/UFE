CREATE TABLE "asset_impairments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"impaired_on" date NOT NULL,
	"amount_minor" bigint NOT NULL,
	"basis" text NOT NULL,
	"entry_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_impairments_amount" CHECK ("asset_impairments"."amount_minor" > 0),
	CONSTRAINT "asset_impairments_basis" CHECK (length(btrim("asset_impairments"."basis")) >= 10)
);
--> statement-breakpoint
CREATE TABLE "depreciation_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"effective_from" text NOT NULL,
	"method" text NOT NULL,
	"useful_life_months" integer NOT NULL,
	"residual_minor" bigint NOT NULL,
	"reason" text,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "depreciation_policies_version_positive" CHECK ("depreciation_policies"."version" >= 1),
	CONSTRAINT "depreciation_policies_month" CHECK ("depreciation_policies"."effective_from" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "depreciation_policies_method_known" CHECK ("depreciation_policies"."method" in ('straight_line', 'declining_balance')),
	CONSTRAINT "depreciation_policies_life" CHECK ("depreciation_policies"."useful_life_months" between 1 and 1200),
	CONSTRAINT "depreciation_policies_residual" CHECK ("depreciation_policies"."residual_minor" >= 0),
	CONSTRAINT "depreciation_policies_reason" CHECK (("depreciation_policies"."version" = 1) = ("depreciation_policies"."reason" is null))
);
--> statement-breakpoint
CREATE TABLE "depreciation_postings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"period" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"policy_version" integer NOT NULL,
	"entry_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "depreciation_postings_month_format" CHECK ("depreciation_postings"."period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "depreciation_postings_amount" CHECK ("depreciation_postings"."amount_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "fixed_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"name" text NOT NULL,
	"location" text,
	"acquired_on" date NOT NULL,
	"cost_minor" bigint NOT NULL,
	"funding_account_id" uuid NOT NULL,
	"acquisition_entry_id" uuid NOT NULL,
	"disposed_on" date,
	"proceeds_minor" bigint,
	"proceeds_account_id" uuid,
	"gain_loss_minor" bigint,
	"disposal_entry_id" uuid,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fixed_assets_name_present" CHECK (length(btrim("fixed_assets"."name")) > 0),
	CONSTRAINT "fixed_assets_cost_positive" CHECK ("fixed_assets"."cost_minor" > 0),
	CONSTRAINT "fixed_assets_proceeds_not_negative" CHECK ("fixed_assets"."proceeds_minor" is null or "fixed_assets"."proceeds_minor" >= 0),
	CONSTRAINT "fixed_assets_disposal_whole" CHECK (("fixed_assets"."disposed_on" is null) = ("fixed_assets"."proceeds_minor" is null) and ("fixed_assets"."disposed_on" is null) = ("fixed_assets"."gain_loss_minor" is null) and ("fixed_assets"."disposed_on" is null) = ("fixed_assets"."disposal_entry_id" is null)),
	CONSTRAINT "fixed_assets_proceeds_account" CHECK ((coalesce("fixed_assets"."proceeds_minor", 0) > 0) = ("fixed_assets"."proceeds_account_id" is not null)),
	CONSTRAINT "fixed_assets_disposed_after_acquired" CHECK ("fixed_assets"."disposed_on" is null or "fixed_assets"."disposed_on" >= "fixed_assets"."acquired_on")
);
--> statement-breakpoint
ALTER TABLE "asset_impairments" ADD CONSTRAINT "asset_impairments_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_impairments" ADD CONSTRAINT "asset_impairments_asset_id_fixed_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."fixed_assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_impairments" ADD CONSTRAINT "asset_impairments_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_impairments" ADD CONSTRAINT "asset_impairments_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "depreciation_policies" ADD CONSTRAINT "depreciation_policies_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "depreciation_policies" ADD CONSTRAINT "depreciation_policies_asset_id_fixed_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."fixed_assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "depreciation_policies" ADD CONSTRAINT "depreciation_policies_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "depreciation_postings" ADD CONSTRAINT "depreciation_postings_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "depreciation_postings" ADD CONSTRAINT "depreciation_postings_asset_id_fixed_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."fixed_assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "depreciation_postings" ADD CONSTRAINT "depreciation_postings_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "depreciation_postings" ADD CONSTRAINT "depreciation_postings_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_funding_account_id_accounts_id_fk" FOREIGN KEY ("funding_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_acquisition_entry_id_journal_entries_id_fk" FOREIGN KEY ("acquisition_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_proceeds_account_id_accounts_id_fk" FOREIGN KEY ("proceeds_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_disposal_entry_id_journal_entries_id_fk" FOREIGN KEY ("disposal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "asset_impairments_idempotency_key" ON "asset_impairments" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "asset_impairments_entry" ON "asset_impairments" USING btree ("entry_id");--> statement-breakpoint
CREATE UNIQUE INDEX "depreciation_policies_version" ON "depreciation_policies" USING btree ("asset_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "depreciation_postings_month" ON "depreciation_postings" USING btree ("asset_id","period");--> statement-breakpoint
CREATE UNIQUE INDEX "depreciation_postings_entry" ON "depreciation_postings" USING btree ("entry_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fixed_assets_idempotency_key" ON "fixed_assets" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "fixed_assets_acquisition_entry" ON "fixed_assets" USING btree ("acquisition_entry_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fixed_assets_disposal_entry" ON "fixed_assets" USING btree ("disposal_entry_id");--> statement-breakpoint
CREATE INDEX "fixed_assets_space_idx" ON "fixed_assets" USING btree ("space_id");--> statement-breakpoint
-- US-118: every business already in the books gets the asset-register accounts the template now includes.
-- An owner may already have an account of their own under the template's code; then the next free code is used —
-- the template key, not the code, is how the register finds its accounts. Each range stops short of the next one.
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, visibility, owner_user_id, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_' || t.type),
       (SELECT c::text FROM generate_series(t.code::int, t.code::int + 49) c
         WHERE NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.code = c::text) ORDER BY c LIMIT 1),
       t.type, t.key, false, 'space', s.owner_user_id, s.functional_currency, now()
FROM spaces s
CROSS JOIN (VALUES ('fixed_assets', '1500', 'asset'), ('accumulated_depreciation', '1590', 'asset'), ('disposal_gain', '4800', 'income'),
                   ('depreciation_expense', '5600', 'expense'), ('impairment_loss', '5650', 'expense'), ('disposal_loss', '5700', 'expense')) AS t(key, code, type)
WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = t.key);
--> statement-breakpoint
-- FR-271, FR-272, FR-274: a policy version, a month's posting and an impairment are history — never changed or removed.
CREATE TRIGGER depreciation_policies_immutable BEFORE UPDATE OR DELETE ON depreciation_policies FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE TRIGGER depreciation_postings_immutable BEFORE UPDATE OR DELETE ON depreciation_postings FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE TRIGGER asset_impairments_immutable BEFORE UPDATE OR DELETE ON asset_impairments FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
-- FR-270, FR-273: an asset's acquisition never changes; the only change it takes is its disposal, once.
CREATE FUNCTION ufe_fixed_asset_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'an asset in the register is never deleted; record its disposal' USING ERRCODE = 'UF017';
  END IF;
  IF OLD.disposed_on IS NOT NULL
     OR NEW.space_id IS DISTINCT FROM OLD.space_id OR NEW.name IS DISTINCT FROM OLD.name OR NEW.location IS DISTINCT FROM OLD.location
     OR NEW.acquired_on IS DISTINCT FROM OLD.acquired_on OR NEW.cost_minor IS DISTINCT FROM OLD.cost_minor
     OR NEW.funding_account_id IS DISTINCT FROM OLD.funding_account_id OR NEW.acquisition_entry_id IS DISTINCT FROM OLD.acquisition_entry_id
     OR NEW.actor_user_id IS DISTINCT FROM OLD.actor_user_id OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.request_hash IS DISTINCT FROM OLD.request_hash OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'an asset''s acquisition is fixed, and a disposal is recorded once' USING ERRCODE = 'UF017';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER fixed_assets_guard BEFORE UPDATE OR DELETE ON fixed_assets FOR EACH ROW EXECUTE FUNCTION ufe_fixed_asset_guard();
--> statement-breakpoint
-- FR-135: the register, its policies, its postings and its impairments are in the audit trail like every space table.
SELECT ufe_audit_attach('fixed_assets', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('depreciation_policies', '', 'space_id', 'asset_id');
--> statement-breakpoint
SELECT ufe_audit_attach('depreciation_postings', '', 'space_id', 'asset_id');
--> statement-breakpoint
SELECT ufe_audit_attach('asset_impairments', '', 'space_id', 'asset_id');
