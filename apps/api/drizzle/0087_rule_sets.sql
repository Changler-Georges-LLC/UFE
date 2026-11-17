CREATE TABLE "rule_sets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"domain" text NOT NULL,
	"version" integer NOT NULL,
	"title" text NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"values" jsonb NOT NULL,
	"limitations" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"reviewer_name" text,
	"reviewed_on" date,
	"review_due_on" date NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"activated_at" timestamp with time zone,
	"superseded_at" timestamp with time zone,
	"superseded_by" uuid,
	"withdrawn_at" timestamp with time zone,
	"withdrawn_reason" text,
	CONSTRAINT "rule_sets_domain_known" CHECK ("rule_sets"."domain" in ('isr_salaried', 'tss_contributions', 'christmas_salary', 'itbis')),
	CONSTRAINT "rule_sets_status_known" CHECK ("rule_sets"."status" in ('draft', 'active', 'superseded', 'withdrawn')),
	CONSTRAINT "rule_sets_span" CHECK ("rule_sets"."effective_to" is null or "rule_sets"."effective_to" >= "rule_sets"."effective_from"),
	CONSTRAINT "rule_sets_activated" CHECK (("rule_sets"."status" = 'draft') = ("rule_sets"."activated_at" is null)),
	CONSTRAINT "rule_sets_superseded" CHECK (("rule_sets"."superseded_at" is null) = ("rule_sets"."superseded_by" is null)),
	CONSTRAINT "rule_sets_withdrawn" CHECK (("rule_sets"."status" = 'withdrawn') = ("rule_sets"."withdrawn_at" is not null and "rule_sets"."withdrawn_reason" is not null)),
	CONSTRAINT "rule_sets_reviewed" CHECK (("rule_sets"."reviewer_name" is null) = ("rule_sets"."reviewed_on" is null))
);
--> statement-breakpoint
CREATE TABLE "rule_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rule_set_id" uuid NOT NULL,
	"fact_key" text NOT NULL,
	"fact" text NOT NULL,
	"authority" text NOT NULL,
	"document_ref" text NOT NULL,
	"url" text,
	"retrieved_on" date NOT NULL,
	"confidence" text NOT NULL,
	"reviewer_name" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "rule_sources_confidence_known" CHECK ("rule_sources"."confidence" in ('official', 'secondary', 'unverified'))
);
--> statement-breakpoint
ALTER TABLE "rule_sources" ADD CONSTRAINT "rule_sources_rule_set_id_rule_sets_id_fk" FOREIGN KEY ("rule_set_id") REFERENCES "public"."rule_sets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "rule_sets_domain_version" ON "rule_sets" USING btree ("domain","version");--> statement-breakpoint
CREATE INDEX "rule_sources_set_idx" ON "rule_sources" USING btree ("rule_set_id","fact_key");--> statement-breakpoint
-- Hand-written: a rule set changes only by moving forward. A draft is edited freely; once active its
-- figures, dates and limits are fixed (a correction is a new version); a superseded set can only be
-- withdrawn; a withdrawn set is final (FR-226). Activation needs every figure cited (AC-21.5).
CREATE FUNCTION ufe_guard_rule_set() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  uncited text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'a rule set that was in force is history and cannot be deleted' USING ERRCODE = 'UF025';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'withdrawn' THEN
    RAISE EXCEPTION 'a withdrawn rule set is final' USING ERRCODE = 'UF025';
  END IF;
  IF NOT ((OLD.status = 'draft' AND NEW.status IN ('draft', 'active'))
       OR (OLD.status = 'active' AND NEW.status IN ('active', 'superseded', 'withdrawn'))
       OR (OLD.status = 'superseded' AND NEW.status IN ('superseded', 'withdrawn'))) THEN
    RAISE EXCEPTION 'a rule set cannot go from % to %', OLD.status, NEW.status USING ERRCODE = 'UF025';
  END IF;
  IF OLD.status <> 'draft' AND (NEW.domain, NEW.version, NEW.title, NEW.effective_from, NEW.effective_to, NEW.values, NEW.limitations, NEW.created_at, NEW.activated_at)
     IS DISTINCT FROM (OLD.domain, OLD.version, OLD.title, OLD.effective_from, OLD.effective_to, OLD.values, OLD.limitations, OLD.created_at, OLD.activated_at) THEN
    RAISE EXCEPTION 'a rule set in force cannot be edited; publish a new version' USING ERRCODE = 'UF025';
  END IF;
  IF OLD.status = 'draft' AND NEW.status = 'active' THEN
    SELECT string_agg(k, ', ') INTO uncited
      FROM jsonb_object_keys(NEW.values) AS k
     WHERE NOT EXISTS (SELECT 1 FROM rule_sources s WHERE s.rule_set_id = NEW.id AND s.fact_key = k);
    IF uncited IS NOT NULL THEN
      RAISE EXCEPTION 'every figure needs a source before the rule set is activated: %', uncited USING ERRCODE = 'UF025';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER rule_sets_guard BEFORE UPDATE OR DELETE ON rule_sets FOR EACH ROW EXECUTE FUNCTION ufe_guard_rule_set();
