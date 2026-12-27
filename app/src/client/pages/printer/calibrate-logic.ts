import { TESTS, defaultRange, rangeProblem, valueCount, type CalibrationInput, type CalibrationStatus, type CalibrationTest, type CalibrationView, type Range } from "@shared/calibration";
import { hexOfColourId } from "@shared/profile-colours";
import type { ProfileView, TrayView } from "@shared/profiles";
import { colourDistance, family } from "@shared/tray-match";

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

/** More than one nozzle among the trays (an H2C): the nozzle then follows the tray, as the send box does. */
export const twoNozzles = (trays: readonly Pick<TrayView, "extruder">[]) => new Set(trays.map((t) => t.extruder).filter((e) => e != null)).size >= 2;

/** The nozzle to print with: the tray's own on a two-nozzle printer, else the default. */
export function extruderFor(trays: readonly TrayView[], tray: number | null): number | null {
  if (tray == null || !twoNozzles(trays)) return null;
  return trays.find((t) => t.tray === tray)?.extruder ?? null;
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
export function calibrationInput(c: { test: CalibrationTest; profileId: string; colourId: string | null; range: Range | null; tray: number | null; extruder: number | null }): CalibrationInput {
  return { test: c.test, profileId: c.profileId, colourId: c.colourId, range: c.range, tray: c.tray, extruder: c.extruder };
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
