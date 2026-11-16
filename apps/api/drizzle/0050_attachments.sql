CREATE TABLE "attachment_versions" (
	"attachment_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"document_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attachment_versions_attachment_id_version_pk" PRIMARY KEY("attachment_id","version"),
	CONSTRAINT "attachment_versions_positive" CHECK ("attachment_versions"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"target_kind" text NOT NULL,
	"entry_id" uuid,
	"label" text,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attachments_target_known" CHECK ("attachments"."target_kind" in ('entry')),
	CONSTRAINT "attachments_entry_target" CHECK ("attachments"."target_kind" <> 'entry' or "attachments"."entry_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "attachment_versions" ADD CONSTRAINT "attachment_versions_attachment_id_attachments_id_fk" FOREIGN KEY ("attachment_id") REFERENCES "public"."attachments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachment_versions" ADD CONSTRAINT "attachment_versions_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachment_versions" ADD CONSTRAINT "attachment_versions_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attachments_entry_idx" ON "attachments" USING btree ("entry_id");--> statement-breakpoint
-- Hand-written: FR-124. A version is history: never changed, never removed.
CREATE TRIGGER attachment_versions_immutable BEFORE UPDATE OR DELETE ON attachment_versions
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
-- US-033: an attachment is seen by whoever can see the entry it proves.
ALTER TABLE "attachments" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "attachments_read" ON "attachments" FOR SELECT TO ufe_app USING (entry_id IS NULL OR ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "attachments_insert" ON "attachments" FOR INSERT TO ufe_app WITH CHECK (entry_id IS NULL OR ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "attachments_update" ON "attachments" FOR UPDATE TO ufe_app USING (entry_id IS NULL OR ufe_entry_readable(entry_id));
--> statement-breakpoint
-- Receipts already attached to purchases become version 1 of an attachment to the purchase's entry.
INSERT INTO attachments (id, space_id, target_kind, entry_id, label, actor_user_id, created_at)
SELECT gen_random_uuid(), s.space_id, 'entry', s.entry_id, NULL, sa.actor_user_id, sa.attached_at
  FROM spend_attachments sa JOIN spends s ON s.id = sa.spend_id;
--> statement-breakpoint
INSERT INTO attachment_versions (attachment_id, version, document_id, actor_user_id, created_at)
SELECT a.id, 1, sa.document_id, sa.actor_user_id, sa.attached_at
  FROM spend_attachments sa
  JOIN spends s ON s.id = sa.spend_id
  JOIN attachments a ON a.entry_id = s.entry_id AND a.created_at = sa.attached_at AND a.actor_user_id = sa.actor_user_id
 WHERE NOT EXISTS (SELECT 1 FROM attachment_versions v WHERE v.attachment_id = a.id);
