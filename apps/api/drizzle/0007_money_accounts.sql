ALTER TABLE "accounts" ADD COLUMN "money_kind" text;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "institution" text;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "visibility" text DEFAULT 'space' NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "creation_key" text;--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_creation_key" ON "accounts" USING btree ("space_id","creation_key") WHERE "accounts"."creation_key" is not null;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_money_kind_known" CHECK ("accounts"."money_kind" is null or "accounts"."money_kind" in ('cash', 'bank', 'debit_card', 'credit_card', 'savings', 'prepaid', 'payment'));--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_money_kind_type" CHECK ("accounts"."money_kind" is null or ("accounts"."money_kind" = 'credit_card') = ("accounts"."type" = 'liability'));--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_money_kind_type_assetlike" CHECK ("accounts"."money_kind" is null or "accounts"."type" in ('asset', 'liability'));--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_visibility_known" CHECK ("accounts"."visibility" in ('space', 'selected', 'private'));--> statement-breakpoint
-- Hand-written: existing template accounts learn their money kind (FR-025), and every account of a
-- personal space is private to its owner (EDS 1.4, FR-026).
UPDATE accounts SET money_kind = CASE template_key
  WHEN 'bank' THEN 'bank'
  WHEN 'cash' THEN 'cash'
  WHEN 'cash_register' THEN 'cash'
  WHEN 'credit_card' THEN 'credit_card'
  WHEN 'household_bank' THEN 'bank'
  WHEN 'savings' THEN 'savings'
END
WHERE template_key IN ('bank', 'cash', 'cash_register', 'credit_card', 'household_bank', 'savings');--> statement-breakpoint
UPDATE accounts a SET visibility = 'private' FROM spaces s WHERE s.id = a.space_id AND s.kind = 'personal';
