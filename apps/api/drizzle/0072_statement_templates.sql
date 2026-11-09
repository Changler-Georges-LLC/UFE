ALTER TABLE "import_batches" DROP CONSTRAINT "import_batches_source_known";--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_confidence_known" CHECK ("import_batches"."parse_confidence" in ('typed', 'mapped', 'template_full', 'template_partial'));--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_template_confidence" CHECK (("import_batches"."source" = 'statement') = ("import_batches"."parse_confidence" in ('template_full', 'template_partial')));--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_source_known" CHECK ("import_batches"."source" in ('notebook', 'spreadsheet', 'statement'));
