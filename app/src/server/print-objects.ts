import { readFile } from "node:fs/promises";

import { and, eq, inArray } from "drizzle-orm";
import { unzipSync } from "fflate";

import type { PrinterLink } from "@server/bambu/link";
import type { MoonrakerLink } from "@server/links/moonraker";
import type { AnyLink } from "@server/links/make";
import { db } from "@server/db";
import { plates, type Printer } from "@server/db/schema";
import { bambuPrintFiles } from "@server/history/details";
import { dataPath } from "@server/storage";
import { gcodeObjects, type GcodeObject } from "@shared/gcode-objects";
import { bambuObjects, plateIndexOf, withShapes, type PrintObject } from "@shared/print-objects";

/*
 * The objects in whatever a printer is printing, and skipping some of them.
 * Where each one is comes from the print's own G-code: ours on disk when it
 * is one of our plates, else read from the printer, once per print. A Bambu
 * printer only says which label ids it has skipped, so its objects are the
 * G-code's; Klipper lists its own and the G-code adds their shapes.
 */

/** A G-code bigger than this is not read for shapes (Klipper then keeps its own outlines). */
const MAX_GCODE_BYTES = 400 * 1024 * 1024;
const SLICE_INFO = "Metadata/slice_info.config";
const wanted = (name: string) => name === SLICE_INFO || /^Metadata\/plate_\d+\.(json|gcode)$/.test(name);

type Read = {
  objects: GcodeObject[];
  /** Bambu's slice_info.config, for the names Bambu Studio gives by label id ("" when there is none). */
  xml: string;
  /** plate_N.json by N, for names by place. */
  plates: Record<number, unknown>;
};

/** One print's reading per printer, by subtask: it never changes while it prints. A miss is kept too, briefly. */
const cache = new Map<string, { subtask: string; at: number; read: Promise<Read | null> }>();
const MISS_RETRY_MS = 60_000;

const text = (bytes: Uint8Array | undefined) => (bytes ? Buffer.from(bytes).toString("utf8") : "");

/** The parts of a sliced 3MF: the G-code of plate `index` (else the first) read for objects. */
function fromFiles(files: Record<string, Uint8Array>, index: number | null): Read | null {
  const gcodes = Object.keys(files).filter((n) => n.endsWith(".gcode"));
  const gcode = gcodes.find((n) => index != null && n === `Metadata/plate_${index}.gcode`) ?? gcodes[0];
  if (!gcode) return null;
  const out: Read = { objects: gcodeObjects(text(files[gcode])), xml: text(files[SLICE_INFO]), plates: {} };
  for (const [name, bytes] of Object.entries(files)) {
    const m = /^Metadata\/plate_(\d+)\.json$/.exec(name);
    if (!m) continue;
    try {
      out.plates[Number(m[1])] = JSON.parse(text(bytes));
    } catch {
      /* names by place are a nicety */
    }
  }
  return out;
}

/** Our own plate printing on `printer` as `subtask`: its sliced 3MF, read. */
async function fromOurPlate(printer: Printer, subtask: string, index: number | null): Promise<Read | null> {
  const [plate] = await db
    .select({ outputPath: plates.outputPath })
    .from(plates)
    .where(and(eq(plates.printerId, printer.id), eq(plates.taskName, subtask), inArray(plates.status, ["sending", "printing"])))
    .limit(1);
  if (!plate?.outputPath) return null;
  try {
    return fromFiles(unzipSync(new Uint8Array(await readFile(dataPath(plate.outputPath))), { filter: (f) => wanted(f.name) }), index);
  } catch {
    return null;
  }
}

async function readPrint(printer: Printer, link: AnyLink, subtask: string): Promise<Read | null> {
  const index = link.kind === "bambu" ? plateIndexOf((link as PrinterLink).gcodeFile) : null;
  const ours = await fromOurPlate(printer, subtask, index);
  if (ours) return ours;
  if (link.kind === "bambu") {
    if (!printer.host || !printer.accessCode) return null;
    const found = await bambuPrintFiles(printer.host, printer.accessCode, subtask, wanted);
    return found ? fromFiles(found.files, index) : null;
  }
  if (link.kind === "moonraker") {
    const gcode = await (link as MoonrakerLink).printGcode(MAX_GCODE_BYTES);
    return gcode ? { objects: gcodeObjects(gcode), xml: "", plates: {} } : null;
  }
  return null;
}

function reading(printer: Printer, link: AnyLink, subtask: string): Promise<Read | null> {
  const hit = cache.get(printer.id);
  if (hit && hit.subtask === subtask) {
    // A read under way or done is kept; a miss is tried again after a while (the file may have finished uploading).
    return Date.now() - hit.at < MISS_RETRY_MS ? hit.read : hit.read.then((r) => r ?? fresh());
  }
  return fresh();
  function fresh() {
    const read = readPrint(printer, link, subtask).catch(() => null);
    cache.set(printer.id, { subtask, at: Date.now(), read });
    return read;
  }
}

/** The objects in the print on `link` now; null when the printer does not say or the print's file can't be read. */
export async function printObjectsOf(printer: Printer, link: AnyLink): Promise<PrintObject[] | null> {
  const subtask = link.state.subtask;
  if (link.kind === "bambu") {
    if (!subtask) return null;
    const read = await reading(printer, link, subtask);
    // Without labels in its G-code the printer can't tell its objects apart, so there is nothing to skip by.
    if (!read || read.objects.length === 0) return null;
    const index = plateIndexOf((link as PrinterLink).gcodeFile);
    const plateJson = read.plates[index ?? 1] ?? Object.values(read.plates)[0];
    return bambuObjects(read.objects, read.xml, plateJson, index, (link as PrinterLink).skippedObjects);
  }
  const listed = link.printObjects?.() ?? null;
  if (!listed) return null;
  const read = subtask ? await reading(printer, link, subtask) : null;
  return withShapes(listed, read?.objects ?? null);
}

/** Why a print's objects can't be listed, by printer kind, for the page. */
export function noObjectsWhy(link: AnyLink): string {
  if (link.kind === "bambu")
    return "This print's objects can't be told apart: its file is not on the printer (sent from the cloud or an SD card), or it was sliced without labelling its objects.";
  if (link.kind === "moonraker")
    return "Klipper does not know the objects in this print. Add [exclude_object] to printer.cfg, and slice with Exclude objects on (plates sliced here have it).";
  return "This printer can't list the objects in a print.";
}

/** Tell the printer to skip `ids` (already checked against printObjectsOf). */
export async function skipObjectsOn(link: AnyLink, ids: string[]): Promise<void> {
  if (link.kind === "bambu") {
    await (link as PrinterLink).skipObjects(ids.map(Number));
    // Its next report names them in s_obj; ask for it now rather than wait.
    setTimeout(() => link.sync(), 1500);
    return;
  }
  if (!link.skipObjects) throw new Error("This printer can't skip objects from here.");
  await link.skipObjects(ids);
}
