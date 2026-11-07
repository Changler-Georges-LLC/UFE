CREATE TABLE "reconciliations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"statement_closing_minor" bigint NOT NULL,
	"computed_minor" bigint NOT NULL,
	"variance_minor" bigint NOT NULL,
	"state" text NOT NULL,
	"variance_reason" text,
	"note" text,
	"checked_at" timestamp with time zone NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reconciliations_period_order" CHECK ("reconciliations"."period_start" <= "reconciliations"."period_end"),
	CONSTRAINT "reconciliations_variance_is_difference" CHECK ("reconciliations"."variance_minor" = "reconciliations"."statement_closing_minor" - "reconciliations"."computed_minor"),
	CONSTRAINT "reconciliations_state_known" CHECK ("reconciliations"."state" in ('balanced', 'unresolved', 'carried')),
	CONSTRAINT "reconciliations_state_matches_variance" CHECK (("reconciliations"."state" = 'balanced') = ("reconciliations"."variance_minor" = 0) and ("reconciliations"."state" = 'carried') = ("reconciliations"."variance_reason" is not null)),
	CONSTRAINT "reconciliations_reason_known" CHECK ("reconciliations"."variance_reason" is null or "reconciliations"."variance_reason" in ('in_transit', 'bank_error', 'under_review', 'other'))
);
--> statement-breakpoint
CREATE TABLE "statement_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"file_name" text,
	"file_hash" text NOT NULL,
	"readable_count" integer NOT NULL,
	"new_count" integer NOT NULL,
	"already_recorded_count" integer NOT NULL,
	"unreadable" jsonb NOT NULL,
	"period_start" date,
	"period_end" date,
	"closing_balance_minor" bigint,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "statement_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"import_id" uuid,
	"row_key" text NOT NULL,
	"line_no" integer,
	"posted_on" date NOT NULL,
	"description" text NOT NULL,
	"reference" text,
	"amount_minor" bigint NOT NULL,
	"state" text DEFAULT 'unmatched' NOT NULL,
	"entry_id" uuid,
	"confirmed_by_user_id" uuid,
	"confirmed_at" timestamp with time zone,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "statement_lines_state_known" CHECK ("statement_lines"."state" in ('unmatched', 'matched', 'recorded')),
	CONSTRAINT "statement_lines_amount_nonzero" CHECK ("statement_lines"."amount_minor" <> 0),
	CONSTRAINT "statement_lines_entry_iff_confirmed" CHECK (("statement_lines"."state" = 'unmatched') = ("statement_lines"."entry_id" is null))
);
--> statement-breakpoint
ALTER TABLE "reconciliations" ADD CONSTRAINT "reconciliations_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliations" ADD CONSTRAINT "reconciliations_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliations" ADD CONSTRAINT "reconciliations_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statement_imports" ADD CONSTRAINT "statement_imports_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statement_imports" ADD CONSTRAINT "statement_imports_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statement_imports" ADD CONSTRAINT "statement_imports_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statement_lines" ADD CONSTRAINT "statement_lines_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statement_lines" ADD CONSTRAINT "statement_lines_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statement_lines" ADD CONSTRAINT "statement_lines_import_id_statement_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."statement_imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statement_lines" ADD CONSTRAINT "statement_lines_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statement_lines" ADD CONSTRAINT "statement_lines_confirmed_by_user_id_users_id_fk" FOREIGN KEY ("confirmed_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statement_lines" ADD CONSTRAINT "statement_lines_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "reconciliations_idempotency_key" ON "reconciliations" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "reconciliations_period_key" ON "reconciliations" USING btree ("account_id","period_end");--> statement-breakpoint
CREATE INDEX "statement_imports_account_idx" ON "statement_imports" USING btree ("account_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "statement_lines_row_key" ON "statement_lines" USING btree ("account_id","row_key");--> statement-breakpoint
CREATE UNIQUE INDEX "statement_lines_one_per_entry" ON "statement_lines" USING btree ("entry_id") WHERE "statement_lines"."entry_id" is not null;--> statement-breakpoint
CREATE INDEX "statement_lines_account_idx" ON "statement_lines" USING btree ("account_id","posted_on");