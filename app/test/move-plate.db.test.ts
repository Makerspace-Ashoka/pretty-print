/**
 * Moving a plate that was sent to another printer, against a real Postgres: refused while its printer runs it
 * (or cannot say), and once that printer has nothing on, the plate lets go of the print and is sliced as usual.
 * Runs only with TEST_DATABASE_URL set (see older-version.db.test.ts).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { JobView, PlateDetail } from "@shared/api";
import { DEFAULT_SETTINGS } from "@shared/print-settings";

const url = process.env.TEST_DATABASE_URL;
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const NO_PAINT = { enforce: [], block: [] };

/** What each printer says, by its id; one not here has no link. */
const says = new Map<string, { connection: string; gcodeState: string | null; subtask: string | null; trays: [] }>();
vi.mock("@server/bambu/monitor", async (original) => ({
  ...(await original<typeof import("@server/bambu/monitor")>()),
  getLink: (id: string) => (says.has(id) ? { kind: "bambu", state: says.get(id) } : null),
}));

describe.skipIf(!url)("moving a sent plate to another printer (database)", () => {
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
  let otherId = "";
  let otherCode = "";
  let jobCode = "";
  let plateCode = "";
  let plateId = "";
  const part = { a: "", b: "" };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pp-move-"));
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
      .values({ code: ids.makeCode("printer"), name: "Move test printer", model: "Bambu Lab P2S", machinePreset: "t", defaultProcess: "t", link: "none" })
      .returning();
    printerId = printer!.id;
    printerCode = printer!.code;
    const [other] = await db
      .insert(schema.printers)
      .values({ code: ids.makeCode("printer"), name: "Other test printer", model: "Bambu Lab P2S", machinePreset: "t", defaultProcess: "t", link: "none" })
      .returning();
    otherId = other!.id;
    otherCode = other!.code;
    const [user] = await db
      .insert(schema.users)
      .values({ code: ids.makeCode("user"), name: "Move test admin", email: `move-${ids.uuidv7()}@test.invalid`, role: "admin", demo: true })
      .returning();
    userId = user!.id;
    const res = await m.app.request("/api/session", { method: "POST", headers: { host: "localhost", "content-type": "application/json" }, body: JSON.stringify({ user: userId }) });
    cookie = /pp_session=[^;]+/.exec(res.headers.get("set-cookie") ?? "")![0];

    // One print: part A wants 3 copies, part B one.
    const [job] = await db.insert(schema.jobs).values({ code: ids.makeCode("job"), ownerId: userId, title: "Move test", state: "active", demo: true }).returning();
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
    await db.delete(schema.plates).where(eq(schema.plates.createdBy, userId));
    await db.delete(schema.jobs).where(eq(schema.jobs.ownerId, userId));
    await db.delete(schema.sessions).where(eq(schema.sessions.userId, userId));
    await db.delete(schema.users).where(eq(schema.users.id, userId));
    await db.delete(schema.printers).where(eq(schema.printers.id, printerId));
    await db.delete(schema.printers).where(eq(schema.printers.id, otherId));
  });

  const call = (method: string, where: string, json?: unknown) =>
    m.app.request(`/api${where}`, {
      method,
      headers: { host: "localhost", origin: "http://localhost", cookie, ...(json !== undefined ? { "content-type": "application/json" } : {}) },
      body: json === undefined ? undefined : JSON.stringify(json),
    });
  const on = (code: string) => ({
    printerCode: code,
    processPreset: "t",
    filamentPreset: "t",
    filament: "PLA",
    colourName: "Black",
    settings: DEFAULT_SETTINGS,
    parts: [{ partId: part.a, paint: NO_PAINT, matrices: [IDENTITY, IDENTITY] }],
    after: "slice",
  });
  const plateNow = async () => (await (await call("GET", `/plates/${plateCode}`)).json()) as PlateDetail;
  /** The slicer is not there in tests, so every slice fails: wait until it has. */
  const settled = async () => {
    await vi.waitFor(async () => expect((await plateNow()).slicing).toBe(false), { timeout: 10_000 });
    return plateNow();
  };

  it("logs who edits a plate, and shows the ones who are not its maker", async () => {
    const { db, schema, ids } = m;
    const { eq } = await import("drizzle-orm");
    const [other] = await db.insert(schema.users).values({ code: ids.makeCode("user"), name: "Second admin", email: `move-${ids.uuidv7()}@test.invalid`, role: "admin", demo: true }).returning();
    try {
      await db.update(schema.plates).set({ edits: [] }).where(eq(schema.plates.id, plateId));
      await call("PATCH", `/plates/${plateCode}`, { name: `Mine ${plateCode}` });
      const res = await m.app.request("/api/session", { method: "POST", headers: { host: "localhost", "content-type": "application/json" }, body: JSON.stringify({ user: other!.id }) });
      const mine = cookie;
      cookie = /pp_session=[^;]+/.exec(res.headers.get("set-cookie") ?? "")![0];
      const seen = (await (await call("PATCH", `/plates/${plateCode}`, { name: `Theirs ${plateCode}` })).json()) as PlateDetail;
      cookie = mine;
      expect(seen.createdBy.name).toBe("Move test admin");
      expect(seen.editedBy.map((e) => e.person.name)).toEqual(["Second admin"]);
      const [row] = await db.select().from(schema.plates).where(eq(schema.plates.id, plateId));
      expect(row!.edits.map((e) => e.by)).toEqual([userId, other!.id]);
    } finally {
      await db.delete(schema.sessions).where(eq(schema.sessions.userId, other!.id));
      await db.delete(schema.users).where(eq(schema.users.id, other!.id));
    }
  });

  it("stays where it is while its printer runs it, or cannot say", async () => {
    const unknown = await call("PUT", `/plates/${plateCode}`, on(otherCode));
    expect(unknown.status).toBe(422);
    says.set(printerId, { connection: "online", gcodeState: "RUNNING", subtask: "P-TASK", trays: [] });
    const running = await call("PUT", `/plates/${plateCode}`, on(otherCode));
    expect(running.status).toBe(422);
    expect(((await running.json()) as { error: string }).error).toMatch(/Stop that print first/);
    expect((await plateNow()).printer.code).toBe(printerCode);
  });

  it("says it is slicing while its older version prints, and why that slice failed", async () => {
    const res = await call("PUT", `/plates/${plateCode}`, on(printerCode));
    const plate = (await res.json()) as PlateDetail;
    expect(plate).toMatchObject({ status: "printing", slicing: true, hasFile: false });
    const after = await settled();
    expect(after).toMatchObject({ status: "printing", hasFile: false });
    expect(after.error).toBeTruthy();
  });

  it("lets go of the print once its printer has nothing on, and is sliced for the other one", async () => {
    says.set(printerId, { connection: "online", gcodeState: "IDLE", subtask: null, trays: [] });
    const res = await call("PUT", `/plates/${plateCode}`, on(otherCode));
    expect(res.status).toBe(200);
    expect((await res.json()) as PlateDetail).toMatchObject({ status: "slicing", slicing: true, taskName: null, sentAt: null, progress: null, printer: { code: otherCode } });
    expect((await settled()).status).toBe("failed");
  });

  it("frees a plate already stuck as printing on a printer that never had it", async () => {
    const { eq } = await import("drizzle-orm");
    await m.db.update(m.schema.plates).set({ status: "printing", taskName: plateCode, sentAt: new Date(), outputPath: null }).where(eq(m.schema.plates.id, plateId));
    says.set(otherId, { connection: "online", gcodeState: "RUNNING", subtask: "Something else", trays: [] });
    const res = await call("PUT", `/plates/${plateCode}`, on(otherCode));
    expect((await res.json()) as PlateDetail).toMatchObject({ status: "slicing", taskName: null });
    await settled();
  });

  it("slices a plate marked as failed that has no file", async () => {
    const { eq } = await import("drizzle-orm");
    await m.db.update(m.schema.plates).set({ status: "failed", printError: "Stopped from here.", outputPath: null }).where(eq(m.schema.plates.id, plateId));
    const res = await call("POST", `/plates/${plateCode}/slice`, {});
    expect(res.status).toBe(202);
    expect((await res.json()) as PlateDetail).toMatchObject({ status: "slicing", printError: null });
    await settled();
  });

  const make = (parts: string[]) =>
    call("POST", "/plates", { plates: [{ ...on(otherCode), after: "save", parts: parts.map((partId) => ({ partId, paint: NO_PAINT, matrices: partId === part.a ? [IDENTITY, IDENTITY, IDENTITY] : [IDENTITY] })) }] });

  it("keeps a plate that could not be sliced until all its parts are on others, then drops it", async () => {
    const { eq } = await import("drizzle-orm");
    await m.db.delete(m.schema.plates).where(eq(m.schema.plates.id, plateId));
    const [bad] = (await (await make([part.a, part.b])).json()) as PlateDetail[];
    await m.db.update(m.schema.plates).set({ status: "failed", error: "No." }).where(eq(m.schema.plates.id, bad!.id));
    // Part B still waits: the failed plate is where it is.
    expect((await make([part.a])).status).toBe(201);
    expect((await call("GET", `/plates/${bad!.code}`)).status).toBe(200);
    expect((await make([part.b])).status).toBe(201);
    expect((await call("GET", `/plates/${bad!.code}`)).status).toBe(404);
  });

  it("never drops a failed plate that was sent, or whose print failed", async () => {
    const { eq } = await import("drizzle-orm");
    await m.db.delete(m.schema.plates).where(eq(m.schema.plates.createdBy, userId));
    const [bad] = (await (await make([part.b])).json()) as PlateDetail[];
    await m.db.update(m.schema.plates).set({ status: "failed", printError: "Stopped.", sentRevision: 1 }).where(eq(m.schema.plates.id, bad!.id));
    expect((await make([part.b])).status).toBe(201);
    expect((await call("GET", `/plates/${bad!.code}`)).status).toBe(200);
  });
});
