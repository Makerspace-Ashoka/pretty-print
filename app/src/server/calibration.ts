/**
 * Calibration prints: starting one on a printer, following it to the end, and saving the value an admin picks
 * into the filament profile (or its colour). The routes are in routes/calibration.ts; the tests, ranges and
 * shapes in shared/calibration.ts. The slicer builds each test (POST /calibrate); the printer's own Flow
 * Dynamics test (bambu-auto-pa) is not sliced at all.
 *
 * A run goes slicing → sending → printing → printed, then saved once a value is picked; failed from any step.
 * Only one is slicing or sending on a printer at a time (a database index enforces it).
 */
import { randomUUID } from "node:crypto";

import { and, desc, eq, inArray, type SQL } from "drizzle-orm";

import { readAutoPaResult, nozzleSizeOf, startAutoPa, supportsAutoPa } from "@server/bambu/calibrate";
import { getBambuLink, getLink, onPrinterState } from "@server/bambu/monitor";
import { uploadAndPrint } from "@server/bambu/send";
import { db } from "@server/db";
import { calibrations, printerProfiles, profileColours, users, type Printer, type User } from "@server/db/schema";
import { announce } from "@server/events";
import { HttpError, notFound } from "@server/http";
import { linkKindOf } from "@server/links/config";
import { profilesOf, type ColourRow, type ProfileRow } from "@server/profiles";
import { done as profilesChanged } from "@server/routes/profiles";
import { ownModelRequest } from "@server/calibration-request";
import { printerCanTake, sendGcode } from "@server/send-plate";
import { SlicerError, calibrateSlice, catalogue, resolveStock, slicePlate, sliceProgress, type SliceProgress } from "@server/slicer";
import { dataPath, removeStored, uploadPathOf } from "@server/storage";
import type { PrinterEngine } from "@shared/api";
import {
  TESTS,
  rangeProblem,
  taskNameOf,
  testsFor,
  type CalibrationInput,
  type CalibrationStatus,
  type CalibrationTest,
  type CalibrationValue,
  type CalibrationView,
  type OwnModel,
  type Range,
  type SlicerCalibrateRequest,
  type TestSpec,
} from "@shared/calibration";
import { machineFor, reportsNozzleOf, sameSize, sizesOf, slicedSizes } from "@shared/nozzle-sizes";
import { isToolchanger, nozzleCount, sendProblem } from "@shared/nozzles";
import { bedTypeOf } from "@shared/print-settings";
import { lookOf } from "@shared/printer-look";
import { colourLabel } from "@shared/profile-colours";

type Row = typeof calibrations.$inferSelect;

/** How long a run may wait for the printer to start it. */
const START_WAIT_MS = 10 * 60_000;
/** The printer states that mean a print is under way. */
const RUNNING = new Set(["PREPARE", "RUNNING", "PAUSE", "SLICING"]);

const engineOf = (p: Printer): PrinterEngine => (p.engine === "orca" ? "orca" : "bambu");

export { taskNameOf };

/** A setting as the profiles keep it: a string, or a list of strings. */
type Setting = string | string[];

/** Tell the pages a run changed. */
const changed = (...more: Array<"printers" | "history">) => announce("calibrations", ...more);

