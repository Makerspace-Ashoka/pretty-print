/**
 * Calibration prints: the tests a printer's page offers, their ranges, and
 * the shapes the page, the server and the slicer pass between them.
 *
 * Neither slicer's CLI has a calibration mode. The slicer service builds each
 * test from the models Bambu Studio and Orca ship (resources/calib), varying
 * a setting per object, per layer (custom G-code) or per height band (layer
 * ranges), then slices it as any plate. Test prints (Benchy, the cubes) are
 * models the slicers ship too, sliced with the profile and nothing changed. It answers the values it printed, in
 * order, so what the page offers to pick is always what is on the bed.
 */

import type { PrinterEngine } from "@shared/api";

export const CALIBRATION_TESTS = [
  "flow-yolo",
  "flow-yolo-fine",
  "pa-pattern",
  "temp-tower",
  "max-flow",
  "retraction",
  "vfa",
  "input-shaping",
  "cornering",
  "bambu-auto-pa",
  "print-cube",
  "print-benchy",
  "print-voron-cube",
  "print-ksr",
  "print-stringing",
  "print-tolerance",
  "print-calicat",
  "print-bunny",
  "own-model",
] as const;
export type CalibrationTest = (typeof CALIBRATION_TESTS)[number];

/** Which printers a test is for: every one, Bambu Lab printers only, or the others (sliced with Orca) only. */
type Reach = "all" | "bambu" | "orca";

/** A range field: start, end and (for most) step. */
export type RangeSpec = {
  unit: string;
  /** Digits after the point the field takes. */
  decimals: number;
  min: number;
  max: number;
  /** Has a step field; without one, the values are spread evenly over the model's height. */
  step: boolean;
  /** Smallest step allowed, so a range can not ask for thousands of values. */
  minStep?: number;
  /** Most values one print may hold. */
  maxValues: number;
};

export type TestSpec = {
  id: CalibrationTest;
  /** calibration: a value to find; print: a model the slicers ship, printed as it is with the profile, to look over. */
  kind: "calibration" | "print";
  name: string;
  /** A few words under its name in the picker's menu. */
  short: string;
  /** One line under the picker once it is chosen. */
  blurb: string;
  /** What to look for once it has printed, shown with the result picker (or on its own, for a test print). */
  lookFor: string;
  reach: Reach;
  /** Null: nothing to choose before sending (YOLO flow, the printer's own test). */
  range: RangeSpec | null;
  /**
   * The filament setting the chosen value is saved to, or null when the result is only shown
   * (VFA, input shaping and cornering are printer or process matters, not the filament's).
   */
  saves: string | null;
  /** Needs the slicer (false: the printer runs it itself). */
  sliced: boolean;
};

