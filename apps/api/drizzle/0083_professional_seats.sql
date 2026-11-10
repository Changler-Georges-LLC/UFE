ALTER TABLE "access_audit" DROP CONSTRAINT "access_audit_target_known";--> statement-breakpoint
ALTER TABLE "access_audit" DROP CONSTRAINT "access_audit_outcome_known";--> statement-breakpoint
ALTER TABLE "access_audit" ADD COLUMN "seat_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invitations" ADD COLUMN "seat_days" integer;--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "seat_expires_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "access_audit_seat_expired_once" ON "access_audit" USING btree ("target_id","seat_expires_at") WHERE "access_audit"."outcome" = 'expired';--> statement-breakpoint
-- Hand-written: seats that exist already end 90 days after they began; open professional invitations last 90 days.
UPDATE "memberships" SET "seat_expires_at" = "created_at" + interval '90 days' WHERE "role" = 'professional';--> statement-breakpoint
UPDATE "invitations" SET "seat_days" = 90 WHERE "role" = 'professional';--> statement-breakpoint
ALTER TABLE "access_audit" ADD CONSTRAINT "access_audit_target_known" CHECK ("access_audit"."target_kind" in ('account', 'entry', 'space', 'seat'));--> statement-breakpoint
ALTER TABLE "access_audit" ADD CONSTRAINT "access_audit_outcome_known" CHECK ("access_audit"."outcome" in ('refused', 'granted', 'extended', 'expired', 'revoked'));--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_seat_days" CHECK (("invitations"."role" = 'professional') = ("invitations"."seat_days" is not null) and ("invitations"."seat_days" is null or "invitations"."seat_days" between 1 and 365));--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_seat_professional_only" CHECK (("memberships"."role" = 'professional') = ("memberships"."seat_expires_at" is not null));--> statement-breakpoint
-- Hand-written: E31 / FR-310 / AC-31.4 — the space a private account belongs to, when someone who cannot
-- read it names it from anywhere; null for an account that is not private (or does not exist). Row-level
-- security hides such an account from the asker, so only this function can say where to record the refusal.
CREATE FUNCTION ufe_private_account_space(account uuid) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT space_id FROM accounts WHERE id = account AND visibility <> 'space' $$;
--> statement-breakpoint
-- Hand-written: FR-306's default, held by the database — a professional seat written without an end gets
-- 90 days from when it began, so no path can create a seat that never expires.
CREATE FUNCTION ufe_seat_default() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.role = 'professional' AND NEW.seat_expires_at IS NULL THEN
    NEW.seat_expires_at := coalesce(NEW.created_at, now()) + interval '90 days';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER memberships_seat_default BEFORE INSERT OR UPDATE ON memberships
  FOR EACH ROW EXECUTE FUNCTION ufe_seat_default();
