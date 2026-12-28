import type { PrinterState } from "@shared/printer-state";

/** The saved answer; before there is one, Bambus are taken to and others not. A Klipper printer with a Pretty Screen code always does, even with nothing loaded. */
export function reportsFilamentOf(printer: { link: string; reportsFilament: boolean | null; accessCode?: string | null }): boolean {
  if (printer.link === "moonraker" && printer.accessCode) return true;
  return printer.reportsFilament ?? printer.link === "bambu";
}

/** What one full report says, or null when it is too early to tell. */
export function senseFilament(link: string, state: PrinterState): boolean | null {
  if (link === "bambu") return true;
  // Pretty Screen is only there with a code saved: it reports the loaded spool, empty or not.
  if (link === "moonraker" && state.screen) return true;
  if (state.connection !== "online" || state.lastReportAt === null) return null;
  return (state.toolheads ?? []).some((h) => Boolean(h.filament?.type)) || state.trays.some((t) => Boolean(t.type));
}
