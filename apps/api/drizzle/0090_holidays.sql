CREATE TABLE "holidays" (
	"observed_on" date PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"original_on" date NOT NULL,
	"source_url" text NOT NULL,
	"source_title" text NOT NULL,
	"retrieved_on" date NOT NULL,
	"confidence" text NOT NULL,
	CONSTRAINT "holidays_key_known" CHECK ("holidays"."key" in ('new_year', 'epiphany', 'altagracia', 'duarte', 'independence', 'good_friday', 'labour_day', 'corpus_christi', 'restoration', 'mercedes', 'constitution', 'christmas')),
	CONSTRAINT "holidays_confidence_known" CHECK ("holidays"."confidence" in ('official', 'secondary', 'unverified')),
	CONSTRAINT "holidays_moved_near" CHECK (abs("holidays"."observed_on" - "holidays"."original_on") <= 3)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "holidays_once_a_year" ON "holidays" USING btree ("key","original_on");--> statement-breakpoint
-- Hand-written: the 2026 and 2027 calendars as the Ministerio de Trabajo published them (Ley 139-97).
-- Read from the press; the ministry's site (mt.gob.do) could not be read, so each row is 'secondary'.
-- Every November, add the next year once the ministry publishes it.
INSERT INTO holidays (observed_on, key, original_on, source_url, source_title, retrieved_on, confidence) VALUES
  ('2026-01-01', 'new_year', '2026-01-01', 'https://revistamercado.do/money-invest/daily-news/dias-feriados/', 'Revista Mercado: calendario de feriados 2026 del Ministerio de Trabajo, según presidencia.gob.do', '2026-11-17', 'secondary'),
  ('2026-01-05', 'epiphany', '2026-01-06', 'https://revistamercado.do/money-invest/daily-news/dias-feriados/', 'Revista Mercado: calendario de feriados 2026 del Ministerio de Trabajo, según presidencia.gob.do', '2026-11-17', 'secondary'),
  ('2026-01-21', 'altagracia', '2026-01-21', 'https://revistamercado.do/money-invest/daily-news/dias-feriados/', 'Revista Mercado: calendario de feriados 2026 del Ministerio de Trabajo, según presidencia.gob.do', '2026-11-17', 'secondary'),
  ('2026-01-26', 'duarte', '2026-01-26', 'https://revistamercado.do/money-invest/daily-news/dias-feriados/', 'Revista Mercado: calendario de feriados 2026 del Ministerio de Trabajo, según presidencia.gob.do', '2026-11-17', 'secondary'),
  ('2026-02-27', 'independence', '2026-02-27', 'https://revistamercado.do/money-invest/daily-news/dias-feriados/', 'Revista Mercado: calendario de feriados 2026 del Ministerio de Trabajo, según presidencia.gob.do', '2026-11-17', 'secondary'),
  ('2026-04-03', 'good_friday', '2026-04-03', 'https://revistamercado.do/money-invest/daily-news/dias-feriados/', 'Revista Mercado: calendario de feriados 2026 del Ministerio de Trabajo, según presidencia.gob.do', '2026-11-17', 'secondary'),
  ('2026-05-04', 'labour_day', '2026-05-01', 'https://revistamercado.do/money-invest/daily-news/dias-feriados/', 'Revista Mercado: calendario de feriados 2026 del Ministerio de Trabajo, según presidencia.gob.do', '2026-11-17', 'secondary'),
  ('2026-06-04', 'corpus_christi', '2026-06-04', 'https://revistamercado.do/money-invest/daily-news/dias-feriados/', 'Revista Mercado: calendario de feriados 2026 del Ministerio de Trabajo, según presidencia.gob.do', '2026-11-17', 'secondary'),
  ('2026-08-16', 'restoration', '2026-08-16', 'https://revistamercado.do/money-invest/daily-news/dias-feriados/', 'Revista Mercado: calendario de feriados 2026 del Ministerio de Trabajo, según presidencia.gob.do', '2026-11-17', 'secondary'),
  ('2026-09-24', 'mercedes', '2026-09-24', 'https://revistamercado.do/money-invest/daily-news/dias-feriados/', 'Revista Mercado: calendario de feriados 2026 del Ministerio de Trabajo, según presidencia.gob.do', '2026-11-17', 'secondary'),
  ('2026-11-09', 'constitution', '2026-11-06', 'https://revistamercado.do/money-invest/daily-news/dias-feriados/', 'Revista Mercado: calendario de feriados 2026 del Ministerio de Trabajo, según presidencia.gob.do', '2026-11-17', 'secondary'),
  ('2026-12-25', 'christmas', '2026-12-25', 'https://revistamercado.do/money-invest/daily-news/dias-feriados/', 'Revista Mercado: calendario de feriados 2026 del Ministerio de Trabajo, según presidencia.gob.do', '2026-11-17', 'secondary'),
  ('2027-01-01', 'new_year', '2027-01-01', 'https://revistamercado.do/money-invest/daily-news/feriados-2027-calendario-oficial-ministerio-de-trabajo/', 'Revista Mercado: calendario de feriados 2027 del Ministerio de Trabajo, publicado el 1 de noviembre de 2026', '2026-11-17', 'secondary'),
  ('2027-01-04', 'epiphany', '2027-01-06', 'https://revistamercado.do/money-invest/daily-news/feriados-2027-calendario-oficial-ministerio-de-trabajo/', 'Revista Mercado: calendario de feriados 2027 del Ministerio de Trabajo, publicado el 1 de noviembre de 2026', '2026-11-17', 'secondary'),
  ('2027-01-21', 'altagracia', '2027-01-21', 'https://revistamercado.do/money-invest/daily-news/feriados-2027-calendario-oficial-ministerio-de-trabajo/', 'Revista Mercado: calendario de feriados 2027 del Ministerio de Trabajo, publicado el 1 de noviembre de 2026', '2026-11-17', 'secondary'),
  ('2027-01-25', 'duarte', '2027-01-26', 'https://revistamercado.do/money-invest/daily-news/feriados-2027-calendario-oficial-ministerio-de-trabajo/', 'Revista Mercado: calendario de feriados 2027 del Ministerio de Trabajo, publicado el 1 de noviembre de 2026', '2026-11-17', 'secondary'),
  ('2027-02-27', 'independence', '2027-02-27', 'https://revistamercado.do/money-invest/daily-news/feriados-2027-calendario-oficial-ministerio-de-trabajo/', 'Revista Mercado: calendario de feriados 2027 del Ministerio de Trabajo, publicado el 1 de noviembre de 2026', '2026-11-17', 'secondary'),
  ('2027-03-26', 'good_friday', '2027-03-26', 'https://revistamercado.do/money-invest/daily-news/feriados-2027-calendario-oficial-ministerio-de-trabajo/', 'Revista Mercado: calendario de feriados 2027 del Ministerio de Trabajo, publicado el 1 de noviembre de 2026', '2026-11-17', 'secondary'),
  ('2027-05-01', 'labour_day', '2027-05-01', 'https://revistamercado.do/money-invest/daily-news/feriados-2027-calendario-oficial-ministerio-de-trabajo/', 'Revista Mercado: calendario de feriados 2027 del Ministerio de Trabajo, publicado el 1 de noviembre de 2026', '2026-11-17', 'secondary'),
  ('2027-05-27', 'corpus_christi', '2027-05-27', 'https://revistamercado.do/money-invest/daily-news/feriados-2027-calendario-oficial-ministerio-de-trabajo/', 'Revista Mercado: calendario de feriados 2027 del Ministerio de Trabajo, publicado el 1 de noviembre de 2026', '2026-11-17', 'secondary'),
  ('2027-08-16', 'restoration', '2027-08-16', 'https://revistamercado.do/money-invest/daily-news/feriados-2027-calendario-oficial-ministerio-de-trabajo/', 'Revista Mercado: calendario de feriados 2027 del Ministerio de Trabajo, publicado el 1 de noviembre de 2026', '2026-11-17', 'secondary'),
  ('2027-09-24', 'mercedes', '2027-09-24', 'https://revistamercado.do/money-invest/daily-news/feriados-2027-calendario-oficial-ministerio-de-trabajo/', 'Revista Mercado: calendario de feriados 2027 del Ministerio de Trabajo, publicado el 1 de noviembre de 2026', '2026-11-17', 'secondary'),
  ('2027-11-06', 'constitution', '2027-11-06', 'https://revistamercado.do/money-invest/daily-news/feriados-2027-calendario-oficial-ministerio-de-trabajo/', 'Revista Mercado: calendario de feriados 2027 del Ministerio de Trabajo, publicado el 1 de noviembre de 2026', '2026-11-17', 'secondary'),
  ('2027-12-25', 'christmas', '2027-12-25', 'https://revistamercado.do/money-invest/daily-news/feriados-2027-calendario-oficial-ministerio-de-trabajo/', 'Revista Mercado: calendario de feriados 2027 del Ministerio de Trabajo, publicado el 1 de noviembre de 2026', '2026-11-17', 'secondary');
