import {
  BED_MAX,
  GCODE_MAX,
  isGcodeKey,
  MACHINE_FIELDS,
  VALUE_MAX,
  areaFromBed,
  bedFromArea,
  type BedShape,
  type FirmwareLimits,
  type MachineSettingsInput,
  type MachineTab,
  type ZMoves,
} from "@shared/machine-settings";
import { HIDDEN_KEYS, TOPICS, diffOverrides, firstOf, isNumberText, nameOfKey, sameValue, topicOf } from "@shared/profile-fields";
import type { Overrides, ProfileValue } from "@shared/profiles";

/*
 * The Printer settings box's sums, without React: the bed as four boxes of
 * text and back to printable_area, what Klipper disagrees with, which tabs
 * have changes, and what Save sends. Pure, so it can be tested.
 */

/** A number as people write it: at most two places, no trailing zeros. */
export const mmText = (n: number) => String(Math.round(n * 100) / 100);

/* ---------- the bed ---------- */

export type BedKey = "width" | "depth" | "originX" | "originY";
export type BedText = Record<BedKey, string>;

export const bedText = (shape: BedShape): BedText => ({ width: mmText(shape.width), depth: mmText(shape.depth), originX: mmText(shape.originX), originY: mmText(shape.originY) });

const numberOf = (text: string): number | null => {
  const t = text.trim();
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(t)) return null;
  return Number(t);
};

/** A side of the bed, or the print height: 1 to BED_MAX mm. */
export function sizeProblem(text: string): string | null {
  if (text.trim() === "") return "Give a size in mm.";
  const n = numberOf(text);
  if (n === null) return "A number, in mm.";
  if (n < 1) return "At least 1 mm.";
  if (n > BED_MAX) return `At most ${BED_MAX} mm.`;
  return null;
}

/** Where the bed's front-left corner is: any number within BED_MAX either way. */
export function originProblem(text: string): string | null {
  if (text.trim() === "") return "Give a number, 0 for the corner.";
  const n = numberOf(text);
  if (n === null) return "A number, in mm.";
  if (Math.abs(n) > BED_MAX) return `Within ${BED_MAX} mm.`;
  return null;
}

export function bedProblems(t: BedText): Partial<Record<BedKey, string>> {
  const out: Partial<Record<BedKey, string>> = {};
  for (const k of ["width", "depth"] as const) {
    const p = sizeProblem(t[k]);
    if (p) out[k] = p;
  }
  for (const k of ["originX", "originY"] as const) {
    const p = originProblem(t[k]);
    if (p) out[k] = p;
  }
  return out;
}

/** The four boxes as a bed, or null while any of them is wrong. */
export function shapeOf(t: BedText): BedShape | null {
  if (Object.keys(bedProblems(t)).length) return null;
  return { width: Number(t.width), depth: Number(t.depth), originX: Number(t.originX), originY: Number(t.originY) };
}

const sameShape = (a: BedShape, b: BedShape) => (["width", "depth", "originX", "originY"] as const).every((k) => Math.abs(a[k] - b[k]) < 0.005);

/**
 * A bed as printable_area, in the shape the stock value has (a list of points,
 * or one comma-separated string). Undefined when it is the stock bed, so it is
 * not saved as a change just because the slicer wrote "0.0x0".
 */
export function writeBed(stockArea: ProfileValue | undefined, shape: BedShape): ProfileValue | undefined {
  const stock = bedFromArea(stockArea);
  if (stock && sameShape(stock, shape)) return undefined;
  const points = areaFromBed(shape);
  return typeof stockArea === "string" ? points.join(",") : points;
}

/* ---------- what Klipper says ---------- */

export type FirmwareHint = { axis: "X" | "Y" | "Z"; message: string; action: string; set: { key: "width" | "depth"; text: string } | { key: "height"; text: string } };

/**
 * Where the slicer and the firmware disagree. Klipper is never what changes:
 * its limits are the machine's, so the hint offers the slicer the firmware's
 * number. Z is offered either way; X and Y only when the slicer's bed reaches
 * past what the firmware can.
 */
