/*
 * How a slicer's stock preset is named for people. The slicers end each name with the machine it is for
 * ("Generic PLA @BBL H2C 0.4 nozzle", "eSUN PLA+ @System"); the stored name keeps it (the slicer needs it),
 * the pages leave it off.
 */

/** "Generic PLA @BBL P2S" → "Generic PLA". A name with no ending comes back as it is. */
export const presetName = (name: string) => name.replace(/\s*@.*$/, "").trim() || name;

/** The ending left off ("BBL P2S", "System"), or null when there is none. */
export const presetEnding = (name: string) => name.match(/@\s*(.*)$/)?.[1]?.trim() || null;

/** A profile is based on another one (worth saying) only when its name is not just its base's without the ending. */
export const basedOnOther = (profile: { name: string; base: string }) => presetName(profile.base) !== presetName(profile.name);

/**
 * What to show for each stock preset in a list: its clean name, and its ending too when another preset in the
 * list has the same clean name (so the two can still be told apart).
 */
export function presetLabels(names: readonly string[]): Map<string, { name: string; ending: string | null }> {
  const count = new Map<string, number>();
  for (const n of names) count.set(presetName(n), (count.get(presetName(n)) ?? 0) + 1);
  return new Map(names.map((n) => [n, { name: presetName(n), ending: (count.get(presetName(n)) ?? 0) > 1 ? presetEnding(n) : null }]));
}
