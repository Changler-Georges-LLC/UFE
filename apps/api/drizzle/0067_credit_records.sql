CREATE TABLE "credit_record_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"record_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"lender" text NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"currency" text NOT NULL,
	"balance_minor" bigint,
	"limit_minor" bigint,
	"days_late" integer,
	CONSTRAINT "credit_record_items_kind_known" CHECK ("credit_record_items"."kind" in ('credit_card', 'loan', 'mortgage', 'vehicle_loan', 'line_of_credit', 'other')),
	CONSTRAINT "credit_record_items_status_known" CHECK ("credit_record_items"."status" in ('current', 'late', 'closed', 'in_collection', 'written_off', 'disputed')),
	CONSTRAINT "credit_record_items_amounts" CHECK (coalesce("credit_record_items"."balance_minor", 0) >= 0 and coalesce("credit_record_items"."limit_minor", 0) >= 0 and coalesce("credit_record_items"."days_late", 0) >= 0)
);
--> statement-breakpoint
CREATE TABLE "credit_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"bureau" text NOT NULL,
	"bureau_name" text,
	"report_date" date NOT NULL,
	"source" text DEFAULT 'user_recorded' NOT NULL,
	"note" text,
	"retain_until" date NOT NULL,
	"recorded_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "credit_records_bureau_known" CHECK ("credit_records"."bureau" in ('transunion', 'datacredito', 'other')),
	CONSTRAINT "credit_records_other_named" CHECK ("credit_records"."bureau" <> 'other' or ("credit_records"."bureau_name" is not null and btrim("credit_records"."bureau_name") <> '')),
	CONSTRAINT "credit_records_source_known" CHECK ("credit_records"."source" in ('user_recorded')),
	CONSTRAINT "credit_records_retained_after_report" CHECK ("credit_records"."retain_until" > "credit_records"."report_date")
);
--> statement-breakpoint
ALTER TABLE "guidance_articles" DROP CONSTRAINT "guidance_articles_category_known";--> statement-breakpoint
ALTER TABLE "credit_record_items" ADD CONSTRAINT "credit_record_items_record_id_credit_records_id_fk" FOREIGN KEY ("record_id") REFERENCES "public"."credit_records"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_records" ADD CONSTRAINT "credit_records_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_records" ADD CONSTRAINT "credit_records_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "credit_record_items_position" ON "credit_record_items" USING btree ("record_id","position");--> statement-breakpoint
CREATE INDEX "credit_records_space_idx" ON "credit_records" USING btree ("space_id","report_date");--> statement-breakpoint
ALTER TABLE "guidance_articles" ADD CONSTRAINT "guidance_articles_category_known" CHECK ("guidance_articles"."category" in ('registration', 'invoicing', 'contributions', 'complaints', 'common_errors', 'credit'));--> statement-breakpoint
-- Hand-written: US-067 — recorded reports are in their space's audit trail.
SELECT ufe_audit_attach('credit_records', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('credit_record_items', '', 'space_id', 'record_id');
--> statement-breakpoint
-- US-112 / FR-253: how to obtain your credit report in the Dominican Republic, and what you may ask for.
-- A DRAFT: like every guide, it reaches no one until a named professional has checked it against its
-- sources and published it (FR-167). Nothing here has been verified yet.
INSERT INTO guidance_articles (slug, version, category, audiences, title, summary, institution, documents, steps, limitations, sources, created_at) VALUES
('reporte-de-credito', 1, 'credit', ARRAY['individual', 'household', 'informal_business', 'formal_business'],
 'Conocer tu reporte de crédito',
 'Un reporte de crédito reúne lo que bancos y otras entidades informan sobre tus deudas: con quién, cuánto, y si pagas a tiempo. Conocerlo te deja ver lo mismo que ve quien te presta, y pedir que se corrija lo que esté mal.',
 '{"name": "Superintendencia de Bancos de la República Dominicana", "url": "https://sb.gob.do"}',
 '["Cédula de identidad y electoral vigente"]',
 '["Pide tu reporte a una sociedad de información crediticia (por ejemplo, TransUnion o DataCrédito), por su portal o en sus oficinas.", "Revisa cada cuenta: entidad, tipo de crédito, saldo y si aparece algún atraso.", "Si algo no es tuyo o está mal, pide la corrección a la sociedad de información y a la entidad que lo informó, y guarda la constancia.", "Anota en UFE lo que dice el reporte y la fecha, para comparar con el próximo."]',
 'Borrador pendiente de revisión profesional: los requisitos, costos y plazos, y la ley que rige los reportes (posiblemente la Ley 172-13), deben confirmarse con las fuentes antes de publicar. UFE no calcula puntajes ni dice si te aprobarán un crédito. Esto es educación, no asesoría.',
 '[{"title": "Superintendencia de Bancos — Portal oficial", "url": "https://sb.gob.do"}]', now());
