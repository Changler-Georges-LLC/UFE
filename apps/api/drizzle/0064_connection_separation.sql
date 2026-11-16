-- US-106 / FR-233: whose accounts a connection may read, and whose account each fact is about.
-- Hand-edited from the generated SQL so rows that exist already are filled in before NOT NULL applies.
ALTER TABLE "connections" ADD COLUMN "holder" text;--> statement-breakpoint
UPDATE "connections" c SET "holder" = CASE WHEN s.kind = 'business' THEN 'business' ELSE 'personal' END FROM "spaces" s WHERE s.id = c.space_id;--> statement-breakpoint
ALTER TABLE "connections" ALTER COLUMN "holder" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_holder_known" CHECK ("connections"."holder" in ('personal', 'business'));--> statement-breakpoint
ALTER TABLE "connection_facts" ADD COLUMN "account_ref" text;--> statement-breakpoint
ALTER TABLE "connection_facts" ADD COLUMN "holder" text;--> statement-breakpoint
-- Facts are never rewritten; this one backfill is the exception, inside the migration.
ALTER TABLE "connection_facts" DISABLE TRIGGER "connection_facts_immutable";--> statement-breakpoint
UPDATE "connection_facts" f
   SET "account_ref" = coalesce(f.payload->>'accountRef', f.provider_ref),
       "holder" = c.holder
  FROM "connections" c WHERE c.id = f.connection_id;--> statement-breakpoint
ALTER TABLE "connection_facts" ENABLE TRIGGER "connection_facts_immutable";--> statement-breakpoint
ALTER TABLE "connection_facts" ALTER COLUMN "account_ref" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "connection_facts" ALTER COLUMN "holder" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "connection_facts" ADD CONSTRAINT "connection_facts_holder_known" CHECK ("connection_facts"."holder" in ('personal', 'business'));--> statement-breakpoint
-- AC-22.4, at the data layer: a connection's holder is fixed by its space's kind, and a fact must belong
-- to its connection's space and holder. A business connection never holds a personal account's fact.
CREATE FUNCTION ufe_connection_separation() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  want text;
  conn record;
BEGIN
  IF TG_TABLE_NAME = 'connections' THEN
    SELECT CASE WHEN kind = 'business' THEN 'business' ELSE 'personal' END INTO want FROM spaces WHERE id = NEW.space_id;
    IF NEW.holder IS DISTINCT FROM want THEN
      RAISE EXCEPTION 'a % space''s connection reads % accounts only, not %', (SELECT kind FROM spaces WHERE id = NEW.space_id), want, NEW.holder
        USING ERRCODE = 'UF015';
    END IF;
    RETURN NEW;
  END IF;
  SELECT space_id, holder INTO conn FROM connections WHERE id = NEW.connection_id;
  IF conn.space_id IS DISTINCT FROM NEW.space_id OR conn.holder IS DISTINCT FROM NEW.holder THEN
    RAISE EXCEPTION 'a fact about a % account cannot enter a connection that reads % accounts of another space or holder', NEW.holder, conn.holder
      USING ERRCODE = 'UF015';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER connections_separation BEFORE INSERT OR UPDATE OF holder, space_id ON connections FOR EACH ROW EXECUTE FUNCTION ufe_connection_separation();
--> statement-breakpoint
CREATE TRIGGER connection_facts_separation BEFORE INSERT ON connection_facts FOR EACH ROW EXECUTE FUNCTION ufe_connection_separation();
