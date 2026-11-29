ALTER TABLE "ecf_documents" DROP CONSTRAINT "ecf_documents_encf";--> statement-breakpoint
DROP INDEX "ecf_documents_sale_generation";--> statement-breakpoint
ALTER TABLE "ecf_documents" ADD COLUMN "corrects_id" uuid;--> statement-breakpoint
ALTER TABLE "ecf_documents" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "ecf_documents" ADD CONSTRAINT "ecf_documents_corrects_id_ecf_documents_id_fk" FOREIGN KEY ("corrects_id") REFERENCES "public"."ecf_documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ecf_documents_correction_generation" ON "ecf_documents" USING btree ("corrects_id","generation") WHERE "ecf_documents"."corrects_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "ecf_documents_sale_generation" ON "ecf_documents" USING btree ("sale_id","generation") WHERE "ecf_documents"."corrects_id" is null;--> statement-breakpoint
ALTER TABLE "ecf_documents" ADD CONSTRAINT "ecf_documents_correction" CHECK (("ecf_documents"."corrects_id" is not null) = ("ecf_documents"."ecf_type" = '34') and ("ecf_documents"."corrects_id" is not null) = ("ecf_documents"."reason" is not null) and ("ecf_documents"."reason" is null or length(btrim("ecf_documents"."reason")) between 1 and 300));--> statement-breakpoint
ALTER TABLE "ecf_documents" ADD CONSTRAINT "ecf_documents_encf" CHECK ("ecf_documents"."encf" ~ '^E(31|32|34|44|45|46)[0-9]{10}$' and substr("ecf_documents"."encf", 2, 2) = "ecf_documents"."ecf_type");