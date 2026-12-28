import { and, eq, inArray, sql } from "drizzle-orm";

import { db } from "@server/db";
import { plates } from "@server/db/schema";
import { announce } from "@server/events";
import type { PlateStatus } from "@shared/status";

/**
 * What a plate becomes when someone stops its print, here or on the printer: ready to print again, not failed
 * (only the printer's own trouble is a failure). Not sliced yet, if it was edited while it printed and only saved.
 */
export const stoppedPlate = () => ({
  status: sql<PlateStatus>`(case when ${plates.outputPath} is null then 'draft' else 'ready' end)::plate_status`,
  taskName: null,
  printError: null,
  sentAt: null,
  finishedAt: null,
  progress: null,
});

/**
 * After a stop from our pages: if the print was one of our plates (its task
 * name is the printer's subtask), put it back now, so every page agrees at
 * once. Prints started elsewhere have no plate and are left alone.
 */
export async function markStoppedPlate(printerId: string, subtask: string | null): Promise<string | null> {
  if (!subtask) return null;
  const stopped = await db
    .update(plates)
    .set(stoppedPlate())
    .where(and(eq(plates.printerId, printerId), eq(plates.taskName, subtask), inArray(plates.status, ["sending", "printing"])))
    .returning({ code: plates.code });
  if (stopped.length === 0) return null;
  announce("plates", "jobs", "queue");
  return stopped[0]!.code;
}
