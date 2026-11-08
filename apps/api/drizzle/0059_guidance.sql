CREATE TABLE "guidance_articles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"version" integer NOT NULL,
	"category" text NOT NULL,
	"audiences" text[] NOT NULL,
	"locale" text DEFAULT 'es' NOT NULL,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"institution" jsonb NOT NULL,
	"documents" jsonb NOT NULL,
	"steps" jsonb NOT NULL,
	"limitations" text NOT NULL,
	"sources" jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"reviewer_name" text,
	"reviewer_role" text,
	"verified_on" date,
	"review_due" date,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "guidance_articles_category_known" CHECK ("guidance_articles"."category" in ('registration', 'invoicing', 'contributions', 'complaints', 'common_errors')),
	CONSTRAINT "guidance_articles_status_known" CHECK ("guidance_articles"."status" in ('draft', 'published', 'withdrawn')),
	CONSTRAINT "guidance_articles_publishable" CHECK ("guidance_articles"."status" = 'draft' or (jsonb_array_length("guidance_articles"."sources") > 0 and "guidance_articles"."reviewer_name" is not null and btrim("guidance_articles"."reviewer_name") <> '' and "guidance_articles"."verified_on" is not null and "guidance_articles"."review_due" is not null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "guidance_articles_slug_version" ON "guidance_articles" USING btree ("slug","version");--> statement-breakpoint
-- Hand-written: US-081. A published version is what someone read; it is never rewritten — only withdrawn,
-- and a correction is a new version. Drafts are working copies and may change.
CREATE FUNCTION ufe_guard_guidance() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' AND NOT ufe_purging() THEN
      RAISE EXCEPTION 'published guidance is history and cannot be deleted' USING ERRCODE = 'UF002';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'withdrawn' OR (OLD.status = 'published' AND (NEW.status <> 'withdrawn' OR to_jsonb(NEW) - 'status' <> to_jsonb(OLD) - 'status')) THEN
    RAISE EXCEPTION 'published guidance cannot be edited; publish a new version' USING ERRCODE = 'UF002';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER guidance_articles_guard BEFORE UPDATE OR DELETE ON guidance_articles FOR EACH ROW EXECUTE FUNCTION ufe_guard_guidance();
--> statement-breakpoint
-- FR-165: the five topics, as DRAFTS with their official sources. Drafts are never shown to anyone: each
-- must be checked and published by a named professional reviewer (FR-167) before it reaches a user.
INSERT INTO guidance_articles (slug, version, category, audiences, title, summary, institution, documents, steps, limitations, sources, created_at) VALUES
('inscripcion-rnc', 1, 'registration', ARRAY['individual', 'informal_business', 'formal_business'],
 'Inscribirte en el RNC',
 'El Registro Nacional de Contribuyentes (RNC) es el número con el que la DGII identifica a quien tiene obligaciones tributarias. Si vendes de manera habitual o vas a emitir comprobantes fiscales, normalmente necesitas estar inscrito.',
 '{"name": "Dirección General de Impuestos Internos (DGII)", "url": "https://dgii.gov.do"}',
 '["Cédula de identidad y electoral vigente", "Comprobante de domicilio o del local del negocio", "Datos de la actividad económica que realizas"]',
 '["Revisa en el portal de la DGII si tu actividad requiere inscripción y bajo qué régimen.", "Solicita la inscripción por la Oficina Virtual de la DGII o en una administración local.", "Guarda la constancia de inscripción: allí aparecen tu RNC y tus obligaciones.", "Revisa qué declaraciones te corresponden y en qué fechas, según tu régimen."]',
 'No cubre la constitución de sociedades ni el registro mercantil. Los requisitos cambian; confírmalos siempre en la DGII. Esto es educación, no asesoría.',
 '[{"title": "DGII — Portal oficial", "url": "https://dgii.gov.do"}]', now()),
('comprobantes-fiscales', 1, 'invoicing', ARRAY['informal_business', 'formal_business'],
 'Comprobantes fiscales (NCF y e-CF)',
 'Un comprobante fiscal es el documento autorizado por la DGII que respalda una venta. Tiene un número (NCF, o e-CF si es electrónico) y un tipo según a quién vendes. Emitirlo bien protege a tu cliente y a ti.',
 '{"name": "Dirección General de Impuestos Internos (DGII)", "url": "https://dgii.gov.do"}',
 '["RNC activo", "Autorización de secuencias de comprobantes (o habilitación como emisor electrónico)", "Datos del cliente cuando el tipo de comprobante los pide"]',
 '["Confirma qué tipos de comprobante te corresponden emitir.", "Solicita la autorización de secuencias, o tu habilitación como emisor de e-CF, ante la DGII.", "Emite el comprobante del tipo correcto en cada venta.", "Lleva el control de las secuencias usadas y repórtalas como lo pida la DGII."]',
 'No explica cada tipo de comprobante ni los plazos de transición a la facturación electrónica. Confírmalo siempre en la DGII. Esto es educación, no asesoría.',
 '[{"title": "DGII — Comprobantes fiscales", "url": "https://dgii.gov.do"}]', now()),
('aportes-seguridad-social', 1, 'contributions', ARRAY['individual', 'formal_business'],
 'Aportes a la Seguridad Social (TSS)',
 'Si tienes personas empleadas, debes registrarlas y pagar los aportes a la Seguridad Social (salud, pensiones y riesgos laborales). La Tesorería de la Seguridad Social (TSS) recauda esos aportes.',
 '{"name": "Tesorería de la Seguridad Social (TSS)", "url": "https://www.tss.gob.do"}',
 '["RNC del empleador", "Cédula de cada persona empleada", "Salario de cada persona"]',
 '["Regístrate como empleador ante la TSS.", "Registra a cada persona empleada con su salario.", "Revisa cada mes la factura de aportes que genera la TSS.", "Paga dentro del plazo para evitar recargos."]',
 'No calcula los porcentajes de aporte ni cubre casos especiales. Los porcentajes y plazos los fija la normativa vigente; confírmalos en la TSS. Esto es educación, no asesoría.',
 '[{"title": "TSS — Portal oficial", "url": "https://www.tss.gob.do"}]', now()),
('reclamacion-consumo', 1, 'complaints', ARRAY['individual', 'household'],
 'Presentar una reclamación de consumo',
 'Si un producto o servicio que compraste no cumple lo prometido y el proveedor no lo resuelve, puedes presentar una reclamación ante Pro Consumidor.',
 '{"name": "Pro Consumidor", "url": "https://proconsumidor.gob.do"}',
 '["Cédula de identidad", "Factura o comprobante de la compra", "Evidencia del problema (fotos, mensajes, contratos)"]',
 '["Intenta primero resolverlo con el proveedor y guarda constancia de tu reclamo.", "Reúne la factura y la evidencia.", "Presenta la reclamación ante Pro Consumidor por sus canales oficiales.", "Da seguimiento con el número de caso que te asignen."]',
 'No cubre servicios financieros ni telecomunicaciones, que tienen sus propios reguladores. Confirma los requisitos en Pro Consumidor. Esto es educación, no asesoría.',
 '[{"title": "Pro Consumidor — Portal oficial", "url": "https://proconsumidor.gob.do"}]', now()),
('errores-comunes', 1, 'common_errors', ARRAY['individual', 'household', 'informal_business', 'formal_business'],
 'Errores comunes con el dinero y los papeles',
 'Algunos errores se repiten y salen caros: mezclar el dinero del negocio con el personal, perder comprobantes, pagar tarde por no anotar las fechas. Conocerlos ayuda a evitarlos.',
 '{"name": "Dirección General de Impuestos Internos (DGII)", "url": "https://dgii.gov.do"}',
 '["Tus comprobantes de compra y de venta", "Tus estados de cuenta"]',
 '["Separa el dinero del negocio del personal: usa espacios distintos.", "Guarda cada comprobante en cuanto lo recibes.", "Anota las fechas límite de tus obligaciones.", "Concilia tu banco cada mes para encontrar diferencias a tiempo."]',
 'Es una lista general, no completa. Las obligaciones de cada caso dependen de tu régimen; confírmalas con la institución o con un profesional. Esto es educación, no asesoría.',
 '[{"title": "DGII — Portal oficial", "url": "https://dgii.gov.do"}]', now());
