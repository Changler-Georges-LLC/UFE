CREATE TABLE "control_incidents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"control" text NOT NULL,
	"ledger_minor" bigint NOT NULL,
	"open_items_minor" bigint NOT NULL,
	"detected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_by_user_id" uuid,
	CONSTRAINT "control_incidents_control_known" CHECK ("control_incidents"."control" in ('receivables', 'payables'))
);
--> statement-breakpoint
ALTER TABLE "control_incidents" ADD CONSTRAINT "control_incidents_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "control_incidents" ADD CONSTRAINT "control_incidents_resolved_by_user_id_users_id_fk" FOREIGN KEY ("resolved_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "control_incidents_one_open" ON "control_incidents" USING btree ("space_id","control") WHERE "control_incidents"."resolved_at" is null;--> statement-breakpoint
-- Hand-written. INV-11 / INV-12, FR-091 / FR-092: what each control account holds against the sum of
-- its open items. Computed as the owner, so no member's view can hide a line from the check.
CREATE FUNCTION ufe_control_figures(p_space uuid)
RETURNS TABLE (control text, ledger_minor numeric, open_items_minor numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT 'receivables',
    (SELECT coalesce(sum(CASE WHEN l.direction = 'debit' THEN l.amount_minor ELSE -l.amount_minor END), 0)
       FROM journal_lines l JOIN accounts a ON a.id = l.account_id
      WHERE a.space_id = p_space AND a.template_key = 'receivables'),
    (SELECT coalesce(sum(s.total_minor), 0) FROM sales s
      WHERE s.space_id = p_space AND s.kind = 'credit' AND s.state <> 'cancelled')
    - (SELECT coalesce(sum(p.amount_minor + p.discount_minor), 0) FROM sale_payments p JOIN sales s ON s.id = p.sale_id
        WHERE p.space_id = p_space AND s.state <> 'cancelled')
    - (SELECT coalesce(sum(w.amount_minor), 0) FROM sale_write_offs w WHERE w.space_id = p_space)
  UNION ALL
  SELECT 'payables',
    (SELECT coalesce(sum(CASE WHEN l.direction = 'credit' THEN l.amount_minor ELSE -l.amount_minor END), 0)
       FROM journal_lines l JOIN accounts a ON a.id = l.account_id
      WHERE a.space_id = p_space AND a.template_key = 'payables'),
    (SELECT coalesce(sum(b.total_minor), 0) FROM supplier_bills b
      WHERE b.space_id = p_space AND b.state <> 'cancelled')
    - (SELECT coalesce(sum(p.amount_minor), 0) FROM bill_payments p JOIN supplier_bills b ON b.id = p.bill_id
        WHERE p.space_id = p_space AND b.state <> 'cancelled')
$$;
--> statement-breakpoint
-- US-046 / AC-08.6: at commit, after every posting in a business. An open incident blocks the posting
-- (UF013); a control that drifted refuses it (UF012), naming what was found so the API can record it.
CREATE FUNCTION ufe_check_controls() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r record;
BEGIN
  IF (SELECT kind FROM spaces WHERE id = NEW.space_id) <> 'business' THEN
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM control_incidents WHERE space_id = NEW.space_id AND resolved_at IS NULL) THEN
    RAISE EXCEPTION 'space % has an open control incident; nothing posts until it is resolved', NEW.space_id
      USING ERRCODE = 'UF013';
  END IF;
  FOR r IN SELECT * FROM ufe_control_figures(NEW.space_id) LOOP
    IF r.ledger_minor <> r.open_items_minor THEN
      RAISE EXCEPTION '% control of space % drifted: ledger % <> open items %', r.control, NEW.space_id, r.ledger_minor, r.open_items_minor
        USING ERRCODE = 'UF012', DETAIL = NEW.space_id::text;
    END IF;
  END LOOP;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER journal_entries_controls
  AFTER INSERT ON journal_entries DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ufe_check_controls();
--> statement-breakpoint
-- Records an incident for each control that does not match now — and only then, so a caller cannot
-- invent one. Called after the refused posting has rolled back.
CREATE FUNCTION ufe_record_control_incidents(p_space uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_count integer;
BEGIN
  INSERT INTO control_incidents (space_id, control, ledger_minor, open_items_minor)
  SELECT p_space, f.control, f.ledger_minor, f.open_items_minor
    FROM ufe_control_figures(p_space) f
   WHERE f.ledger_minor <> f.open_items_minor
  ON CONFLICT (space_id, control) WHERE resolved_at IS NULL DO NOTHING;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END $$;
