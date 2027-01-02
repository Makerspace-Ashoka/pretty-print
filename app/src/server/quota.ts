import { inArray } from "drizzle-orm";

import { db } from "@server/db";
import { jobs, users, type User } from "@server/db/schema";
import { loadJobs, type LoadedJob } from "@server/jobs";
import { limitOf, type Quota } from "@shared/quota";

const FALLBACK_GRAMS = 120;

/** The limit members get unless an admin says otherwise: FILAMENT_QUOTA_GRAMS, or 120 when it is unset or not a whole number of grams. */
export function defaultQuotaGrams(): number {
  const raw = process.env.FILAMENT_QUOTA_GRAMS?.trim();
  if (!raw || !/^\d+$/.test(raw)) return FALLBACK_GRAMS;
  const grams = Number(raw);
  return Number.isSafeInteger(grams) ? grams : FALLBACK_GRAMS;
}

/** Jobs that no longer count in full: only copies already printed stay counted. */
const DEAD_JOB_STATES = new Set<string>(["rejected", "sent_back", "withdrawn"]);

/**
 * What one print counts towards its owner's limit. A live file counts its weight × copies from upload. A file
 * that was rejected or cancelled, or any file of a print that was rejected, sent back or cancelled, counts only
 * the copies already printed (on printed plates, or by hand). Reprints (extras) are not loaded at all. Files
 * still being weighed count 0. `grams` is null only when nothing that counts has a weight yet; `counted` is
 * false when nothing of it counts any more.
 */
export function gramsOfJob(loaded: LoadedJob): { grams: number | null; counted: boolean } {
  const deadJob = DEAD_JOB_STATES.has(loaded.job.state);
  let total = 0;
  let contributing = 0;
  let weighed = 0;
  for (const part of loaded.parts) {
    const live = !deadJob && !part.rejectedAt;
    const copies = live ? part.quantity : part.objects.filter((o) => o.countsAs === "printed").length + part.printedByHand;
    if (copies <= 0) continue;
    contributing += 1;
    if (part.grams == null) continue;
    weighed += 1;
    total += part.grams * copies;
  }
  return { grams: contributing === 0 ? 0 : weighed === 0 ? null : total, counted: contributing > 0 };
}

/** Grams counted so far for each of these people, in one pass (people with no prints are 0). */
export async function usageFor(userIds: string[]): Promise<Map<string, number>> {
  const used = new Map<string, number>(userIds.map((id) => [id, 0]));
  if (userIds.length === 0) return used;
  for (const loaded of await loadJobs(inArray(jobs.ownerId, userIds))) {
    used.set(loaded.job.ownerId, (used.get(loaded.job.ownerId) ?? 0) + (gramsOfJob(loaded).grams ?? 0));
  }
  return used;
}

/** Someone's limit and usage. Only members have a limit; makers and admins still get their usage. */
export function quotaOf(user: Pick<User, "role" | "quotaGrams" | "quotaOff">, used: number): Quota {
  const defaultLimit = defaultQuotaGrams();
  return {
    used,
    limit: limitOf(user.role, user.quotaGrams, user.quotaOff, defaultLimit),
    defaultLimit,
    custom: user.role === "member" && !user.quotaOff && user.quotaGrams != null,
    off: user.role === "member" && user.quotaOff,
  };
}

/** The quota of each of these people who is a member, in two queries. For admins looking at prints. */
export async function memberQuotas(userIds: string[]): Promise<Map<string, Quota>> {
  const out = new Map<string, Quota>();
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return out;
  const members = (await db.select().from(users).where(inArray(users.id, ids))).filter((u) => u.role === "member");
  const used = await usageFor(members.map((u) => u.id));
  for (const u of members) out.set(u.id, quotaOf(u, used.get(u.id) ?? 0));
  return out;
}
