/**
 * Editing a plate while it prints, against a real Postgres: the plate keeps following the print on its
 * printer (an older version now), the copies that print had stay printing, and copies put on since wait on
 * the plate, also once that print is done. Runs only with TEST_DATABASE_URL set:
 *
 *   TEST_DATABASE_URL=postgresql://t:t@localhost:55432/t npx vitest run older-version
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { JobView, PlateDetail } from "@shared/api";
import { DEFAULT_SETTINGS } from "@shared/print-settings";

const url = process.env.TEST_DATABASE_URL;
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const NO_PAINT = { enforce: [], block: [] };

describe.skipIf(!url)("editing a plate while it prints (database)", () => {
  let m: {
    db: typeof import("@server/db")["db"];
    schema: typeof import("@server/db/schema");
    app: typeof import("@server/app")["app"];
    ids: typeof import("@server/ids");
  };
  let cookie = "";
  let userId = "";
  let printerId = "";
  let printerCode = "";
  let jobCode = "";
  let plateCode = "";
  let plateId = "";
  const part = { a: "", b: "" };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pp-older-"));
    process.env.MODELS_DIR = path.join(dir, "models");
    process.env.DATA_DIR = path.join(dir, "data");
    fs.mkdirSync(process.env.MODELS_DIR, { recursive: true });
    fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
    const { migrateAndSeed } = await import("@server/db/migrate");
    await migrateAndSeed();
    m = { db: (await import("@server/db")).db, schema: await import("@server/db/schema"), app: (await import("@server/app")).app, ids: await import("@server/ids") };
    const { db, schema, ids } = m;
    const [printer] = await db
      .insert(schema.printers)
      .values({ code: ids.makeCode("printer"), name: "Older test printer", model: "Bambu Lab P2S", machinePreset: "t", defaultProcess: "t", link: "none" })
      .returning();
    printerId = printer!.id;
    printerCode = printer!.code;
    const [user] = await db
      .insert(schema.users)
      .values({ code: ids.makeCode("user"), name: "Older test admin", email: `older-${ids.uuidv7()}@test.invalid`, role: "admin", demo: true })
      .returning();
    userId = user!.id;
    const res = await m.app.request("/api/session", { method: "POST", headers: { host: "localhost", "content-type": "application/json" }, body: JSON.stringify({ user: userId }) });
    cookie = /pp_session=[^;]+/.exec(res.headers.get("set-cookie") ?? "")![0];

    // One print: part A wants 3 copies, part B one.
    const [job] = await db.insert(schema.jobs).values({ code: ids.makeCode("job"), ownerId: userId, title: "Older test", state: "active", demo: true }).returning();
    jobCode = job!.code;
    const newPart = async (n: number, quantity: number) => {
      const [row] = await db
        .insert(schema.jobParts)
        .values({ jobId: job!.id, n, modelPath: `models/${ids.uuidv7()}.stl`, modelName: `${n}.stl`, modelBytes: 84, modelFormat: "stl", quantity, material: "PLA", colourName: "Black", colourHex: "#000000" })
        .returning();
      return row!.id;
    };
    part.a = await newPart(1, 3);
    part.b = await newPart(2, 1);

    // A plate printing two copies of A, sent before the sent revision was kept (as the live plates were).
    const [plate] = await db
      .insert(schema.plates)
      .values({
        code: ids.makeCode("plate"),
        printerId,
        createdBy: userId,
        status: "printing",
        processPreset: "t",
        filamentPreset: "t",
        material: "PLA",
        colourName: "Black",
        colourHex: "#000000",
        bedType: "Textured PEI Plate",
        settings: DEFAULT_SETTINGS,
        taskName: "P-TASK",
        sentAt: new Date(),
        progress: { percent: 40, layer: 10, totalLayers: 25, remainingMinutes: 30 },
      })
      .returning();
    plateId = plate!.id;
    plateCode = plate!.code;
    await db.insert(schema.plateParts).values({ plateId, partId: part.a, paint: NO_PAINT, position: 0 });
    await db.insert(schema.plateObjects).values([1, 2].map((n) => ({ plateId, partId: part.a, n, matrix: IDENTITY })));
  });

  afterAll(async () => {
    if (!m) return;
    const { db, schema } = m;
    const { eq } = await import("drizzle-orm");
    await db.delete(schema.plates).where(eq(schema.plates.id, plateId));
    await db.delete(schema.jobs).where(eq(schema.jobs.ownerId, userId));
    await db.delete(schema.sessions).where(eq(schema.sessions.userId, userId));
    await db.delete(schema.users).where(eq(schema.users.id, userId));
    await db.delete(schema.printers).where(eq(schema.printers.id, printerId));
  });

  const call = (method: string, where: string, json?: unknown) =>
    m.app.request(`/api${where}`, {
      method,
      headers: { host: "localhost", origin: "http://localhost", cookie, ...(json !== undefined ? { "content-type": "application/json" } : {}) },
      body: json === undefined ? undefined : JSON.stringify(json),
    });
  /** The plate with three copies of A and one of B: one more A and the B are new. */
  const edited = (after: "save" | "slice" | "send") => ({
    printerCode,
    processPreset: "t",
    filamentPreset: "t",
    filament: "PLA",
    colourName: "Black",
    settings: DEFAULT_SETTINGS,
    parts: [
      { partId: part.a, paint: NO_PAINT, matrices: [IDENTITY, IDENTITY, IDENTITY] },
      { partId: part.b, paint: NO_PAINT, matrices: [IDENTITY] },
    ],
    after,
    ...(after === "send" ? { send: { amsTray: null, bedLevelling: true, flowCali: false, timelapse: false } } : {}),
  });
  const countsOf = async () => {
    const job = (await (await call("GET", `/jobs/${jobCode}`)).json()) as JobView;
    const [a, b] = [job.parts.find((p) => p.id === part.a)!, job.parts.find((p) => p.id === part.b)!];
    return { a: a.counts, b: b.counts, status: job.status };
  };

  it("cannot be sent while the older version is on the printer", async () => {
    const res = await call("PUT", `/plates/${plateCode}`, edited("send"));
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/older version is still on the Older test printer/);
  });

  it("stays printing when edited, with the print it follows", async () => {
    const res = await call("PUT", `/plates/${plateCode}`, edited("save"));
    expect(res.status).toBe(200);
    const plate = (await res.json()) as PlateDetail;
    expect(plate.status).toBe("printing");
    expect(plate.olderOnPrinter).toBe(true);
    expect(plate.revision).toBe(2);
    expect(plate.taskName).toBe("P-TASK");
    expect(plate.progress?.percent).toBe(40);
    // The two copies of A it had stay in the print; the third A and the B are not in it.
    expect(plate.items.map((i) => [i.partId, i.copies, i.later])).toEqual([
      [part.a, 3, 1],
      [part.b, 1, 1],
    ]);
    expect(plate.parts.flatMap((p) => p.objects.map((o) => o.later))).toEqual([false, false, true, true]);
  });

  it("counts only the copies in that print as printing", async () => {
    const { a, b, status } = await countsOf();
    expect(a).toMatchObject({ printing: 2, planned: 1, printed: 0, waiting: 0 });
    expect(b).toMatchObject({ printing: 0, planned: 1 });
    expect(status).toBe("printing");
  });

  it("keeps the same copies in the print through a second edit", async () => {
    const res = await call("PUT", `/plates/${plateCode}`, edited("save"));
    expect(res.status).toBe(200);
    const { a, b } = await countsOf();
    expect(a).toMatchObject({ printing: 2, planned: 1 });
    expect(b).toMatchObject({ printing: 0, planned: 1 });
  });

  it("counts them printed once that print is done, and the new ones still wait", async () => {
    const { eq } = await import("drizzle-orm");
    // What the tracker does when the printer says FINISH.
    await m.db.update(m.schema.plates).set({ status: "printed", finishedAt: new Date(), progress: null }).where(eq(m.schema.plates.id, plateId));
    const { a, b, status } = await countsOf();
    expect(a).toMatchObject({ printed: 2, planned: 1, printing: 0 });
    expect(b).toMatchObject({ printed: 0, planned: 1 });
    expect(status).toBe("partly_printed");
    const plate = (await (await call("GET", `/plates/${plateCode}`)).json()) as PlateDetail;
    expect(plate.olderOnPrinter).toBe(true);
  });

  it("puts every copy in the print when it is marked printing by hand", async () => {
    const res = await call("PATCH", `/plates/${plateCode}/status`, { status: "printing" });
    expect(res.status).toBe(200);
    const plate = (await res.json()) as PlateDetail;
    expect(plate.olderOnPrinter).toBe(false);
    const { a, b } = await countsOf();
    expect(a).toMatchObject({ printing: 3, planned: 0 });
    expect(b).toMatchObject({ printing: 1, planned: 0 });
  });

  it("keeps each copy's own settings", async () => {
    const plate = edited("save");
    const own = { infillDensity: 60, support: "tree" as const };
    const each = [null, { settings: own }, { slot: 1, settings: {} }];
    const res = await call("PUT", `/plates/${plateCode}`, { ...plate, parts: [{ ...plate.parts[0], each }, plate.parts[1]] });
    expect(res.status).toBe(200);
    const saved = (await (await call("GET", `/plates/${plateCode}`)).json()) as PlateDetail;
    expect(saved.parts[0]!.objects.map((o) => [o.slot, o.settings])).toEqual([[null, null], [null, own], [null, null]]);
    const refused = await call("PUT", `/plates/${plateCode}`, { ...plate, parts: [{ ...plate.parts[0], each: [{ settings: { primeTower: false } }] }] });
    expect(refused.status).toBe(400);
  });
});
