/**
 * Our plates started on the printer itself, against a real Postgres. Runs only with TEST_DATABASE_URL set
 * (see older-version.db.test.ts).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { DEFAULT_SETTINGS } from "@shared/print-settings";

const url = process.env.TEST_DATABASE_URL;
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

let hear: Array<(id: string, state: any) => void> = [];
vi.mock("@server/links/monitor", async (original) => ({
  ...(await original<typeof import("@server/links/monitor")>()),
  getLink: () => null,
  onPrinterState: (fn: any) => void hear.push(fn),
}));

describe.skipIf(!url)("a plate started on the printer (database)", () => {
  let db: typeof import("@server/db")["db"];
  let s: typeof import("@server/db/schema");
  let ids: typeof import("@server/ids");
  let eq: typeof import("drizzle-orm")["eq"];
  let user = "";
  let partId = "";
  const printer = { a: "", b: "", other: "" };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    await (await import("@server/db/migrate")).migrateAndSeed();
    db = (await import("@server/db")).db;
    s = await import("@server/db/schema");
    ids = await import("@server/ids");
    eq = (await import("drizzle-orm")).eq;
    const addPrinter = async (model: string) => (await db.insert(s.printers).values({ code: ids.makeCode("printer"), name: "T", model, machinePreset: "t", defaultProcess: "t", link: "none" }).returning())[0]!.id;
    printer.a = await addPrinter("Bambu Lab H2C");
    printer.b = await addPrinter("Bambu Lab H2C");
    printer.other = await addPrinter("Bambu Lab P2S");
    user = (await db.insert(s.users).values({ code: ids.makeCode("user"), name: "T", email: `s-${ids.uuidv7()}@test.invalid`, role: "admin", demo: true }).returning())[0]!.id;
    const [job] = await db.insert(s.jobs).values({ code: ids.makeCode("job"), ownerId: user, title: "T", state: "active" }).returning();
    partId = (await db.insert(s.jobParts).values({ jobId: job!.id, n: 1, modelPath: `models/${ids.uuidv7()}.stl`, modelName: "1.stl", modelBytes: 84, modelFormat: "stl", quantity: 3, material: "PLA", colourName: "Black", colourHex: "#000000" }).returning())[0]!.id;
    // Left open by a version that did not match them: the plate was stopped, then started again on the printer.
    old = await addPlate({ status: "failed", printError: "The print was stopped on the printer.", sentBy: user, sentAt: ago(60), finishedAt: ago(30) });
    await db.update(s.plates).set({ taskName: old.code }).where(eq(s.plates.id, old.id));
    const run = { printerId: printer.a, plateId: old.id, source: "portal" as const, sentBy: user, name: "T", file: old.code, reported: { subtask: old.code } };
    await db.insert(s.printRuns).values([{ ...run, status: "cancelled", startedAt: ago(59), endedAt: ago(30) }, { ...run, status: "printing", startedAt: ago(10) }]);
    hear = [];
    await (await import("@server/history/recorder")).startRecorder();
    (await import("@server/bambu/tracker")).startTracker();
  });

  afterAll(async () => {
    if (!db) return;
    for (const id of Object.values(printer)) await db.delete(s.printRuns).where(eq(s.printRuns.printerId, id));
    await db.delete(s.plates).where(eq(s.plates.createdBy, user));
    await db.delete(s.jobs).where(eq(s.jobs.ownerId, user));
    await db.delete(s.users).where(eq(s.users.id, user));
    for (const id of Object.values(printer)) await db.delete(s.printers).where(eq(s.printers.id, id));
  });

  let old: import("@server/db/schema").Plate;
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
  async function addPlate(over: Record<string, unknown>) {
    const [row] = await db
      .insert(s.plates)
      .values({ code: ids.makeCode("plate"), printerId: printer.a, createdBy: user, processPreset: "t", filamentPreset: "t", material: "PLA", colourName: "Black", colourHex: "#000000", bedType: "t", settings: DEFAULT_SETTINGS, outputPath: "x.3mf", ...over } as any)
      .returning();
    await db.insert(s.plateParts).values({ plateId: row!.id, partId, paint: { enforce: [], block: [] }, position: 0 });
    await db.insert(s.plateObjects).values([1, 2].map((n) => ({ plateId: row!.id, partId, n, matrix: IDENTITY })));
    return row!;
  }
  const says = async (id: string, gcodeState: string, subtask: string, printError: number | null = null) => {
    for (const fn of hear) fn(id, { connection: "online", gcodeState, subtask, percent: 5, layer: 1, totalLayers: 9, remainingMinutes: 7, trays: [], trayNow: null, printError, error: null });
    await new Promise((r) => setTimeout(r, 400));
  };
  const plate = async (id: string) => (await db.select().from(s.plates).where(eq(s.plates.id, id)))[0]!;
  const runs = async (id: string) => (await db.select().from(s.printRuns).where(eq(s.printRuns.plateId, id)).orderBy(s.printRuns.startedAt)) as any[];
  const extras = async (id: string) => (await db.select().from(s.plateObjects).where(eq(s.plateObjects.plateId, id))).filter((o) => o.extra).length;

  it("puts right a run already open when the server starts, then follows it to the end", async () => {
    await says(printer.a, "RUNNING", old.code);
    expect(await plate(old.id)).toMatchObject({ status: "printing", printError: null, finishedAt: null });
    expect((await runs(old.id)).map((r) => [r.source, r.sentBy])).toEqual([["portal", user], ["printer", null]]);
    await says(printer.a, "FINISH", old.code);
    expect((await plate(old.id)).status).toBe("printed");
  });

  it("counts a printed plate started again: a plate of its own, the copy still waiting its own and the rest extra", async () => {
    await says(printer.a, "RUNNING", old.code);
    expect((await plate(old.id)).status).toBe("printed");
    const again = (await db.select().from(s.plates).where(eq(s.plates.createdBy, user))).find((p) => p.id !== old.id)!;
    expect(again).toMatchObject({ status: "printing", taskName: old.code, printerId: printer.a });
    expect(await extras(again.id)).toBe(1);
    expect(await runs(again.id)).toMatchObject([{ source: "printer", sentBy: null, status: "printing" }]);
    await says(printer.a, "FINISH", old.code);
    expect((await plate(again.id)).status).toBe("printed");
    await db.delete(s.printRuns).where(eq(s.printRuns.plateId, again.id));
    await db.delete(s.plates).where(eq(s.plates.id, again.id));
  });

  it("keeps the sender of a print sent from here", async () => {
    const p = await addPlate({ status: "sending", sentBy: user, sentAt: new Date() });
    await db.update(s.plates).set({ taskName: p.code }).where(eq(s.plates.id, p.id));
    await says(printer.a, "RUNNING", p.code);
    expect((await plate(p.id)).status).toBe("printing");
    expect(await runs(p.id)).toMatchObject([{ source: "portal", sentBy: user }]);
    await says(printer.a, "FINISH", p.code);
    await db.delete(s.plates).where(eq(s.plates.id, p.id));
  });

  it("follows a downloaded file to another printer of the model; copies printed elsewhere meanwhile are extra", async () => {
    // 3 wanted, 2 printed on the first plate: one of this plate's two is still waiting.
    const p = await addPlate({ status: "failed", printError: "x" });
    await says(printer.b, "RUNNING", `${p.code}-Ava`);
    expect(await plate(p.id)).toMatchObject({ status: "printing", printerId: printer.b, taskName: `${p.code}-Ava` });
    expect(await extras(p.id)).toBe(1);
    // Marked by hand while it prints: the next report does not undo that.
    await db.update(s.plates).set({ status: "failed", finishedAt: new Date() }).where(eq(s.plates.id, p.id));
    await says(printer.b, "PAUSE", `${p.code}-Ava`);
    expect((await plate(p.id)).status).toBe("failed");
  });

  it("does not move a plate to another model", async () => {
    const p = await addPlate({ status: "ready" });
    await says(printer.other, "RUNNING", p.code);
    expect(await plate(p.id)).toMatchObject({ status: "ready", printerId: printer.a });
    expect(await runs(p.id)).toMatchObject([{ source: "printer" }]);
  });

  it("puts a stopped plate back to ready, and fails one only when the printer had trouble", async () => {
    const p = await addPlate({ status: "ready" });
    for (const [end, error] of [["FAILED", null], ["FAILED", 0x0300400c], ["IDLE", null]] as const) {
      await says(printer.a, "RUNNING", p.code);
      expect((await plate(p.id)).status).toBe("printing");
      await says(printer.a, end, p.code, error);
      expect(await plate(p.id)).toMatchObject({ status: "ready", printError: null, taskName: null, sentAt: null });
    }
    expect((await runs(p.id)).map((r) => r.status)).toEqual(["cancelled", "cancelled", "cancelled"]);
    const { lastOutsideRuns } = await import("@server/printer-jobs");
    expect((await lastOutsideRuns([printer.a])).get(printer.a)).toMatchObject({ ended: "cancelled", name: p.name });
    await says(printer.a, "RUNNING", p.code);
    await says(printer.a, "FAILED", p.code, 0x0300800a);
    expect((await plate(p.id)).status).toBe("failed");
  });
});