export function firmwareHints(firmware: FirmwareLimits | null, shape: BedShape | null, height: number | null): FirmwareHint[] {
  if (!firmware) return [];
  const out: FirmwareHint[] = [];
  const side = (axis: "X" | "Y", reach: number, origin: number, key: "width" | "depth") => {
    if (!Number.isFinite(reach) || reach <= 0) return;
    const has = origin + (key === "width" ? shape!.width : shape!.depth);
    const fits = reach - origin;
    if (has > reach + 0.5 && fits >= 1) {
      out.push({ axis, message: `Klipper says ${axis} reaches ${mmText(reach)} mm; the slicer has ${mmText(has)} mm.`, action: `Use ${mmText(fits)} mm`, set: { key, text: mmText(fits) } });
    }
  };
  if (shape) {
    side("X", firmware.x, shape.originX, "width");
    side("Y", firmware.y, shape.originY, "depth");
  }
  if (height !== null && Number.isFinite(firmware.z) && firmware.z >= 1 && Math.abs(firmware.z - height) > 0.5) {
    out.push({ axis: "Z", message: `Klipper says Z reaches ${mmText(firmware.z)} mm; the slicer has ${mmText(height)} mm.`, action: `Use ${mmText(firmware.z)} mm`, set: { key: "height", text: mmText(firmware.z) } });
  }
  return out;
}

/* ---------- tabs and changes ---------- */

const TAB_OF = new Map<string, MachineTab>(MACHINE_FIELDS.map((f) => [f.key, f.tab as MachineTab]));

/** Which tab a key is edited on: its curated tab, else All settings. */
export const tabOfKey = (key: string): MachineTab => TAB_OF.get(key) ?? "All settings";

/** The tabs with a change in them (a dot on each). A different "What moves in Z" counts for Bed. */
export function changedTabs(stock: Overrides, draft: Overrides, zChanged: boolean): Set<MachineTab> {
  const out = new Set<MachineTab>();
  for (const [key, value] of Object.entries(draft)) if (!sameValue(value, stock[key])) out.add(tabOfKey(key));
  if (zChanged) out.add("Bed");
  return out;
}

/** The same changes, whatever order the keys came in. */
export function sameOverrides(a: Overrides, b: Overrides): boolean {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => sameValue(a[k], b[k]));
}

/** Every key All settings lists: what the stock preset sets (and any change) that no other tab shows, by topic then name. */
export function otherKeys(stock: Overrides, draft: Overrides): string[] {
  const order = (key: string) => (TOPICS as readonly string[]).indexOf(topicOf(key));
  return [...new Set([...Object.keys(stock), ...Object.keys(draft)])]
    .filter((k) => !TAB_OF.has(k) && !HIDDEN_KEYS.has(k))
    .sort((a, b) => order(a) - order(b) || nameOfKey(a).localeCompare(nameOfKey(b)));
}

/** What is wrong with a changed value before the server is asked, as a sentence naming it. Null when fine. */
export function valueProblem(key: string, value: ProfileValue): string | null {
  const name = nameOfKey(key);
  const gcode = isGcodeKey(key);
  const list = Array.isArray(value) ? value : [value];
  const field = MACHINE_FIELDS.find((f) => f.key === key);
  for (const text of list) {
    if (text.length > (gcode ? GCODE_MAX : VALUE_MAX)) return `${field?.label ?? name} is too long.`;
    if (!gcode && /[\n\r\t]/.test(text)) return `${field?.label ?? name} must be on one line.`;
    if (field?.kind === "number" && text !== "" && !isNumberText(text)) return `${field.label} needs a number.`;
  }
  return null;
}

/** Save's body: only what differs from stock, and the Z choice only when it is not the model's own. */
export function saveInput(stock: Overrides, draft: Overrides, zMoves: ZMoves, zMovesStock: ZMoves): MachineSettingsInput {
  return { overrides: diffOverrides(stock, draft), zMoves: zMoves === zMovesStock ? null : zMoves };
}

/* ---------- G-code ---------- */

/**
 * `insert` typed into `value` over the selection [start, end), and where the
 * cursor lands after it. Null when it would make the script longer than `max`.
 */
export function insertText(value: string, start: number, end: number, insert: string, max = GCODE_MAX): { value: string; cursor: number } | null {
  const a = Math.max(0, Math.min(start, value.length));
  const b = Math.max(a, Math.min(end, value.length));
  const next = value.slice(0, a) + insert + value.slice(b);
  if (next.length > max) return null;
  return { value: next, cursor: a + insert.length };
}

/** A script's text: G-code keys are plain strings, but take the first of a list to be safe. */
export const scriptOf = (v: ProfileValue | undefined) => firstOf(v);
