ALTER TABLE "plate_objects" ADD COLUMN "added_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "plates" ADD COLUMN "sent_revision" integer;