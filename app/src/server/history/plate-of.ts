import { and, eq, gte, inArray, lt } from "drizzle-orm";

import { db } from "@server/db";
import { jobParts, jobs, plateObjects, plates, printRuns, printers, type Plate, type PlateProgress } from "@server/db/schema";
import { announce } from "@server/events";
import { HttpError } from "@server/http";
import { getPlateById, inTransaction, waitingCopies } from "@server/plates";
import { printAgain, type AlreadyPrinting } from "@server/print-again";

import { pickPlate, plateCodeIn } from "./runs";

/*
 * Prints of our plates that were started on the printer itself: the file left on it from an earlier send, or
 * one downloaded from the plate's page. The printer's name for the job carries the plate's code.
 */

/** The plate a printer's job is: the one sent to it under that name, else the one whose code the name starts with. */
export async function plateFor(printerId: string, subtask: string): Promise<Plate | null> {
  const sent = pickPlate(await db.select().from(plates).where(and(eq(plates.printerId, printerId), eq(plates.taskName, subtask))), subtask);
  if (sent) return sent;
  const code = plateCodeIn(subtask);
  if (!code) return null;
  const [plate] = await db.select().from(plates).where(eq(plates.code, code)).limit(1);
  return plate ?? null;
}

/**
 * Whether the print that started at `at` is the one sent from here. A send starts one print, so a second one
 * under the same name was started again on the printer, by someone we do not know.
 */
export async function sentFromHere(plate: Plate, printerId: string, subtask: string, at: Date): Promise<boolean> {
  if (plate.printerId !== printerId || plate.taskName !== subtask || !plate.sentAt) return false;
  const [earlier] = await db
    .select({ id: printRuns.id })
    .from(printRuns)
    .where(and(eq(printRuns.plateId, plate.id), eq(printRuns.printerId, printerId), gte(printRuns.startedAt, plate.sentAt), lt(printRuns.startedAt, at)))
    .limit(1);
  return !earlier;
}

/**
 * A plate started on the printer itself is printing: a ready or failed one, or one marked as printing by hand.
 * From here on the tracker follows it like any other. A printed plate stays printed, and this print of it gets
 * a plate of its own, as Print again makes: copies still waiting count, the rest are extra. One that cannot be
 * this print (on another printer now, another model) is left alone. Answers the plate that is printing, or null.
 */
export async function markPrinting(plateId: string, printerId: string, subtask: string, at: Date, progress: PlateProgress): Promise<Plate | null> {
  const [was] = await db.select({ status: plates.status, demo: plates.demo }).from(plates).where(eq(plates.id, plateId));
  if (was?.status === "printed" && !was.demo) return printedAgain(plateId, { printerId, taskName: subtask, sentAt: at, progress });
  const changed = await inTransaction(async (tx) => {
    const [plate] = await tx.select().from(plates).where(eq(plates.id, plateId)).for("update");
    if (!plate || plate.demo) return null;
    const byHand = plate.status === "printing" && !plate.taskName;
    if (!byHand && !((plate.status === "ready" || plate.status === "failed") && plate.outputPath)) return null;
    if (plate.printerId !== printerId) {
      // Its file was taken to another printer: the plate goes along, if that is the same model.
      if (!(await sameModel(plate.printerId, printerId))) return null;
    }
    if (plate.status === "failed") {
      // The copies it let go of may be on another plate by now: those it prints beyond the ones still waiting are extra.
      const own = await tx
        .select({ id: plateObjects.id, partId: plateObjects.partId })
        .from(plateObjects)
        .where(and(eq(plateObjects.plateId, plate.id), eq(plateObjects.extra, false)))
        .orderBy(plateObjects.n);
      const ids = [...new Set(own.map((o) => o.partId))].sort();
      if (ids.length) {
        const parts = await tx
          .select({ id: jobParts.id, state: jobs.state })
          .from(jobParts)
          .innerJoin(jobs, eq(jobs.id, jobParts.jobId))
          .where(inArray(jobParts.id, ids))
          .orderBy(jobParts.id)
          .for("update", { of: jobParts });
        const active = new Set(parts.filter((p) => p.state === "active").map((p) => p.id));
        const free = await waitingCopies(tx, ids);
        const surplus = own.filter((o) => {
          const left = active.has(o.partId) ? (free.get(o.partId) ?? 0) : 0;
          free.set(o.partId, left - 1);
          return left <= 0;
        });
        if (surplus.length) await tx.update(plateObjects).set({ extra: true }).where(inArray(plateObjects.id, surplus.map((o) => o.id)));
      }
    }
    const [row] = await tx
      .update(plates)
      .set({
        status: "printing",
        printerId,
        taskName: subtask,
        // The file under the bare code is the one sent last; any other was downloaded from the plate as it is.
        sentRevision: subtask === plate.code ? (plate.sentRevision ?? plate.revision) : plate.revision,
        // Nobody here sent this print.
        sentBy: null,
        sentAt: at,
        finishedAt: null,
        printError: null,
        sendOptions: null,
        sendError: null,
        progress,
      })
      .where(eq(plates.id, plate.id))
      .returning();
    return row!;
  });
  if (!changed) return null;
  announce("plates", "jobs", "queue");
  console.log(`[history] plate ${changed.code} was started on its printer: printing`);
  return changed;
}

async function sameModel(a: string, b: string): Promise<boolean> {
  if (a === b) return true;
  const both = await db.select({ model: printers.model }).from(printers).where(inArray(printers.id, [a, b]));
  return both.length === 2 && both[0]!.model === both[1]!.model;
}

async function printedAgain(plateId: string, running: AlreadyPrinting): Promise<Plate | null> {
  const plate = await getPlateById(plateId);
  if (!plate || !(await sameModel(plate.printerId, running.printerId))) return null;
  try {
    const { id } = await printAgain(plate, plate.createdBy, running);
    const [made] = await db.select().from(plates).where(eq(plates.id, id));
    console.log(`[history] plate ${plate.code} was started again on its printer: printing as ${made?.code}`);
    return made ?? null;
  } catch (error) {
    // Nothing on it may be printed again (its prints were rejected or cancelled): only the history has it.
    if (error instanceof HttpError) return null;
    throw error;
  }
}
