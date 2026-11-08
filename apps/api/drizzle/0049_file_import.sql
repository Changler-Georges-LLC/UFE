ALTER TABLE "import_batches" DROP CONSTRAINT "import_batches_source_known";--> statement-breakpoint
ALTER TABLE "import_batches" DROP CONSTRAINT "import_batches_counts";--> statement-breakpoint
ALTER TABLE "import_rows" DROP CONSTRAINT "import_rows_outcome_known";--> statement-breakpoint
ALTER TABLE "import_rows" ALTER COLUMN "entry_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "import_batches" ADD COLUMN "status" text DEFAULT 'completed' NOT NULL;--> statement-breakpoint
ALTER TABLE "import_batches" ADD COLUMN "file_name" text;--> statement-breakpoint
ALTER TABLE "import_batches" ADD COLUMN "file_hash" text;--> statement-breakpoint
ALTER TABLE "import_batches" ADD COLUMN "mapping" jsonb;--> statement-breakpoint
ALTER TABLE "import_batches" ADD COLUMN "unreadable" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "import_batches" ADD COLUMN "confirmed_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "import_rows" ADD COLUMN "data" jsonb;--> statement-breakpoint
CREATE INDEX "import_rows_pending" ON "import_rows" USING btree ("batch_id","row_no") WHERE "import_rows"."outcome" = 'pending';--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_status_known" CHECK ("import_batches"."status" in ('running', 'completed'));--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_completed_counts" CHECK ("import_batches"."status" <> 'completed' or "import_batches"."written_count" + "import_batches"."already_recorded_count" = "import_batches"."row_count");--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_source_known" CHECK ("import_batches"."source" in ('notebook', 'spreadsheet'));--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_counts" CHECK ("import_batches"."written_count" + "import_batches"."already_recorded_count" <= "import_batches"."row_count");--> statement-breakpoint
ALTER TABLE "import_rows" ADD CONSTRAINT "import_rows_entry_when_done" CHECK (("import_rows"."outcome" = 'pending') = ("import_rows"."entry_id" is null));--> statement-breakpoint
ALTER TABLE "import_rows" ADD CONSTRAINT "import_rows_outcome_known" CHECK ("import_rows"."outcome" in ('pending', 'written', 'already_recorded'));