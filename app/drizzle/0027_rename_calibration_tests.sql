-- Flow rate is Orca's YOLO test now, and pressure advance its pattern: earlier runs keep their values under the new names.
UPDATE "calibrations" SET "test" = 'flow-yolo' WHERE "test" = 'flow-coarse';
--> statement-breakpoint
UPDATE "calibrations" SET "test" = 'flow-yolo-fine' WHERE "test" = 'flow-fine';
--> statement-breakpoint
UPDATE "calibrations" SET "test" = 'pa-pattern' WHERE "test" = 'pa-tower';
