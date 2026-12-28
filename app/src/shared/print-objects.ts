import { matchBoxes, type GcodeObject, type Point } from "./gcode-objects";
import type { PrinterState } from "./printer-state";
import { DEVELOPER_MODE_OFF, PRINTING_STATES } from "./printer-controls";

/*
 * Skipping objects in a running print, as Bambu Studio's "Skip objects" and
 * Klipper's exclude_object do: the printer stops printing those and carries
 * on with the rest. Bambu printers know them by the 3MF's identify_id,
 * Klipper by the name the slicer gave each (EXCLUDE_OBJECT_DEFINE).
 */

export type PrintObject = {
  /** Bambu: the identify_id, as a string. Klipper: the object's name. */
  id: string;
  name: string;
  skipped: boolean;
  /** Being printed right now (Klipper says; Bambu does not). */
  current?: boolean;
  /** Its outline on the bed, in the printer's mm: the hull of what its G-code prints, else Klipper's polygon. Null when not known. */
  outline: Point[] | null;
  /** Its first layer's walls from the G-code, as runs of points, to draw its real shape. */
  paths?: Point[][] | null;
};

/** GET /api/printers/:code/objects */
export type PrintObjectsView = {
  objects: PrintObject[];
  /** Why none can be skipped now, in words fit to show; null when they can. */
  problem: string | null;
};

/** POST /api/printers/:code/skip */
export type SkipObjectsInput = { ids: string[] };

/** The most a printer is asked to skip at once (Bambu Studio's own limit is 64 objects on a plate). */
export const MAX_SKIP = 64;

export const PRUSA_NO_SKIP = "PrusaLink can't skip objects over the network. On the printer, open Tune, then Cancel object.";

/** Why nothing can be skipped on this printer now, or null when it can (the button greys out with it). */
export function skipBlocked(printer: { configured: boolean; link: string; live: PrinterState | null }): string | null {
  const { live } = printer;
  if (!printer.configured) return "Set the printer up first.";
  if (!live || live.connection !== "online") return "The printer is not connected right now.";
  if (live.commandsAllowed === false) return DEVELOPER_MODE_OFF;
  if (printer.link === "prusalink") return PRUSA_NO_SKIP;
  if (live.firmwareDown) return "The printer's firmware has stopped. Restart it first.";
  const state = live.gcodeState ?? "IDLE";
  if (state === "PAUSE" || (PRINTING_STATES as readonly string[]).includes(state)) return null;
  return "Nothing is printing.";
}

/** Why `ids` can't be skipped from `objects`, or null when they can. The page and the server both ask. */
export function skipProblem(ids: readonly string[], objects: readonly PrintObject[]): string | null {
  if (ids.length === 0) return "Pick an object to skip.";
  if (ids.length > MAX_SKIP) return `Skip at most ${MAX_SKIP} objects at once.`;
  const byId = new Map(objects.map((o) => [o.id, o]));
  if (ids.some((id) => !byId.has(id))) return "That object is not in this print any more.";
  if (ids.every((id) => byId.get(id)!.skipped)) return "Those are skipped already.";
  const left = objects.filter((o) => !o.skipped && !ids.includes(o.id));
  if (left.length === 0) return "That would skip every object left. Cancel the print instead.";
  return null;
}

/* ---------- Bambu: the print's own 3MF ---------- */

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

const unescapeXml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/**
 * The objects of one plate in Metadata/slice_info.config: <object identify_id="140" name="Cube" skipped="false"/>
 * inside <plate> … <metadata key="index" value="1"/>. The plate with `index`, else the first.
 */
export function sliceInfoObjects(xml: string, index?: number | null): Array<{ id: string; name: string; skipped: boolean }> {
  const plates = [...xml.matchAll(/<plate\b[^>]*>([\s\S]*?)<\/plate>/g)].map((m) => m[1]!);
  const plate = plates.find((p) => index != null && new RegExp(`key="index"\\s+value="${index}"`).test(p)) ?? plates[0];
  if (!plate) return [];
  const out: Array<{ id: string; name: string; skipped: boolean }> = [];
  for (const tag of plate.matchAll(/<object\b([^>]*)\/?>/g)) {
    const attrs: Record<string, string> = {};
    for (const a of tag[1]!.matchAll(/([\w-]+)="([^"]*)"/g)) attrs[a[1]!] = a[2]!;
    const id = num(attrs.identify_id);
    if (id === null || out.some((o) => o.id === String(id))) continue;
    out.push({ id: String(id), name: unescapeXml(attrs.name ?? "") || `Object ${out.length + 1}`, skipped: attrs.skipped === "true" });
  }
  return out;
}