export const TESTS: Record<CalibrationTest, TestSpec> = {
  "flow-yolo": {
    id: "flow-yolo",
    short: "Start here",
    kind: "calibration",
    name: "Flow rate, YOLO",
    blurb: "Orca's YOLO test: eleven blocks from −0.05 to +0.05 on the saved flow ratio. Start here.",
    lookFor: "The block whose top is smoothest, with no gaps between lines and no ridges. Its offset is on it.",
    reach: "all",
    range: null,
    saves: "filament_flow_ratio",
    sliced: true,
  },
  "flow-yolo-fine": {
    id: "flow-yolo-fine",
    short: "After the first flow test",
    kind: "calibration",
    name: "Flow rate, YOLO perfectionist",
    blurb: "Sixteen blocks 0.005 apart, −0.04 to +0.035. Run it after the first one is saved.",
    lookFor: "The block whose top is smoothest. Its offset is on it.",
    reach: "all",
    range: null,
    saves: "filament_flow_ratio",
    sliced: true,
  },
  "pa-pattern": {
    id: "pa-pattern",
    short: "Sharpest corner",
    kind: "calibration",
    name: "Pressure advance pattern",
    blurb: "Orca's PA pattern: a row of chevrons, each printed with the next pressure advance value.",
    lookFor: "The chevron with the sharpest corner, with no bulge and no gap at the tip. Count from the left; every other one has its value written above it.",
    reach: "all",
    range: { unit: "", decimals: 4, min: 0, max: 2, step: true, minStep: 0.001, maxValues: 50 },
    saves: "pressure_advance",
    sliced: true,
  },
  "temp-tower": {
    id: "temp-tower",
    short: "Best temperature",
    kind: "calibration",
    name: "Temperature tower",
    blurb: "One block for every 5 °C, hottest at the bottom.",
    lookFor: "The block with the cleanest overhangs and bridges and the least stringing. Its temperature is on it.",
    reach: "all",
    // The model's blocks are 5 °C apart and say so on their sides: the step is not a choice.
    range: { unit: "°C", decimals: 0, min: 180, max: 350, step: false, maxValues: 40 },
    saves: "nozzle_temperature",
    sliced: true,
  },
  "max-flow": {
    id: "max-flow",
    short: "Fastest the hotend can melt",
    kind: "calibration",
    name: "Max volumetric speed",
    blurb: "A vase whose flow rises every millimetre until the hotend can't keep up.",
    lookFor: "The height where the walls first turn rough or thin. Measure it from the bed.",
    reach: "all",
    range: { unit: "mm³/s", decimals: 1, min: 1, max: 80, step: true, minStep: 0.1, maxValues: 200 },
    saves: "filament_max_volumetric_speed",
    sliced: true,
  },
  retraction: {
    id: "retraction",
    short: "Stops stringing",
    kind: "calibration",
    name: "Retraction tower",
    blurb: "Two pillars whose retraction grows every millimetre.",
    lookFor: "The lowest height where the strings between the pillars stop. Measure it from the bed.",
    reach: "all",
    range: { unit: "mm", decimals: 2, min: 0, max: 10, step: true, minStep: 0.05, maxValues: 200 },
    saves: "filament_retraction_length",
    sliced: true,
  },
  vfa: {
    id: "vfa",
    short: "Speeds that ripple",
    kind: "calibration",
    name: "VFA speed test",
    blurb: "A tower printed faster every 5 mm, for the fine vertical ripples some speeds make.",
    lookFor: "The bands with ripples: speeds to stay away from. Nothing is saved.",
    reach: "all",
    range: { unit: "mm/s", decimals: 0, min: 10, max: 500, step: true, minStep: 5, maxValues: 40 },
    saves: null,
    sliced: true,
  },
  "input-shaping": {
    id: "input-shaping",
    short: "Least ringing",
    kind: "calibration",
    name: "Input shaping frequency",
    blurb: "A ringing tower whose shaper frequency rises with height.",
    lookFor: "The height with the least ringing after the corners. Put its frequency in the printer's config.",
    reach: "orca",
    range: { unit: "Hz", decimals: 0, min: 5, max: 200, step: false, maxValues: 200 },
    saves: null,
    sliced: true,
  },
  cornering: {
    id: "cornering",
    short: "Cleanest corners",
    kind: "calibration",
    name: "Cornering",
    blurb: "Square corner velocity (Klipper) or jerk (Marlin) rising with height.",
    lookFor: "The highest height whose corners are still clean. Put its value in the printer's config.",
    reach: "orca",
    range: { unit: "mm/s", decimals: 1, min: 0.5, max: 50, step: false, maxValues: 200 },
    saves: null,
    sliced: true,
  },
  "bambu-auto-pa": {
    id: "bambu-auto-pa",
    short: "The printer measures it",
    kind: "calibration",
    name: "Auto Flow Dynamics",
    blurb: "The printer's own pressure advance test: it prints lines and measures them itself.",
    lookFor: "The K value the printer found.",
    reach: "bambu",
    range: null,
    saves: "pressure_advance",
    sliced: false,
  },
  "print-cube": {
    id: "print-cube",
    short: "Size and corners",
    kind: "print",
    name: "Calibration cube",
    blurb: "Bambu Studio's cube on a Bambu printer, Orca's cube on the others: 30 mm on each side.",
    lookFor: "Measure each side with calipers: 30.00 mm is right. Check the corners for bulges and the top for gaps.",
    reach: "all",
    range: null,
    saves: null,
    sliced: true,
  },
  "print-benchy": {
    id: "print-benchy",
    short: "All-round check",
    kind: "print",
    name: "3DBenchy",
    blurb: "The little boat: overhangs, bridges, small holes and fine text in one print.",
    lookFor: "The bow's overhang, the cabin roof's bridge, the round windows, the chimney's hole and the name on the stern.",
    reach: "all",
    range: null,
    saves: null,
    sliced: true,
  },
  "print-voron-cube": {
    id: "print-voron-cube",
    short: "Size and overhangs",
    kind: "print",
    name: "Voron design cube",
    blurb: "A 30 mm cube with overhangs, a bridge, a hole and fine detail.",
    lookFor: "Its sides should measure 30.00 mm. Look at the overhangs, the bridge and how round the hole is.",
    reach: "all",
    range: null,
    saves: null,
    sliced: true,
  },
  "print-ksr": {
    id: "print-ksr",
    short: "Torture test",
    kind: "print",
    name: "KSR FDM test",
    blurb: "A torture test: a 45° overhang, a stepped cone, thin spikes on top and a tall block. 92 mm tall.",
    lookFor: "The underside of the overhang, the steps' edges, whether the thin spikes stand up straight, and the block's walls.",
    reach: "all",
    range: null,
    saves: null,
    sliced: true,
  },
  "print-stringing": {
    id: "print-stringing",
    short: "Stringing",
    kind: "print",
    name: "Stringing test",
    blurb: "Orca's string hell: three tall spires, so every travel between them can string.",
    lookFor: "Hairs and blobs between the spires. Clean: retraction and temperature are right.",
    reach: "all",
    range: null,
    saves: null,
    sliced: true,
  },
  "print-tolerance": {
    id: "print-tolerance",
    short: "How loose parts fit",
    kind: "print",
    name: "Tolerance test",
    blurb: "Orca's tolerance test: six hex holes, 0 to 0.4 mm loose, and the hex plug that goes in them.",
    lookFor: "The tightest hole the plug still goes into by hand. The number under it is the gap parts in this filament need to fit.",
    reach: "all",
    range: null,
    saves: null,
    sliced: true,
  },
  "print-calicat": {
    id: "print-calicat",
    short: "Small details",
    kind: "print",
    name: "Calibration cat",
    blurb: "Calicat: a small cat, 35 mm tall, with flat faces, an overhanging tail and pointed ears.",
    lookFor: "It should stand 35.00 mm tall. Look at the tips of the ears and under the tail.",
    reach: "all",
    range: null,
    saves: null,
    sliced: true,
  },
  "print-bunny": {
    id: "print-bunny",
    short: "Layer lines and seams",
    kind: "print",
    name: "Stanford bunny",
    blurb: "A smooth, rounded shape, at half size (60 mm): shows layer lines, seams and gentle overhangs.",
    lookFor: "Where the seam lands, how even the layers look across its back, and the overhang under its chin.",
    reach: "all",
    range: null,
    saves: null,
    sliced: true,
  },
  // Not one the slicers ship: a model uploaded in the box, turned there, and sliced as a one-object plate. It is never a plate.
  "own-model": {
    id: "own-model",
    short: "An STL or 3MF of your own",
    kind: "print",
    name: "Upload a model",
    blurb: "Printed as it is with this profile, the way you lay it on the bed. It is not kept as a plate.",
    lookFor: "Look it over for whatever you printed it to check.",
    reach: "all",
    range: null,
    saves: null,
    sliced: true,
  },
};

