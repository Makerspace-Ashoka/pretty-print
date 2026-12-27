/**
 * Extra copies against a real Postgres: a part with copies still waiting has
 * no reprints. A save turns them into the job's own, and the start-up repair
 * fixes plates saved before that (P-AQ60V: its part's only copy printed as an
 * extra one beside a failed plate). Runs only with TEST_DATABASE_URL set:
 *
 *   TEST_DATABASE_URL=postgresql://t:t@localhost:55432/t npx vitest run extras.db
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DEFAULT_SETTINGS } from "@shared/print-settings";
import type { PlateStatus } from "@shared/status";

const url = process.env.TEST_DATABASE_URL;
const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const paint = { enforce: [], block: [] };

describe.skipIf(!url)("extra copies while the part waits (database)", () => {
  let m: {
    db: typeof import("@server/db")["db"];
    schema: typeof import("@server/db/schema");
    plates: typeof import("@server/plates");
    ids: typeof import("@server/ids");
    orm: typeof import("drizzle-orm");
  };
  const made = { users: [] as string[], jobs: [] as string[], plates: [] as string[] };
  let printerId = "";
  let userId = "";

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const { migrateAndSeed } = await import("@server/db/migrate");
    await migrateAndSeed();
    m = {
      db: (await import("@server/db")).db,
      schema: await import("@server/db/schema"),
      plates: await import("@server/plates"),
      ids: await import("@server/ids"),
      orm: await import("drizzle-orm"),
    };
    const { db, schema, ids } = m;
    let [printer] = await db.select().from(schema.printers).limit(1);
    if (!printer) {
      [printer] = await db.insert(schema.printers).values({ code: ids.makeCode("printer"), name: "Extras test", model: "Bambu Lab P2S", machinePreset: "Bambu Lab P2S 0.4 nozzle", defaultProcess: "0.20mm Standard @BBL P2S" }).returning();
    }
    printerId = printer!.id;
    const [user] = await db
      .insert(schema.users)
      .values({ code: ids.makeCode("user"), name: "Extras Test", email: `extras-${ids.uuidv7()}@test.invalid`, role: "admin", demo: true })
      .returning();
    userId = user!.id;
    made.users.push(userId);
  });

  afterAll(async () => {
    if (!m) return;
    const { db, schema, orm } = m;
    if (made.plates.length) await db.delete(schema.plates).where(orm.inArray(schema.plates.id, made.plates));
    if (made.jobs.length) await db.delete(schema.jobs).where(orm.inArray(schema.jobs.id, made.jobs));
    if (made.users.length) await db.delete(schema.users).where(orm.inArray(schema.users.id, made.users));
  });

  /** A job in the queue with one part of `quantity` copies. */
  const newPart = async (quantity = 1) => {
    const { db, schema, ids } = m;
    const [job] = await db.insert(schema.jobs).values({ code: ids.makeCode("job"), ownerId: userId, title: "Extras test", state: "active", demo: true }).returning();
    made.jobs.push(job!.id);
    const [part] = await db
      .insert(schema.jobParts)
      .values({ jobId: job!.id, n: 1, modelPath: `models/${ids.uuidv7()}.stl`, modelName: "x.stl", modelBytes: 84, modelFormat: "stl", quantity, material: "PLA", colourName: "White", colourHex: "#ffffff" })
      .returning();
    return part!.id;
  };

  /** A plate in `status` holding the given copies of a part. */
  const newPlate = async (status: PlateStatus, copies: Array<{ partId: string; extra: boolean }>) => {
    const { db, schema, ids } = m;
    const [plate] = await db
      .insert(schema.plates)
      .values({ code: ids.makeCode("plate"), printerId, createdBy: userId, status, processPreset: "t", filamentPreset: "t", material: "PLA", colourName: "White", colourHex: "#ffffff", bedType: "Textured PEI Plate", settings: DEFAULT_SETTINGS, demo: true })
      .returning();
    made.plates.push(plate!.id);
    if (copies.length) await db.insert(schema.plateObjects).values(copies.map((c, i) => ({ plateId: plate!.id, partId: c.partId, n: i + 1, matrix: I, extra: c.extra })));
    return plate!.id;
  };

  const extraOf = async (plateId: string) =>
    (await m.db.select({ extra: m.schema.plateObjects.extra }).from(m.schema.plateObjects).where(m.orm.eq(m.schema.plateObjects.plateId, plateId))).map((o) => o.extra);

  it("a save makes an extra copy the job's own while one waits", async () => {
    const partId = await newPart(1);
    await newPlate("failed", [{ partId, extra: false }]); // a failed plate holds nothing
    const [parts] = await m.plates.inTransaction((tx) => m.plates.extrasAsOwn(tx, [[{ partId, paint, matrices: [I], extras: 1 }]]));
    expect(parts![0]!.extras).toBe(0);
  });

  it("a save keeps it extra when every copy is on a plate", async () => {
    const partId = await newPart(1);
    await newPlate("ready", [{ partId, extra: false }]);
    const [parts] = await m.plates.inTransaction((tx) => m.plates.extrasAsOwn(tx, [[{ partId, paint, matrices: [I], extras: 1 }]]));
    expect(parts![0]!.extras).toBe(1);
  });

  it("editing a plate counts its own copies as free", async () => {
    const partId = await newPart(1);
    const plateId = await newPlate("ready", [{ partId, extra: true }]);
    const [parts] = await m.plates.inTransaction((tx) => m.plates.extrasAsOwn(tx, [[{ partId, paint, matrices: [I], extras: 1 }]], plateId));
    expect(parts![0]!.extras).toBe(0);
  });

  it("the start-up repair fixes a printed extra copy of an unprinted part, and leaves real reprints", async () => {
    const partId = await newPart(1);
    await newPlate("failed", [{ partId, extra: false }]);
    const printed = await newPlate("printed", [{ partId, extra: true }]);
    const planned = await newPlate("ready", [{ partId, extra: true }]);
    await m.plates.repairExtras();
    expect(await extraOf(printed)).toEqual([false]);
    expect(await extraOf(planned)).toEqual([true]);
  });
});
