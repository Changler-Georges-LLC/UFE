ALTER TABLE "attachments" DROP CONSTRAINT "attachments_target_known";--> statement-breakpoint
ALTER TABLE "attachments" DROP CONSTRAINT "attachments_entry_target";--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "obligation_id" uuid;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "asset_id" uuid;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "expires_on" date;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_obligation_id_obligations_id_fk" FOREIGN KEY ("obligation_id") REFERENCES "public"."obligations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attachments_obligation_idx" ON "attachments" USING btree ("obligation_id");--> statement-breakpoint
CREATE INDEX "attachments_asset_idx" ON "attachments" USING btree ("asset_id");--> statement-breakpoint
CREATE INDEX "attachments_expiry_idx" ON "attachments" USING btree ("space_id","expires_on") WHERE "attachments"."expires_on" is not null;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_target_known" CHECK ("attachments"."target_kind" in ('entry', 'obligation', 'asset'));--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_entry_target" CHECK (("attachments"."target_kind" = 'entry') = ("attachments"."entry_id" is not null) and ("attachments"."target_kind" = 'obligation') = ("attachments"."obligation_id" is not null) and ("attachments"."target_kind" = 'asset') = ("attachments"."asset_id" is not null));