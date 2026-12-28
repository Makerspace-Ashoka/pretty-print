/**
 * My prints loads a few at a time, against a real Postgres: pages follow on
 * from each other, newest first, with none twice or missing. Runs only with
 * TEST_DATABASE_URL set:
 *
 *   TEST_DATABASE_URL=postgresql://t:t@localhost:55432/t npx vitest run job-pages.db
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("pages of jobs (database)", () => {
  let list: typeof import("@server/jobs")["listJobs"];
  let user: typeof import("@server/db/schema")["users"]["$inferSelect"];
  let clean = async () => {};
  const titles = Array.from({ length: 23 }, (_, i) => `Print ${i + 1}`);

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    await (await import("@server/db/migrate")).migrateAndSeed();
    const { db } = await import("@server/db");
    const schema = await import("@server/db/schema");
    const ids = await import("@server/ids");
    const { eq } = await import("drizzle-orm");
    list = (await import("@server/jobs")).listJobs;
    [user] = (await db
      .insert(schema.users)
      .values({ code: ids.makeCode("user"), name: "Pages Test", email: `pages-${ids.uuidv7()}@test.invalid`, role: "member", demo: true })
      .returning()) as [typeof user];
    for (const [i, title] of titles.entries())
      await db.insert(schema.jobs).values({ code: ids.makeCode("job"), ownerId: user.id, title, state: "review", demo: true, createdAt: new Date(Date.UTC(2026, 0, 1, i)) });
    clean = async () => {
      await db.delete(schema.jobs).where(eq(schema.jobs.ownerId, user.id));
      await db.delete(schema.users).where(eq(schema.users.id, user.id));
    };
  });
  afterAll(() => clean());

  it("gives them ten at a time", async () => {
    const pages = await Promise.all([1, 2, 3, 4].map((page) => list({ scope: "mine", size: 10, page }, user)));
    expect(pages.map((p) => p.items.length)).toEqual([10, 10, 3, 0]);
    expect(pages.every((p) => p.total === 23 && p.pageSize === 10)).toBe(true);
    expect(pages.flatMap((p) => p.items.map((j) => j.title))).toEqual([...titles].reverse());
  });

  it("gives fifty when not asked, and never more", async () => {
    expect((await list({ scope: "mine" }, user)).pageSize).toBe(50);
    expect((await list({ scope: "mine", size: 900 }, user)).pageSize).toBe(50);
  });
});