--> statement-breakpoint
-- Sources are written while their set is a draft, and are fixed with it.
CREATE FUNCTION ufe_guard_rule_source() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  set_status text;
BEGIN
  SELECT status INTO set_status FROM rule_sets WHERE id = CASE WHEN TG_OP = 'INSERT' THEN NEW.rule_set_id ELSE OLD.rule_set_id END;
  IF set_status <> 'draft' THEN
    RAISE EXCEPTION 'the sources of a rule set in force cannot change' USING ERRCODE = 'UF025';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER rule_sources_guard BEFORE INSERT OR UPDATE OR DELETE ON rule_sources FOR EACH ROW EXECUTE FUNCTION ufe_guard_rule_source();
--> statement-breakpoint
-- The first rule sets, from the research of 2026-11-17 (docs/research/dominican-republic-apis.md).
-- No reviewer has signed them yet: they are shown as unsigned until one does (US-102).
WITH s AS (
  INSERT INTO rule_sets (domain, version, title, effective_from, effective_to, values, limitations, review_due_on, created_at) VALUES
  ('isr_salaried', 1, 'ISR de asalariados 2026', '2026-01-01', '2026-12-31',
   '{"exemptAnnualMinor":"41622000","brackets":[{"overMinor":"41622000","rateBp":1500,"baseMinor":"0"},{"overMinor":"62432900","rateBp":2000,"baseMinor":"3121600"},{"overMinor":"86712300","rateBp":2500,"baseMinor":"7977600"}],"monthlyMethod":"annualise_after_tss"}',
   'Solo ingresos de asalariados. El cálculo mensual (anualizar el mes después de la TSS, aplicar la escala y dividir entre 12) viene de fuentes secundarias; la guía de la DGII no se leyó. No cubre varios empleadores, prestaciones, vacaciones ni bonificaciones.',
   '2027-02-15', now())
  RETURNING id
)
INSERT INTO rule_sources (rule_set_id, fact_key, fact, authority, document_ref, url, retrieved_on, confidence, created_at)
SELECT s.id, v.k, v.fact, v.authority, v.doc, v.url, '2026-11-17', v.conf, now() FROM s, (VALUES
  ('exemptAnnualMinor', 'En 2026 está exento el ingreso anual de hasta RD$416,220.00.', 'DGII', 'Resolución DDG-AR1-2026-00001, ordinal quinto', 'https://dgii.gov.do/legislacion/resoluciones/Documents/DDG-%20AR1-2026-00001.pdf', 'official'),
  ('brackets', '15 % sobre el excedente de 416,220.00; RD$31,216 más 20 % sobre el excedente de 624,329.00; RD$79,776 más 25 % sobre el excedente de 867,123.00.', 'DGII', 'Resolución DDG-AR1-2026-00001, ordinal quinto', 'https://dgii.gov.do/legislacion/resoluciones/Documents/DDG-%20AR1-2026-00001.pdf', 'official'),
  ('monthlyMethod', 'Retención mensual: salario menos SFS y AFP, por 12, por la escala, entre 12.', 'Siempre al Día', 'Cómo calcular el ISR de un empleado', 'https://siemprealdia.co/republica-dominicana/derecho-laboral/como-calcular-el-isr-de-un-empleado/', 'secondary'),
  ('monthlyMethod', 'El mismo método, restando antes los aportes.', 'Alegra', 'Retenciones de ISR de nómina', 'https://blog.alegra.com/republica-dominicana/retenciones-isr-de-nomina/', 'secondary')
) AS v(k, fact, authority, doc, url, conf);
--> statement-breakpoint
WITH s AS (
  INSERT INTO rule_sets (domain, version, title, effective_from, effective_to, values, limitations, review_due_on, created_at) VALUES
  ('isr_salaried', 2, 'ISR de asalariados 2027 (Ley 30-26)', '2027-01-01', NULL,
   '{"exemptAnnualMinor":"48000000","brackets":[{"overMinor":"48000000","rateBp":1500,"baseMinor":"0"},{"overMinor":"68500000","rateBp":2000,"baseMinor":"3075000"},{"overMinor":"91000000","rateBp":2500,"baseMinor":"7575000"},{"overMinor":"480000000","rateBp":2700,"baseMinor":"104825000"}],"monthlyMethod":"annualise_after_tss"}',
   'Según la prensa sobre la Ley 30-26; el texto de la ley no se leyó. Los montos fijos de cada tramo se derivan de las tasas. La ley ajusta la escala por inflación, así que los años siguientes necesitan versiones nuevas.',
   '2027-02-15', now())
  RETURNING id
)
INSERT INTO rule_sources (rule_set_id, fact_key, fact, authority, document_ref, url, retrieved_on, confidence, created_at)
SELECT s.id, v.k, v.fact, v.authority, v.doc, v.url, '2026-11-17', v.conf, now() FROM s, (VALUES
  ('exemptAnnualMinor', 'Desde 2027 la exención sube a RD$480,000 al año.', 'Nompli', 'Escala ISR personas físicas 2027, Ley 30-26', 'https://www.nompli.com/blog/escala-isr-personas-fisicas-2027-ley-30-26', 'secondary'),
  ('exemptAnnualMinor', 'La Ley 30-26 publicada por la DGII (no se leyó: el archivo pesa 15.7 MB).', 'Congreso Nacional / DGII', 'Ley 30-26', 'https://dgii.gov.do/legislacion/leyesTributarias/Documents/Codigo%20Tributario%20y%20Leyes%20que%20lo%20modifican%20y%20complementan/30-26.pdf', 'unverified'),
  ('brackets', '15 % hasta RD$685,000; 20 % hasta RD$910,000; 25 % hasta RD$4,800,000; 27 % por encima.', 'Revista Mercado', 'Abinader promulga la reforma fiscal: principales medidas de la Ley 30-26', 'https://revistamercado.do/money-invest/daily-news/abinader-promulga-la-reforma-fiscal-estas-son-las-principales-medidas-de-la-ley-30-26/', 'secondary'),
  ('brackets', 'Los mismos tramos.', 'Nompli', 'Escala ISR personas físicas 2027, Ley 30-26', 'https://www.nompli.com/blog/escala-isr-personas-fisicas-2027-ley-30-26', 'secondary'),
  ('monthlyMethod', 'Retención mensual: salario menos SFS y AFP, por 12, por la escala, entre 12.', 'Siempre al Día', 'Cómo calcular el ISR de un empleado', 'https://siemprealdia.co/republica-dominicana/derecho-laboral/como-calcular-el-isr-de-un-empleado/', 'secondary')
) AS v(k, fact, authority, doc, url, conf);
--> statement-breakpoint
WITH s AS (
  INSERT INTO rule_sets (domain, version, title, effective_from, effective_to, values, limitations, review_due_on, created_at) VALUES
  ('tss_contributions', 1, 'Aportes a la TSS desde febrero 2026', '2026-02-01', NULL,
   '{"sfsEmployeeBp":304,"sfsEmployerBp":709,"afpEmployeeBp":287,"afpEmployerBp":710,"contributionMinimumWageMinor":"2322300","sfsCapMultiple":10,"afpCapMultiple":20}',
   'Solo salud (SFS) y pensión (AFP). No cubre riesgos laborales (SRL) ni INFOTEP porque sus tasas no se pudieron verificar. Enero de 2026 usó el salario mínimo anterior, que no está aquí. La resolución del CNSS no se pudo leer; las cifras vienen de la prensa citando a la TSS.',
   '2027-02-15', now())
  RETURNING id
)
INSERT INTO rule_sources (rule_set_id, fact_key, fact, authority, document_ref, url, retrieved_on, confidence, created_at)
SELECT s.id, v.k, v.fact, v.authority, v.doc, v.url, '2026-11-17', v.conf, now() FROM s, (VALUES
  ('sfsEmployeeBp', 'El empleado aporta 3.04 % a salud (SFS).', 'Acento, citando a la TSS', 'La TSS presenta los nuevos topes para la cotización', 'https://acento.com.do/economia/la-tss-presenta-los-nuevos-topes-para-la-cotizacion-de-seguridad-social-cuanto-es-como-se-calcula-y-cuanto-se-descuenta-9616330.html', 'secondary'),
  ('sfsEmployerBp', 'El empleador aporta 7.09 % a salud (SFS).', 'Acento, citando a la TSS', 'La TSS presenta los nuevos topes para la cotización', 'https://acento.com.do/economia/la-tss-presenta-los-nuevos-topes-para-la-cotizacion-de-seguridad-social-cuanto-es-como-se-calcula-y-cuanto-se-descuenta-9616330.html', 'secondary'),
  ('afpEmployeeBp', 'El empleado aporta 2.87 % a pensión (AFP).', 'Acento, citando a la TSS', 'La TSS presenta los nuevos topes para la cotización', 'https://acento.com.do/economia/la-tss-presenta-los-nuevos-topes-para-la-cotizacion-de-seguridad-social-cuanto-es-como-se-calcula-y-cuanto-se-descuenta-9616330.html', 'secondary'),
  ('afpEmployerBp', 'El empleador aporta 7.10 % a pensión (AFP).', 'Acento, citando a la TSS', 'La TSS presenta los nuevos topes para la cotización', 'https://acento.com.do/economia/la-tss-presenta-los-nuevos-topes-para-la-cotizacion-de-seguridad-social-cuanto-es-como-se-calcula-y-cuanto-se-descuenta-9616330.html', 'secondary'),
  ('contributionMinimumWageMinor', 'El salario mínimo para los topes es RD$23,223 desde el 1 de febrero de 2026.', 'Siempre al Día', 'Topes cotizables para la seguridad social', 'https://siemprealdia.co/republica-dominicana/derecho-laboral/topes-cotizables-para-seguridad-social/', 'secondary'),
  ('contributionMinimumWageMinor', 'La TSS oficializó los nuevos topes tras el aumento del salario mínimo.', 'El Jaya', 'TSS oficializa nuevos topes de cotización', 'https://www.eljaya.com/248067/tss-oficializa-nuevos-topes-de-cotizacion-tras-incremento-del-salario-minimo-nacional/', 'secondary'),
  ('sfsCapMultiple', 'Los aportes de salud tienen un tope de 10 salarios mínimos (RD$232,230).', 'Siempre al Día', 'Topes cotizables para la seguridad social', 'https://siemprealdia.co/republica-dominicana/derecho-laboral/topes-cotizables-para-seguridad-social/', 'secondary'),
  ('afpCapMultiple', 'Los aportes de pensión tienen un tope de 20 salarios mínimos (RD$464,460).', 'Siempre al Día', 'Topes cotizables para la seguridad social', 'https://siemprealdia.co/republica-dominicana/derecho-laboral/topes-cotizables-para-seguridad-social/', 'secondary')
) AS v(k, fact, authority, doc, url, conf);
--> statement-breakpoint
WITH s AS (
  INSERT INTO rule_sets (domain, version, title, effective_from, effective_to, values, limitations, review_due_on, created_at) VALUES
  ('christmas_salary', 1, 'Salario de Navidad 2026', '2026-01-01', '2026-12-31',
   '{"fractionOfYear":"1/12","payBy":"12-20","isrExemptCapMinimumWages":5}',
   'No está confirmado si la Ley 30-26 ya elimina el tope de ISR en diciembre de 2026. Las bonificaciones por encima de la duodécima parte legal pagan impuesto y no están cubiertas.',
   '2027-02-15', now())
  RETURNING id
)
INSERT INTO rule_sources (rule_set_id, fact_key, fact, authority, document_ref, url, retrieved_on, confidence, created_at)
SELECT s.id, v.k, v.fact, v.authority, v.doc, v.url, '2026-11-17', v.conf, now() FROM s, (VALUES
  ('fractionOfYear', 'El salario de Navidad es la duodécima parte del salario ordinario ganado en el año (Código de Trabajo, art. 219).', 'Siempre al Día', 'Salario de Navidad en República Dominicana', 'https://siemprealdia.co/republica-dominicana/derecho-laboral/salario-de-navidad-en-republica-dominicana/', 'secondary'),
  ('payBy', 'Se paga a más tardar el 20 de diciembre.', 'Siempre al Día', 'Salario de Navidad en República Dominicana', 'https://siemprealdia.co/republica-dominicana/derecho-laboral/salario-de-navidad-en-republica-dominicana/', 'secondary'),
  ('isrExemptCapMinimumWages', 'Hasta la Ley 30-26, su exención de ISR tenía un tope de cinco salarios mínimos.', 'Siempre al Día', 'Exención de ISR sobre la regalía pascual', 'https://siemprealdia.co/republica-dominicana/impuestos/exencion-de-isr-sobre-la-regalia-pascual/', 'secondary')
) AS v(k, fact, authority, doc, url, conf);
--> statement-breakpoint
WITH s AS (
  INSERT INTO rule_sets (domain, version, title, effective_from, effective_to, values, limitations, review_due_on, created_at) VALUES
  ('christmas_salary', 2, 'Salario de Navidad desde 2027 (Ley 30-26)', '2027-01-01', NULL,
   '{"fractionOfYear":"1/12","payBy":"12-20","isrExemptCapMinimumWages":null}',
   'Según la prensa sobre la Ley 30-26 (art. 33): el salario de Navidad queda exento de ISR sin tope. El texto de la ley no se leyó.',
   '2027-02-15', now())
  RETURNING id
)
INSERT INTO rule_sources (rule_set_id, fact_key, fact, authority, document_ref, url, retrieved_on, confidence, created_at)
SELECT s.id, v.k, v.fact, v.authority, v.doc, v.url, '2026-11-17', v.conf, now() FROM s, (VALUES
  ('fractionOfYear', 'La duodécima parte del salario ordinario ganado en el año (Código de Trabajo, art. 219).', 'Siempre al Día', 'Salario de Navidad en República Dominicana', 'https://siemprealdia.co/republica-dominicana/derecho-laboral/salario-de-navidad-en-republica-dominicana/', 'secondary'),
  ('payBy', 'Se paga a más tardar el 20 de diciembre.', 'Siempre al Día', 'Salario de Navidad en República Dominicana', 'https://siemprealdia.co/republica-dominicana/derecho-laboral/salario-de-navidad-en-republica-dominicana/', 'secondary'),
  ('isrExemptCapMinimumWages', 'La Ley 30-26, art. 33, deja el salario de Navidad exento de ISR sin tope.', 'Revista Mercado', 'Salario de Navidad, cesantía y el nuevo tope del ISR: los cambios de la Ley 30-26', 'https://revistamercado.do/money-invest/daily-news/salario-de-navidad-cesantia-y-el-nuevo-tope-del-isr-los-3-cambios-laborales-clave-de-la-ley-30-26-en-rd/', 'secondary')
) AS v(k, fact, authority, doc, url, conf);
--> statement-breakpoint
WITH s AS (
  INSERT INTO rule_sets (domain, version, title, effective_from, effective_to, values, limitations, review_due_on, created_at) VALUES
  ('itbis', 1, 'Tasas de ITBIS', '2013-01-01', NULL,
   '{"generalRateBp":1800,"reducedRateBp":1600}',
   'Solo las tasas. No incluye la lista de bienes con tasa reducida ni los bienes y servicios exentos. El código fija 16 % desde 2015 bajo una condición que nunca se cumplió, así que sigue el 18 %; esa lectura viene de la prensa y de la tabla de tasas de la DGII, que no se abrió.',
   '2027-02-15', now())
  RETURNING id
)
INSERT INTO rule_sources (rule_set_id, fact_key, fact, authority, document_ref, url, retrieved_on, confidence, created_at)
SELECT s.id, v.k, v.fact, v.authority, v.doc, v.url, '2026-11-17', v.conf, now() FROM s, (VALUES
  ('generalRateBp', 'La tasa general del ITBIS en el código es 18 %, rebajada a 16 % desde 2015 bajo condición.', 'DGII', 'Código Tributario, Título III, Arts. 341 y 345', 'https://dgii.gov.do/legislacion/codigoTributario/Cdigo%20Tributario/Titulo3.pdf', 'official'),
  ('generalRateBp', 'La condición para rebajarla nunca se cumplió, así que sigue el 18 %.', 'elDinero', 'La trampa del indicador 3.25 tras el aumento del ITBIS', 'https://eldinero.com.do/171831/la-trampa-del-indicador-3-25-tras-el-aumento-del-itbis/', 'secondary'),
  ('reducedRateBp', 'Los bienes de la lista pagan una tasa reducida de 16 %.', 'DGII', 'Tasas de ITBIS (no se abrió)', 'https://www.dgii.gov.do/et/Documents/Tasas-ITBIS.pdf', 'unverified'),
  ('reducedRateBp', 'Los bienes de la lista pagan 16 %.', 'elDinero', 'La trampa del indicador 3.25 tras el aumento del ITBIS', 'https://eldinero.com.do/171831/la-trampa-del-indicador-3-25-tras-el-aumento-del-itbis/', 'secondary')
) AS v(k, fact, authority, doc, url, conf);
--> statement-breakpoint
UPDATE rule_sets SET status = 'active', activated_at = now() WHERE status = 'draft';