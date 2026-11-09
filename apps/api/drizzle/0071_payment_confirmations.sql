ALTER TABLE "connection_facts" DROP CONSTRAINT "connection_facts_scope_known";--> statement-breakpoint
ALTER TABLE "obligation_instances" DROP CONSTRAINT "obligation_instances_paid_shape";--> statement-breakpoint
ALTER TABLE "obligation_instances" DROP CONSTRAINT "obligation_instances_provenance_known";--> statement-breakpoint
ALTER TABLE "obligation_instances" ADD COLUMN "confirmation_fact_id" uuid;--> statement-breakpoint
ALTER TABLE "obligation_instances" ADD CONSTRAINT "obligation_instances_confirmation_fact_id_connection_facts_id_fk" FOREIGN KEY ("confirmation_fact_id") REFERENCES "public"."connection_facts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "obligation_instances_confirmation" ON "obligation_instances" USING btree ("confirmation_fact_id");--> statement-breakpoint
ALTER TABLE "connection_facts" ADD CONSTRAINT "connection_facts_scope_known" CHECK ("connection_facts"."scope" in ('accounts', 'balances', 'transactions', 'statements', 'payment_confirmations'));--> statement-breakpoint
ALTER TABLE "obligation_instances" ADD CONSTRAINT "obligation_instances_paid_shape" CHECK (("obligation_instances"."state" = 'paid') = ("obligation_instances"."provenance" is not null and "obligation_instances"."paid_on" is not null)
          and ("obligation_instances"."provenance" is distinct from 'ledger' or (("obligation_instances"."spend_id" is not null) <> ("obligation_instances"."repayment_id" is not null)))
          and ("obligation_instances"."provenance" is distinct from 'user_reported' or ("obligation_instances"."spend_id" is null and "obligation_instances"."repayment_id" is null))
          and (("obligation_instances"."provenance" is not distinct from 'provider_verified') = ("obligation_instances"."confirmation_fact_id" is not null))
          and ("obligation_instances"."provenance" is distinct from 'provider_verified' or "obligation_instances"."spend_id" is null or "obligation_instances"."repayment_id" is null));--> statement-breakpoint
ALTER TABLE "obligation_instances" ADD CONSTRAINT "obligation_instances_provenance_known" CHECK ("obligation_instances"."provenance" is null or "obligation_instances"."provenance" in ('ledger', 'user_reported', 'provider_verified'));--> statement-breakpoint
-- US-116 / FR-264, FR-269, and the release gate's "zero unconfirmed postings": a bill is settled as
-- provider-verified only by a confirmation from its own space that the provider reported as confirmed.
-- A pending, failed or reversed one never pays anything, whatever the code above asks.
CREATE FUNCTION ufe_confirmation_verified() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  f record;
BEGIN
  IF NEW.confirmation_fact_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT space_id, scope, payload->>'status' AS status INTO f FROM connection_facts WHERE id = NEW.confirmation_fact_id;
  IF f.space_id IS DISTINCT FROM NEW.space_id OR f.scope IS DISTINCT FROM 'payment_confirmations' OR f.status IS DISTINCT FROM 'confirmed' THEN
    RAISE EXCEPTION 'only a payment the provider confirmed can settle a bill (this one is %)', coalesce(f.status, 'not a confirmation')
      USING ERRCODE = 'UF016';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER obligation_instances_confirmation_verified BEFORE INSERT OR UPDATE OF confirmation_fact_id ON obligation_instances FOR EACH ROW EXECUTE FUNCTION ufe_confirmation_verified();
