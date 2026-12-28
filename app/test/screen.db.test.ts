/**
 * Pretty Screen's code, the light and the fan and speed through the real routes, against a real Postgres, a pretend
 * Moonraker on this machine and a pretend Pretty Screen. Runs only with TEST_DATABASE_URL set (see roles.db.test.ts).
 */
import { EventEmitter } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";

import { useScreenConnector, type ScreenClient } from "@server/links/pretty-screen";

const url = process.env.TEST_DATABASE_URL;
const GOOD = "ABCD2345";

/** Answers as the printer does: lets the right code in, reports, and does what it is told. */
class Screen extends EventEmitter implements ScreenClient {
  static report: Record<string, unknown> = {};
  static asked: Array<Record<string, unknown>> = [];
  static down = false;
  connected = false;
  constructor(code: string) {
    super();
    setTimeout(() => {
      if (Screen.down) return this.emit("error", new Error("connect ECONNREFUSED"));
      if (code !== GOOD) return this.emit("error", Object.assign(new Error("Connection refused: Not authorized"), { code: 5 }));
      this.connected = true;
      this.emit("connect");
    }, 5);
  }
  private say(body: unknown) {
    this.emit("message", "device/M-TEST/report", Buffer.from(JSON.stringify(body)));
  }
  subscribe() {
    setTimeout(() => this.say(Screen.report), 5);
  }
  publish(_topic: string, message: string, _o: unknown, callback: (error?: Error | null) => void) {
    const ask = JSON.parse(message);
    Screen.asked.push(ask);
    callback();
    setTimeout(() => {
      const stuck = ask.command === "set_light" && Screen.report.light === null;
      if (ask.command === "set_light" && !stuck) this.say((Screen.report = { ...Screen.report, light: ask.on }));
      this.say({ reply: { sequence_id: ask.sequence_id, command: ask.command, ok: !stuck, message: stuck ? "The chamber light does not answer." : "Done." } });
    }, 5);
  }
  end() {
    this.connected = false;
  }
}

/** Just enough of Moonraker to be online and idle, with no light of its own. */
async function moonraker(): Promise<{ server: Server; port: number }> {
  const server = createServer((_req, res) => res.setHeader("content-type", "application/json").end(JSON.stringify({ result: { klippy_state: "ready" } })));
  new WebSocketServer({ server }).on("connection", (ws) =>
    ws.on("message", (raw) => {
      const { id, method } = JSON.parse(String(raw));
      const result =
        method === "printer.objects.list"
          ? { objects: ["print_stats", "webhooks", "extruder", "heater_bed", "toolhead"] }
          : method === "printer.objects.subscribe"
            ? { status: { print_stats: { state: "standby" }, webhooks: { state: "ready" }, extruder: { temperature: 21, target: 0 }, heater_bed: { temperature: 20, target: 0 }, toolhead: { extruder: "extruder" } } }
            : null;
      ws.send(JSON.stringify(result ? { id, result } : { id, error: { message: "Method not found" } }));
    }),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: (server.address() as AddressInfo).port };
}

