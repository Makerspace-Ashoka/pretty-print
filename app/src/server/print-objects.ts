import { readFile } from "node:fs/promises";

import { and, eq, inArray } from "drizzle-orm";
import { unzipSync } from "fflate";

import type { PrinterLink } from "@server/bambu/link";
import type { AnyLink } from "@server/links/make";
import { db } from "@server/db";
import { plates, type Printer } from "@server/db/schema";
import { bambuPrintFiles } from "@server/history/details";
import { dataPath } from "@server/storage";
import { bambuObjects, plateIndexOf, type PrintObject } from "@shared/print-objects";

/*
 * The objects in whatever a printer is printing, and skipping some of them.
 * Klipper lists them itself. A Bambu printer only says which ids it has
 * skipped: the names and boxes are in the print's 3MF, ours on disk when it
 * is one of our plates, else fetched from the printer once per print.
 */

const SLICE_INFO = "Metadata/slice_info.config";
const wanted = (name: string) => name === SLICE_INFO || /^Metadata\/plate_\d+\.json$/.test(name);

type Read3mf = { xml: string; plates: Record<number, unknown> };

/** One print's 3MF bits per printer, by subtask: they never change while it prints. A miss is kept too, briefly. */
const cache = new Map<string, { subtask: string; at: number; read: Read3mf | null }>();
const MISS_RETRY_MS = 60_000;

function readParts(files: Record<string, Uint8Array>): Read3mf | null {
  const info = files[SLICE_INFO];
  if (!info) return null;
  const out: Read3mf = { xml: Buffer.from(info).toString("utf8"), plates: {} };
  for (const [name, bytes] of Object.entries(files)) {
    const m = /^Metadata\/plate_(\d+)\.json$/.exec(name);
    if (!m) continue;
    try {
      out.plates[Number(m[1])] = JSON.parse(Buffer.from(bytes).toString("utf8"));
    } catch {
      /* a box-less list is still a list */
    }
  }
  return out;
}

async function bambu3mf(printer: Printer, subtask: string): Promise<Read3mf | null> {
  const hit = cache.get(printer.id);
  if (hit && hit.subtask === subtask && (hit.read || Date.now() - hit.at < MISS_RETRY_MS)) return hit.read;
  let read: Read3mf | null = null;
  // Our own plate: its sliced file is here.
  const [plate] = await db
    .select({ outputPath: plates.outputPath })
    .from(plates)
    .where(and(eq(plates.printerId, printer.id), eq(plates.taskName, subtask), inArray(plates.status, ["sending", "printing"])))
    .limit(1);
  if (plate?.outputPath) {
    try {
      read = readParts(unzipSync(new Uint8Array(await readFile(dataPath(plate.outputPath))), { filter: (f) => wanted(f.name) }));
    } catch {
      read = null;
    }
  }
  if (!read && printer.host && printer.accessCode) {
    const found = await bambuPrintFiles(printer.host, printer.accessCode, subtask, wanted);
    read = found ? readParts(found.files) : null;
  }
  cache.set(printer.id, { subtask, at: Date.now(), read });
  return read;
}

/** The objects in the print on `link` now; null when the printer does not say or the print's file can't be read. */
export async function printObjectsOf(printer: Printer, link: AnyLink): Promise<PrintObject[] | null> {
  if (link.kind === "bambu") {
    const subtask = link.state.subtask;
    if (!subtask) return null;
    const read = await bambu3mf(printer, subtask);
    if (!read) return null;
    const index = plateIndexOf((link as PrinterLink).gcodeFile);
    const plateJson = read.plates[index ?? 1] ?? Object.values(read.plates)[0];
    const objects = bambuObjects(read.xml, plateJson, index, (link as PrinterLink).skippedObjects);
    return objects.length ? objects : null;
  }
  return link.printObjects?.() ?? null;
}

/** Why a print's objects can't be listed, by printer kind, for the page. */
export function noObjectsWhy(link: AnyLink): string {
  if (link.kind === "bambu") return "The printer did not say which objects this print has. It may have been sent from the cloud or an SD card, where its file can't be read.";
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
