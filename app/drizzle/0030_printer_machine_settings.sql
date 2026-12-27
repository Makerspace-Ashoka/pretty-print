ALTER TABLE "printers" ADD COLUMN "machine_overrides" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "printers" ADD COLUMN "z_moves" text;