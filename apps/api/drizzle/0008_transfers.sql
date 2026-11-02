ALTER TABLE "journal_entries" ADD COLUMN "is_transfer" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Hand-written: FR-027 / FR-028 / INV-06. A transfer is exactly two lines between two different
-- money accounts of its own space, so it moves money without touching income, spending or net worth.
-- Checked at commit, once the lines exist; a reversal of a transfer is itself a transfer.
CREATE FUNCTION ufe_check_transfer() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_lines integer;
  v_money integer;
  v_accounts integer;
BEGIN
  IF NOT NEW.is_transfer THEN
    RETURN NULL;
  END IF;
  SELECT count(*), count(*) FILTER (WHERE a.money_kind IS NOT NULL), count(DISTINCT l.account_id)
    INTO v_lines, v_money, v_accounts
    FROM journal_lines l JOIN accounts a ON a.id = l.account_id
   WHERE l.entry_id = NEW.id;
  IF v_lines <> 2 OR v_money <> 2 OR v_accounts <> 2 THEN
    RAISE EXCEPTION 'transfer % must be two lines between two different money accounts', NEW.id
      USING ERRCODE = 'UF007';
  END IF;
  IF NEW.reverses_entry_id IS NOT NULL
     AND NOT (SELECT is_transfer FROM journal_entries WHERE id = NEW.reverses_entry_id) THEN
    RAISE EXCEPTION 'reversal % is marked as a transfer but its original is not', NEW.id USING ERRCODE = 'UF007';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER journal_entries_transfer_shape
  AFTER INSERT ON journal_entries DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ufe_check_transfer();
