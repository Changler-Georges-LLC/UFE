CREATE TABLE "account_deletions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"scheduled_for" timestamp with time zone NOT NULL,
	"cancelled_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"blocked_reason" text,
	"spaces" jsonb,
	CONSTRAINT "account_deletions_status_known" CHECK ("account_deletions"."status" in ('scheduled', 'cancelled', 'blocked', 'completed'))
);
--> statement-breakpoint
CREATE TABLE "deletion_offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"target_space_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "auth_attempts" DROP CONSTRAINT "auth_attempts_kind_known";--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "account_deletions" ADD CONSTRAINT "account_deletions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deletion_offers" ADD CONSTRAINT "deletion_offers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_deletions_due_idx" ON "account_deletions" USING btree ("status","scheduled_for");--> statement-breakpoint
CREATE UNIQUE INDEX "account_deletions_one_open" ON "account_deletions" USING btree ("user_id") WHERE "account_deletions"."status" in ('scheduled', 'blocked');--> statement-breakpoint
CREATE INDEX "deletion_offers_user_idx" ON "deletion_offers" USING btree ("user_id","created_at");--> statement-breakpoint
ALTER TABLE "auth_attempts" ADD CONSTRAINT "auth_attempts_kind_known" CHECK ("auth_attempts"."kind" in ('sign_in_failure_email', 'sign_in_failure_ip', 'password_reset_email', 'password_reset_ip', 'password_confirm'));--> statement-breakpoint
-- Hand-written: US-068 / FR-137, FR-138, AC-12.4. Removing a space is the one way rows of the ledger
-- leave the database. It happens only inside ufe_purge_space, which marks its own transaction in a table
-- the app cannot write; every guard that refuses a delete lets that one transaction through, and nothing
-- else. Correction is still a reversal; erasure is a person's right over their own books.
CREATE TABLE "__purges" ("txid" bigint PRIMARY KEY, "purged_space" uuid, "at" timestamp with time zone NOT NULL DEFAULT now());
--> statement-breakpoint
REVOKE ALL ON "__purges" FROM ufe_app;
--> statement-breakpoint
CREATE FUNCTION ufe_purging() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT EXISTS (SELECT 1 FROM "__purges" WHERE txid = txid_current()) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.ufe_refuse_ledger_change()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' AND ufe_purging() THEN RETURN OLD; END IF;
  RAISE EXCEPTION '% on % is not allowed: journal entries are immutable; correct with a reversal (attempted by role %, application %)',
    TG_OP, TG_TABLE_NAME, session_user, coalesce(nullif(current_setting('application_name', true), ''), 'unknown')
    USING ERRCODE = 'UF002';
END $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.ufe_refuse_delete_with_entries()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' AND ufe_purging() THEN RETURN OLD; END IF;
  IF EXISTS (SELECT 1 FROM journal_lines WHERE account_id = OLD.id) THEN
    RAISE EXCEPTION 'account % holds entries and cannot be deleted; archive it instead', OLD.id
      USING ERRCODE = 'UF011';
  END IF;
  RETURN OLD;
END $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.ufe_expected_income_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' AND ufe_purging() THEN RETURN OLD; END IF;
  IF TG_OP = 'DELETE' OR OLD.state <> 'expected' THEN
    RAISE EXCEPTION 'expected income % is settled and cannot change', OLD.id USING ERRCODE = 'UF002';
  END IF;
  IF NEW.id <> OLD.id OR NEW.space_id <> OLD.space_id OR NEW.rule_id IS DISTINCT FROM OLD.rule_id
     OR NEW.due_on <> OLD.due_on OR NEW.amount_minor <> OLD.amount_minor OR NEW.source <> OLD.source THEN
    RAISE EXCEPTION 'expected income % can only be settled, not rewritten', OLD.id USING ERRCODE = 'UF002';
  END IF;
  RETURN NEW;
END $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.ufe_obligation_instance_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' AND ufe_purging() THEN RETURN OLD; END IF;
  IF TG_OP = 'DELETE' OR OLD.state <> 'open' THEN
    RAISE EXCEPTION 'obligation instance % is settled and cannot change', OLD.id USING ERRCODE = 'UF002';
  END IF;
  IF NEW.obligation_id <> OLD.obligation_id OR NEW.due_on <> OLD.due_on OR NEW.space_id <> OLD.space_id THEN
    RAISE EXCEPTION 'obligation instance % cannot move to another obligation or date', OLD.id USING ERRCODE = 'UF002';
  END IF;
  RETURN NEW;
END $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.ufe_refuse_close_rewrite()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' AND ufe_purging() THEN RETURN OLD; END IF;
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
END $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.ufe_refuse_audit_change()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' AND ufe_purging() THEN RETURN OLD; END IF;
  RAISE EXCEPTION '% on audit_events is not allowed: the audit trail is append-only', TG_OP USING ERRCODE = 'UF002';
END $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.ufe_audit_row()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  o jsonb := to_jsonb(OLD);
  n jsonb;
  r jsonb;
  ch text[];
