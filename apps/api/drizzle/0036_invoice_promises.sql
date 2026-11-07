ALTER TABLE "sales" ADD COLUMN "promised_on" date;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "promise_changes" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_promise_only_credit" CHECK ("sales"."promised_on" is null or ("sales"."kind" = 'credit' and "sales"."promised_on" >= "sales"."sold_on"));