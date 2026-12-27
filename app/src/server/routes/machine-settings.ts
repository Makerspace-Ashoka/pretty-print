import { eq } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { z } from "zod";

import { db } from "@server/db";
import { printers, type Printer } from "@server/db/schema";
import { announce } from "@server/events";
import { HttpError, adminOnly, notFound } from "@server/http";
import { normaliseCode } from "@server/ids";
import { getLink } from "@server/links/monitor";
import { linkKindOf } from "@server/links/config";
import { MachineInputError, bedFromMachine, checkMachineOverrides } from "@server/machine-settings";
import { clearOptions } from "@server/options-cache";
import { bedOf } from "@server/plates";
import { SlicerError, resolveStock } from "@server/slicer";
import { KEY_RE, VALUES_MAX, Z_MOVES, zMovesOf, type MachineSettingsView, type ZMoves } from "@shared/machine-settings";
import type { Overrides } from "@shared/profiles";

/** The printer in the address, or 404: one that does not exist or was removed is not here. */
async function printerOf(c: Context): Promise<Printer> {
  const [printer] = await db.select().from(printers).where(eq(printers.code, normaliseCode(c.req.param("code") ?? ""))).limit(1);
  if (!printer || printer.archivedAt) throw notFound();
  return printer;
}

/** Stock presets barely change: kept a minute per preset. */
const stockCache = new Map<string, { at: number; values: Overrides }>();
async function stockOf(printer: Printer): Promise<Overrides> {
  const key = `${printer.engine}|${printer.vendor}|${printer.machinePreset}`;
  const hit = stockCache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.values;
  try {
    const { values } = await resolveStock(printer.machinePreset, printer.engine === "orca" ? "orca" : "bambu", printer.vendor);
    stockCache.set(key, { at: Date.now(), values });
    return values;
  } catch (error) {
    console.error(`[machine] could not read the stock preset ${printer.machinePreset}:`, error instanceof SlicerError ? error.message : error);
    throw new HttpError(502, "Could not read the printer's preset from the slicer.");
  }
}

const zMovesStockOf = (p: Printer): ZMoves => zMovesOf(p.brand, p.model);
const zMovesOfRow = (p: Printer): ZMoves => (p.zMoves === "bed" || p.zMoves === "toolhead" ? p.zMoves : zMovesStockOf(p));

async function viewOf(printer: Printer): Promise<MachineSettingsView> {
  const klipper = linkKindOf(printer) === "moonraker";
  const axis = klipper ? getLink(printer.id)?.state : null;
  return {
    preset: printer.machinePreset,
    stock: await stockOf(printer),
    overrides: printer.machineOverrides ?? {},
    zMoves: zMovesOfRow(printer),
    zMovesStock: zMovesStockOf(printer),
    firmware: axis && axis.connection === "online" && axis.axisMax ? axis.axisMax : null,
    klipper,
  };
}

const Body = z.strictObject({
  overrides: z.record(z.string().regex(KEY_RE), z.union([z.string(), z.array(z.string()).max(VALUES_MAX)])),
  zMoves: z.enum(Z_MOVES).nullable(),
});

/** A printer's machine settings, mounted at /api/printers/:code/machine. Admins only. */
export const machineSettingsRoutes = new Hono()
  .use(adminOnly)

  .get("/", async (c) => c.json(await viewOf(await printerOf(c))))

  .put("/", async (c) => {
    const printer = await printerOf(c);
    const parsed = Body.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw new HttpError(400, "Those settings are not in a shape the server reads.");
    const stock = await stockOf(printer);
    let overrides: Overrides;
    try {
      overrides = checkMachineOverrides(parsed.data.overrides, stock);
    } catch (error) {
      if (error instanceof MachineInputError) throw new HttpError(400, error.message);
      throw error;
    }
    const bed = bedFromMachine(bedOf(printer), stock, overrides);
    const [row] = await db.update(printers).set({ machineOverrides: overrides, zMoves: parsed.data.zMoves, bed }).where(eq(printers.id, printer.id)).returning();
    console.log(`[machine] ${printer.code}: ${Object.keys(overrides).length} setting(s) changed`);
    clearOptions();
    announce("printers");
    return c.json(await viewOf(row ?? printer));
  });
