/**
 * Taking files out of a print that is already moving, against a real Postgres: the owner cancels one file and an
 * admin rejects one (or the whole print) while other files are on plates or printing. Copies only laid out on a plate
 * come off it; a file with a copy printing stays. Runs only with TEST_DATABASE_URL set:
 *
 *   TEST_DATABASE_URL=postgresql://t:t@localhost:55432/t npx vitest run take-part-out.db
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DEFAULT_SETTINGS } from "@shared/print-settings";
import type { PlateStatus } from "@shared/status";

const url = process.env.TEST_DATABASE_URL;
const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

describe.skipIf(!url)("taking files out of a moving print (database)", () => {
  let m: {
    db: typeof import("@server/db")["db"];
    schema: typeof import("@server/db/schema");
    app: typeof import("@server/app")["app"];
    ids: typeof import("@server/ids");
    orm: typeof import("drizzle-orm");
  };
  const made = { users: [] as string[], printers: [] as string[] };
  const who = { admin: "", member: "", other: "" };
  const cookie = { admin: "", member: "", other: "" };
  let printerId = "";

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const { migrateAndSeed } = await import("@server/db/migrate");
    await migrateAndSeed();
    m = { db: (await import("@server/db")).db, schema: await import("@server/db/schema"), app: (await import("@server/app")).app, ids: await import("@server/ids"), orm: await import("drizzle-orm") };
    const { db, schema, ids } = m;
    const [printer] = await db
      .insert(schema.printers)
      .values({ code: ids.makeCode("printer"), name: "Take out test printer", model: "Bambu Lab P2S", machinePreset: "t", defaultProcess: "t", link: "none" })
      .returning();
    printerId = printer!.id;
    made.printers.push(printerId);
    for (const [key, role] of [["admin", "admin"], ["member", "member"], ["other", "member"]] as const) {
      const [user] = await db
        .insert(schema.users)
        .values({ code: ids.makeCode("user"), name: `Take out ${key}`, email: `takeout-${key}-${ids.uuidv7()}@test.invalid`, role, demo: true })
        .returning();
      who[key] = user!.id;
      made.users.push(user!.id);
      const res = await m.app.request("/api/session", { method: "POST", headers: { host: "localhost", "content-type": "application/json" }, body: JSON.stringify({ user: user!.id }) });
      cookie[key] = /pp_session=[^;]+/.exec(res.headers.get("set-cookie") ?? "")![0];
    }
  });

  afterAll(async () => {
    if (!m) return;
    const { db, schema, orm } = m;
    const own = await db.select({ id: schema.plates.id }).from(schema.plates).where(orm.inArray(schema.plates.createdBy, made.users));
    const jobs = await db.select({ id: schema.jobs.id }).from(schema.jobs).where(orm.inArray(schema.jobs.ownerId, made.users));
    if (own.length) await db.delete(schema.plates).where(orm.inArray(schema.plates.id, own.map((p) => p.id)));
    if (jobs.length) await db.delete(schema.jobs).where(orm.inArray(schema.jobs.id, jobs.map((j) => j.id)));
    await db.delete(schema.sessions).where(orm.inArray(schema.sessions.userId, made.users));
    await db.delete(schema.users).where(orm.inArray(schema.users.id, made.users));
    await db.delete(schema.printers).where(orm.inArray(schema.printers.id, made.printers));
  });

  const call = (as: keyof typeof cookie, method: string, path: string, json?: unknown) =>
    m.app.request(`/api${path}`, {
      method,
      headers: { host: "localhost", origin: "http://localhost", cookie: cookie[as], ...(json !== undefined ? { "content-type": "application/json" } : {}) },
      body: json === undefined ? undefined : JSON.stringify(json),
    });

  /** The member's approved print with `parts` files of two copies each. */
  const newJob = async (parts: number, state: "active" | "review" = "active") => {
    const { db, schema, ids } = m;
    const [job] = await db.insert(schema.jobs).values({ code: ids.makeCode("job"), ownerId: who.member, title: "Take out", state, demo: true }).returning();
    const rows = await db
      .insert(schema.jobParts)
      .values(
        Array.from({ length: parts }, (_, i) => ({
          jobId: job!.id,
          n: i + 1,
          modelPath: `models/${ids.uuidv7()}.stl`,
          modelName: `p${i + 1}.stl`,
          modelBytes: 84,
          modelFormat: "stl" as const,
          quantity: 2,
          material: "PLA",
          colourName: "Black",
          colourHex: "#000000",
        })),
      )
      .returning();
    return { job: job!, parts: rows };
  };

  /** A plate in `status` holding one copy of each part given. */
  const newPlate = async (status: PlateStatus, partIds: string[]) => {
    const { db, schema, ids } = m;
    const [plate] = await db
      .insert(schema.plates)
      .values({ code: ids.makeCode("plate"), printerId, createdBy: who.admin, status, processPreset: "t", filamentPreset: "t", material: "PLA", colourName: "Black", colourHex: "#000000", bedType: "Textured PEI Plate", settings: DEFAULT_SETTINGS, demo: true, sentRevision: status === "printing" ? 1 : null })
      .returning();
    await db.insert(schema.plateObjects).values(partIds.map((partId, i) => ({ plateId: plate!.id, partId, n: i + 1, matrix: I })));
    return plate!;
  };

  const objectsOn = async (plateId: string) => (await m.db.select().from(m.schema.plateObjects).where(m.orm.eq(m.schema.plateObjects.plateId, plateId))).map((o) => o.partId);
  const plateRow = async (plateId: string) => (await m.db.select().from(m.schema.plates).where(m.orm.eq(m.schema.plates.id, plateId)))[0];

  it("the owner cancels a file on a ready plate while another file prints; the plate goes back to a draft", async () => {
    const { job, parts } = await newJob(3);
    await newPlate("printing", [parts[0]!.id]);
    const ready = await newPlate("ready", [parts[1]!.id, parts[2]!.id]);
    const res = await call("member", "PUT", `/jobs/${job.code}/parts/2/cancellation`);
    expect(res.status).toBe(200);
    const view = await res.json();
    expect(view.parts[1].rejected).toMatchObject({ byOwner: true });
    expect(view.state).toBe("active");
    expect(await objectsOn(ready.id)).toEqual([parts[2]!.id]);
    expect((await plateRow(ready.id))!.status).toBe("draft");
  });

  it("the owner cannot cancel a file that is printing, nor someone else's", async () => {
    const { job, parts } = await newJob(2);
    await newPlate("printing", [parts[0]!.id]);
    expect((await call("member", "PUT", `/jobs/${job.code}/parts/1/cancellation`)).status).toBe(409);
    expect((await call("other", "PUT", `/jobs/${job.code}/parts/2/cancellation`)).status).toBe(404);
  });

  it("cancelling the last file left cancels the print", async () => {
    const { job } = await newJob(2, "review");
    expect((await call("member", "PUT", `/jobs/${job.code}/parts/1/cancellation`)).status).toBe(200);
    const res = await call("member", "PUT", `/jobs/${job.code}/parts/2/cancellation`);
    expect((await res.json()).state).toBe("withdrawn");
  });

  it("an admin rejects an approved file on a plate; the empty plate goes, the rest carries on", async () => {
    const { job, parts } = await newJob(2);
    const plate = await newPlate("draft", [parts[0]!.id]);
    const res = await call("admin", "PUT", `/jobs/${job.code}/parts/1/rejection`, { reason: "Too thin" });
    expect(res.status).toBe(200);
    const view = await res.json();
    expect(view.parts[0].rejected).toMatchObject({ reason: "Too thin", byOwner: false });
    expect(view.state).toBe("active");
    expect(await plateRow(plate.id)).toBeUndefined();
  });

  it("an admin cannot reject a file while it prints", async () => {
    const { job, parts } = await newJob(2);
    await newPlate("printing", [parts[0]!.id]);
    expect((await call("admin", "PUT", `/jobs/${job.code}/parts/1/rejection`, {})).status).toBe(409);
  });

  it("an admin rejects a whole approved print with copies on a plate; not while one prints", async () => {
    const { job, parts } = await newJob(2);
    const plate = await newPlate("ready", [parts[0]!.id, parts[1]!.id]);
    const res = await call("admin", "PATCH", `/jobs/${job.code}`, { state: "rejected" });
    expect(res.status).toBe(200);
    expect((await res.json()).state).toBe("rejected");
    expect(await plateRow(plate.id)).toBeUndefined();

    const busy = await newJob(2);
    await newPlate("printing", [busy.parts[0]!.id]);
    expect((await call("admin", "PATCH", `/jobs/${busy.job.code}`, { state: "rejected" })).status).toBe(409);
  });
});
