CREATE TABLE "plan_catalogues" (
	"version" integer PRIMARY KEY NOT NULL,
	"market" text NOT NULL,
	"currency" text NOT NULL,
	"placeholder" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plan_prices" (
	"version" integer NOT NULL,
	"plan" text NOT NULL,
	"cadence" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	CONSTRAINT "plan_prices_version_plan_cadence_pk" PRIMARY KEY("version","plan","cadence"),
	CONSTRAINT "plan_prices_plan_known" CHECK ("plan_prices"."plan" in ('personal', 'hogar', 'negocio')),
	CONSTRAINT "plan_prices_cadence_known" CHECK ("plan_prices"."cadence" in ('quincenal', 'mensual', 'trimestral', 'semestral', 'anual')),
	CONSTRAINT "plan_prices_positive" CHECK ("plan_prices"."amount_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "space_plans" (
	"space_id" uuid PRIMARY KEY NOT NULL,
	"plan" text NOT NULL,
	"trial_started_at" timestamp with time zone,
	"trial_ends_at" timestamp with time zone,
	"trial_reminded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "plan_prices" ADD CONSTRAINT "plan_prices_version_plan_catalogues_version_fk" FOREIGN KEY ("version") REFERENCES "public"."plan_catalogues"("version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_plans" ADD CONSTRAINT "space_plans_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "plan_catalogues_market_idx" ON "plan_catalogues" USING btree ("market","version");--> statement-breakpoint
-- Hand-written: E14 / FR-149, FR-150, DEC-17. Version 1 of the Dominican catalogue: every paid plan at
-- every cadence, at placeholder prices marked as such until a real cohort validates them.
INSERT INTO plan_catalogues (version, market, currency, placeholder) VALUES (1, 'DO', 'DOP', true);
--> statement-breakpoint
INSERT INTO plan_prices (version, plan, cadence, amount_minor) VALUES
  (1, 'personal', 'quincenal', 15000), (1, 'personal', 'mensual', 29000), (1, 'personal', 'trimestral', 82000), (1, 'personal', 'semestral', 159000), (1, 'personal', 'anual', 299000),
  (1, 'hogar', 'quincenal', 25000), (1, 'hogar', 'mensual', 49000), (1, 'hogar', 'trimestral', 139000), (1, 'hogar', 'semestral', 269000), (1, 'hogar', 'anual', 499000),
  (1, 'negocio', 'quincenal', 50000), (1, 'negocio', 'mensual', 99000), (1, 'negocio', 'trimestral', 279000), (1, 'negocio', 'semestral', 539000), (1, 'negocio', 'anual', 990000);
--> statement-breakpoint
-- A published price is never edited: a change is a new version.
CREATE TRIGGER plan_catalogues_immutable BEFORE UPDATE OR DELETE ON plan_catalogues FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE TRIGGER plan_prices_immutable BEFORE UPDATE OR DELETE ON plan_prices FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON plan_catalogues, plan_prices FROM ufe_app;
--> statement-breakpoint
-- FR-156: every space already here gets the same trial a new one would, starting now.
INSERT INTO space_plans (space_id, plan, trial_started_at, trial_ends_at)
SELECT id, CASE kind WHEN 'personal' THEN 'personal' WHEN 'household' THEN 'hogar' ELSE 'negocio' END, now(), now() + interval '14 days' FROM spaces;
--> statement-breakpoint
-- US-067: the plan of a space is in its audit trail like everything else in it.
SELECT ufe_audit_attach('space_plans', '', 'space_id', 'space_id');
