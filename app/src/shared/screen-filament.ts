import type { AmsTray, PrinterState } from "./printer-state";
import { family, sameFamily } from "./tray-match";

/*
 * A Voron with Pretty Screen saved on it says what is loaded as one external spool (index 254). The server and the
 * send dialog use these same words and rules, so the page shows exactly what the server would refuse.
 */

/** The one spool Pretty Screen reports sits at this tray index, as an outside spool does on a Bambu. */
export const SCREEN_SPOOL = 254;

export const SET_FILAMENT_FIRST = "Set the filament on the printer first.";
export const SCREEN_NOT_CONNECTED = "Can't see which filament is loaded: Pretty Screen is not connected.";

/** The spool Pretty Screen reports, or null when it reports none (or is not here). */
export const screenSpool = (live: Pick<PrinterState, "trays"> | null | undefined): AmsTray | null => live?.trays.find((t) => t.index === SCREEN_SPOOL && t.unit === -1) ?? null;

/** This printer reports its filament through Pretty Screen: a Klipper printer with a code saved and no toolheads of its own. */
export function usesScreenFilament(printer: { link: string; hasAccessCode?: boolean }, live: Pick<PrinterState, "toolheads" | "screen"> | null | undefined): boolean {
  // Where the printer's own row is not at hand, the screen link being there says the code is.
  const code = printer.hasAccessCode ?? Boolean(live?.screen);
  return printer.link === "moonraker" && code && !(live?.toolheads?.length ?? 0);
}

/**
 * Why a plate cannot be sent to this printer for want of knowing its filament, or null. Only for a Klipper printer with a
 * Pretty Screen code; every other printer keeps its own rules. Nothing set on the printer is a refusal. With the screen
 * out of reach nothing is known, so the printer takes prints as one without a code does, with a warning.
 */
export function screenSendProblem(printer: { link: string; hasAccessCode?: boolean }, live: PrinterState | null | undefined): string | null {
  if (!usesScreenFilament(printer, live)) return null;
  if (live?.screen?.status !== "online") return null;
  return screenSpool(live)?.type ? null : SET_FILAMENT_FIRST;
}

/** One quiet warning (never a refusal): what is loaded is another kind of material than the plate, or it can't be seen. */
export function screenSendWarning(printer: { link: string; hasAccessCode?: boolean }, live: PrinterState | null | undefined, material: string): string | null {
  if (!usesScreenFilament(printer, live)) return null;
  if (live?.screen?.status !== "online") return SCREEN_NOT_CONNECTED;
  const held = screenSpool(live)?.type ?? null;
  if (!held || sameFamily(held, material)) return null;
  return `${family(held) ?? held} is loaded on the printer, but this plate is ${family(material) ?? material}.`;
}