/** Each object's box on the bed from Metadata/plate_N.json (bbox_objects: [{ id, name, bbox: [x0, y0, x1, y1] }]), by id. */
export function plateBoxes(json: unknown): Map<string, { name: string; box: [number, number, number, number] }> {
  const out = new Map<string, { name: string; box: [number, number, number, number] }>();
  if (!isObject(json) || !Array.isArray(json.bbox_objects)) return out;
  for (const entry of json.bbox_objects) {
    if (!isObject(entry) || !Array.isArray(entry.bbox)) continue;
    const id = num(entry.id);
    const box = entry.bbox.map(num);
    if (id === null || box.length < 4 || box.some((n) => n === null)) continue;
    out.set(String(id), { name: typeof entry.name === "string" ? entry.name : "", box: box.slice(0, 4) as [number, number, number, number] });
  }
  return out;
}

/** "/data/Metadata/plate_2.gcode" → 2; null when it does not say. */
export function plateIndexOf(gcodeFile: unknown): number | null {
  if (typeof gcodeFile !== "string") return null;
  const m = /plate_(\d+)\.gcode/i.exec(gcodeFile);
  return m ? Number(m[1]) : null;
}

/**
 * The objects of a Bambu print: the label ids and shapes from its G-code (what the printer skips by), named
 * from slice_info.config when Bambu Studio listed them by the same id, else from plate_N.json's box in the
 * same place (its ids are not the label ids), and skipped when either the file or the printer (s_obj) says.
 */
export function bambuObjects(found: GcodeObject[], xml: string, plateJson: unknown, index: number | null, skipped: readonly number[]): PrintObject[] {
  const listed = new Map(sliceInfoObjects(xml, index).map((o) => [o.id, o]));
  const boxes = [...plateBoxes(plateJson).values()];
  const match = matchBoxes(found, boxes.map((b) => b.box));
  return found.map((o, i) => ({
    id: o.id,
    name: listed.get(o.id)?.name || boxes[match[i]!]?.name || `Object ${i + 1}`,
    skipped: Boolean(listed.get(o.id)?.skipped) || skipped.includes(Number(o.id)),
    outline: o.hull.length >= 3 ? o.hull : null,
    paths: o.paths,
  }));
}

/** Klipper's objects with their real shapes laid over, matched by name. */
export function withShapes(objects: PrintObject[], found: GcodeObject[] | null): PrintObject[] {
  if (!found?.length) return objects;
  const byName = new Map(found.map((o) => [o.id.toUpperCase(), o]));
  return objects.map((o) => {
    const g = byName.get(o.id.toUpperCase());
    return g ? { ...o, outline: g.hull.length >= 3 ? g.hull : o.outline, paths: g.paths } : o;
  });
}

/* ---------- Klipper: exclude_object ---------- */

/** Klipper's exclude_object status ({ objects: [{ name, center, polygon }], excluded_objects, current_object }). */
export function klipperObjects(status: unknown): PrintObject[] {
  if (!isObject(status) || !Array.isArray(status.objects)) return [];
  const excluded = new Set(Array.isArray(status.excluded_objects) ? status.excluded_objects.filter((n): n is string => typeof n === "string") : []);
  const current = typeof status.current_object === "string" ? status.current_object : null;
  const out: PrintObject[] = [];
  for (const o of status.objects) {
    if (!isObject(o) || typeof o.name !== "string" || !o.name) continue;
    const points = Array.isArray(o.polygon)
      ? o.polygon.map((p) => (Array.isArray(p) ? [num(p[0]), num(p[1])] : [null, null])).filter((p): p is [number, number] => p[0] !== null && p[1] !== null)
      : [];
    out.push({ id: o.name, name: niceKlipperName(o.name), skipped: excluded.has(o.name), current: o.name === current, outline: points.length >= 3 ? points : null });
  }
  return out;
}

/** Orca's object names as Klipper keeps them ("CUBE.STL_ID_0_COPY_1") in words: "cube (1)". */
export function niceKlipperName(name: string): string {
  const m = /^(.*?)(?:\.(?:STL|3MF|OBJ|STEP))?_ID_(\d+)_COPY_(\d+)$/i.exec(name);
  if (!m) return name.replace(/_/g, " ");
  const base = m[1]!.replace(/_/g, " ").toLowerCase();
  return Number(m[3]) > 0 ? `${base} (${Number(m[3]) + 1})` : base;
}
