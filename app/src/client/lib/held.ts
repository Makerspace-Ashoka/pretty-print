import type { LivePrinters, PrinterView } from "@shared/api";
import type { PrinterState } from "@shared/printer-state";

/*
 * What was just asked of a printer (its light, fan or speed), shown over its
 * live reports until they have caught up. A printer can take a few seconds to
 * say its light is on; without this the button would jump back in between.
 */

/** How long a printer gets to report a change after it took the command. */
export const HELD_MS = 6_000;

export type Wish = Partial<Pick<PrinterState, "light" | "fan" | "speedMode">>;
type Field = keyof Wish;
type Held = { ask: symbol; code: string; field: Field; value: unknown; /** What the printer itself last said. */ said: unknown; /** Null while the command is on its way. */ until: number | null };

const withField = (printer: PrinterView, field: Field, value: unknown): PrinterView => ({ ...printer, live: { ...printer.live!, [field]: value } });

export function createHeld(now: () => number = Date.now) {
  let all: Held[] = [];

  /** The printers as they just reported, with what is still being asked of them on top. */
  const over = (list: PrinterView[]): PrinterView[] => {
    all = all.filter((h) => h.until === null || h.until > now());
    if (all.length === 0) return list;
    return list.map((printer) =>
      all.reduce((p, h) => {
        // Offline, or no longer something it has: its own word goes.
        if (h.code !== p.code || p.live?.connection !== "online" || p.live[h.field] === undefined) return p;
        h.said = p.live[h.field];
        return withField(p, h.field, h.value);
      }, printer),
    );
  };

  return {
    over,
    /** Fresh reports pushed for some printers, put into the list; the others stay as they are. */
    report: (list: PrinterView[], live: LivePrinters): PrinterView[] => list.map((p) => (live[p.id] ? over([{ ...p, live: live[p.id]! }])[0]! : p)),
    /** Something is asked of a printer: it shows at once. A newer ask for the same thing takes over from an older one. */
    ask(code: string, wish: Wish, list: PrinterView[]): { ask: symbol; list: PrinterView[] } {
      const ask = Symbol(code);
      let next = list;
      for (const [field, value] of Object.entries(wish) as Array<[Field, unknown]>) {
        const live = list.find((p) => p.code === code)?.live;
        const before = all.find((h) => h.code === code && h.field === field);
        all = [...all.filter((h) => h !== before), { ask, code, field, value, said: before ? before.said : live?.[field], until: null }];
        next = next.map((p) => (p.code === code && p.live ? withField(p, field, value) : p));
      }
      return { ask, list: next };
    },
    /** The printer took it: its reports have HELD_MS to catch up. */
    sent(ask: symbol) {
      for (const h of all) if (h.ask === ask) h.until = now() + HELD_MS;
    },
    /** It did not take it: back to what the printer itself says, unless something newer was asked since. */
    failed(ask: symbol, list: PrinterView[]): PrinterView[] {
      const mine = all.filter((h) => h.ask === ask);
      all = all.filter((h) => h.ask !== ask);
      return list.map((printer) => mine.reduce((p, h) => (p.code === h.code && p.live ? withField(p, h.field, h.said) : p), printer));
    },
  };
}
