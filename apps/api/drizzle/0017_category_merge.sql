ALTER TABLE "accounts" ADD COLUMN "merged_into_id" uuid;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_merged_into_id_accounts_id_fk" FOREIGN KEY ("merged_into_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_merged_is_archived" CHECK ("accounts"."merged_into_id" is null or "accounts"."archived_at" is not null);--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_not_merged_into_itself" CHECK ("accounts"."merged_into_id" is null or "accounts"."merged_into_id" <> "accounts"."id");--> statement-breakpoint
-- Hand-written: AC-04.5 / FR-045. An account that holds entries is never deleted — it is archived.
CREATE FUNCTION ufe_refuse_delete_with_entries() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM journal_lines WHERE account_id = OLD.id) THEN
    RAISE EXCEPTION 'account % holds entries and cannot be deleted; archive it instead', OLD.id
      USING ERRCODE = 'UF011';
  END IF;
  RETURN OLD;
END $$;
--> statement-breakpoint
CREATE TRIGGER accounts_keep_history BEFORE DELETE ON accounts
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_delete_with_entries();
