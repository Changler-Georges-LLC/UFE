ALTER TABLE "rule_sets" DROP CONSTRAINT "rule_sets_domain_known";--> statement-breakpoint
ALTER TABLE "rule_sets" ADD CONSTRAINT "rule_sets_domain_known" CHECK ("rule_sets"."domain" in ('isr_salaried', 'tss_contributions', 'christmas_salary', 'itbis', 'tax_applicability', 'tax_deadlines'));--> statement-breakpoint
-- E17: the statutory day each obligation is due. Read through search results; DGII pages not opened are unverified.
WITH s AS (
  INSERT INTO rule_sets (domain, version, title, effective_from, effective_to, values, limitations, review_due_on, created_at) VALUES
  ('tax_deadlines', 1, 'Fechas límite de la DGII', '2019-01-01', NULL,
   '{"ir3DueDay":10,"formats606607DueDay":15,"it1DueDay":20,"ir1DueOn":"03-31","ir2DaysAfterClose":120,"nonWorkingDay":"next_working_day"}',
   'Solo las fechas límite generales de IR-3, formatos 606 y 607, IT-1, IR-1 e IR-2. No incluye anticipos, IR-17, otras retenciones, las obligaciones propias del RST ni prórrogas que la DGII conceda en un año concreto. Las fechas se leyeron en resultados de búsqueda; la página de la DGII con la tabla de fechas no se abrió. Una fuente secundaria anuncia cambios con la Ley 30-26, sin comprobar.',
   '2027-02-15', now())
  RETURNING id
)
INSERT INTO rule_sources (rule_set_id, fact_key, fact, authority, document_ref, url, retrieved_on, confidence, created_at)
SELECT s.id, v.k, v.fact, v.authority, v.doc, v.url, '2026-11-18', v.conf, now() FROM s, (VALUES
  ('ir3DueDay', 'Las retenciones de asalariados (IR-3) se declaran y pagan a más tardar el día 10 del mes siguiente.', 'DGII', 'Fechas límite de pago de los impuestos (no se abrió)', 'https://dgii.gov.do/cicloContribuyente/obligacionesTributarias/declaracionPagoImpuestos/Paginas/PagodeImpuesto.aspx', 'unverified'),
  ('formats606607DueDay', 'Los formatos de envío 606 (compras) y 607 (ventas) se remiten a más tardar el día 15 del mes siguiente.', 'DGII', 'Fechas límite de pago de los impuestos (no se abrió)', 'https://dgii.gov.do/cicloContribuyente/obligacionesTributarias/declaracionPagoImpuestos/Paginas/PagodeImpuesto.aspx', 'unverified'),
  ('formats606607DueDay', 'Calendario de mayo de 2026: los formatos 606 y 607 de abril vencen el 15 de mayo.', 'Siempre al Día', 'Obligaciones tributarias en mayo de 2026', 'https://siemprealdia.co/republica-dominicana/impuestos/obligaciones-tributarias-en-mayo/', 'secondary'),
  ('it1DueDay', 'El ITBIS (IT-1) se declara y paga a más tardar el día 20 del mes siguiente.', 'DGII', 'Fechas límite de pago de los impuestos (no se abrió)', 'https://dgii.gov.do/cicloContribuyente/obligacionesTributarias/declaracionPagoImpuestos/Paginas/PagodeImpuesto.aspx', 'unverified'),
  ('it1DueDay', 'El IT-1 de septiembre vence el 20 de octubre.', 'Revista Mercado', 'Hoy vence el ITBIS de septiembre en RD: calendario DGII', 'https://revistamercado.do/money-invest/daily-news/hoy-vence-el-itbis-de-septiembre-en-rd-el-calendario-de-la-dgii-y-el-plazo-de-factura-electronica/', 'secondary'),
  ('ir1DueOn', 'La declaración jurada IR-1 de personas físicas vence el 31 de marzo del año siguiente al cierre fiscal.', 'DGII', 'Impuesto sobre la Renta (no se abrió)', 'https://dgii.gov.do/cicloContribuyente/obligacionesTributarias/principalesImpuestos/Paginas/impuestoSobreRenta.aspx', 'unverified'),
  ('ir2DaysAfterClose', 'La declaración jurada IR-2 de sociedades vence 120 días después del cierre del año fiscal, según fuentes secundarias que citan el Reglamento 139-98, art. 327.', 'DGII', 'Guía 10: Impuesto sobre la Renta de Personas Jurídicas (no se abrió)', 'https://dgii.gov.do/publicacionesOficiales/bibliotecaVirtual/contribuyentes/isr/ISR%20Persona%20Jurdica/1-Guia%2010-Impuesto%20Sobre%20la%20Renta%20Personas%20Jur%C3%ADdicas.pdf', 'unverified'),
  ('nonWorkingDay', 'Si la fecha límite cae en sábado, domingo o feriado, pasa al siguiente día laborable (en mayo de 2026, el día 10 fue domingo y el plazo pasó al lunes 11).', 'Siempre al Día', 'Obligaciones tributarias en mayo de 2026', 'https://siemprealdia.co/republica-dominicana/impuestos/obligaciones-tributarias-en-mayo/', 'secondary')
) AS v(k, fact, authority, doc, url, conf);
--> statement-breakpoint
UPDATE rule_sets SET status = 'active', activated_at = now() WHERE domain = 'tax_deadlines' AND status = 'draft';
