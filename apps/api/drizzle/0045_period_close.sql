CREATE TABLE "period_closes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"month" text NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"statements" text NOT NULL,
	"statements_hash" text NOT NULL,
	"closed_by_user_id" uuid NOT NULL,
	"closed_at" timestamp with time zone NOT NULL,
	"reopened_at" timestamp with time zone,
	"reopened_by_user_id" uuid,
	"reopen_reason" text,
	"idempotency_key" text NOT NULL,
	CONSTRAINT "period_closes_month_format" CHECK ("period_closes"."month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "period_closes_period_order" CHECK ("period_closes"."period_start" <= "period_closes"."period_end"),
	CONSTRAINT "period_closes_reopen_reasoned" CHECK (("period_closes"."reopened_at" is null) = ("period_closes"."reopen_reason" is null))
);
--> statement-breakpoint
ALTER TABLE "period_closes" ADD CONSTRAINT "period_closes_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_closes" ADD CONSTRAINT "period_closes_closed_by_user_id_users_id_fk" FOREIGN KEY ("closed_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_closes" ADD CONSTRAINT "period_closes_reopened_by_user_id_users_id_fk" FOREIGN KEY ("reopened_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "period_closes_idempotency_key" ON "period_closes" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "period_closes_one_open" ON "period_closes" USING btree ("space_id","month") WHERE "period_closes"."reopened_at" is null;--> statement-breakpoint
-- Hand-written: FR-109 / AC-10.3. The latest day locked by a close still in force; null when none.
CREATE FUNCTION ufe_locked_through(p_space uuid) RETURNS date
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT max(period_end) FROM period_closes WHERE space_id = p_space AND reopened_at IS NULL
$$;
--> statement-breakpoint
-- No entry may post into a closed period: a correction after close is a reversal in the open period (FR-111).
CREATE FUNCTION ufe_refuse_locked_entry() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_through date := ufe_locked_through(NEW.space_id);
BEGIN
  IF v_through IS NOT NULL AND NEW.entry_date <= v_through THEN
    RAISE EXCEPTION 'entry dated % falls in a closed period (locked through %)', NEW.entry_date, v_through
      USING ERRCODE = 'UF014', DETAIL = v_through::text;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER journal_entries_period_lock BEFORE INSERT ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_locked_entry();
--> statement-breakpoint
-- AC-10.4: a close's statements never change; only its reopen fields may be set, once.
CREATE FUNCTION ufe_refuse_close_rewrite() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a period close is history and cannot be deleted' USING ERRCODE = 'UF002';
  END IF;
  IF NEW.statements IS DISTINCT FROM OLD.statements OR NEW.statements_hash IS DISTINCT FROM OLD.statements_hash
     OR NEW.month IS DISTINCT FROM OLD.month OR NEW.period_start IS DISTINCT FROM OLD.period_start
     OR NEW.period_end IS DISTINCT FROM OLD.period_end OR NEW.closed_at IS DISTINCT FROM OLD.closed_at
     OR NEW.closed_by_user_id IS DISTINCT FROM OLD.closed_by_user_id OR OLD.reopened_at IS NOT NULL THEN
    RAISE EXCEPTION 'a period close snapshot cannot be rewritten' USING ERRCODE = 'UF002';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER period_closes_immutable BEFORE UPDATE OR DELETE ON period_closes
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_close_rewrite();
