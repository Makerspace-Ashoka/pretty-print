import type { PlateRect, PrinterBed } from "@shared/geometry/printers";
import { BED_MAX, GCODE_KEYS, GCODE_MAX, KEYS_MAX, MACHINE_FIELDS, MACHINE_FIELD_KEYS, VALUES_MAX, VALUE_MAX, bedFromArea, isLockedMachineKey } from "@shared/machine-settings";
import { isNumberText, nameOfKey, sameValue } from "@shared/profile-fields";
import type { Overrides, ProfileValue } from "@shared/profiles";

const FIELD = new Map(MACHINE_FIELDS.map((f) => [f.key, f]));
const BOOLS = new Set(["0", "1", "true", "false"]);
// Control characters other than tab, line feed and carriage return; NUL is among them.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const LINE_BREAKS = /[\n\r\t]/;

/** A change the server refuses; the message is fit to show. (The route turns it into a 400.) */
export class MachineInputError extends Error {}
const bad = (message: string) => new MachineInputError(message);
const asList = (v: ProfileValue | undefined): string[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

/**
 * The admin's changes, checked and reduced to the ones that really differ from the stock preset. Throws a MachineInputError
 * with a short sentence naming the setting. The client's kinds and limits are not trusted: everything is
 * checked here against the contract in shared/machine-settings.ts.
 */
export function checkMachineOverrides(input: Overrides, stock: Overrides): Overrides {
  const keys = Object.keys(input);
  if (keys.length > KEYS_MAX) throw bad(`Too many settings changed (at most ${KEYS_MAX}).`);
  const out: Overrides = {};
  for (const key of keys) {
    const name = nameOfKey(key);
    const value = input[key]!;
    if (isLockedMachineKey(key)) throw bad(`${name} is fixed by the printer's preset.`);
    if (!(key in stock) && !MACHINE_FIELD_KEYS.has(key)) throw bad(`${name} is not a setting this printer has.`);
    const list = asList(value);
    if (list.length > VALUES_MAX) throw bad(`${name} has too many values.`);
    const gcode = GCODE_KEYS.has(key);
    for (const text of list) {
      if (text.length > (gcode ? GCODE_MAX : VALUE_MAX)) throw bad(`${name} is too long.`);
      if (text.includes("\0") || CONTROL.test(text)) throw bad(`${name} has a character that is not allowed.`);
      if (!gcode && LINE_BREAKS.test(text)) throw bad(`${name} must be on one line.`);
    }
    const field = FIELD.get(key);
    if (field?.kind === "number" && !list.every(isNumberText)) throw bad(`${name} must be a number.`);
    if (field?.kind === "bool" && !list.every((t) => BOOLS.has(t))) throw bad(`${name} must be on or off.`);
    if (field?.kind === "enum" && !list.every((t) => field.options?.some((o) => o.value === t))) throw bad(`${name} is not one of the choices.`);
    if (key === "printable_area") {
      const bed = bedFromArea(value);
      const sides = bed && [bed.width, bed.depth];
      if (!bed || !sides!.every((n) => n >= 1 && n <= BED_MAX) || Math.abs(bed.originX) > BED_MAX || Math.abs(bed.originY) > BED_MAX) {
        throw bad(`The bed must be a rectangle from 1 to ${BED_MAX} mm on each side.`);
      }
    }
    if (key === "printable_height") {
      const h = Number(list[0]);
      if (list.length !== 1 || !Number.isFinite(h) || h < 1 || h > BED_MAX) throw bad(`Max print height must be from 1 to ${BED_MAX} mm.`);
    }
    if (!sameValue(value, stock[key])) out[key] = value;
  }
  return out;
}

const rectsOf = (value: ProfileValue | undefined): PlateRect[] => {
  const all = asList(value).map((p) => String(p).split("x").map(Number));
  const out: PlateRect[] = [];
  for (let i = 0; i + 3 < all.length; i += 4) {
    const pts = all.slice(i, i + 4);
    if (pts.some((p) => p.length !== 2 || p.some((n) => !Number.isFinite(n)))) continue;
    const xs = pts.map((p) => p[0]!);
    const ys = pts.map((p) => p[1]!);
    const rect: PlateRect = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    if (rect[2] > rect[0] && rect[3] > rect[1]) out.push(rect);
  }
  return out;
};

/**
 * The printer's bed from the merged machine values (stock, then the admin's changes), read as slicer/src/presets.js
 * bedOf does. The name, extruder areas and keep-clear areas stay as they were. A value the preset lacks or that
 * does not read keeps what the bed had.
 */
export function bedFromMachine(old: PrinterBed, stock: Overrides, overrides: Overrides): PrinterBed {
  const merged = { ...stock, ...overrides };
  const shape = bedFromArea(merged.printable_area);
  const height = Number(asList(merged.printable_height)[0]);
  return {
    ...old,
    ...(shape ? { width: shape.width, depth: shape.depth, origin: [shape.originX, shape.originY] as [number, number] } : {}),
    height: Number.isFinite(height) && height > 0 ? height : old.height,
    excludeAreas: rectsOf(merged.bed_exclude_area),
  };
}