/** What the printer shows and reports as a calibration print's job name; the history finds the run under it. */
export const taskNameOf = (test: CalibrationTest) => `Calibration · ${TESTS[test].name}`;

/** Models whose firmware takes the `extrusion_cali` command (Bambu Studio: SERIES_X1, or the i3 arch: A1). The H2 series, P2S and P1 run it from a file instead. */
export function supportsAutoPa(model: string): boolean {
  return /\b(X1|A1)(?![0-9])/i.test(model);
}

/** The tests a printer can run, in the order the picker lists them. Given its model, the printer's own test only where it takes it. */
export function testsFor(engine: PrinterEngine, model?: string): TestSpec[] {
  return CALIBRATION_TESTS.map((id) => TESTS[id]).filter((t) => (t.reach === "all" || t.reach === engine) && (t.id !== "bambu-auto-pa" || model === undefined || supportsAutoPa(model)));
}

export type Range = { start: number; end: number; step: number | null };

/** Starting ranges by material (the filament profile's filament_type, upper case). */
const BY_MATERIAL: Partial<Record<CalibrationTest, Record<string, Range>>> = {
  "temp-tower": {
    PLA: { start: 230, end: 190, step: null },
    PETG: { start: 260, end: 230, step: null },
    ABS: { start: 270, end: 230, step: null },
    ASA: { start: 270, end: 230, step: null },
    TPU: { start: 240, end: 210, step: null },
    PC: { start: 290, end: 250, step: null },
    PA: { start: 290, end: 250, step: null },
    PVA: { start: 230, end: 190, step: null },
  },
  "max-flow": {
    PLA: { start: 5, end: 25, step: 0.5 },
    PETG: { start: 5, end: 20, step: 0.5 },
    TPU: { start: 1, end: 8, step: 0.2 },
  },
};
const ANY: Partial<Record<CalibrationTest, Range>> = {
  "temp-tower": { start: 230, end: 190, step: null },
  "pa-pattern": { start: 0, end: 0.1, step: 0.005 },
  "max-flow": { start: 5, end: 20, step: 0.5 },
  retraction: { start: 0, end: 2, step: 0.1 },
  vfa: { start: 40, end: 200, step: 10 },
  "input-shaping": { start: 15, end: 110, step: null },
  cornering: { start: 1, end: 20, step: null },
};

