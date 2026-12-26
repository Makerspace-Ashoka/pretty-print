/*
 * A new plate's filament boxes, kept for a reload: the boxes set up in the
 * slicer come back as they were, not rebuilt from what is loaded. Kept per
 * browser tab (sessionStorage), by the parts on the plates, for each plate
 * with the printer it was set up for: another printer starts afresh.
 */
import type { PlateFilament } from "@shared/api";

export type KeptTab = {
  printerCode: string;
  filaments: PlateFilament[];
  /** Each part's own box (slot, from 1). */
  base: Record<string, number>;
};

const PREFIX = "pp-plate-filaments:";

/** What the kept boxes are filed under: who, and which parts. */
export const keptKey = (userId: string | undefined, partIds: readonly string[]) => (userId ? `${PREFIX}${userId}:${[...partIds].sort().join(",")}` : null);

const isNum = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const isBox = (f: unknown): f is PlateFilament => {
  const b = f as Record<string, unknown> | null;
  return (
    Boolean(b) &&
    typeof b!.material === "string" &&
    typeof b!.colourName === "string" &&
    typeof b!.colourHex === "string" &&
    typeof b!.profile === "string" &&
    (b!.tray === null || isNum(b!.tray)) &&
    (b!.extruder === null || isNum(b!.extruder))
  );
};

/** The kept boxes of each plate (by its tab key), or null when none are kept or they don't read. */
export function loadKept(key: string | null): Record<string, KeptTab> | null {
  if (!key) return null;
  try {
    const raw = JSON.parse(globalThis.sessionStorage?.getItem(key) ?? "null") as unknown;
    if (!raw || typeof raw !== "object") return null;
    const out: Record<string, KeptTab> = {};
    for (const [tab, value] of Object.entries(raw as Record<string, unknown>)) {
      const v = value as Partial<KeptTab> | null;
      if (!v || typeof v.printerCode !== "string" || !Array.isArray(v.filaments) || v.filaments.length === 0 || !v.filaments.every(isBox)) continue;
      const base = Object.fromEntries(Object.entries(v.base ?? {}).filter(([, n]) => isNum(n) && n >= 1 && n <= v.filaments!.length));
      out[tab] = { printerCode: v.printerCode, filaments: v.filaments, base };
    }
    return out;
  } catch {
    return null;
  }
}

export function saveKept(key: string | null, tabs: Record<string, KeptTab>) {
  if (!key) return;
  try {
    globalThis.sessionStorage?.setItem(key, JSON.stringify(tabs));
  } catch {
    // Storage full or blocked: a reload just starts the boxes afresh.
  }
}
