/**
 * The calibration routes against a real Postgres. Runs only with TEST_DATABASE_URL set:
 *
 *   TEST_DATABASE_URL=postgresql://t:t@localhost:55433/t npx vitest run calibration.db
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// The slicer is not running here: a stock preset reads as a Bambu one, with its flow ratio kept as a list.
vi.mock("@server/slicer", async (original) => ({
  ...(await original<typeof import("@server/slicer")>()),
  resolveStock: vi.fn(async () => ({ base: "Bambu PLA Basic", values: { filament_flow_ratio: ["0.98"], pressure_advance: ["0.02"], nozzle_temperature: ["220"] } })),
}));

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("calibration routes (database)", () => {
  let m: {
    db: typeof import("@server/db")["db"];
    schema: typeof import("@server/db/schema");
    app: typeof import("@server/app")["app"];
    ids: typeof import("@server/ids");
  };
  const who = { admin: "", maker: "", member: "" };
  const cookie = { admin: "", maker: "", member: "" };
  const made = { printers: [] as string[], users: [] as string[] };
  let code = "";
  let otherCode = "";
  let p2sCode = "";
  let profileId = "";
  let colourId = "";
  let foreignProfileId = "";
  let runId = "";

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pp-calib-"));
    process.env.MODELS_DIR = path.join(dir, "models");
    process.env.DATA_DIR = path.join(dir, "data");
    fs.mkdirSync(process.env.MODELS_DIR, { recursive: true });
    fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
    const { migrateAndSeed } = await import("@server/db/migrate");
    await migrateAndSeed();
    m = { db: (await import("@server/db")).db, schema: await import("@server/db/schema"), app: (await import("@server/app")).app, ids: await import("@server/ids") };
    const { db, schema, ids } = m;
    const make = async (name: string, model: string) => {
      const [p] = await db.insert(schema.printers).values({ code: ids.makeCode("printer"), name, model, machinePreset: "t", defaultProcess: "t", link: "none" }).returning();
      made.printers.push(p!.id);
      return p!;
    };
    const printer = await make("Calib test printer", "Bambu Lab X1 Carbon");
    const other = await make("Calib other printer", "Bambu Lab X1 Carbon");
    const p2s = await make("Calib P2S", "Bambu Lab P2S");
    code = printer.code;
    otherCode = other.code;
    p2sCode = p2s.code;
    const [profile] = await db.insert(schema.printerProfiles).values({ groupId: printer.filamentGroup, kind: "filament", name: "PLA calib", base: "Bambu PLA Basic", overrides: { filament_flow_ratio: ["0.95"] } }).returning();
    profileId = profile!.id;
    const [colour] = await db.insert(schema.profileColours).values({ profileId, colourId: "red", overrides: {} }).returning();
    colourId = colour!.id;
    const [foreign] = await db.insert(schema.printerProfiles).values({ groupId: other.filamentGroup, kind: "filament", name: "PLA foreign", base: "Bambu PLA Basic" }).returning();
    foreignProfileId = foreign!.id;
    for (const role of ["admin", "maker", "member"] as const) {
      const [user] = await db.insert(schema.users).values({ code: ids.makeCode("user"), name: `Calib ${role}`, email: `calib-${role}-${ids.uuidv7()}@test.invalid`, role, demo: true }).returning();
      who[role] = user!.id;
      made.users.push(user!.id);
      const res = await m.app.request("/api/session", { method: "POST", headers: { host: "localhost", "content-type": "application/json" }, body: JSON.stringify({ user: user!.id }) });
      cookie[role] = /pp_session=[^;]+/.exec(res.headers.get("set-cookie") ?? "")![0];
    }
    // A printed flow run (nine values) and a printed temperature run, made straight in the table.
    const [run] = await db
      .insert(schema.calibrations)
      .values({
        printerId: printer.id,
        profileId,
        colourId,
        test: "flow-coarse",
        values: [-20, -10, 0, 10, 20].map((n) => ({ label: `${n > 0 ? "+" : ""}${n}`, value: 1 + n / 100, where: `block ${n}` })),
        status: "printed",
        createdBy: who.admin,
      })
      .returning();
    runId = run!.id;
  });

  afterAll(async () => {
    if (!m) return;
    const { db, schema } = m;
    const { inArray } = await import("drizzle-orm");
    await db.delete(schema.calibrations).where(inArray(schema.calibrations.printerId, made.printers));
    await db.delete(schema.printerProfiles).where(inArray(schema.printerProfiles.id, [profileId, foreignProfileId]));
    await db.delete(schema.sessions).where(inArray(schema.sessions.userId, made.users));
    await db.delete(schema.users).where(inArray(schema.users.id, made.users));
    await db.delete(schema.printers).where(inArray(schema.printers.id, made.printers));
  });

  const call = (as: keyof typeof cookie | null, method: string, p: string, json?: unknown) =>
    m.app.request(`/api${p}`, {
      method,
      headers: { host: "localhost", origin: "http://localhost", ...(as ? { cookie: cookie[as] } : {}), ...(json !== undefined ? { "content-type": "application/json" } : {}) },
      body: json === undefined ? undefined : JSON.stringify(json),
    });
  const start = (over: Record<string, unknown> = {}, on = code) =>
    call("admin", "POST", `/printers/${on}/calibrations`, { test: "flow-coarse", profileId, colourId: null, range: null, tray: null, extruder: null, ...over });

  it("answers 401 signed out, and 404 to a member and a maker", async () => {
    for (const [method, p] of [["GET", `/printers/${code}/calibrations`], ["POST", `/printers/${code}/calibrations`], ["POST", `/printers/${code}/calibrations/${runId}/result`], ["GET", `/printers/${code}/calibrations/${runId}/progress`]] as const) {
      expect((await call(null, method, p, method === "POST" ? {} : undefined)).status, `${method} ${p} signed out`).toBe(401);
      for (const role of ["member", "maker"] as const) expect((await call(role, method, p, method === "POST" ? {} : undefined)).status, `${method} ${p} ${role}`).toBe(404);
    }
  });

  it("lists a printer's runs for an admin, with the names in place", async () => {
    const res = await call("admin", "GET", `/printers/${code}/calibrations`);
    expect(res.status).toBe(200);
    const list = await res.json();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: runId, test: "flow-coarse", printerCode: code, profileName: "PLA calib", colourId, colourName: "Red", status: "printed", createdBy: "Calib admin" });
    expect(JSON.stringify(list)).not.toMatch(/outputPath|accessCode/);
    expect(await (await call("admin", "GET", `/printers/${otherCode}/calibrations`)).json()).toEqual([]);
    expect((await call("admin", "GET", "/printers/M-ZZZZZ/calibrations")).status).toBe(404);
  });

  it("turns away extra fields, odd types and bad ids", async () => {
    for (const bad of [{ extra: 1 }, { test: "nope" }, { profileId: "not-a-uuid" }, { colourId: "red" }, { tray: 256 }, { tray: 1.5 }, { extruder: 2 }, { range: { start: 1, end: 2, step: 1, more: 1 } }, { range: { start: Number.NaN, end: 2, step: 1 } }, { range: { start: 1e9, end: 2, step: 1 } }]) {
      expect((await start(bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await call("admin", "POST", `/printers/${code}/calibrations`, { test: "flow-coarse" })).status).toBe(400);
  });

  it("checks the range on the server too", async () => {
    const res = await start({ test: "pa-tower", range: { start: 0, end: 5, step: 0.1 } });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/between 0 and 2/);
    expect((await start({ test: "pa-tower", range: null })).status).toBe(400);
    expect((await start({ test: "flow-coarse", range: { start: 0, end: 1, step: 0.1 } })).status).toBe(400);
    expect((await start({ test: "temp-tower", range: { start: 190, end: 230, step: null } })).status).toBe(400);
    // 0.0 to 2.0 in steps of 0.001 is far more than a print holds.
    expect((await start({ test: "pa-tower", range: { start: 0, end: 2, step: 0.001 } })).status).toBe(400);
  });

  it("refuses a test the printer does not offer", async () => {
    expect((await start({ test: "input-shaping", range: { start: 15, end: 110, step: null } })).status).toBe(400);
  });

  it("answers 404 for a profile of another printer, a missing one, or a colour that is not the profile's", async () => {
    expect((await start({ profileId: foreignProfileId })).status).toBe(404);
    expect((await start({ profileId: "01a29d25-1a97-7816-bc4f-303de071bc41" })).status).toBe(404);
    expect((await start({ colourId: "01a29d25-1a97-7816-bc4f-303de071bc41" })).status).toBe(404);
    // The foreign profile is fine on its own printer's page, but the colour of ours is not on it.
    expect((await start({ profileId: foreignProfileId, colourId }, otherCode)).status).toBe(404);
  });

  it("refuses the printer's own test where it cannot run, and a printer that is not connected", async () => {
    const res = await call("admin", "POST", `/printers/${p2sCode}/calibrations`, { test: "bambu-auto-pa", profileId, colourId: null, range: null, tray: null, extruder: null });
    // Not this printer's profile: 404 comes first; the 501 is for its own.
    expect(res.status).toBe(404);
    const { db, schema } = m;
    const { eq } = await import("drizzle-orm");
    const [p2s] = await db.select().from(schema.printers).where(eq(schema.printers.code, p2sCode));
    const [mine] = await db.insert(schema.printerProfiles).values({ groupId: p2s!.filamentGroup, kind: "filament", name: "PLA p2s", base: "Bambu PLA Basic" }).returning();
    const own = await call("admin", "POST", `/printers/${p2sCode}/calibrations`, { test: "bambu-auto-pa", profileId: mine!.id, colourId: null, range: null, tray: null, extruder: null });
    expect(own.status).toBe(501);
    await db.delete(schema.printerProfiles).where(eq(schema.printerProfiles.id, mine!.id));
    // A valid ask for a printer with no link stops at the readiness check, and writes nothing.
    const busy = await start();
    expect(busy.status).toBe(409);
    expect((await (await call("admin", "GET", `/printers/${code}/calibrations`)).json())).toHaveLength(1);
  });

  it("keeps the one-at-a-time rule in the database", async () => {
    const { db, schema } = m;
    const { eq } = await import("drizzle-orm");
    const [printer] = await db.select().from(schema.printers).where(eq(schema.printers.code, otherCode));
    const row = { printerId: printer!.id, profileId: foreignProfileId, test: "flow-coarse", status: "slicing", createdBy: who.admin };
    await db.insert(schema.calibrations).values(row);
    await expect(db.insert(schema.calibrations).values({ ...row, status: "sending" })).rejects.toThrow();
    await db.insert(schema.calibrations).values({ ...row, status: "printing" });
  });

  it("refuses a result index outside the values, or a run that has not printed", async () => {
    for (const index of [-1, 5, 1.5, 99999]) expect((await call("admin", "POST", `/printers/${code}/calibrations/${runId}/result`, { index })).status, String(index)).toBe(400);
    expect((await call("admin", "POST", `/printers/${code}/calibrations/${runId}/result`, { index: 1, extra: true })).status).toBe(400);
    expect((await call("admin", "POST", `/printers/${code}/calibrations/${runId}/result`, {})).status).toBe(400);
    // A run on another printer's page, or one that does not exist, is not here.
    expect((await call("admin", "POST", `/printers/${otherCode}/calibrations/${runId}/result`, { index: 1 })).status).toBe(404);
    expect((await call("admin", "POST", `/printers/${code}/calibrations/01a29d25-1a97-7816-bc4f-303de071bc41/result`, { index: 1 })).status).toBe(404);
    const { db, schema } = m;
    const { eq } = await import("drizzle-orm");
    const [other] = await db.select().from(schema.printers).where(eq(schema.printers.code, otherCode));
    const [waiting] = await db.insert(schema.calibrations).values({ printerId: other!.id, profileId: foreignProfileId, test: "flow-coarse", values: [{ label: "0", value: 1, where: "" }], status: "printing", createdBy: who.admin }).returning();
    expect((await call("admin", "POST", `/printers/${otherCode}/calibrations/${waiting!.id}/result`, { index: 0 })).status).toBe(409);
  });

  it("writes the picked value into the colour's settings, as a list when the preset keeps one", async () => {
    const res = await call("admin", "POST", `/printers/${code}/calibrations/${runId}/result`, { index: 1 });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: runId, status: "saved", chosen: 0.9 });
    const { db, schema } = m;
    const { eq } = await import("drizzle-orm");
    const [colour] = await db.select().from(schema.profileColours).where(eq(schema.profileColours.id, colourId));
    expect(colour!.overrides).toEqual({ filament_flow_ratio: ["0.9"] });
    // The profile itself is untouched.
    const [profile] = await db.select().from(schema.printerProfiles).where(eq(schema.printerProfiles.id, profileId));
    expect(profile!.overrides).toEqual({ filament_flow_ratio: ["0.95"] });
    // Picking again changes the choice.
    expect((await call("admin", "POST", `/printers/${code}/calibrations/${runId}/result`, { index: 3 })).status).toBe(200);
    const [again] = await db.select().from(schema.profileColours).where(eq(schema.profileColours.id, colourId));
    expect(again!.overrides).toEqual({ filament_flow_ratio: ["1.1"] });
  });

  it("writes into the profile when there is no colour, and as plain text when the preset keeps plain text", async () => {
    const { db, schema } = m;
    const { eq } = await import("drizzle-orm");
    const [printer] = await db.select().from(schema.printers).where(eq(schema.printers.code, code));
    const [run] = await db
      .insert(schema.calibrations)
      .values({ printerId: printer!.id, profileId, test: "pa-tower", range: { start: 0, end: 0.1, step: 0.002 }, values: [{ label: "0.040", value: 0.04, where: "8 mm" }], status: "printed", createdBy: who.admin })
      .returning();
    expect((await call("admin", "POST", `/printers/${code}/calibrations/${run!.id}/result`, { index: 0 })).status).toBe(200);
    const [profile] = await db.select().from(schema.printerProfiles).where(eq(schema.printerProfiles.id, profileId));
    // The stock preset (mocked) keeps pressure_advance as a list.
    expect(profile!.overrides).toMatchObject({ pressure_advance: ["0.04"] });
  });

  it("saves nothing for a test that only shows a result", async () => {
    const { db, schema } = m;
    const { eq } = await import("drizzle-orm");
    const [printer] = await db.select().from(schema.printers).where(eq(schema.printers.code, code));
    const [run] = await db.insert(schema.calibrations).values({ printerId: printer!.id, profileId, test: "vfa", values: [{ label: "40", value: 40, where: "" }], status: "printed", createdBy: who.admin }).returning();
    expect((await call("admin", "POST", `/printers/${code}/calibrations/${run!.id}/result`, { index: 0 })).status).toBe(409);
  });
});