/** A short sentence for a person from whatever went wrong; details stay in the log. */
function words(error: unknown, fallback: string): string {
  if (error instanceof HttpError || error instanceof SlicerError) return error.message;
  const message = error instanceof Error ? error.message : "";
  // The printer links write their messages for people; anything long or path-like stays in the log only.
  return message && message.length <= 200 && !/[\\/]\w/.test(message) ? message : fallback;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

const jobOf = (id: string) => `calibration:${id}`;

const pickRange = (spec: TestSpec, range: Range | null): Range | null => (range && spec.range ? { start: range.start, end: range.end, step: spec.range.step ? range.step : null } : range);

async function loadViews(printer: Printer, where: SQL, limit: number): Promise<CalibrationView[]> {
  const rows = await db
    .select({ run: calibrations, profileName: printerProfiles.name, colourRowId: profileColours.id, colourName: profileColours.name, colourKey: profileColours.colourId, stops: profileColours.stops, userName: users.name })
    .from(calibrations)
    .innerJoin(printerProfiles, eq(printerProfiles.id, calibrations.profileId))
    .leftJoin(profileColours, eq(profileColours.id, calibrations.colourId))
    .innerJoin(users, eq(users.id, calibrations.createdBy))
    .where(where)
    .orderBy(desc(calibrations.createdAt))
    .limit(limit);
  return rows.map(
    (r): CalibrationView => ({
      id: r.run.id,
      test: r.run.test as CalibrationTest,
      printerCode: printer.code,
      profileId: r.run.profileId,
      profileName: r.profileName,
      colourId: r.colourRowId,
      colourName: r.colourKey ? colourLabel(r.colourKey, r.colourName, r.stops) : null,
      range: r.run.range,
      values: r.run.values,
      status: r.run.status as CalibrationStatus,
      error: r.run.error,
      chosen: r.run.chosen,
      modelName: r.run.modelName,
      createdBy: r.userName,
      createdAt: r.run.createdAt.toISOString(),
    }),
  );
}

/** The printer's last 20 runs, newest first. */
export const listCalibrations = (printer: Printer) => loadViews(printer, eq(calibrations.printerId, printer.id), 20);

export async function getCalibration(printer: Printer, id: string): Promise<CalibrationView> {
  const [view] = await loadViews(printer, and(eq(calibrations.id, id), eq(calibrations.printerId, printer.id))!, 1);
  if (!view) throw notFound();
  return view;
}

/** Where a run that is being sliced is up to, from the slicer. */
export async function calibrationProgress(printer: Printer, id: string): Promise<SliceProgress> {
  const view = await getCalibration(printer, id);
  const quiet: SliceProgress = { state: "unknown", ahead: null, percent: null, stage: null, queuedAt: null, startedAt: null };
  if (view.status !== "slicing") return quiet;
  return (await sliceProgress(jobOf(id)).catch(() => null)) ?? quiet;
}

// ---------------------------------------------------------------------------
// Starting
// ---------------------------------------------------------------------------

type Context = {
  run: Row;
  printer: Printer;
  spec: TestSpec;
  profile: ProfileRow;
  colour: ColourRow | null;
  tray: number | null;
  extruder: number | null;
  /** The size it is sliced for, when not the printer's own; null for the printer's. */
  nozzle: string | null;
  bedLevelling: boolean;
  timelapse: boolean;
  /** "own-model": the upload, checked to exist, and where it sits. */
  model: (OwnModel & { file: string }) | null;
};

/**
 * Check a calibration ask and begin it: the row is written (slicing, or sending for the printer's own test)
 * and the work goes on in the background. Answers the new run, or the HTTP error saying why not.
 */
export async function startCalibration(printer: Printer, user: User, input: CalibrationInput): Promise<CalibrationView> {
  const spec = testsFor(engineOf(printer)).find((t) => t.id === input.test);
  if (!spec) throw new HttpError(400, `The ${printer.name} can't run that test.`);
  const range = pickRange(spec, input.range);
  const problem = rangeProblem(spec.id, range);
  if (problem) throw new HttpError(400, problem, { range: problem });

  // The profile must be one of this printer's own, the colour (its row id) one of that profile's.
  const profile = (await profilesOf(printer.filamentGroup, "filament")).find((p) => p.id === input.profileId);
  if (!profile) throw notFound();
  const colour = input.colourId ? (profile.colours.find((c) => c.id === input.colourId) ?? null) : null;
  if (input.colourId && !colour) throw notFound();

  if (spec.id === "bambu-auto-pa" && !supportsAutoPa(printer.model)) {
    throw new HttpError(501, `The ${printer.name} runs this test from a file Pretty Print can't build yet. Use the pressure advance pattern instead.`);
  }
  // An own model: the upload must be on the models volume.
  let model: Context["model"] = null;
  if (spec.id === "own-model") {
    if (!input.model) throw new HttpError(400, "Choose a model to print.");
    const file = uploadPathOf(input.model.upload);
    if (!file) throw new HttpError(400, "That model is no longer there. Upload it again.");
    model = { ...input.model, file };
  } else if (input.model) {
    throw new HttpError(400, "Only the upload a model test takes a model.");
  }
  const link = printerCanTake(printer, { calibration: true });
  const nozzle = await nozzleSizeFor(printer, input.nozzle);

  // Where it prints: a Bambu's tray and nozzle, checked as a send is; a toolchanger's toolhead; nothing for the rest.
  const view = { ...printer, look: printer.look ?? lookOf(printer.brand, printer.model), link: linkKindOf(printer) };
  const count = nozzleCount(view, link.state);
  const tray = printer.link === "bambu" ? input.tray : null;
  let extruder: number | null = count >= 2 ? input.extruder : null;
  if (extruder !== null && extruder >= count) throw new HttpError(400, `The ${printer.name} has no nozzle ${extruder + 1}.`);
  if (printer.link === "bambu" && count >= 2 && tray !== null) {
    // The nozzle that spool feeds wins, as it does when a plate is sent.
    const spool = link.state.trays.find((t) => t.index === tray);
    if (spool) extruder = spool.extruder;
  }
  if (printer.link === "bambu" || isToolchanger(view, link.state)) {
    const trouble = sendProblem(view, { extruder, material: profile.filamentType, nozzle }, printer.link === "bambu" ? tray : null, link.state);
    if (trouble) throw new HttpError(409, trouble);
  }

  // A run that never reported its end must not outlive the printer being free again.
  await db
    .update(calibrations)
    .set({ status: "failed", error: "Lost track of this print." })
    .where(and(eq(calibrations.printerId, printer.id), inArray(calibrations.status, ["sending", "printing"])));
  let run: Row;
  try {
    [run] = (await db
      .insert(calibrations)
      .values({ printerId: printer.id, profileId: profile.id, colourId: colour?.id ?? null, test: spec.id, range, status: spec.sliced ? "slicing" : "sending", modelName: model?.name ?? null, createdBy: user.id })
      .returning()) as [Row];
  } catch (error) {
    // The one-at-a-time index: another run on this printer is still being made.
    const code = (error as { code?: string; cause?: { code?: string } }).code ?? (error as { cause?: { code?: string } }).cause?.code;
    if (code === "23505") throw new HttpError(409, `A calibration is already being made for the ${printer.name}. Wait for it to start printing.`);
    throw error;
  }
  changed();
  void makeAndSend({ run, printer, spec, profile, colour, tray, extruder, nozzle, bedLevelling: input.bedLevelling ?? true, timelapse: input.timelapse ?? false, model });
  return getCalibration(printer, run.id);
}

/**
 * The nozzle size asked for, checked: null for the printer's own. Another must be one the printer is set up for;
 * one that reports its nozzles (an H2C, with sizes in its rack) may take any the slicer has a preset for, and the
 * send then checks what is on.
 */
async function nozzleSizeFor(printer: Printer, wanted: string | null | undefined): Promise<string | null> {
  if (wanted == null || sameSize(wanted, printer.nozzle)) return null;
  if (sizesOf(printer).some((s) => sameSize(s, wanted))) return String(Number(wanted));
  const offered = reportsNozzleOf(printer) ? ((await catalogue().catch(() => [])).find((e) => e.engine === printer.engine && e.model === printer.model)?.nozzles ?? []) : [];
  if (!offered.some((n) => sameSize(n.nozzle, wanted))) throw new HttpError(400, `The ${printer.name} has no ${Number(wanted)} mm nozzle set up.`);
  return String(Number(wanted));
}

/** Mark a run failed with words for people. Only a run still under way is touched. */
async function fail(id: string, message: string) {
  await db
    .update(calibrations)
    .set({ status: "failed", error: message, outputPath: null })
    .where(and(eq(calibrations.id, id), inArray(calibrations.status, ["slicing", "sending", "printing"])));
  changed();
}

/** Delete a run's sliced file once the print no longer needs it. */
async function forgetFile(id: string) {
  const [row] = await db.select({ path: calibrations.outputPath }).from(calibrations).where(eq(calibrations.id, id)).limit(1);
  if (row?.path) removeStored(row.path);
  await db.update(calibrations).set({ outputPath: null }).where(eq(calibrations.id, id));
}

/** The values the slicer printed, trimmed to what a page can show; anything odd is dropped. */
function cleanValues(list: unknown): CalibrationValue[] {
  if (!Array.isArray(list)) return [];
  const out: CalibrationValue[] = [];
  for (const v of list.slice(0, 400)) {
    if (typeof v !== "object" || v === null) continue;
    const { label, value, where } = v as Record<string, unknown>;
    if (typeof label !== "string" || typeof where !== "string" || typeof value !== "number" || !Number.isFinite(value)) continue;
    out.push({ label: label.slice(0, 60), value, where: where.slice(0, 120) });
  }
  return out;
}

/** The profile's settings with the colour's on top: what the print is sliced with. */
const settingsOf = (profile: ProfileRow, colour: ColourRow | null): Record<string, Setting> => ({ ...profile.overrides, ...(colour?.overrides ?? {}) });

const first = (v: unknown) => (Array.isArray(v) ? v[0] : v);

/** Slice (or start the printer's own test), send, then hand over to the tracker. Never throws. */
async function makeAndSend(ctx: Context) {
  const { run, printer, spec, profile, colour, tray, extruder, nozzle } = ctx;
  let output: string | null = null;
  try {
    if (!spec.sliced) return await startOwnTest(ctx);

    // The process: the printer's default one; the slicer needs just the preset's name.
    const processes = await profilesOf(printer.processGroup, "process");
    let process = (processes.find((p) => p.isDefault) ?? processes[0])?.base ?? printer.defaultProcess;
    // Another nozzle size: that size's machine preset and its default process, from the slicer's catalogue.
    let machine = printer.machinePreset;
    if (nozzle) {
      const entry = (await catalogue()).find((e) => e.engine === engineOf(printer) && e.model === printer.model);
      const other = machineFor(printer, nozzle, entry?.nozzles ?? []);
      if (!other) throw new SlicerError(`There is no profile for a ${Number(nozzle)} mm nozzle on the ${printer.name}.`);
      machine = other.machine;
      if (other.other) process = other.defaultProcess;
    }
    // Mixed sizes on the printer (and a size from an H2C's rack on its right nozzle): the slicer is told each one.
    const nozzles = slicedSizes(printer.link === "bambu" ? getLink(printer.id)?.state : undefined, nozzle, extruder);
    const output0 = `plates/calib-${randomUUID()}.3mf`;
    const common = {
      machine,
      machineOverrides: printer.machineOverrides,
      engine: engineOf(printer),
      process,
      filamentOverrides: settingsOf(profile, colour),
      extruder,
      ...(nozzles ? { nozzles } : {}),
      bedType: bedTypeOf(printer.bedType),
      output: output0,
      job: jobOf(run.id),
    };
    let result: { output: string; grams: number; values?: unknown };
    if (spec.id === "own-model") {
      if (!ctx.model) throw new SlicerError("There is no model to print.");
      result = await slicePlate(ownModelRequest(ctx.model, profile.base, common));
    } else {
      const request: SlicerCalibrateRequest = { test: spec.id as SlicerCalibrateRequest["test"], range: run.range, filament: profile.base, ...common };
      result = await calibrateSlice(request);
    }
    output = result.output;
    const values = cleanValues(result.values);
    // A test print holds no values: it is only looked over.
    if (values.length === 0 && spec.kind === "calibration") throw new SlicerError("The slicer did not say which values it printed.");
    const [moved] = await db
      .update(calibrations)
      .set({ values, outputPath: output, status: "sending", grams: Number.isFinite(result.grams) && result.grams > 0 ? result.grams : null })
      .where(and(eq(calibrations.id, run.id), eq(calibrations.status, "slicing")))
      .returning({ id: calibrations.id });
    if (!moved) {
      removeStored(output);
      return;
    }
    changed();

    // Sliced: the printer must still be free, as it was a while ago.
    const live = printerCanTake(printer, { calibration: true });
    const taskName = taskNameOf(spec.id);
    if (live.kind === "bambu") {
      await uploadAndPrint(live, {
        host: printer.host ?? "",
        accessCode: printer.accessCode ?? "",
        localFile: dataPath(output),
        taskName,
        bedType: bedTypeOf(printer.bedType),
        // Its own levelling is welcome; its own flow calibration would change what the test measures.
        bedLevelling: ctx.bedLevelling,
        flowCali: false,
        timelapse: ctx.timelapse,
        amsTray: tray,
        trays: [tray],
      });
    } else {
      await sendGcode(live, output, taskName, null);
    }
    watch({ runId: run.id, printerId: printer.id, test: spec.id, taskName, nozzle: null, tray: null, seen: false });
  } catch (error) {
    console.error(`[calibration] ${run.id} (${spec.id}) failed:`, error instanceof SlicerError ? `${error.message} ${error.detail ?? ""}` : error);
    if (output) removeStored(output);
    await fail(run.id, words(error, error instanceof SlicerError ? "Slicing stopped unexpectedly." : "Sending failed."));
  }
}

/** The printer's own Flow Dynamics test (X1 series and A1): every number comes from the profile, none from the request. */
async function startOwnTest(ctx: Context) {
  const { run, printer, profile, colour, tray, extruder } = ctx;
  const link = printerCanTake(printer, { calibration: true });
  if (link.kind !== "bambu") throw new HttpError(409, "Only a Bambu printer runs this test.");
  const nozzle = nozzleSizeOf(ctx.nozzle ?? printer.nozzle);
  if (!nozzle) throw new HttpError(409, "The printer's own test does not take that nozzle size.");
  const stock = await resolveStock(profile.base, engineOf(printer), printer.vendor)
    .then((r) => r.values)
    .catch((error) => {
      throw new HttpError(502, error instanceof SlicerError ? error.message : "Could not read that profile.");
    });
  const merged: Record<string, unknown> = { ...stock, ...settingsOf(profile, colour) };
  const bedKey = { "Textured PEI Plate": "textured_plate_temp", "Cool Plate": "cool_plate_temp", "Engineering Plate": "eng_plate_temp", "High Temp Plate": "hot_plate_temp" }[bedTypeOf(printer.bedType)];
  const nozzleTemp = Number(first(merged.nozzle_temperature));
  const bedTemp = Number(first(merged[bedKey]));
  const maxFlow = Number(first(merged.filament_max_volumetric_speed));
  const filamentId = String(first(merged.filament_id) ?? profile.filamentId ?? "");
  if (![nozzleTemp, bedTemp, maxFlow].every((n) => Number.isFinite(n) && n >= 0) || !/^[A-Za-z0-9_-]{1,32}$/.test(filamentId)) {
    throw new HttpError(409, "That profile is missing a temperature, a flow limit or its filament id, so the printer can't test it.");
  }
  const settingId = String(first(merged.setting_id) ?? "");
  const where = tray ?? 254;
  await startAutoPa(link, {
    tray: where,
    extruder: extruder ?? 0,
    nozzleDiameter: nozzle,
    nozzleTemp,
    bedTemp,
    maxVolumetricSpeed: maxFlow,
    filamentId,
    settingId: /^[A-Za-z0-9_-]{0,32}$/.test(settingId) ? settingId : "",
  });
  watch({ runId: run.id, printerId: printer.id, test: "bambu-auto-pa", taskName: null, nozzle, tray: where, seen: false });
}

// ---------------------------------------------------------------------------
// Following the print
// ---------------------------------------------------------------------------

type Watch = {
  runId: string;
  printerId: string;
  test: CalibrationTest;
  /** What the printer reports as the job; null for the printer's own test, whose job name is its own. */
  taskName: string | null;
  /** For the printer's own test: where to read the result. */
  nozzle: string | null;
  tray: number | null;
  /** The print was seen running: only after that can a finished report be believed (it may be the last print's). */
  seen: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

/** The run being followed on each printer. */
const watching = new Map<string, Watch>();

function watch(w: Watch) {
  const old = watching.get(w.printerId);
  if (old?.timer) clearTimeout(old.timer);
  // A run that never starts is not left "sending" for good.
  if (!w.seen) {
    w.timer = setTimeout(() => {
      if (watching.get(w.printerId) === w) watching.delete(w.printerId);
      void fail(w.runId, "The printer did not start the print.");
    }, START_WAIT_MS);
    w.timer.unref?.();
  }
  watching.set(w.printerId, w);
}

/**
 * What a printer's report says about the run being followed: it started ("printing"), ended well ("printed"),
 * or ended badly ("failed"); null when it changes nothing. Pure, so it can be tried without a printer.
 */
export function stepOf(w: Pick<Watch, "taskName" | "seen">, state: { gcodeState: string | null; subtask: string | null }): "printing" | "printed" | "failed" | null {
  const g = state.gcodeState;
  if (!g) return null;
  const mine = w.taskName === null || state.subtask === w.taskName;
  if (RUNNING.has(g)) return mine && !w.seen ? "printing" : null;
  if (!w.seen) return null;
  if (g === "FINISH") return mine ? "printed" : null;
  if (g === "FAILED") return mine ? "failed" : null;
  // Idle in the middle of our print: it was stopped on the printer (the printer's own test just ends).
  if (g === "IDLE") return w.taskName === null ? "printed" : "failed";
  return null;
}

async function finish(w: Watch, step: "printed" | "failed", error: string | null) {
  watching.delete(w.printerId);
  if (w.timer) clearTimeout(w.timer);
  let values: CalibrationValue[] | undefined;
  if (step === "printed" && w.test === "bambu-auto-pa") {
    // Give the printer a moment to store its result, then ask for it.
    await new Promise((r) => setTimeout(r, 2_000));
    const link = getBambuLink(w.printerId);
    const k = link && w.nozzle && w.tray !== null ? await readAutoPaResult(link, w.nozzle, w.tray).catch(() => null) : null;
    if (k === null) {
      await db.update(calibrations).set({ status: "failed", error: "The printer finished but did not report a result." }).where(and(eq(calibrations.id, w.runId), inArray(calibrations.status, ["sending", "printing"])));
      changed("history");
      return;
    }
    values = [{ label: `K ${k.toFixed(3)}`, value: k, where: "Measured by the printer" }];
  }
  await forgetFile(w.runId);
  await db
    .update(calibrations)
    .set({ status: step, error: step === "failed" ? (error ?? "The print was stopped on the printer.") : null, ...(values ? { values } : {}) })
    .where(and(eq(calibrations.id, w.runId), inArray(calibrations.status, ["sending", "printing"])));
  changed("history");
  console.log(`[calibration] ${w.runId}: ${step}`);
}

/**
 * Follows the printers' reports (the same stream the plate tracker reads) and moves the run being followed
 * along. At start, runs the last server left half-made are settled: one still slicing is lost, and so is the
 * printer's own test (nothing remembers its tray); a sliced print goes on being followed.
 */
export async function startCalibrationTracker() {
  try {
    await db.update(calibrations).set({ status: "failed", error: "The server restarted while this was being made." }).where(eq(calibrations.status, "slicing"));
    const open = await db.select().from(calibrations).where(inArray(calibrations.status, ["sending", "printing"]));
    for (const run of open) {
      const test = run.test as CalibrationTest;
      if (!TESTS[test]?.sliced) {
        await db.update(calibrations).set({ status: "failed", error: "The server restarted while this was running." }).where(eq(calibrations.id, run.id));
        continue;
      }
      watch({ runId: run.id, printerId: run.printerId, test, taskName: taskNameOf(test), nozzle: null, tray: null, seen: run.status === "printing" });
    }
  } catch (error) {
    console.error("[calibration] could not pick up the runs left over:", error);
  }

  const queue = new Map<string, Promise<void>>();
  onPrinterState((printerId, state) => {
    const w = watching.get(printerId);
    if (!w || state.connection !== "online") return;
    const step = stepOf(w, state);
    if (!step) return;
    // One update at a time per printer, in report order.
    const next = (queue.get(printerId) ?? Promise.resolve())
      .then(async () => {
        if (watching.get(printerId) !== w) return;
        if (step === "printing") {
          w.seen = true;
          if (w.timer) clearTimeout(w.timer);
          await db.update(calibrations).set({ status: "printing" }).where(and(eq(calibrations.id, w.runId), eq(calibrations.status, "sending")));
          changed();
        } else {
          await finish(w, step, step === "failed" ? (state.printError ? "The printer stopped the print with an error." : "The print was stopped on the printer.") : null);
        }
      })
      .catch((error) => console.error(`[calibration] printer ${printerId}:`, error));
    queue.set(printerId, next);
  });
}

// ---------------------------------------------------------------------------
// Saving the result
// ---------------------------------------------------------------------------

/** A value as a profile keeps it: the test's digits, no trailing zeros ("0.04", "215"). */
export function formatValue(test: CalibrationTest, value: number): string {
  const digits = TESTS[test].range?.decimals ?? (test === "bambu-auto-pa" ? 3 : 4);
  return String(Number(value.toFixed(digits)));
}

/**
 * Save one of a printed run's values into the filament profile it was made for (or its colour's settings),
 * the way editing the profile would. Answers the run, or the HTTP error saying why not.
 */
export async function saveCalibrationResult(printer: Printer, id: string, index: number): Promise<CalibrationView> {
  const [run] = await db.select().from(calibrations).where(and(eq(calibrations.id, id), eq(calibrations.printerId, printer.id))).limit(1);
  if (!run) throw notFound();
  const spec = TESTS[run.test as CalibrationTest];
  if (!spec?.saves) throw new HttpError(409, "This test only shows a result. Nothing is saved.");
  if (run.status !== "printed" && run.status !== "saved") throw new HttpError(409, "Pick a value once it has printed.");
  const picked = Number.isInteger(index) ? run.values[index] : undefined;
  if (!picked || !Number.isFinite(picked.value)) throw new HttpError(400, "That is not one of this print's values.");

  const profile = (await profilesOf(printer.filamentGroup, "filament")).find((p) => p.id === run.profileId);
  if (!profile) throw notFound();
  const colour = run.colourId ? (profile.colours.find((c) => c.id === run.colourId) ?? null) : null;
  if (run.colourId && !colour) throw notFound();

  const key = spec.saves;
  const text = formatValue(spec.id, picked.value);
  // A list when the profile (or its stock preset) keeps this setting as one, the same length.
  let held: Setting | undefined = (colour ? colour.overrides : profile.overrides)[key] ?? profile.overrides[key];
  if (held === undefined) {
    held = await resolveStock(profile.base, engineOf(printer), printer.vendor)
      .then((r) => r.values[key])
      .catch((error) => {
        throw new HttpError(502, error instanceof SlicerError ? error.message : "Could not read that profile.");
      });
  }
  const next: Setting = Array.isArray(held) ? Array.from({ length: Math.max(1, held.length) }, () => text) : text;

  await db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(calibrations)
      .set({ status: "saved", chosen: picked.value })
      .where(and(eq(calibrations.id, run.id), inArray(calibrations.status, ["printed", "saved"])))
      .returning({ id: calibrations.id });
    if (!claimed) throw new HttpError(409, "This run changed a moment ago. Open it again.");
    if (colour) await tx.update(profileColours).set({ overrides: { ...colour.overrides, [key]: next } }).where(eq(profileColours.id, colour.id));
    else await tx.update(printerProfiles).set({ overrides: { ...profile.overrides, [key]: next } }).where(eq(printerProfiles.id, profile.id));
  });
  // The same follow-ups as editing the profile: caches, filament choices, pages.
  await profilesChanged();
  changed();
  return getCalibration(printer, run.id);
}
