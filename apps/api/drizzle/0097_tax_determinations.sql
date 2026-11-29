CREATE TABLE "tax_determination_steps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"determination_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"question" text NOT NULL,
	"answer" text NOT NULL,
	"rule_row" text,
	CONSTRAINT "tax_determination_steps_question_known" CHECK ("tax_determination_steps"."question" in ('legal_form', 'regime', 'itbis'))
);
--> statement-breakpoint
CREATE TABLE "tax_determinations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"rule_set_id" uuid NOT NULL,
	"outcome" text NOT NULL,
	"category" text,
	"itbis_registered" boolean,
	"unresolved_question" text,
	"unresolved_reason" text,
	"idempotency_key" text NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "tax_determinations_outcome" CHECK ("tax_determinations"."outcome" in ('determined', 'indeterminate')),
	CONSTRAINT "tax_determinations_category" CHECK ("tax_determinations"."category" is null or "tax_determinations"."category" in ('individual_ordinary', 'company_ordinary', 'individual_rst', 'company_rst')),
	CONSTRAINT "tax_determinations_shape" CHECK (("tax_determinations"."outcome" = 'determined') = ("tax_determinations"."category" is not null and "tax_determinations"."itbis_registered" is not null and "tax_determinations"."unresolved_question" is null and "tax_determinations"."unresolved_reason" is null)),
	CONSTRAINT "tax_determinations_unresolved" CHECK (("tax_determinations"."outcome" = 'indeterminate') = ("tax_determinations"."unresolved_question" is not null and "tax_determinations"."unresolved_reason" is not null))
);
--> statement-breakpoint
CREATE TABLE "tax_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"determination_id" uuid NOT NULL,
	"tax_id" text NOT NULL,
	"category" text NOT NULL,
	"itbis_registered" boolean NOT NULL,
	"activity" text,
	"effective_from" date NOT NULL,
	"field_sources" jsonb NOT NULL,
	"confirmed_at" timestamp with time zone NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "tax_profiles_tax_id" CHECK ("tax_profiles"."tax_id" ~ '^([0-9]{9}|[0-9]{11})$'),
	CONSTRAINT "tax_profiles_category" CHECK ("tax_profiles"."category" in ('individual_ordinary', 'company_ordinary', 'individual_rst', 'company_rst')),
	CONSTRAINT "tax_profiles_activity" CHECK ("tax_profiles"."activity" is null or length(btrim("tax_profiles"."activity")) between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "rule_sets" DROP CONSTRAINT "rule_sets_domain_known";--> statement-breakpoint
ALTER TABLE "tax_determination_steps" ADD CONSTRAINT "tax_determination_steps_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_determination_steps" ADD CONSTRAINT "tax_determination_steps_determination_id_tax_determinations_id_fk" FOREIGN KEY ("determination_id") REFERENCES "public"."tax_determinations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_determinations" ADD CONSTRAINT "tax_determinations_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_determinations" ADD CONSTRAINT "tax_determinations_rule_set_id_rule_sets_id_fk" FOREIGN KEY ("rule_set_id") REFERENCES "public"."rule_sets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_determinations" ADD CONSTRAINT "tax_determinations_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_profiles" ADD CONSTRAINT "tax_profiles_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_profiles" ADD CONSTRAINT "tax_profiles_determination_id_tax_determinations_id_fk" FOREIGN KEY ("determination_id") REFERENCES "public"."tax_determinations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_profiles" ADD CONSTRAINT "tax_profiles_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tax_determination_steps_question" ON "tax_determination_steps" USING btree ("determination_id","question");--> statement-breakpoint
CREATE UNIQUE INDEX "tax_determinations_idempotency" ON "tax_determinations" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "tax_determinations_space_idx" ON "tax_determinations" USING btree ("space_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "tax_profiles_from" ON "tax_profiles" USING btree ("space_id","effective_from");--> statement-breakpoint
ALTER TABLE "rule_sets" ADD CONSTRAINT "rule_sets_domain_known" CHECK ("rule_sets"."domain" in ('isr_salaried', 'tss_contributions', 'christmas_salary', 'itbis', 'tax_applicability'));--> statement-breakpoint
-- Hand-written: E16 — a determination, its steps and each profile are records, kept as made (FR-177).
CREATE TRIGGER tax_determinations_immutable BEFORE UPDATE OR DELETE ON tax_determinations FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE TRIGGER tax_determination_steps_immutable BEFORE UPDATE OR DELETE ON tax_determination_steps FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE TRIGGER tax_profiles_immutable BEFORE UPDATE OR DELETE ON tax_profiles FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
SELECT ufe_audit_attach('tax_determinations', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('tax_determination_steps', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('tax_profiles', '', 'space_id', 'id');
--> statement-breakpoint
-- E16: what each category a taxpayer can state means. Read through search results only, not opened: unverified.
WITH s AS (
  INSERT INTO rule_sets (domain, version, title, effective_from, effective_to, values, limitations, review_due_on, created_at) VALUES
  ('tax_applicability', 1, 'Categorías del contribuyente', '2019-08-01', NULL,
   '{"individualOrdinary":"ir1","companyOrdinary":"ir2","individualRst":"rst","companyRst":"rst","itbisRegistered":"collects","itbisNotRegistered":"does_not_collect"}',
   'Solo dice qué significa la categoría que la DGII te asignó; no decide si cumples los requisitos del RST ni cuál de sus modalidades (por ingresos o por compras) te toca. Las fuentes se leyeron en resultados de búsqueda, sin abrir los documentos. Una fuente secundaria anuncia cambios al RST con la Ley 30-26 desde 2027, sin comprobar.',
   '2027-02-15', now())
  RETURNING id
)
INSERT INTO rule_sources (rule_set_id, fact_key, fact, authority, document_ref, url, retrieved_on, confidence, created_at)
SELECT s.id, v.k, v.fact, v.authority, v.doc, v.url, '2026-11-18', 'unverified', now() FROM s, (VALUES
  ('individualOrdinary', 'Una persona física en el régimen ordinario liquida su impuesto sobre la renta en la declaración jurada anual IR-1.', 'DGII', 'Declaraciones Juradas de Personas Físicas (no se abrió)', 'https://dgii.gov.do/cicloContribuyente/obligacionesTributarias/declaracionPagoImpuestos/declaracionesJuradasPFyPJ'),
  ('companyOrdinary', 'Una persona jurídica en el régimen ordinario declara su impuesto sobre la renta en la declaración jurada anual IR-2.', 'DGII', 'Guía 10: Impuesto sobre la Renta de Personas Jurídicas (no se abrió)', 'https://dgii.gov.do/publicacionesOficiales/bibliotecaVirtual/contribuyentes/isr/ISR%20Persona%20Jurdica/1-Guia%2010-Impuesto%20Sobre%20la%20Renta%20Personas%20Jur%C3%ADdicas.pdf'),
  ('individualRst', 'El RST del Decreto 265-19 admite a personas físicas que la DGII acepta en el régimen, con sus propias obligaciones.', 'DGII', 'Guía del Régimen Simplificado de Tributación (RST) (no se abrió)', 'https://dgii.gov.do/publicacionesOficiales/bibliotecaVirtual/contribuyentes/rst/Documents/Guia%20de%20Regimen%20Simplificado%20de%20Tributacion%20(RST).pdf'),
  ('companyRst', 'El RST del Decreto 265-19 admite también a empresas que la DGII acepta en el régimen.', 'DGII', 'Glosario RST (no se abrió)', 'https://dgii.gov.do/publicacionesOficiales/bibliotecaVirtual/contribuyentes/rst/Documents/Glosario%20RST.pdf'),
  ('itbisRegistered', 'Quien está inscrito en el ITBIS lo cobra en sus ventas gravadas y lo declara a la DGII.', 'DGII', 'Código Tributario, Título III (no se abrió para esta regla)', 'https://dgii.gov.do/legislacion/codigoTributario/Cdigo%20Tributario/Titulo3.pdf'),
  ('itbisNotRegistered', 'Quien no está inscrito en el ITBIS no lo cobra en sus ventas.', 'DGII', 'Código Tributario, Título III (no se abrió para esta regla)', 'https://dgii.gov.do/legislacion/codigoTributario/Cdigo%20Tributario/Titulo3.pdf')
) AS v(k, fact, authority, doc, url);
--> statement-breakpoint
UPDATE rule_sets SET status = 'active', activated_at = now() WHERE domain = 'tax_applicability' AND status = 'draft';
