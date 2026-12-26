CREATE TABLE "calibrations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"printer_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"colour_id" uuid,
	"test" text NOT NULL,
	"range" jsonb,
	"values" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'slicing' NOT NULL,
	"error" text,
	"chosen" double precision,
	"output_path" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "calibrations" ADD CONSTRAINT "calibrations_printer_id_printers_id_fk" FOREIGN KEY ("printer_id") REFERENCES "public"."printers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calibrations" ADD CONSTRAINT "calibrations_profile_id_printer_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."printer_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calibrations" ADD CONSTRAINT "calibrations_colour_id_profile_colours_id_fk" FOREIGN KEY ("colour_id") REFERENCES "public"."profile_colours"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calibrations" ADD CONSTRAINT "calibrations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "calibrations_printer" ON "calibrations" USING btree ("printer_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "calibrations_one_at_a_time" ON "calibrations" USING btree ("printer_id") WHERE "calibrations"."status" in ('slicing', 'sending');