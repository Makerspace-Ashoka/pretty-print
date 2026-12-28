import fs from "node:fs";

import { and, eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import { db } from "@server/db";
import { jobParts, jobs, plateObjects, plateParts, plates } from "@server/db/schema";
import { announce } from "@server/events";
import { HttpError, body, notFound, signedIn, viewer } from "@server/http";
import { withCode } from "@server/ids";
import { warmPieces } from "@server/part-pieces";
import { PAGE_SIZE, findJob, listJobs, toJobView, viewJobByCode, weighPart, type LoadedJob } from "@server/jobs";
import { inTransaction, takeOffPlates, type Tx } from "@server/plates";
import { MODEL_PATH_RE, STEP_PATH_RE, dataPath, removeStored } from "@server/storage";
import type { AddPartsInput, JobQuery, JobUpdate, NewJobInput, PartRejection, PartUpdate } from "@shared/api";
import { choosableColour, choosableFilament, colourOf } from "@shared/filaments";
import { canSlice } from "@shared/roles";
import { HOLDING_PLATE_STATUSES, JOB_FILTERS, SENT_PLATE_STATUSES } from "@shared/progress";
import { SETTABLE_JOB_STATES, WITHDRAWABLE_JOB_STATES, type JobState, type PlateStatus } from "@shared/status";

const Size = z.object({ x: z.number().nonnegative(), y: z.number().nonnegative(), z: z.number().nonnegative() });

const Quantity = z.number("How many do you need?").int("Whole numbers only.").min(1, "At least one.").max(50, "50 at most. Need more? Ask an admin.");

const NewPart = z.object({
  upload: z.object({
    id: z.uuid(),
    path: z.string().regex(MODEL_PATH_RE, "That file is not one of ours. Add it again."),
    name: z.string().min(1).max(200),
    bytes: z.number().int().positive(),
    format: z.enum(["stl", "3mf"]),
    /** The STEP file the model was made from, when it was. */
    source: z.string().regex(STEP_PATH_RE, "That file is not one of ours. Add it again.").nullish(),
  }),
  quantity: Quantity,
  material: z.string().refine((id) => choosableFilament(id) !== null, "Pick a material the printers have."),
  colourName: z.string().min(1, "Pick a colour."),
  size: Size.nullable().optional(),
  grams: z.number().nonnegative().nullable().optional(),
});

const NewJob = z.object({
  title: z.string().trim().min(1, "Give it a name.").max(120, "Keep the name under 120 letters."),
  note: z.string().trim().max(2000, "Keep the note under 2000 letters.").default(""),
  parts: z.array(NewPart).min(1, "Add at least one file.").max(20, "20 files at most in one print."),
  direct: z.boolean().optional(),
}) satisfies z.ZodType<NewJobInput, unknown>;

const AddParts = z.object({
  parts: z.array(NewPart).min(1, "Add at least one file.").max(20, "20 files at most at once."),
}) satisfies z.ZodType<AddPartsInput, unknown>;

/** Every part's colour and file, checked; the first problem per field, in words. */
function checkParts(list: z.infer<typeof NewPart>[]) {
  const fields: Record<string, string> = {};
  const parts = list.map((part, i) => {
    const colour = choosableColour(part.material, part.colourName);
    if (!colour) fields[`parts.${i}.colourName`] = "Pick a colour.";
    if (!part.upload.path.includes(part.upload.id) || !fs.existsSync(dataPath(part.upload.path))) fields[`parts.${i}.upload`] = "This file has gone missing. Add it again.";
    else if (part.upload.source && (!part.upload.source.includes(part.upload.id) || !fs.existsSync(dataPath(part.upload.source)))) fields[`parts.${i}.upload`] = "This file has gone missing. Add it again.";
    return { part, colour: colour! };
  });
  if (Object.keys(fields).length) throw new HttpError(400, Object.values(fields)[0]!, fields);
  return parts;
}

/** The rows for checked parts of a job, numbered on from `after`. */
const partRows = (jobId: string, parts: ReturnType<typeof checkParts>, after = 0) =>
  parts.map(({ part, colour }, i) => ({
    jobId,
    n: after + i + 1,
    modelPath: part.upload.path,
    modelName: part.upload.name,
    modelBytes: part.upload.bytes,
    modelFormat: part.upload.format,
    sourcePath: part.upload.source ?? null,
    size: part.size ?? null,
    grams: part.grams ?? null,
    weighState: part.grams != null ? ("done" as const) : ("pending" as const),
    quantity: part.quantity,
    material: part.material,
    colourName: colour.name,
    colourHex: colour.hex,
  }));

/** Remarks are only for rejecting, and even then saying why is up to the admin. */
const Update = z.object({
  state: z.enum(SETTABLE_JOB_STATES),
  remarks: z.string().trim().max(2000, "Keep the note under 2000 letters.").optional(),
}) satisfies z.ZodType<JobUpdate, unknown>;

/** Saying why is up to the admin: no body, {} and an empty reason all reject with none. */
const Rejection = z.preprocess(
  (v) => v ?? {},
  z.object({ reason: z.string().trim().max(500, "Keep it under 500 letters.").optional() }),
) satisfies z.ZodType<PartRejection, unknown>;

/** Jobs whose files can no longer change, as they are finished with, and what to call them in a message. */
const SETTLED: Partial<Record<JobState, string>> = { done: "done", withdrawn: "cancelled" };

/** Refuse a change to the files of a job that is finished with. */
function refuseIfSettled(job: { code: string; state: JobState }) {
  const word = SETTLED[job.state];
  if (word) throw new HttpError(409, `${job.code} is ${word}, so its files cannot change now.`);
}

/** Plates that went to a printer: a copy on one is in a print (or waits on that plate) and cannot be taken off from here. */
const WITH_PRINTER: readonly PlateStatus[] = SENT_PLATE_STATUSES;
const PRINTING_NOW: readonly PlateStatus[] = ["sending", "printing"];

/**
 * Why a part cannot be taken out of its job now, or null: a copy of it is printing or printed (by a printer or by
 * hand). Copies only laid out on plates that never went to a printer are fine: they come off.
 */
function whyPartStays(jobCode: string, part: Holding, verb: string): string | null {
  const code = `${jobCode}-${part.n}`;
  if (part.objects.some((o) => PRINTING_NOW.includes(o.plateStatus))) return `${code} is printing, so it cannot be ${verb} now.`;
  if (part.printedByHand > 0 || part.objects.some((o) => WITH_PRINTER.includes(o.plateStatus))) return `Some of ${code} is already printed, so it cannot be ${verb}.`;
  return null;
}

/** A job's copies that are on a printer right now. */
const printingNow = (parts: readonly Holding[]) => parts.reduce((n, p) => n + p.objects.filter((o) => PRINTING_NOW.includes(o.plateStatus)).length, 0);

/**
 * Take one part out of its job: off every plate not yet sent, and out of the count. When no other file is left in
 * play the whole job goes with it: rejected, or cancelled when its owner did it.
 */
async function takePartOut(loaded: LoadedJob, part: LoadedJob["parts"][number], out: { reason: string | null; byOwner: boolean }, verb: string) {
  const gone = await inTransaction(async (tx) => {
    // Locked like claimCopies does, so a plate cannot take or send its copies meanwhile.
    await tx.select({ id: jobParts.id }).from(jobParts).where(eq(jobParts.jobId, loaded.job.id)).for("update");
    const now = (await holdingsNow(tx, loaded.job.id)).find((p) => p.id === part.id);
    const why = now && whyPartStays(loaded.job.code, now, verb);
    if (why) throw new HttpError(409, why);
    const files = await takeOffPlates(tx, [part.id], true);
    await tx
      .update(jobParts)
      .set({ rejectedAt: part.rejectedAt ?? new Date(), rejectReason: out.reason, cancelledByOwner: out.byOwner })
      .where(eq(jobParts.id, part.id));
    const everyFile = loaded.parts.every((p) => p.id === part.id || p.rejectedAt);
    const state = out.byOwner ? "withdrawn" : "rejected";
    if (everyFile && loaded.job.state !== state) await tx.update(jobs).set({ state, remarks: null, stateChangedAt: new Date() }).where(eq(jobs.id, loaded.job.id));
    else await tx.update(jobs).set({ updatedAt: new Date() }).where(eq(jobs.id, loaded.job.id));
    return files;
  });
  for (const f of gone) removeStored(f);
  announce("jobs", "queue", "plates");
}

type Holding = { n: number; printedByHand: number; objects: ReadonlyArray<{ plateStatus: PlateStatus }> };

/** A job's parts and the plates their own copies are on, read again inside a transaction after the lock. */
async function holdingsNow(tx: Tx, jobId: string): Promise<Array<Holding & { id: string }>> {
  const [parts, rows] = await Promise.all([
    tx.select({ id: jobParts.id, n: jobParts.n, printedByHand: jobParts.printedByHand }).from(jobParts).where(eq(jobParts.jobId, jobId)),
    tx
      .select({ partId: plateObjects.partId, plateStatus: plates.status })
      .from(plateObjects)
      .innerJoin(plates, eq(plates.id, plateObjects.plateId))
      .innerJoin(jobParts, eq(jobParts.id, plateObjects.partId))
      .where(and(eq(jobParts.jobId, jobId), eq(plateObjects.extra, false))),
  ]);
  return parts.map((p) => ({ ...p, objects: rows.filter((r) => r.partId === p.id) }));
}

const PartChange = z
  .object({ quantity: Quantity.optional(), material: z.string().refine((id) => choosableFilament(id) !== null, "Pick a material the printers have.").optional(), colourName: z.string().min(1).optional() })
  .refine((p) => p.quantity !== undefined || p.material !== undefined || p.colourName !== undefined, "Nothing to change.") satisfies z.ZodType<PartUpdate, unknown>;

const PrintedByHand = z.object({
  count: z.number("How many copies?").int("Whole numbers only.").min(0, "It cannot be less than none."),
});

const Query = z.object({
  scope: z.enum(["mine", "all"]).optional(),
  status: z.enum(JOB_FILTERS).optional(),
  q: z.string().max(200).optional(),
  owner: z.string().max(20).optional(),
  material: z.string().max(20).optional(),
  colour: z.string().max(40).optional(),
  sort: z.enum(["newest", "oldest", "title", "owner", "status"]).optional(),
  page: z.coerce.number().int().min(1).max(10_000).optional(),
  size: z.coerce.number().int().min(1).max(PAGE_SIZE).optional(),
}) satisfies z.ZodType<JobQuery, unknown>;

export const jobRoutes = new Hono()
  .use(signedIn)

  .get("/", async (c) => {
    const parsed = Query.safeParse(c.req.query());
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "That search did not look right.");
    return c.json(await listJobs(parsed.data, await viewer(c)));
  })

  .post("/", async (c) => {
    const data = await body(c, NewJob);
    const owner = await viewer(c);
    const parts = checkParts(data.parts);
    // From the Slicer, a maker's or admin's print is approved as it is made; everyone else's waits for review.
    const state = data.direct && canSlice(owner.role) ? ("active" as const) : ("review" as const);

    const job = await db.transaction((tx) =>
      withCode("job", (code) =>
        tx.transaction(async (sp) => {
          const [row] = await sp
            .insert(jobs)
            .values({ code, ownerId: owner.id, title: data.title, note: data.note, demo: owner.demo, state, stateChangedAt: state === "active" ? new Date() : null })
            .returning();
          const inserted = await sp
            .insert(jobParts)
            .values(partRows(row!.id, parts))
            .returning({ id: jobParts.id, weighState: jobParts.weighState });
          return { row: row!, inserted };
        }),
      ),
    );
    for (const p of job.inserted) {
      if (p.weighState === "pending") void weighPart(p.id);
      void warmPieces(p.id);
    }
    announce("jobs", "queue");
    return c.json(await viewJobByCode(job.row.code, owner), 201);
  })

  /**
   * More files for a print that is in the queue, from the Slicer: a maker adds to their own, an admin to any.
   * Members cannot: their prints go through review.
   */
  .post("/:code/parts", async (c) => {
    const who = await viewer(c);
    if (!canSlice(who.role)) throw notFound();
    const loaded = await findJob(c.req.param("code"), who);
    if (!loaded || (who.role !== "admin" && loaded.job.ownerId !== who.id)) throw notFound();
    if (loaded.job.state !== "active") throw new HttpError(409, `${loaded.job.code} is not in the queue, so files cannot be added to it.`);
    const data = await body(c, AddParts);
    const parts = checkParts(data.parts);
    const inserted = await db.transaction(async (tx) => {
      // Locked so two adds at once do not take the same numbers.
      await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, loaded.job.id)).for("update");
      const [last] = await tx.select({ n: sql<number>`coalesce(max(${jobParts.n}), 0)`.mapWith(Number) }).from(jobParts).where(eq(jobParts.jobId, loaded.job.id));
      const rows = await tx
        .insert(jobParts)
        .values(partRows(loaded.job.id, parts, last?.n ?? 0))
        .returning({ id: jobParts.id, weighState: jobParts.weighState });
      await tx.update(jobs).set({ updatedAt: new Date() }).where(eq(jobs.id, loaded.job.id));
      return rows;
    });
    for (const p of inserted) {
      if (p.weighState === "pending") void weighPart(p.id);
      void warmPieces(p.id);
    }
    announce("jobs", "queue");
    return c.json(await viewJobByCode(loaded.job.code, who), 201);
  })

  .get("/:code", async (c) => {
    const view = await viewJobByCode(c.req.param("code"), await viewer(c));
    if (!view) throw notFound();
    return c.json(view);
  })

  /**
   * Change what a job is. Admins: approve it (into the queue), put it back in
   * review or in the queue, reject it (with words for the owner, if they
   * like), mark it done, or cancel it ("withdrawn"). Owners: cancel their own
   * while none of it is printing or printed. Rejecting, cancelling or sending it
   * back to review takes its copies off plates that have not gone to a printer.
   */
  .patch("/:code", async (c) => {
    const who = await viewer(c);
    const loaded = await findJob(c.req.param("code"), who);
    if (!loaded) throw notFound();
    const { state, remarks } = await body(c, Update);
    const view = toJobView(loaded, new Map());
    const leaving = state === "rejected" || state === "withdrawn" || state === "review";

    if (who.role !== "admin") {
      if (state !== "withdrawn") throw notFound();
      if (!(WITHDRAWABLE_JOB_STATES as readonly JobState[]).includes(loaded.job.state)) throw new HttpError(409, "It is already out of the queue, so there is nothing to cancel.");
      if (view.counts.printing + view.counts.printed > 0) throw new HttpError(409, "Some of it is already printing or printed. Cancel the files that are not instead.");
    } else if (state === "rejected" && loaded.job.state === "rejected") {
      throw new HttpError(409, "It is already rejected.");
    } else if ((state === "review" || state === "active") && loaded.parts.every((p) => p.rejectedAt)) {
      throw new HttpError(409, "Every file in it was rejected, so there is nothing to print. Put one back first.");
    }
    const printing = leaving ? printingNow(loaded.parts) : 0;
    if (printing > 0) {
      const n = printing;
      throw new HttpError(409, `${n === 1 ? "A copy is" : `${n} copies are`} printing right now. Stop ${n === 1 ? "it" : "them"} first, or reject the files that are not printing.`);
    }

    const gone = await inTransaction(async (tx) => {
      await tx.select({ id: jobParts.id }).from(jobParts).where(eq(jobParts.jobId, loaded.job.id)).for("update");
      let files: string[] = [];
      if (leaving) {
        if (printingNow(await holdingsNow(tx, loaded.job.id)) > 0) throw new HttpError(409, "A copy has just started printing. Stop it first.");
        files = await takeOffPlates(
          tx,
          loaded.parts.map((p) => p.id),
          true,
        );
      }
      await tx
        .update(jobs)
        // Remarks say why it was rejected, so they go when it is anything else.
        .set({ state, remarks: state === "rejected" ? remarks || null : null, stateChangedAt: new Date() })
        .where(eq(jobs.id, loaded.job.id));
      return files;
    });
    for (const f of gone) removeStored(f);
    announce("jobs", "queue", "plates");
    return c.json(await viewJobByCode(loaded.job.code, who));
  })

  /**
   * The owner cancels one file of their print, while none of it is printing or printed: the rest carries on, even
   * if some of it is approved, on a plate or printing. Its copies come off plates not yet sent. Cancelling the last
   * file still in play cancels the whole print.
   */
  .put("/:code/parts/:n/cancellation", async (c) => {
    const who = await viewer(c);
    const loaded = await findJob(c.req.param("code"), who);
    const n = Number(c.req.param("n"));
    const part = loaded?.parts.find((p) => p.n === n);
    if (!loaded || !part || loaded.job.ownerId !== who.id) throw notFound();
    if (!(WITHDRAWABLE_JOB_STATES as readonly JobState[]).includes(loaded.job.state)) throw new HttpError(409, `${loaded.job.code} is out of the queue, so there is nothing to cancel.`);
    if (part.rejectedAt) throw new HttpError(409, part.cancelledByOwner ? "It is already cancelled." : "An admin already rejected it, so it will not be printed.");
    const why = whyPartStays(loaded.job.code, part, "cancelled");
    if (why) throw new HttpError(409, why);
    await takePartOut(loaded, part, { reason: null, byOwner: true }, "cancelled");
    return c.json(await viewJobByCode(loaded.job.code, who));
  })

  /**
   * An admin rejects one file, even after the job was approved: it will not be printed, and its owner sees why if
   * the admin said. The rest of the job carries on. Its copies come off plates that have not gone to a printer;
   * not while a copy is printing or printed. Rejecting the last file still in play rejects the whole job.
   */
  .put("/:code/parts/:n/rejection", async (c) => {
    const who = await viewer(c);
    if (who.role !== "admin") throw notFound();
    const loaded = await findJob(c.req.param("code"), who);
    const n = Number(c.req.param("n"));
    const part = loaded?.parts.find((p) => p.n === n);
    if (!loaded || !part) throw notFound();
    const { reason } = await body(c, Rejection);
    refuseIfSettled(loaded.job);
    const why = whyPartStays(loaded.job.code, part, "rejected");
    if (why) throw new HttpError(409, why);
    await takePartOut(loaded, part, { reason: reason || null, byOwner: false }, "rejected");
    return c.json(await viewJobByCode(loaded.job.code, who));
  })

  /**
   * An admin takes a rejection back. A rejected job goes back to review, its
   * remarks cleared: this file can be printed again.
   */
  .delete("/:code/parts/:n/rejection", async (c) => {
    const who = await viewer(c);
    if (who.role !== "admin") throw notFound();
    const loaded = await findJob(c.req.param("code"), who);
    const n = Number(c.req.param("n"));
    const part = loaded?.parts.find((p) => p.n === n);
    if (!loaded || !part) throw notFound();
    refuseIfSettled(loaded.job);
    if (part.rejectedAt) {
      await db.transaction(async (tx) => {
        await tx.update(jobParts).set({ rejectedAt: null, rejectReason: null, cancelledByOwner: false }).where(eq(jobParts.id, part.id));
        if (loaded.job.state === "rejected") await tx.update(jobs).set({ state: "review", remarks: null, stateChangedAt: new Date() }).where(eq(jobs.id, loaded.job.id));
      });
      announce("jobs", "queue", "plates");
    }
    return c.json(await viewJobByCode(loaded.job.code, who));
  })

  /** An admin changes one part: how many, what material, what colour. */
  .patch("/:code/parts/:n", async (c) => {
    const who = await viewer(c);
    if (who.role !== "admin") throw notFound();
    const loaded = await findJob(c.req.param("code"), who);
    const n = Number(c.req.param("n"));
    const part = loaded?.parts.find((p) => p.n === n);
    if (!loaded || !part) throw notFound();
    const change = await body(c, PartChange);

    const view = toJobView(loaded, new Map()).parts.find((p) => p.n === n)!;
    const held = view.counts.printed + view.counts.printing + view.counts.planned;
    if (change.quantity !== undefined && change.quantity < held) {
      throw new HttpError(409, `${held} ${held === 1 ? "copy is" : "copies are"} already on plates, so it cannot be fewer than that.`, { quantity: `At least ${held}.` });
    }
    const material = change.material ?? part.material;
    // A new material or colour must be one on offer now; a part kept as it was may be in an older one.
    const colour = change.material !== undefined || change.colourName !== undefined ? choosableColour(material, change.colourName ?? part.colourName) : colourOf(material, part.colourName);
    if (!colour) throw new HttpError(400, `Pick a colour that ${material} comes in.`, { colourName: "Pick a colour." });
    const recolour = colour.hex !== part.colourHex;
    const reweigh = material !== part.material;

    await db
      .update(jobParts)
      .set({
        quantity: change.quantity ?? part.quantity,
        material,
        colourName: colour.name,
        colourHex: colour.hex,
        // The picture is drawn in the part's colour: draw it again.
        ...(recolour ? { thumbPath: null } : {}),
        ...(reweigh ? { weighState: "pending" as const } : {}),
      })
      .where(eq(jobParts.id, part.id));
    if (recolour && part.thumbPath) removeStored(part.thumbPath);
    if (reweigh) void weighPart(part.id);
    announce("jobs", "queue", "plates");
    return c.json(await viewJobByCode(loaded.job.code, who));
  })

  /**
   * An admin records copies printed outside the portal. Sets the number (not
   * adds). Those copies count as printed, so the job finishes when all of its
   * copies are; lowering the number puts it back. At most the copies that are
   * not on a plate yet.
   */
  .put("/:code/parts/:n/printed-by-hand", async (c) => {
    const who = await viewer(c);
    if (who.role !== "admin") throw notFound();
    const loaded = await findJob(c.req.param("code"), who);
    const n = Number(c.req.param("n"));
    const found = loaded?.parts.find((p) => p.n === n);
    if (!loaded || !found) throw notFound();
    const { count } = await body(c, PrintedByHand);

    await db.transaction(async (tx) => {
      // Locked like claimCopies does, so a plate cannot take the same copies meanwhile.
      const [part] = await tx.select().from(jobParts).where(eq(jobParts.id, found.id)).for("update");
      const [job] = await tx.select().from(jobs).where(eq(jobs.id, loaded.job.id)).for("share");
      if (!part || !job) throw notFound();
      if (part.rejectedAt) throw new HttpError(409, "This file was rejected, so its copies don't count.");
      if (job.state === "review") throw new HttpError(409, `${job.code} has not been approved yet, so no copies can be marked as printed.`);
      if (job.state !== "active") throw new HttpError(409, `${job.code} is ${job.state === "done" ? "done" : job.state === "withdrawn" ? "cancelled" : "rejected"}, so no copies can be marked as printed.`);
      const [held] = await tx
        .select({ n: sql<number>`count(*)`.mapWith(Number) })
        .from(plateObjects)
        .innerJoin(plates, eq(plates.id, plateObjects.plateId))
        .where(and(eq(plateObjects.partId, part.id), eq(plateObjects.extra, false), sql`${plates.status} in (${sql.join(HOLDING_PLATE_STATUSES.map((st) => sql`${st}`), sql`, `)})`));
      const free = Math.max(0, part.quantity - (held?.n ?? 0));
      if (count > free) {
        throw new HttpError(409, `Only ${free} ${free === 1 ? "copy is" : "copies are"} not on a plate yet, so at most ${free} can be marked as printed by hand.`, { count: `At most ${free}.` });
      }
      await tx.update(jobParts).set({ printedByHand: count }).where(eq(jobParts.id, part.id));
      // Done is worked out from the counts, so there is nothing more to store.
      await tx.update(jobs).set({ updatedAt: new Date() }).where(eq(jobs.id, job.id));
    });
    announce("jobs", "queue", "plates");
    return c.json(await viewJobByCode(loaded.job.code, who));
  })
  /**
   * An admin deletes a whole job for good: its files, and its copies on any plate. A plate left empty goes too;
   * one that holds other jobs' copies is changed (not yet printed ones go back to a draft). Not while a copy is on the printer.
   */
  .delete("/:code", async (c) => {
    const who = await viewer(c);
    if (who.role !== "admin") throw notFound();
    const loaded = await findJob(c.req.param("code"), who);
    if (!loaded) throw notFound();
    const { job } = loaded;
    const gone: string[] = [];
    const modelFiles = new Set<string>();
    await inTransaction(async (tx) => {
      // Locked, so a plate cannot take or send these copies meanwhile.
      const parts = await tx.select().from(jobParts).where(eq(jobParts.jobId, job.id)).for("update");
      const ids = parts.map((p) => p.id);
      if (ids.length) {
        const onPlates = await tx
          .selectDistinct({ id: plates.id, name: plates.name, status: plates.status })
          .from(plateObjects)
          .innerJoin(plates, eq(plates.id, plateObjects.plateId))
          .where(inArray(plateObjects.partId, ids));
        const busy = onPlates.find((p) => p.status === "sending" || p.status === "printing");
        if (busy) throw new HttpError(409, `${job.code} is printing on ${busy.name}. Stop it first.`);
        gone.push(...(await takeOffPlates(tx, ids)));
        // Pieces and wholes point at each other: let go of that first so neither blocks the delete.
        await tx.update(jobParts).set({ splitFrom: null }).where(inArray(jobParts.id, ids));
        for (const p of parts) for (const f of [p.modelPath, p.sourcePath, p.thumbPath]) if (f) modelFiles.add(f);
      }
      await tx.delete(jobs).where(eq(jobs.id, job.id));
    });
    // Files go after the commit; a file another part still uses stays.
    const keep = new Set<string>();
    for (const r of await db.select({ a: jobParts.modelPath, b: jobParts.sourcePath, t: jobParts.thumbPath }).from(jobParts)) for (const f of [r.a, r.b, r.t]) if (f) keep.add(f);
    for (const f of [...gone, ...[...modelFiles].filter((f) => !keep.has(f))]) removeStored(f);
    announce("jobs", "plates", "queue");
    return c.json({ ok: true });
  });