/** The range a test starts with for this material; null for a test with no range. */
export function defaultRange(test: CalibrationTest, material: string | null | undefined): Range | null {
  if (!TESTS[test].range) return null;
  const kind = (material ?? "").trim().toUpperCase().replace(/[-+ ].*$/, "");
  return BY_MATERIAL[test]?.[kind] ?? ANY[test] ?? null;
}

/** How many values a range prints: one per step, start and end both included. */
export function valueCount(test: CalibrationTest, r: Range): number {
  if (test === "temp-tower") return Math.round(Math.abs(r.start - r.end) / 5) + 1;
  if (!r.step) return 0;
  return Math.floor(Math.abs(r.end - r.start) / r.step + 1e-9) + 1;
}

/** What is wrong with a range, in words for the page; null when it can be sent. Server and page both ask. */
export function rangeProblem(test: CalibrationTest, r: Range | null): string | null {
  const spec = TESTS[test].range;
  if (!spec) return r ? "This test has no range." : null;
  if (!r) return "Give a start and an end.";
  const { start, end, step } = r;
  if (![start, end].every(Number.isFinite)) return "Start and end must be numbers.";
  if (start < spec.min || start > spec.max || end < spec.min || end > spec.max) return `Keep it between ${spec.min} and ${spec.max}${spec.unit ? ` ${spec.unit}` : ""}.`;
  if (start === end) return "Start and end must differ.";
  if (test === "temp-tower") {
    if (start < end) return "A temperature tower starts hot and ends cooler.";
    if (start % 5 !== 0 || end % 5 !== 0) return "The tower's blocks are 5 °C apart: use temperatures that end in 0 or 5.";
  } else if (spec.step) {
    if (start > end) return "Start below the end.";
    if (step == null || !Number.isFinite(step) || step <= 0) return "Give a step above 0.";
    if (spec.minStep && step < spec.minStep - 1e-9) return `The smallest step is ${spec.minStep}.`;
  } else if (start > end) return "Start below the end.";
  if (spec.step || test === "temp-tower") {
    const n = valueCount(test, r);
    if (n > spec.maxValues) return `That is ${n} steps; ${spec.maxValues} fit on one print. Use a bigger step or a shorter range.`;
    if (n < 2) return "That range has only one step.";
  }
  return null;
}

