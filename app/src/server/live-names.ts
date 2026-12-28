/** The live state the pages get: each link's own, with its loaded colours named (colour-names.ts). */
import { eq } from "drizzle-orm";

import { getLink } from "@server/bambu/monitor";
import { withColourNames, type NamedProfile } from "@server/colour-names";
import { db } from "@server/db";
import { printerProfiles, printerTrayPicks, profileColours, type Printer } from "@server/db/schema";
import { namesCache } from "@server/options-cache";
import type { PrinterState } from "@shared/printer-state";

/** Every filament profile that can match a tray, by group, and every tray pick, by printer. */
async function loadNames() {
  const [rows, colours, picked] = await Promise.all([
    db.select().from(printerProfiles).where(eq(printerProfiles.kind, "filament")).orderBy(printerProfiles.id),
    db.select().from(profileColours).orderBy(profileColours.id),
    db.select().from(printerTrayPicks),
  ]);
  const coloursOf = Map.groupBy(colours, (c) => c.profileId);
  const groups = Map.groupBy(rows.filter((p) => !p.hidden), (p) => p.groupId);
  return {
    profiles: new Map([...groups].map(([id, list]) => [id, list.map((p): NamedProfile => ({ id: p.id, name: p.name, filamentType: p.filamentType, filamentId: p.filamentId, colours: coloursOf.get(p.id) ?? [] }))])),
    picks: new Map([...Map.groupBy(picked, (x) => x.printerId)].map(([id, list]) => [id, new Map(list.map((x) => [x.tray, { profileId: x.profileId, colourId: x.colourId }]))])),
  };
}
export type Names = Awaited<ReturnType<typeof loadNames>>;

/** The pages ask for the printers every few seconds: the names are read again only this often, or when a profile changes. */
const KEEP_MS = 10_000;

/** What each printer says now, with its colours named, by printer id. */
export async function liveWithNames(printers: readonly Printer[]): Promise<Map<string, PrinterState>> {
  const out = new Map<string, PrinterState>();
  const lives = printers.flatMap((p) => {
    const live = getLink(p.id)?.state;
    return live ? [{ p, live }] : [];
  });
  const holds = lives.some(({ live }) => live.trays.some((t) => t.type) || live.toolheads?.some((h) => h.filament?.type));
  if (holds && (!namesCache.promise || Date.now() - namesCache.at > KEEP_MS)) {
    const promise = loadNames();
    namesCache.promise = promise;
    namesCache.at = Date.now();
    promise.catch(() => namesCache.promise === promise && (namesCache.promise = null));
  }
  const names = holds ? await namesCache.promise : null;
  for (const { p, live } of lives) out.set(p.id, names ? withColourNames(live, names.profiles.get(p.filamentGroup) ?? [], names.picks.get(p.id) ?? new Map()) : live);
  return out;
}
