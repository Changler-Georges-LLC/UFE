CREATE TABLE "import_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"source" text NOT NULL,
	"template_version" text NOT NULL,
	"parse_confidence" text NOT NULL,
	"money_account_id" uuid,
	"row_count" integer NOT NULL,
	"written_count" integer NOT NULL,
	"already_recorded_count" integer NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "import_batches_source_known" CHECK ("import_batches"."source" in ('notebook')),
	CONSTRAINT "import_batches_counts" CHECK ("import_batches"."written_count" + "import_batches"."already_recorded_count" = "import_batches"."row_count")
);
--> statement-breakpoint
CREATE TABLE "import_rows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_id" uuid NOT NULL,
	"row_no" integer NOT NULL,
	"row_key" text NOT NULL,
	"outcome" text NOT NULL,
	"entry_id" uuid NOT NULL,
	CONSTRAINT "import_rows_outcome_known" CHECK ("import_rows"."outcome" in ('written', 'already_recorded'))
);
--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_money_account_id_accounts_id_fk" FOREIGN KEY ("money_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_rows" ADD CONSTRAINT "import_rows_batch_id_import_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."import_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_rows" ADD CONSTRAINT "import_rows_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "import_batches_idempotency_key" ON "import_batches" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "import_rows_batch_row" ON "import_rows" USING btree ("batch_id","row_no");