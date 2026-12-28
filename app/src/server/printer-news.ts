import type { PrinterState } from "@shared/printer-state";

/** The beat while a file goes over: its bar should move. */
const UPLOAD_MS = 1000;

/**
 * A printer reports about once a second. Its news is passed on at most once per
 * `every` ms (UPLOAD_MS while a file goes over), except for a real change (it
 * connects or drops, starts, pauses or ends a print or a file, or raises an
 * error), which goes at once. Readings that only drift (temperatures,
 * progress) wait for the next beat.
 *
 * `tell` gets the ids of the printers that reported since it was last called,
 * and whether one of them really changed: then more than its readings may
 * differ (the plate on it, its last print).
 */
export function createPrinterNews(tell: (printerIds: string[], changed: boolean) => void, every = 2500, now: () => number = Date.now) {
  const last = new Map<string, string>();
  const reported = new Set<string>();
  let lastTold = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const send = (changed = false) => {
    if (timer) clearTimeout(timer);
    timer = null;
    lastTold = now();
    const ids = [...reported];
    reported.clear();
    tell(ids, changed);
  };

  return (printerId: string, state: PrinterState) => {
    const key = [state.connection, state.error, state.gcodeState, state.printError, state.subtask, state.trays.length, Boolean(state.upload), (state.alerts ?? []).map((a) => a.code).join(",")].join("|");
    const changed = last.get(printerId) !== key;
    last.set(printerId, key);
    reported.add(printerId);
    if (changed) return send(true);
    const wait = lastTold + (state.upload ? Math.min(every, UPLOAD_MS) : every) - now();
    if (wait <= 0) return send();
    // One trailing message, so the last readings of a burst still arrive.
    if (!timer) {
      timer = setTimeout(() => send(), wait);
      timer.unref?.();
    }
  };
}
