import type { JobView } from "@shared/api";
import { gramsText, type Quota } from "@shared/quota";

/**
 * This print's slice of its owner's filament bar. Its grams are already in
 * `ownerQuota.used` while it counts; a rejected or cancelled one no longer
 * counts, so it gets no slice.
 */
export function ownSlice(job: JobView): { adding?: number; counted?: boolean } {
  const out = job.state === "rejected" || job.state === "withdrawn" || job.state === "sent_back";
  return out || job.grams == null ? {} : { adding: job.grams, counted: true };
}

/** The bar's numbers in full, for hovering over the short one in a table cell. */
export const quotaTip = (q: Quota) => (q.limit == null ? `${gramsText(q.used)} used · no limit` : `${Math.round(q.used)} of ${gramsText(q.limit)} used`);
