ALTER TABLE "users" ADD COLUMN "quota_grams" integer;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "quota_off" boolean DEFAULT false NOT NULL;