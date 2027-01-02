/**
 * Filament limits against a real Postgres: what counts towards a member's usage, the limits by role, the
 * default from the environment, and the admin-only Users routes. Runs only with TEST_DATABASE_URL set:
 *
 *   TEST_DATABASE_URL=postgresql://t:t@localhost:55432/t npx vitest run quota.db
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DEFAULT_SETTINGS } from "@shared/print-settings";
import type { PlateStatus } from "@shared/status";

const url = process.env.TEST_DATABASE_URL;
const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

describe.skipIf(!url)("filament limits (database)", () => {
  let m: {
    db: typeof import("@server/db")["db"];
    schema: typeof import("@server/db/schema");
    app: typeof import("@server/app")["app"];
    quota: typeof import("@server/quota");
    ids: typeof import("@server/ids");
    orm: typeof import("drizzle-orm");
  };
  const made = { users: [] as string[], jobs: [] as string[], plates: [] as string[] };
  const cookie: Record<string, string> = {};
  let printerId = "";
  let admin = { id: "", code: "" };
  let member = { id: "", code: "" };
  const savedEnv = process.env.FILAMENT_QUOTA_GRAMS;

  const makeUser = async (role: "admin" | "maker" | "member", extra: Partial<typeof m.schema.users.$inferInsert> = {}) => {
    const { db, schema, ids } = m;
    const [user] = await db.insert(schema.users).values({ code: ids.makeCode("user"), name: `Quota ${role}`, email: `quota-${ids.uuidv7()}@test.invalid`, role, demo: true, ...extra }).returning();
    made.users.push(user!.id);
    const res = await m.app.request("/api/session", { method: "POST", headers: { host: "localhost", "content-type": "application/json" }, body: JSON.stringify({ user: user!.id }) });
    cookie[user!.id] = /pp_session=[^;]+/.exec(res.headers.get("set-cookie") ?? "")![0];
    return { id: user!.id, code: user!.code };
  };

  const call = (as: { id: string }, path: string, method = "GET", json?: unknown) =>
    m.app.request(`/api${path}`, { method, headers: { host: "localhost", cookie: cookie[as.id]!, "content-type": "application/json" }, body: json === undefined ? undefined : JSON.stringify(json) });

  /** A print of `parts` (weight of one copy, copies), in `jobState`; `rejected` parts are rejected files. */
  const newJob = async (ownerId: string, parts: Array<{ grams: number | null; quantity: number; rejected?: boolean; byHand?: number }>, jobState: "active" | "rejected" | "withdrawn" = "active") => {
    const { db, schema, ids } = m;
    const [job] = await db.insert(schema.jobs).values({ code: ids.makeCode("job"), ownerId, title: "Quota test", state: jobState, demo: true }).returning();
    made.jobs.push(job!.id);
    const rows = await db
      .insert(schema.jobParts)
      .values(
        parts.map((p, i) => ({
          jobId: job!.id,
          n: i + 1,
          modelPath: `models/${ids.uuidv7()}.stl`,
          modelName: "x.stl",
          modelBytes: 84,
          modelFormat: "stl" as const,
          quantity: p.quantity,
          grams: p.grams,
          printedByHand: p.byHand ?? 0,
          rejectedAt: p.rejected ? new Date() : null,
          material: "PLA",
          colourName: "White",
          colourHex: "#ffffff",
        })),
      )
      .returning();
    return { job: job!, parts: rows };
  };

  const newPlate = async (status: PlateStatus, copies: Array<{ partId: string; extra: boolean }>) => {
    const { db, schema, ids } = m;
    const [plate] = await db
      .insert(schema.plates)
      .values({ code: ids.makeCode("plate"), printerId, createdBy: admin.id, status, processPreset: "t", filamentPreset: "t", material: "PLA", colourName: "White", colourHex: "#ffffff", bedType: "Textured PEI Plate", settings: DEFAULT_SETTINGS, demo: true })
      .returning();
    made.plates.push(plate!.id);
    await db.insert(schema.plateObjects).values(copies.map((c, i) => ({ plateId: plate!.id, partId: c.partId, n: i + 1, matrix: I, extra: c.extra })));
  };

  const usedBy = async (id: string) => (await m.quota.usageFor([id])).get(id);

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    delete process.env.FILAMENT_QUOTA_GRAMS;
    const { migrateAndSeed } = await import("@server/db/migrate");
    await migrateAndSeed();
    m = {
      db: (await import("@server/db")).db,
      schema: await import("@server/db/schema"),
      app: (await import("@server/app")).app,
      quota: await import("@server/quota"),
      ids: await import("@server/ids"),
      orm: await import("drizzle-orm"),
    };
    let [printer] = await m.db.select().from(m.schema.printers).limit(1);
    if (!printer) {
      [printer] = await m.db.insert(m.schema.printers).values({ code: m.ids.makeCode("printer"), name: "Quota test", model: "Bambu Lab P2S", machinePreset: "Bambu Lab P2S 0.4 nozzle", defaultProcess: "0.20mm Standard @BBL P2S" }).returning();
    }
    printerId = printer!.id;
    admin = await makeUser("admin");
    member = await makeUser("member");
  });

  afterAll(async () => {
    if (savedEnv === undefined) delete process.env.FILAMENT_QUOTA_GRAMS;
    else process.env.FILAMENT_QUOTA_GRAMS = savedEnv;
    if (!m) return;
    const { db, schema, orm } = m;
    if (made.plates.length) await db.delete(schema.plates).where(orm.inArray(schema.plates.id, made.plates));
    if (made.jobs.length) await db.delete(schema.jobs).where(orm.inArray(schema.jobs.id, made.jobs));
    if (made.users.length) {
      await db.delete(schema.sessions).where(orm.inArray(schema.sessions.userId, made.users));
      await db.delete(schema.users).where(orm.inArray(schema.users.id, made.users));
    }
  });

  it("an upload counts weight × copies, and unweighed files count 0", async () => {
    const u = await makeUser("member");
    await newJob(u.id, [{ grams: 10, quantity: 3 }, { grams: null, quantity: 5 }]);
    expect(await usedBy(u.id)).toBe(30);
  });

  it("a rejected file counts 0, unless copies were printed", async () => {
    const u = await makeUser("member");
    await newJob(u.id, [{ grams: 10, quantity: 4, rejected: true }]);
    expect(await usedBy(u.id)).toBe(0);
    const { parts } = await newJob(u.id, [{ grams: 10, quantity: 4, rejected: true, byHand: 1 }]);
    await newPlate("printed", [{ partId: parts[0]!.id, extra: false }, { partId: parts[0]!.id, extra: false }]);
    expect(await usedBy(u.id)).toBe(30);
  });

  it("a cancelled print counts only the copies already printed", async () => {
    const u = await makeUser("member");
    const { parts } = await newJob(u.id, [{ grams: 10, quantity: 5 }], "withdrawn");
    await newPlate("printed", [{ partId: parts[0]!.id, extra: false }, { partId: parts[0]!.id, extra: false }]);
    await newPlate("ready", [{ partId: parts[0]!.id, extra: false }]);
    expect(await usedBy(u.id)).toBe(20);
    await newJob(u.id, [{ grams: 10, quantity: 5 }], "rejected");
    expect(await usedBy(u.id)).toBe(20);
  });

  it("extra copies never count", async () => {
    const u = await makeUser("member");
    const { parts } = await newJob(u.id, [{ grams: 10, quantity: 1 }]);
    await newPlate("printed", [{ partId: parts[0]!.id, extra: true }, { partId: parts[0]!.id, extra: true }]);
    expect(await usedBy(u.id)).toBe(10);
    const { parts: dead } = await newJob(u.id, [{ grams: 10, quantity: 1 }], "withdrawn");
    await newPlate("printed", [{ partId: dead[0]!.id, extra: true }]);
    expect(await usedBy(u.id)).toBe(10);
  });

  it("limits: default from the environment, own number, off, and none for makers", async () => {
    const { quotaOf } = m.quota;
    const a = await makeUser("member");
    const [row] = await m.db.select().from(m.schema.users).where(m.orm.eq(m.schema.users.id, a.id));
    expect(quotaOf(row!, 0).limit).toBe(120);
    process.env.FILAMENT_QUOTA_GRAMS = "200";
    expect(quotaOf(row!, 0)).toMatchObject({ limit: 200, defaultLimit: 200, custom: false });
    process.env.FILAMENT_QUOTA_GRAMS = "-5";
    expect(m.quota.defaultQuotaGrams()).toBe(120);
    process.env.FILAMENT_QUOTA_GRAMS = "abc";
    expect(m.quota.defaultQuotaGrams()).toBe(120);
    delete process.env.FILAMENT_QUOTA_GRAMS;
    expect(quotaOf({ ...row!, quotaGrams: 50 }, 0)).toMatchObject({ limit: 50, custom: true });
    expect(quotaOf({ ...row!, quotaOff: true }, 0)).toMatchObject({ limit: null, off: true });
    const maker = await makeUser("maker");
    await newJob(maker.id, [{ grams: 10, quantity: 2 }]);
    const [makerRow] = await m.db.select().from(m.schema.users).where(m.orm.eq(m.schema.users.id, maker.id));
    expect(quotaOf(makerRow!, (await usedBy(maker.id))!)).toMatchObject({ limit: null, used: 20 });
    const me = await (await call(maker, "/me")).json();
    expect(me.quota).toBeNull();
  });

  it("Users routes: 404 for members, listing, detail and the quota change", async () => {
    expect((await call(member, "/users")).status).toBe(404);
    expect((await call(member, `/users/${member.code}`)).status).toBe(404);
    expect((await call(member, `/users/${member.code}/quota`, "PATCH", { off: true })).status).toBe(404);

    const list = await (await call(admin, `/users?q=${encodeURIComponent(member.code)}&role=member`)).json();
    expect(list.users.map((u: { code: string }) => u.code)).toEqual([member.code]);
    expect((await call(admin, "/users/U-ZZZZZ")).status).toBe(404);

    const set = await call(admin, `/users/${member.code}/quota`, "PATCH", { grams: 75 });
    expect(set.status).toBe(200);
    expect((await set.json()).quota).toMatchObject({ limit: 75, custom: true, off: false });
    expect((await (await call(admin, `/users/${member.code}/quota`, "PATCH", { off: true })).json()).quota).toMatchObject({ limit: null, off: true });
    expect((await (await call(admin, `/users/${member.code}/quota`, "PATCH", { default: true })).json()).quota).toMatchObject({ limit: 120, custom: false, off: false });
    expect((await call(admin, `/users/${member.code}/quota`, "PATCH", { grams: 5, extra: 1 })).status).toBe(400);
    expect((await call(admin, `/users/${member.code}/quota`, "PATCH", { grams: -1 })).status).toBe(400);
    expect((await call(admin, `/users/${member.code}/quota`, "PATCH", { grams: 1.5 })).status).toBe(400);
    expect((await call(admin, `/users/${admin.code}/quota`, "PATCH", { off: true })).status).toBe(409);
  });
});