describe.skipIf(!url)("a Voron with Pretty Screen (database)", () => {
  let app: typeof import("@server/app")["app"];
  let db: typeof import("@server/db")["db"];
  let schema: typeof import("@server/db/schema");
  let fake: { server: Server; port: number };
  const cookie = { admin: "", maker: "" };
  const people: string[] = [];
  let code = "";
  let id = "";
  const call = async (as: keyof typeof cookie, path: string, method = "GET", json?: unknown) => {
    const res = await app.request(`/api${path}`, { method, headers: { host: "localhost", cookie: cookie[as], "content-type": "application/json" }, body: json === undefined ? undefined : JSON.stringify(json) });
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };
  const view = async () => ((await call("admin", "/printers")).body as any[]).find((p) => p.code === code);
  const put = (accessCode: string) => call("admin", `/printers/${code}`, "PUT", { host: "127.0.0.1", port: fake.port, accessCode });

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    useScreenConnector(({ accessCode }) => new Screen(accessCode));
    Screen.report = { online: true, serial: "M-TEST", fan: 0, speed: { percent: 100, mode: "standard" }, light: false, filament: { type: "PLA-Silk", family: "PLA", brand: "eSUN", colourName: "Red", colour: "#cc2222", nozzle: 207 } };
    await (await import("@server/db/migrate")).migrateAndSeed();
    db = (await import("@server/db")).db;
    schema = await import("@server/db/schema");
    app = (await import("@server/app")).app;
    const ids = await import("@server/ids");
    fake = await moonraker();
    for (const role of ["admin", "maker"] as const) {
      const [user] = await db.insert(schema.users).values({ code: ids.makeCode("user"), name: `Screen test ${role}`, email: `screen-${role}-${ids.uuidv7()}@test.invalid`, role, demo: true }).returning();
      people.push(user!.id);
      const res = await app.request("/api/session", { method: "POST", headers: { host: "localhost", "content-type": "application/json" }, body: JSON.stringify({ user: user!.id }) });
      cookie[role] = /pp_session=[^;]+/.exec(res.headers.get("set-cookie") ?? "")![0];
    }
    const [printer] = await db
      .insert(schema.printers)
      .values({ code: ids.makeCode("printer"), name: "Screen test Voron", model: "Voron 2.4 350", brand: "Voron", link: "moonraker", nozzle: "0.4", machinePreset: "Voron 2.4 350 0.4 nozzle", defaultProcess: "0.20mm Standard" } as typeof schema.printers.$inferInsert)
      .returning();
    code = printer!.code;
    id = printer!.id;
  });

  afterAll(async () => {
    useScreenConnector();
    if (!db) return;
    const { eq, inArray } = await import("drizzle-orm");
    if (id) await db.delete(schema.printers).where(eq(schema.printers.id, id));
    await (await import("@server/links/monitor")).syncPrinterLinks();
    await db.delete(schema.sessions).where(inArray(schema.sessions.userId, people));
    await db.delete(schema.users).where(inArray(schema.users.id, people));
    fake.server.close();
  });

  it("does not save a code the printer refuses, or one that can't be a code", async () => {
    const wrong = await put("WWWW2345");
    expect(wrong.status).toBe(400);
    expect(JSON.stringify(wrong.body)).toContain("Pretty Screen did not accept this code.");
    expect((await put("nope")).status).toBe(400);
    expect((await view()).hasAccessCode).toBe(false);
  });

  it("saves a code nobody could check, and says so", async () => {
    Screen.down = true;
    const res = await put(GOOD);
    Screen.down = false;
    expect(res).toMatchObject({ status: 200, body: { hasAccessCode: true, screenCheck: "offline" } });
    expect(JSON.stringify(res.body)).not.toContain(GOOD);
    expect((await call("admin", `/printers/${code}/access-code`, "DELETE")).status).toBe(200);
  });

  it("with the right code shows the spool, the light, the fan and the speed", async () => {
    expect(await put(` ${GOOD.toLowerCase()} `)).toMatchObject({ status: 200, body: { hasAccessCode: true, screenCheck: "ok" } });
    await vi.waitFor(async () => {
      const live = (await view()).live;
      expect(live).toMatchObject({ connection: "online", screen: { status: "online" }, light: false, fan: 0, speedMode: "standard" });
      expect(live.trays).toMatchObject([{ index: 254, unit: -1, type: "PLA-Silk", colour: "#CC2222" }]);
    }, 5000);
    // Saving other details keeps the code.
    expect((await put("")).body.hasAccessCode).toBe(true);
    await vi.waitFor(async () => expect((await view()).live.screen.status).toBe("online"), 5000);
  });

  it("switches the light and sets the fan and speed, for admins only", async () => {
    expect((await call("maker", `/printers/${code}/light`, "POST", { on: true })).status).toBeGreaterThanOrEqual(403);
    expect((await call("maker", `/printers/${code}/tune`, "POST", { fan: 10 })).status).toBeGreaterThanOrEqual(403);
    Screen.asked = [];
    expect((await call("admin", `/printers/${code}/light`, "POST", { on: true })).status).toBe(200);
    expect((await view()).live.light).toBe(true);
    expect((await call("admin", `/printers/${code}/tune`, "POST", { fan: 40 })).status).toBe(200);
    expect((await call("admin", `/printers/${code}/tune`, "POST", { speed: "sport" })).status).toBe(200);
    expect(Screen.asked).toMatchObject([{ command: "set_light", on: true }, { command: "set_fan", percent: 40 }, { command: "set_speed", mode: "sport" }]);
    for (const bad of [{ fan: 101 }, { fan: 1.5 }, { speed: "warp" }, { fan: 1, speed: "sport" }, {}]) expect((await call("admin", `/printers/${code}/tune`, "POST", bad)).status).toBe(400);
    expect(Screen.asked).toHaveLength(3);
  });

  it("says why when the light does not answer", async () => {
    Screen.report = { ...Screen.report, light: null };
    const res = await call("admin", `/printers/${code}/light`, "POST", { on: true });
    expect(res).toMatchObject({ status: 502, body: { error: "The chamber light does not answer." } });
  });

  it("forgetting the code leaves the printer connected, without the extras", async () => {
    const res = await call("admin", `/printers/${code}/access-code`, "DELETE");
    expect(res).toMatchObject({ status: 200, body: { hasAccessCode: false, configured: true } });
    await vi.waitFor(async () => {
      const live = (await view()).live;
      expect(live.connection).toBe("online");
      expect(live.screen).toBeUndefined();
      expect(live.trays).toEqual([]);
    }, 5000);
    expect((await call("admin", `/printers/${code}/light`, "POST", { on: true })).status).toBe(409);
    expect((await call("admin", `/printers/${code}/tune`, "POST", { fan: 10 })).status).toBe(409);
  });
});
