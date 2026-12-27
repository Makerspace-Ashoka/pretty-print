import { TESTS, defaultRange, rangeProblem, valueCount, type CalibrationInput, type CalibrationStatus, type CalibrationTest, type CalibrationView, type OwnModel, type Range } from "@shared/calibration";
import { hexOfColourId } from "@shared/profile-colours";
import type { ProfileView, TrayView } from "@shared/profiles";
import { colourDistance, family } from "@shared/tray-match";

import type { Trouble } from "../plate-builder/layout";

/*
 * The calibration box's choices, worked out without React: which loaded spool
 * to start on, which nozzle that means, the range as typed, and what a run in
 * the list can still do. Pure, so it can be tested.
 */

/** The test the box starts on. */
export const FIRST_TEST: CalibrationTest = "flow-yolo";

/** A tray holds something this profile can print: an empty one, or another material, can't. */
export function trayBlock(tray: Pick<TrayView, "type">, profile: Pick<ProfileView, "filamentType"> | null): string | null {
  if (!tray.type) return "Empty.";
  const want = profile?.filamentType ? family(profile.filamentType) : null;
  if (want && family(tray.type) !== want) return `Holds ${family(tray.type)}. This profile is ${want}.`;
  return null;
}

/**
 * The loaded spool to start on for a profile and colour: the tray the server
 * matched to that very profile and colour; then one matched to the profile in
 * any colour; then the nearest colour of the same material. Null when none
 * fits (the printer's own default is used).
 */
export function defaultTray(trays: readonly TrayView[], profile: (Pick<ProfileView, "id" | "filamentType"> & { colours: Pick<ProfileView["colours"][number], "id" | "colourId">[] }) | null, colourId: string | null): number | null {
  if (!profile) return null;
  const usable = trays.filter((t) => !trayBlock(t, profile));
  // The input names a colour by its row (profile_colours.id); a tray's match by the colour itself ("red", "#1A2B3C").
  const colourRow = colourId ? profile.colours.find((c) => c.id === colourId) : undefined;
  const want = colourRow?.colourId ?? null;
  const exact = usable.find((t) => t.match?.profileId === profile.id && t.match.colourId === want);
  if (exact) return exact.tray;
  const hex = hexOfColourId(want);
  const nearest = (list: TrayView[]) =>
    list.map((t) => ({ t, d: hex && t.colourHex ? colourDistance(t.colourHex, hex) : 999 })).sort((a, b) => a.d - b.d)[0]?.t.tray ?? null;
  const same = usable.filter((t) => t.match?.profileId === profile.id);
  if (same.length) return nearest(same);
  return nearest(usable);
}

/** The range boxes as typed. */
export type RangeText = { start: string; end: string; step: string };

/** A test's starting range for a material, as text for the boxes; empty for a test with none. */
export function rangeText(test: CalibrationTest, material: string | null | undefined): RangeText {
  const r = defaultRange(test, material);
  const spec = TESTS[test].range;
  const show = (n: number | null) => (n == null ? "" : String(spec ? Number(n.toFixed(spec.decimals)) : n));
  return r ? { start: show(r.start), end: show(r.end), step: show(r.step) } : { start: "", end: "", step: "" };
}

/** A blank box is no number, not 0. */
const num = (text: string) => (text.trim() === "" ? Number.NaN : Number(text.trim()));

/** The range to send, from what was typed: null for a test with none. */
export function parseRange(test: CalibrationTest, text: RangeText): Range | null {
  const spec = TESTS[test].range;
  if (!spec) return null;
  return { start: num(text.start), end: num(text.end), step: spec.step ? num(text.step) : null };
}

/** "21 steps", or null when the count isn't known (a bad range, or values spread over the height). */
export function stepWords(test: CalibrationTest, range: Range | null): string | null {
  if (!range || rangeProblem(test, range)) return null;
  const n = valueCount(test, range);
  return n > 0 ? `${n} steps` : null;
}

/** Exactly what the server takes, and nothing more. */
export function calibrationInput(c: {
  test: CalibrationTest;
  profileId: string;
  colourId: string | null;
  range: Range | null;
  tray: number | null;
  extruder: number | null;
  nozzle?: string | null;
  bedLevelling?: boolean;
  timelapse?: boolean;
  /** "own-model": the upload and how it stands on the bed. Left out for every other test. */
  model?: OwnModel | null;
}): CalibrationInput {
  return {
    test: c.test,
    profileId: c.profileId,
    colourId: c.colourId,
    range: c.range,
    tray: c.tray,
    extruder: c.extruder,
    nozzle: c.nozzle ?? null,
    ...(c.bedLevelling === undefined ? {} : { bedLevelling: c.bedLevelling }),
    ...(c.timelapse === undefined ? {} : { timelapse: c.timelapse }),
    ...(c.test === "own-model" ? { model: c.model ? { upload: c.model.upload, name: c.model.name, matrix: [...c.model.matrix] } : null } : {}),
  };
}

/** Where an uploaded model stands on the bed, as the 3D view reports it. */
export type OwnPlacement = {
  /** The upload it is for. */
  upload: string;
  /** matrixOf(placed.transform): the raw mesh onto the plate, for the slicer. */
  matrix: number[];
  /** What stops it printing there, if anything. */
  trouble: Trouble | null;
  /** The nozzles that reach all of it (plateReach); null when any can. */
  reach: number[] | null;
  /** Its size on the bed, mm. */
  size: readonly number[];
};

/** The model to send for "own-model": once it is up, placed, and fits. */
export function ownModelOf(upload: { id: string; name: string } | null, placement: OwnPlacement | null): OwnModel | null {
  if (!upload || !placement || placement.upload !== upload.id || placement.trouble) return null;
  return { upload: upload.id, name: upload.name, matrix: placement.matrix };
}

/** Why an uploaded model can't print where it stands, in one line; null when it can. */
export function fitWords(trouble: Trouble | null, printer: string): string | null {
  if (trouble === "tall") return `Too tall for the ${printer}. Lay it on another face or scale it down.`;
  if (trouble === "off") return "It doesn't fit on the bed there. Move it, turn it or scale it down.";
  return null;
}

/** Still on its way: the list looks again every few seconds while one is. */
export const LIVE_RUN = new Set<CalibrationStatus>(["slicing", "sending", "printing"]);
export const anyLive = (runs: readonly Pick<CalibrationView, "status">[] | undefined) => Boolean(runs?.some((r) => LIVE_RUN.has(r.status)));

/** What a run in the list offers: a result to pick and save, values to look at, what to check on a test print, or nothing yet. */
export function runAction(run: Pick<CalibrationView, "status" | "test" | "values">): "pick" | "reference" | "check" | null {
  if (run.status !== "printed" && run.status !== "saved") return null;
  if (TESTS[run.test].kind === "print") return "check";
  if (run.values.length === 0) return null;
  if (run.status === "saved") return null;
  return TESTS[run.test].saves ? "pick" : "reference";
}

/** The words for a saved run's value: its own label when one of its values matches, else the number. */
export function chosenWords(run: Pick<CalibrationView, "chosen" | "values">): string | null {
  if (run.chosen == null) return null;
  return run.values.find((v) => Math.abs(v.value - run.chosen!) < 1e-9)?.label ?? String(run.chosen);
}
