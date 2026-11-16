CREATE TABLE "consolidation_elimination_lines" (
	"elimination_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"entity_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	CONSTRAINT "consolidation_elimination_lines_elimination_id_line_no_pk" PRIMARY KEY("elimination_id","line_no"),
	CONSTRAINT "consolidation_elimination_lines_direction" CHECK ("consolidation_elimination_lines"."direction" in ('debit', 'credit')),
	CONSTRAINT "consolidation_elimination_lines_amount" CHECK ("consolidation_elimination_lines"."amount_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "consolidation_eliminations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"description" text NOT NULL,
	"effective_on" date NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "consolidation_eliminations_description" CHECK (length(btrim("consolidation_eliminations"."description")) > 0)
);
--> statement-breakpoint
CREATE TABLE "consolidation_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"presentation_currency" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "consolidation_groups_name" CHECK (length(btrim("consolidation_groups"."name")) > 0),
	CONSTRAINT "consolidation_groups_currency" CHECK ("consolidation_groups"."presentation_currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
CREATE TABLE "consolidation_members" (
	"group_id" uuid NOT NULL,
	"entity_id" uuid NOT NULL,
	"rate" text NOT NULL,
	"rate_source" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "consolidation_members_group_id_entity_id_pk" PRIMARY KEY("group_id","entity_id"),
	CONSTRAINT "consolidation_members_rate" CHECK ("consolidation_members"."rate" ~ '^(0|[1-9][0-9]{0,6})([.][0-9]{1,6})?$' and "consolidation_members"."rate" !~ '^0([.]0+)?$'),
	CONSTRAINT "consolidation_members_source" CHECK (length(btrim("consolidation_members"."rate_source")) > 0)
);
--> statement-breakpoint
ALTER TABLE "consolidation_elimination_lines" ADD CONSTRAINT "consolidation_elimination_lines_elimination_id_consolidation_eliminations_id_fk" FOREIGN KEY ("elimination_id") REFERENCES "public"."consolidation_eliminations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consolidation_elimination_lines" ADD CONSTRAINT "consolidation_elimination_lines_entity_id_spaces_id_fk" FOREIGN KEY ("entity_id") REFERENCES "public"."spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consolidation_elimination_lines" ADD CONSTRAINT "consolidation_elimination_lines_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consolidation_eliminations" ADD CONSTRAINT "consolidation_eliminations_group_id_consolidation_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."consolidation_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consolidation_eliminations" ADD CONSTRAINT "consolidation_eliminations_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consolidation_groups" ADD CONSTRAINT "consolidation_groups_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consolidation_members" ADD CONSTRAINT "consolidation_members_group_id_consolidation_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."consolidation_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consolidation_members" ADD CONSTRAINT "consolidation_members_entity_id_spaces_id_fk" FOREIGN KEY ("entity_id") REFERENCES "public"."spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "consolidation_groups_owner_idx" ON "consolidation_groups" USING btree ("owner_user_id");--> statement-breakpoint
-- FR-289: at commit, every elimination balances — its debits equal its credits.
CREATE FUNCTION ufe_elimination_balances() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_net bigint;
  v_lines int;
BEGIN
  SELECT coalesce(sum(CASE WHEN direction = 'debit' THEN amount_minor ELSE -amount_minor END), 0), count(*)
    INTO v_net, v_lines FROM consolidation_elimination_lines WHERE elimination_id = NEW.id;
  IF v_lines < 2 OR v_net <> 0 THEN
    RAISE EXCEPTION 'elimination % does not balance', NEW.id USING ERRCODE = 'UF024';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER consolidation_eliminations_balance AFTER INSERT ON consolidation_eliminations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ufe_elimination_balances();
