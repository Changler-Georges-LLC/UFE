ALTER TABLE "journal_entries" ADD COLUMN "reversal_reason" text;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD COLUMN "reversal_note" text;--> statement-breakpoint
CREATE UNIQUE INDEX "journal_entries_one_reversal" ON "journal_entries" USING btree ("reverses_entry_id") WHERE "journal_entries"."reverses_entry_id" is not null;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_reversal_has_reason" CHECK (("journal_entries"."reverses_entry_id" is null) = ("journal_entries"."reversal_reason" is null));--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_reversal_reason_known" CHECK ("journal_entries"."reversal_reason" is null or "journal_entries"."reversal_reason" in ('duplicate', 'wrong_amount', 'wrong_account', 'wrong_date', 'not_mine', 'other'));--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_note_only_on_reversal" CHECK ("journal_entries"."reversal_note" is null or "journal_entries"."reverses_entry_id" is not null);--> statement-breakpoint
-- Hand-written: FR-017. A reversal is a new entry that mirrors its original exactly: same space,
-- same accounts and amounts with each side swapped, dated no earlier, and never a reversal of a
-- reversal. Checked at commit, once the reversal's lines exist.
CREATE FUNCTION ufe_check_reversal() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_original journal_entries%ROWTYPE;
  v_mismatch integer;
BEGIN
  IF NEW.reverses_entry_id IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_original FROM journal_entries WHERE id = NEW.reverses_entry_id;
  IF v_original.space_id IS DISTINCT FROM NEW.space_id THEN
    RAISE EXCEPTION 'reversal % points at an entry of another space', NEW.id USING ERRCODE = 'UF006';
  END IF;
  IF v_original.reverses_entry_id IS NOT NULL THEN
    RAISE EXCEPTION 'entry % is itself a reversal and cannot be reversed', v_original.id USING ERRCODE = 'UF006';
  END IF;
  IF NEW.entry_date < v_original.entry_date THEN
    RAISE EXCEPTION 'reversal % is dated before the entry it reverses', NEW.id USING ERRCODE = 'UF006';
  END IF;
  SELECT count(*) INTO v_mismatch FROM (
    (SELECT account_id, CASE direction WHEN 'debit' THEN 'credit' ELSE 'debit' END AS direction, amount_minor, count(*)
       FROM journal_lines WHERE entry_id = v_original.id GROUP BY 1, 2, 3
     EXCEPT
     SELECT account_id, direction, amount_minor, count(*)
       FROM journal_lines WHERE entry_id = NEW.id GROUP BY 1, 2, 3)
    UNION ALL
    (SELECT account_id, direction, amount_minor, count(*)
       FROM journal_lines WHERE entry_id = NEW.id GROUP BY 1, 2, 3
     EXCEPT
     SELECT account_id, CASE direction WHEN 'debit' THEN 'credit' ELSE 'debit' END, amount_minor, count(*)
       FROM journal_lines WHERE entry_id = v_original.id GROUP BY 1, 2, 3)
  ) diff;
  IF v_mismatch > 0 THEN
    RAISE EXCEPTION 'reversal % does not mirror entry %', NEW.id, v_original.id USING ERRCODE = 'UF006';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER journal_entries_reversal_mirrors
  AFTER INSERT ON journal_entries DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ufe_check_reversal();
--> statement-breakpoint
-- AC-02.2: an attempt to change the ledger fails, and Postgres logs it with who tried
-- (database role and application), not only that it failed.
CREATE OR REPLACE FUNCTION ufe_refuse_ledger_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed: journal entries are immutable; correct with a reversal (attempted by role %, application %)',
    TG_OP, TG_TABLE_NAME, session_user, coalesce(nullif(current_setting('application_name', true), ''), 'unknown')
    USING ERRCODE = 'UF002';
END $$;
