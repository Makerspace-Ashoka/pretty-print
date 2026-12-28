import type { Names } from "@server/live-names";
import type { PrintOptions } from "@shared/api";

/** What each printer can print with (routes/printers.ts loadOptions). Cleared whenever printers or their profiles change. */
export const optionsCache: { promise: Promise<PrintOptions> | null } = { promise: null };
/** What the loaded colours are named from (live-names.ts). */
export const namesCache: { promise: Promise<Names> | null; at: number } = { promise: null, at: 0 };
export const clearOptions = () => {
  optionsCache.promise = null;
  namesCache.promise = null;
};
