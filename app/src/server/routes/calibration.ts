import { eq } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { z } from "zod";

import { db } from "@server/db";
import { printers, type Printer } from "@server/db/schema";
import { calibrationProgress, listCalibrations, saveCalibrationResult, startCalibration } from "@server/calibration";
import { HttpError, adminOnly, body, notFound, uuidParam, viewer } from "@server/http";
import { normaliseCode } from "@server/ids";
import { CALIBRATION_TESTS, type CalibrationInput, type CalibrationResultInput } from "@shared/calibration";

/** Range numbers: finite, and within bounds far wider than any test's own (the test's limits are checked after). */
const Num = z.number().finite().min(-1000).max(100_000);

const StartInput = z
  .object({
    test: z.enum(CALIBRATION_TESTS),
    profileId: z.string().uuid(),
    colourId: z.string().uuid().nullable(),
    range: z.object({ start: Num, end: Num, step: Num.nullable() }).strict().nullable(),
    tray: z.number().int().min(0).max(255).nullable(),
    extruder: z.number().int().min(0).max(15).nullable(),
    nozzle: z.string().regex(/^\d{1,2}(\.\d{1,3})?$/).nullable().optional(),
    bedLevelling: z.boolean().optional(),
    timelapse: z.boolean().optional(),
    model: z
      .object({ upload: z.string().uuid(), name: z.string().min(1).max(200), matrix: z.array(z.number().finite()).length(16) })
      .strict()
      .nullable()
      .optional(),
  })
  .strict() satisfies z.ZodType<CalibrationInput, unknown>;

const ResultInput = z.object({ index: z.number().int().min(0).max(10_000) }).strict() satisfies z.ZodType<CalibrationResultInput, unknown>;

/** The printer in the address, or 404: one that does not exist or was removed is not here. */
async function printerOf(c: Context): Promise<Printer> {
  const [printer] = await db.select().from(printers).where(eq(printers.code, normaliseCode(c.req.param("code") ?? ""))).limit(1);
  if (!printer || printer.archivedAt) throw notFound();
  return printer;
}

/**
 * A printer's calibration prints, mounted at /api/printers/:code/calibrations. Admins only: everyone else
 * gets 404, as on the rest of the printer's page.
 */
export const calibrationRoutes = new Hono()
  .use(adminOnly)

  .get("/", async (c) => c.json(await listCalibrations(await printerOf(c))))

  .post("/", async (c) => {
    const printer = await printerOf(c);
    const user = await viewer(c);
    const input = await body(c, StartInput);
    if (input.test === "own-model" && !input.model) throw new HttpError(400, "Choose a model to print.");
    if (input.test !== "own-model" && input.model) throw new HttpError(400, "Only the upload a model test takes a model.");
    return c.json(await startCalibration(printer, user, input), 202);
  })

  .get("/:id/progress", async (c) => {
    const printer = await printerOf(c);
    return c.json(await calibrationProgress(printer, uuidParam(c)));
  })

  .post("/:id/result", async (c) => {
    const printer = await printerOf(c);
    const id = uuidParam(c);
    const input = await body(c, ResultInput);
    return c.json(await saveCalibrationResult(printer, id, input.index));
  });
