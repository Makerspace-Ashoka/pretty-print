import { asc, eq, ilike, or, and, type SQL } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import type { Oidc } from "@server/auth/oidc";
import { db } from "@server/db";
import { jobs, users, type User } from "@server/db/schema";
import { announce } from "@server/events";
import { HttpError, adminOnly, body, notFound } from "@server/http";
import { normaliseCode } from "@server/ids";
import { loadJobs, toJobView } from "@server/jobs";
import { gramsOfJob, quotaOf, usageFor } from "@server/quota";
import type { UserCard, UserDetail, UserPrint, UsersView } from "@shared/api";
import type { QuotaInput } from "@shared/quota";

const Input = z.union([z.object({ grams: z.number().int().min(0).max(100_000) }).strict(), z.object({ default: z.literal(true) }).strict(), z.object({ off: z.literal(true) }).strict()]) satisfies z.ZodType<QuotaInput, unknown>;

const ROLES = ["admin", "maker", "member"] as const;
const escapeLike = (s: string) => s.replace(/[\\%_]/g, "\\$&");

const cardOf = (u: User, used: number): UserCard => ({
  id: u.id,
  code: u.code,
  name: u.name,
  email: u.email,
  avatar: u.avatarSeed ?? u.id,
  role: u.role,
  quota: quotaOf(u, used),
  joinedAt: u.createdAt.toISOString(),
});

/** The Users page: everyone who has signed in, their filament limits, and the way to change them. Admins only (anyone else gets a 404). */
export function usersRoutes(oidc: Oidc | null) {
  const consoleUrl = oidc ? `${oidc.config.url}/ui/console/projects/${oidc.config.projectId}` : null;

  async function detail(user: User): Promise<UserDetail> {
    const loaded = await loadJobs(eq(jobs.ownerId, user.id));
    const prints: UserPrint[] = loaded
      .map((l) => {
        const { grams, counted } = gramsOfJob(l);
        const view = toJobView(l, new Map());
        return { code: l.job.code, title: l.job.title, state: l.job.state, status: view.status, createdAt: l.job.createdAt.toISOString(), grams, counted };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.code.localeCompare(a.code));
    const used = loaded.reduce((sum, l) => sum + (gramsOfJob(l).grams ?? 0), 0);
    return { ...cardOf(user, used), prints };
  }

  return new Hono()
    .use("*", adminOnly)

    .get("/", async (c) => {
      const q = (c.req.query("q") ?? "").trim();
      const role = ROLES.find((r) => r === c.req.query("role"));
      const conditions: SQL[] = [];
      if (q) {
        const like = `%${escapeLike(q)}%`;
        conditions.push(or(ilike(users.name, like), ilike(users.email, like), ilike(users.code, like))!);
      }
      if (role) conditions.push(eq(users.role, role));
      const rows = await db
        .select()
        .from(users)
        .where(conditions.length ? and(...conditions) : undefined)
        .orderBy(asc(users.name), asc(users.code));
      const used = await usageFor(rows.map((u) => u.id));
      return c.json({ users: rows.map((u) => cardOf(u, used.get(u.id) ?? 0)), consoleUrl } satisfies UsersView);
    })

    .get("/:code", async (c) => {
      const [user] = await db.select().from(users).where(eq(users.code, normaliseCode(c.req.param("code")))).limit(1);
      if (!user) throw notFound();
      return c.json((await detail(user)) satisfies UserDetail);
    })

    /** A number of grams, back to the server's default, or no limit. Only members have one. */
    .patch("/:code/quota", async (c) => {
      const [user] = await db.select().from(users).where(eq(users.code, normaliseCode(c.req.param("code")))).limit(1);
      if (!user) throw notFound();
      const input = await body(c, Input);
      if (user.role !== "member") throw new HttpError(409, "Only members have a filament limit.");
      const change = "grams" in input ? { quotaGrams: input.grams, quotaOff: false } : "default" in input ? { quotaGrams: null, quotaOff: false } : { quotaOff: true };
      const [row] = await db.update(users).set(change).where(eq(users.id, user.id)).returning();
      announce("users");
      return c.json((await detail(row!)) satisfies UserDetail);
    });
}
