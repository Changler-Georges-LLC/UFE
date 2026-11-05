CREATE TABLE "goal_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "goal_events_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"goal_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"reason" text,
	"changes" jsonb,
	"actor_user_id" uuid NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "goal_events_kind_known" CHECK ("goal_events"."kind" in ('created', 'edited', 'paused', 'resumed', 'achieved', 'abandoned', 'reopened')),
	CONSTRAINT "goal_events_pause_has_reason" CHECK ("goal_events"."kind" <> 'paused' or length(btrim(coalesce("goal_events"."reason", ''))) > 0)
);
--> statement-breakpoint
CREATE TABLE "goals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"name" text NOT NULL,
	"target_minor" bigint NOT NULL,
	"target_date" date NOT NULL,
	"linked_account_id" uuid,
	"status" text DEFAULT 'active' NOT NULL,
	"note" text,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "goals_name_present" CHECK (length(btrim("goals"."name")) > 0),
	CONSTRAINT "goals_target_positive" CHECK ("goals"."target_minor" > 0),
	CONSTRAINT "goals_status_known" CHECK ("goals"."status" in ('active', 'paused', 'achieved', 'abandoned'))
);
--> statement-breakpoint
ALTER TABLE "goal_events" ADD CONSTRAINT "goal_events_goal_id_goals_id_fk" FOREIGN KEY ("goal_id") REFERENCES "public"."goals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goal_events" ADD CONSTRAINT "goal_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goals" ADD CONSTRAINT "goals_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goals" ADD CONSTRAINT "goals_linked_account_id_accounts_id_fk" FOREIGN KEY ("linked_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goals" ADD CONSTRAINT "goals_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "goal_events_goal_idx" ON "goal_events" USING btree ("goal_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "goals_idempotency_key" ON "goals" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "goals_space_idx" ON "goals" USING btree ("space_id");--> statement-breakpoint
-- Hand-written: a goal's history is history — events are never changed or removed.
CREATE TRIGGER goal_events_immutable BEFORE UPDATE OR DELETE ON goal_events
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
