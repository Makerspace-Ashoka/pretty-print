import type { Role } from "./api";

/*
 * Filament limits. Every member has a limit in grams: the server's default
 * (FILAMENT_QUOTA_GRAMS, 120 unless set) or one an admin gave them, or none
 * when an admin turned it off for them. Makers and admins never have one.
 *
 * What counts: each of their prints from the moment it is uploaded, as its
 * files' weight × copies. Files or prints that were rejected or cancelled
 * stop counting, except copies already printed. Reprints (extra copies) never
 * count. Nothing is ever blocked: going over just makes what is left negative.
 */

export type Quota = {
  /** Grams counted so far. */
  used: number;
  /** Their limit in grams; null when they have none (turned off, or a maker or admin). */
  limit: number | null;
  /** The server's default limit, for "Back to default". */
  defaultLimit: number;
  /** An admin set their own number (not following the default). */
  custom: boolean;
  /** An admin removed their limit. */
  off: boolean;
};

/** What an admin sends: a number, back to the default, or no limit. */
export type QuotaInput = { grams: number } | { default: true } | { off: true };

/** Only members have limits. */
export const hasQuota = (role: Role | null | undefined) => role === "member";

/** Grams left, negative when over; null when there is no limit. */
export const gramsLeft = (q: Quota): number | null => (q.limit == null ? null : q.limit - q.used);

export const isOver = (q: Quota): boolean => q.limit != null && q.used > q.limit;

/** How full the bar is, 0–1 (1 when over). No limit: null. */
export const fillOf = (q: Quota): number | null => (q.limit == null ? null : q.limit <= 0 ? (q.used > 0 ? 1 : 0) : Math.min(1, Math.max(0, q.used / q.limit)));

/** The limit someone has: null for makers, admins and members whose limit is off. */
export function limitOf(role: Role, quotaGrams: number | null, quotaOff: boolean, defaultLimit: number): number | null {
  if (!hasQuota(role) || quotaOff) return null;
  return quotaGrams ?? defaultLimit;
}

/** Whole grams, as shown: "84 g", "−35 g". */
export const gramsText = (g: number) => `${g < 0 ? "−" : ""}${Math.round(Math.abs(g))} g`;
