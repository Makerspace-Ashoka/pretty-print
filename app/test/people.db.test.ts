/**
 * The Users settings, the live stream and the one-time avatar, against a real Postgres, with the test
 * sign-in (so roles live in this database). Runs only with TEST_DATABASE_URL set:
 *
 *   TEST_DATABASE_URL=postgresql://t:t@localhost:55432/t npx vitest run people.db
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("people and avatars (database)", () => {
  let m: {
    db: typeof import("@server/db")["db"];
    schema: typeof import("@server/db/schema");
    app: typeof import("@server/app")["app"];
    ids: typeof import("@server/ids");
  };
  const made: string[] = [];
  const who = { admin: "", member: "", other: "" };
  const cookie = { admin: "", member: "", other: "" };

  const call = (as: keyof typeof cookie, path: string, method = "GET", json?: unknown) =>
    m.app.request(`/api${path}`, { method, headers: { host: "localhost", cookie: cookie[as], "content-type": "application/json" }, body: json === undefined ? undefined : JSON.stringify(json) });

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const { migrateAndSeed } = await import("@server/db/migrate");
    await migrateAndSeed();
    m = { db: (await import("@server/db")).db, schema: await import("@server/db/schema"), app: (await import("@server/app")).app, ids: await import("@server/ids") };
    const roles = { admin: "admin", member: "member", other: "member" } as const;
    for (const key of ["admin", "member", "other"] as const) {
      const [user] = await m.db
        .insert(m.schema.users)
        .values({ code: m.ids.makeCode("user"), name: `Roles test ${key}`, email: `roles-${key}-${m.ids.uuidv7()}@test.invalid`, role: roles[key], demo: true })
        .returning();
      who[key] = user!.id;
      made.push(user!.id);
      const res = await m.app.request("/api/session", { method: "POST", headers: { host: "localhost", "content-type": "application/json" }, body: JSON.stringify({ user: user!.id }) });
      cookie[key] = /pp_session=[^;]+/.exec(res.headers.get("set-cookie") ?? "")![0];
    }
  });

  afterAll(async () => {
    if (!m) return;
    const { inArray } = await import("drizzle-orm");
    await m.db.delete(m.schema.sessions).where(inArray(m.schema.sessions.userId, made));
    await m.db.delete(m.schema.users).where(inArray(m.schema.users.id, made));
  });

  it("is a 404 for members", async () => {
    expect((await call("member", "/users")).status).toBe(404);
    expect((await call("member", `/users/${who.other}`)).status).toBe(404);
    expect((await call("member", "/users/U-XXXX/quota", "PATCH", { off: true })).status).toBe(404);
  });

  it("streams the printers' readings to admins, never to members", async () => {
    const { announce, announceLive } = await import("@server/events");
    const listen = async (as: "admin" | "member") => {
      const res = await call(as, "/events");
      const reader = res.body!.getReader();
      let text = "";
      const until = async (word: string) => {
        while (!text.includes(word)) text += new TextDecoder().decode((await reader.read()).value);
        return text;
      };
      await until("event: hello");
      return { until, close: () => reader.cancel() };
    };
    const [admin, member] = await Promise.all([listen("admin"), listen("member")]);
    announceLive({ p1: { connection: "online" } as never });
    announce("queue");
    expect(await admin.until("data: queue")).toContain('event: live\ndata: {"p1":{"connection":"online"}}');
    expect(await member.until("data: queue")).not.toContain("event: live");
    // Someone's role changed: who is listening is looked up again before the next reading goes out.
    await m.db.update(m.schema.users).set({ role: "member" }).where((await import("drizzle-orm")).eq(m.schema.users.id, who.admin));
    announceLive({ p2: { connection: "online" } as never });
    announce("users");
    expect(await admin.until("data: users")).not.toContain("p2");
    await m.db.update(m.schema.users).set({ role: "admin" }).where((await import("drizzle-orm")).eq(m.schema.users.id, who.admin));
    await Promise.all([admin.close(), member.close()]);
  });

  it("lists everyone for admins, with each member's limit", async () => {
    const res = await call("admin", "/users?q=roles%20test");
    expect(res.status).toBe(200);
    const view = await res.json();
    expect(view.consoleUrl).toBeNull();
    const byId = new Map(view.users.map((u: { id: string }) => [u.id, u]));
    expect([...byId.keys()].sort()).toEqual([who.admin, who.member, who.other].sort());
    expect((byId.get(who.admin) as { quota: { limit: number | null } }).quota.limit).toBeNull();
    expect((byId.get(who.member) as { quota: { limit: number | null } }).quota.limit).toBe(120);
  });

  it("gives members their own limit on /api/me, and nobody else one", async () => {
    expect((await (await call("member", "/me")).json()).quota).toMatchObject({ used: 0, limit: 120, off: false });
    expect((await (await call("admin", "/me")).json()).quota).toBeNull();
  });

  it("saves an avatar once, then 409", async () => {
    const me = await (await call("member", "/me")).json();
    expect(me).toMatchObject({ avatar: who.member, avatarLocked: false });
    const bad = await call("member", "/me/avatar", "PUT", { seed: "Nope!" });
    expect(bad.status).toBe(400);
    const ok = await call("member", "/me/avatar", "PUT", { seed: "mint-fox-123" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ avatar: "mint-fox-123", avatarLocked: true });
    const again = await call("member", "/me/avatar", "PUT", { seed: "other-seed-9" });
    expect(again.status).toBe(409);
    expect((await (await call("member", "/me")).json()).avatar).toBe("mint-fox-123");
  });
});