// ---------------------------------------------------------------------------
// Page ↔ server
// ---------------------------------------------------------------------------

/** POST /api/printers/:code/calibrations */
export type CalibrationInput = {
  test: CalibrationTest;
  /** The printer's filament profile (printer_profiles.id) and, optionally, one of its colours (profile_colours.id). */
  profileId: string;
  colourId: string | null;
  range: Range | null;
  /** Bambu: the AMS tray to print from (as SendInput.amsTray: ams*4+slot, 254 the external spool); null for the printer's default. */
  tray: number | null;
  /** Two nozzles or toolheads: which one (H2: 0 right, 1 left; a toolchanger's 0 is T1); null for the default. */
  extruder: number | null;
  /** The nozzle size to slice for ("0.6"), when not the printer's own; null or missing: the printer's. */
  nozzle?: string | null;
  /** Bambu: level the bed before it prints (on when missing). Its own flow test is never run: it would change what is measured. */
  bedLevelling?: boolean;
  /** Bambu: record a timelapse (off when missing). */
  timelapse?: boolean;
  /** "own-model" only (and required for it): the upload and how it sits on the bed. */
  model?: OwnModel | null;
};

/**
 * An uploaded model for the "own-model" test: the id POST /api/uploads gave, its file name, and its
 * placement on the bed as one 4×4 column-major matrix (matrixOf(placed.transform) in @shared/geometry/placement),
 * which goes to the slicer as a plate object's transform.
 */
export type OwnModel = { upload: string; name: string; matrix: number[] };

/** One value the print holds, bottom to top (or block by block), as the result picker lists it. */
export type CalibrationValue = {
  /** What it says on the print or where to look: "+5", "−3", "215 °C", "12 mm". */
  label: string;
  /** The value itself, in the unit of the setting it saves to. */
  value: number;
  /** Words for where it is: "block +5", "12–13 mm from the bed". */
  where: string;
};

export type CalibrationStatus = "slicing" | "sending" | "printing" | "printed" | "failed" | "saved";

export type CalibrationView = {
  id: string;
  test: CalibrationTest;
  printerCode: string;
  profileId: string;
  profileName: string;
  colourId: string | null;
  colourName: string | null;
  range: Range | null;
  values: CalibrationValue[];
  status: CalibrationStatus;
  /** Why it failed, in words; null otherwise. */
  error: string | null;
  /** The value saved to the profile, once saved. */
  chosen: number | null;
  /** "own-model": the uploaded file's name; null for every other test. */
  modelName: string | null;
  createdBy: string;
  createdAt: string;
};

/** POST /api/printers/:code/calibrations/:id/result: one of the run's own values, by index. */
export type CalibrationResultInput = { index: number };

// ---------------------------------------------------------------------------
// Server ↔ slicer (POST /calibrate)
// ---------------------------------------------------------------------------

export type SlicerCalibrateRequest = {
  test: Exclude<CalibrationTest, "bambu-auto-pa" | "own-model">;
  range: Range | null;
  machine: string;
  /** The printer's own machine-setting changes, merged over the machine preset. */
  machineOverrides?: Record<string, string | string[]>;
  engine: "bambu" | "orca";
  process: string;
  /** One filament: the profile's preset, and its changes (profile, then colour). */
  filament: string;
  filamentOverrides: Record<string, string | string[]>;
  extruder?: number | null;
  nozzles?: string[];
  bedType: string;
  /** plates/<name>.3mf on the data volume. */
  output: string;
  job?: string;
};

export type SlicerCalibrateResult = {
  output: string;
  bytes: number;
  grams: number;
  seconds: number;
  values: CalibrationValue[];
  sliceMs: number;
};
