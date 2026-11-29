ALTER TABLE "payslips" ADD COLUMN "kind" text DEFAULT 'salary' NOT NULL;--> statement-breakpoint
ALTER TABLE "payslips" ADD CONSTRAINT "payslips_kind_known" CHECK ("payslips"."kind" in ('salary', 'christmas_salary'));--> statement-breakpoint
-- Hand-written: every personal space already in the books gets the Regalía account the template now includes,
-- at the first free code from the template's.
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, visibility, owner_user_id, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_income'),
       (SELECT c::text FROM generate_series(4150, 4199) c
         WHERE NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.code = c::text) ORDER BY c LIMIT 1),
       'income', 'christmas_salary', false, 'space', s.owner_user_id, s.functional_currency, now()
FROM spaces s
WHERE s.kind = 'personal'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'christmas_salary');