BEGIN
  -- A space being removed leaves one line in the trail — the space itself — not one per row.
  IF ufe_purging() AND TG_TABLE_NAME <> 'spaces' THEN RETURN NULL; END IF;
  IF TG_OP = 'UPDATE' THEN
    n := to_jsonb(NEW);
    IF n = o THEN RETURN NULL; END IF;
    SELECT array_agg(k ORDER BY k) INTO ch FROM jsonb_object_keys(n) k WHERE n->k IS DISTINCT FROM o->k;
  END IF;
  r := coalesce(n, o);
  INSERT INTO audit_events (space_id, actor_user_id, request_id, action, object_table, object_id, before_hash, after_hash, changed)
  VALUES (ufe_audit_space_of(TG_ARGV[0], r->>TG_ARGV[1]), ufe_audit_actor(r), ufe_audit_request(), lower(TG_OP), TG_TABLE_NAME, (r->>TG_ARGV[2])::uuid, ufe_audit_hash(o), ufe_audit_hash(n), ch);
  RETURN NULL;
END $function$;
--> statement-breakpoint
-- Every row of a space, children before parents, then the space. The order is found by trying: a table
-- whose rows are still referenced is tried again on the next pass, once the referencing rows are gone.
CREATE FUNCTION ufe_purge_space(p_space uuid) RETURNS bigint
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  names text[] := '{}';
  scopes text[] := '{}';
  r record;
  grew boolean := true;
  i int;
  n bigint;
  total bigint := 0;
  blocked int;
  progress boolean;
BEGIN
  INSERT INTO "__purges" (txid, purged_space) VALUES (txid_current(), p_space)
    ON CONFLICT (txid) DO UPDATE SET purged_space = excluded.purged_space;
  FOR r IN
    SELECT c.relname FROM pg_class c
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname <> 'audit_events' AND c.relname NOT LIKE '\_\_%'
       AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'space_id' AND NOT a.attisdropped)
  LOOP
    names := names || r.relname::text;
    scopes := scopes || format('space_id = %L', p_space);
  END LOOP;
  -- Tables that hang off those, however deep (a valuation's evidence), found through their foreign keys.
  WHILE grew LOOP
    grew := false;
    FOR r IN
      SELECT child.relname AS child, a.attname AS col, parent.relname AS parent
        FROM pg_constraint k
        JOIN pg_class child ON child.oid = k.conrelid
        JOIN pg_class parent ON parent.oid = k.confrelid
        JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
       WHERE k.contype = 'f' AND array_length(k.conkey, 1) = 1 AND child.relnamespace = 'public'::regnamespace
         AND child.relname <> 'sessions' AND child.relname NOT LIKE '\_\_%'
    LOOP
      IF NOT (r.child = ANY (names)) AND r.parent = ANY (names) THEN
        names := names || r.child::text;
        scopes := scopes || format('%I IN (SELECT id FROM %I WHERE %s)', r.col, r.parent, scopes[array_position(names, r.parent::text)]);
        grew := true;
      END IF;
    END LOOP;
  END LOOP;
  LOOP
    blocked := 0;
    progress := false;
    FOR i IN REVERSE array_length(names, 1)..1 LOOP
      BEGIN
        EXECUTE format('DELETE FROM %I WHERE %s', names[i], scopes[i]);
        GET DIAGNOSTICS n = ROW_COUNT;
        IF n > 0 THEN
          total := total + n;
          progress := true;
        END IF;
      EXCEPTION WHEN foreign_key_violation THEN
        blocked := blocked + 1;
      END;
    END LOOP;
    EXIT WHEN blocked = 0;
    IF NOT progress THEN
      RAISE EXCEPTION 'space % could not be removed: its rows still refer to each other', p_space;
    END IF;
  END LOOP;
  UPDATE sessions SET active_space_id = NULL WHERE active_space_id = p_space;
  DELETE FROM spaces WHERE id = p_space;
  DELETE FROM "__purges" WHERE txid = txid_current();
  RETURN total;
END $$;
--> statement-breakpoint
-- FR-137: what is kept after a deletion is kept for the legal retention period, then removed: the trail of
-- spaces that no longer exist, and the record of completed deletions.
CREATE FUNCTION ufe_expire_retained(p_before timestamptz) RETURNS bigint
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  n bigint;
  m bigint;
BEGIN
  INSERT INTO "__purges" (txid, purged_space) VALUES (txid_current(), NULL)
    ON CONFLICT (txid) DO NOTHING;
  DELETE FROM audit_events e WHERE e.at < p_before AND NOT EXISTS (SELECT 1 FROM spaces s WHERE s.id = e.space_id);
  GET DIAGNOSTICS n = ROW_COUNT;
  DELETE FROM account_deletions WHERE status = 'completed' AND completed_at < p_before;
  GET DIAGNOSTICS m = ROW_COUNT;
  DELETE FROM "__purges" WHERE txid = txid_current();
  RETURN n + m;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION ufe_purge_space(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION ufe_expire_retained(timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION ufe_purge_space(uuid) TO ufe_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION ufe_expire_retained(timestamptz) TO ufe_app;
