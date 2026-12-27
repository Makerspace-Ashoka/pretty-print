import { eq } from "drizzle-orm";
import { Hono, type Context } from "hono";

import { db } from "@server/db";
import { printers, type Printer } from "@server/db/schema";
import { adminOnly, notFound, uuidParam, viewer } from "@server/http";
import { normaliseCode } from "@server/ids";
import { list, preview, remove, restore, take } from "@server/printer-backups";

/** The printer in the address, or 404: one that does not exist or was removed is not here. */
async function printerOf(c: Context): Promise<Printer> {
  const [printer] = await db.select().from(printers).where(eq(printers.code, normaliseCode(c.req.param("code") ?? ""))).limit(1);
  if (!printer || printer.archivedAt) throw notFound();
  return printer;
}

/** A Klipper printer's config backups, mounted at /api/printers/:code/backups. Admins only. */
export const backupRoutes = new Hono()
  .use(adminOnly)

  .get("/", async (c) => c.json(await list((await printerOf(c)).id)))

  .post("/", async (c) => {
    const printer = await printerOf(c);
    return c.json(await take(printer, (await viewer(c)).id, "manual"));
  })

  .delete("/:id", async (c) => {
    await remove(await printerOf(c), uuidParam(c));
    return c.json({ ok: true });
  })

  .get("/:id/preview", async (c) => c.json(await preview(await printerOf(c), uuidParam(c))))

  .post("/:id/restore", async (c) => {
    const printer = await printerOf(c);
    return c.json(await restore(printer, (await viewer(c)).id, uuidParam(c)));
  });
