CREATE TABLE "audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "audit_events_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"space_id" uuid,
	"actor_user_id" uuid,
	"request_id" text,
	"action" text NOT NULL,
	"object_table" text NOT NULL,
	"object_id" uuid,
	"before_hash" text,
	"after_hash" text,
	"changed" text[],
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_events_action_known" CHECK ("audit_events"."action" in ('insert', 'update', 'delete'))
);
--> statement-breakpoint
CREATE INDEX "audit_events_space_idx" ON "audit_events" USING btree ("space_id","seq");--> statement-breakpoint
CREATE INDEX "audit_events_object_idx" ON "audit_events" USING btree ("object_id");--> statement-breakpoint
-- Hand-written: US-067 / FR-135, FR-136, AC-12.5. The audit trail is written by the database itself,
-- on every table that holds a space's records, so no route can forget it. Each record names the actor,
-- the space, the object, the request and the time, and references the record before and after by its
-- SHA-256 — a reference, never a copy, so the trail shows no one's private figures.
CREATE FUNCTION ufe_audit_space_of(lookup text, value text) RETURNS uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  v uuid;
BEGIN
  IF value IS NULL THEN RETURN NULL; END IF;
  IF lookup = '' THEN RETURN value::uuid; END IF;
  EXECUTE lookup INTO v USING value::uuid;
  RETURN v;
END $$;
--> statement-breakpoint
-- Who acted: the person the request is for, even while it computes as the household; for work with no
-- request, whoever the row itself names.
CREATE FUNCTION ufe_audit_actor(r jsonb) RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT coalesce(nullif(current_setting('app.actor_id', true), '')::uuid, nullif(current_setting('app.user_id', true), '')::uuid, nullif(r->>'actor_user_id', '')::uuid) $$;
--> statement-breakpoint
CREATE FUNCTION ufe_audit_request() RETURNS text
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.request_id', true), '') $$;
--> statement-breakpoint
CREATE FUNCTION ufe_audit_hash(r jsonb) RETURNS text
  LANGUAGE sql IMMUTABLE
  AS $$ SELECT CASE WHEN r IS NULL THEN NULL ELSE encode(sha256(convert_to(r::text, 'UTF8')), 'hex') END $$;
--> statement-breakpoint
-- Arguments: how to find the space ('' when the row has it), the column to find it from, the object's id column.
CREATE FUNCTION ufe_audit_insert() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
BEGIN
  INSERT INTO audit_events (space_id, actor_user_id, request_id, action, object_table, object_id, after_hash)
  SELECT ufe_audit_space_of(TG_ARGV[0], j->>TG_ARGV[1]), ufe_audit_actor(j), ufe_audit_request(), 'insert', TG_TABLE_NAME, (j->>TG_ARGV[2])::uuid, ufe_audit_hash(j)
    FROM (SELECT to_jsonb(n) AS j FROM ufe_new n) x;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION ufe_audit_row() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  o jsonb := to_jsonb(OLD);
  n jsonb;
  r jsonb;
  ch text[];
BEGIN
  IF TG_OP = 'UPDATE' THEN
    n := to_jsonb(NEW);
    IF n = o THEN RETURN NULL; END IF;
    SELECT array_agg(k ORDER BY k) INTO ch FROM jsonb_object_keys(n) k WHERE n->k IS DISTINCT FROM o->k;
  END IF;
  r := coalesce(n, o);
  INSERT INTO audit_events (space_id, actor_user_id, request_id, action, object_table, object_id, before_hash, after_hash, changed)
  VALUES (ufe_audit_space_of(TG_ARGV[0], r->>TG_ARGV[1]), ufe_audit_actor(r), ufe_audit_request(), lower(TG_OP), TG_TABLE_NAME, (r->>TG_ARGV[2])::uuid, ufe_audit_hash(o), ufe_audit_hash(n), ch);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION ufe_audit_attach(tbl text, lookup text, space_col text, object_col text) RETURNS void
  LANGUAGE plpgsql
  AS $$
BEGIN
  EXECUTE format('CREATE TRIGGER audit_insert AFTER INSERT ON %I REFERENCING NEW TABLE AS ufe_new FOR EACH STATEMENT EXECUTE FUNCTION ufe_audit_insert(%L, %L, %L)', tbl, lookup, space_col, object_col);
  EXECUTE format('CREATE TRIGGER audit_change AFTER UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION ufe_audit_row(%L, %L, %L)', tbl, lookup, space_col, object_col);
END $$;
--> statement-breakpoint
-- Every table with a space_id; a few kept with their parent (lines are written with their entry and never
-- change on their own; import rows are the import's scratch work).
DO $$
DECLARE
  t record;
BEGIN
  FOR t IN
    SELECT c.relname,
           CASE WHEN EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'id' AND NOT a.attisdropped) THEN 'id'
                WHEN EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'account_id' AND NOT a.attisdropped) THEN 'account_id'
                ELSE 'user_id' END AS object_col
      FROM pg_class c
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
       AND c.relname NOT IN ('audit_events', 'access_audit')
       AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'space_id' AND NOT a.attisdropped)
  LOOP
    PERFORM ufe_audit_attach(t.relname, '', 'space_id', t.object_col);
  END LOOP;
END $$;
--> statement-breakpoint
SELECT ufe_audit_attach('spaces', '', 'id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('asset_valuations', 'SELECT space_id FROM assets WHERE id = $1', 'asset_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('valuation_evidence', 'SELECT a.space_id FROM asset_valuations v JOIN assets a ON a.id = v.asset_id WHERE v.id = $1', 'valuation_id', 'valuation_id');
--> statement-breakpoint
SELECT ufe_audit_attach('attachment_versions', 'SELECT space_id FROM attachments WHERE id = $1', 'attachment_id', 'attachment_id');
--> statement-breakpoint
SELECT ufe_audit_attach('goal_events', 'SELECT space_id FROM goals WHERE id = $1', 'goal_id', 'goal_id');
--> statement-breakpoint
SELECT ufe_audit_attach('spend_attachments', 'SELECT space_id FROM spends WHERE id = $1', 'spend_id', 'spend_id');
--> statement-breakpoint
SELECT ufe_audit_attach('dependent_categories', 'SELECT space_id FROM dependents WHERE id = $1', 'dependent_id', 'dependent_id');
--> statement-breakpoint
SELECT ufe_audit_attach('obligation_shares', 'SELECT space_id FROM obligations WHERE id = $1', 'obligation_id', 'obligation_id');
--> statement-breakpoint
SELECT ufe_audit_attach('account_shares', 'SELECT space_id FROM accounts WHERE id = $1', 'account_id', 'account_id');
--> statement-breakpoint
-- AC-12.5: append-only. The app may read the trail and nothing else; even the owner of the tables cannot
-- change or remove a record.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON audit_events FROM ufe_app;
--> statement-breakpoint
CREATE FUNCTION ufe_refuse_audit_change() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  RAISE EXCEPTION '% on audit_events is not allowed: the audit trail is append-only', TG_OP USING ERRCODE = 'UF002';
END $$;
--> statement-breakpoint
CREATE TRIGGER audit_events_immutable BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_audit_change();
--> statement-breakpoint
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION ufe_refuse_audit_change();
--> statement-breakpoint
-- FR-136: the space's owner reads its trail; nobody else does.
ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY audit_events_owner_reads ON audit_events FOR SELECT TO ufe_app
  USING (EXISTS (SELECT 1 FROM memberships m WHERE m.space_id = audit_events.space_id AND m.user_id = ufe_current_user() AND m.role = 'owner' AND m.status = 'active'));
