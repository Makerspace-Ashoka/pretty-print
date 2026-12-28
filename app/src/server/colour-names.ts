/**
 * The name of the colour a printer has loaded ("Orange", "Magic Red Blue"). Only Pretty Screen says one;
 * a Bambu and a Snapmaker U1 report just hex codes, so theirs is looked up, and stays unsaid when nothing knows it.
 */
import official from "@server/bambu/colour-names.json";
import { matchTray, type MatchProfile, type TrayPick } from "@server/profile-match";
import { colourDistance, colourLabel, hexOfColourId, isHexId } from "@shared/profile-colours";
import type { PrinterState } from "@shared/printer-state";
import type { TrayMatch } from "@shared/profiles";

/** Bambu's own list (Bambu Studio's filaments_color_codes.json): filament id, then its hex codes in order, to the English name. */
const OFFICIAL = official as Record<string, Record<string, string>>;

/** Past this RGB distance a profile's colour is a different shade, and its name would mislead. */
const NAME_REACH = 30;

export type NamedProfile = Omit<MatchProfile, "colours"> & { colours: Array<{ colourId: string; name: string | null; stops: string[] | null }> };
type Loaded = { type: string | null; colour: string | null; colours?: string[] | null; infoIdx?: string | null; colourName?: string | null };

const key = (hexes: readonly string[]) => hexes.map((h) => h.slice(0, 7).toUpperCase()).sort().join(" ");

/** Bambu's name for one of its own spools, only when both the filament and the colours are exactly in its list. */
export function officialColourName(infoIdx: string | null | undefined, hexes: readonly string[]): string | null {
  return (infoIdx && hexes.length && OFFICIAL[infoIdx]?.[key(hexes)]) || null;
}

/** A profile colour in words; null when it has only a hex code or a nameless gradient to show. */
const nameOf = (c: NamedProfile["colours"][number]) => (c.name?.trim() ? c.name.trim() : c.stops?.length || isHexId(c.colourId) ? null : colourLabel(c.colourId));

/**
 * The printer's own word; else the colour an admin picked for the tray; else Bambu's official name; else a
 * colour of the matched profile that is as good as the same. Null: nobody has named it.
 */
export function loadedColourName(tray: Loaded, match: TrayMatch | null, profiles: readonly NamedProfile[]): string | null {
  if (!tray.type) return null;
  if (tray.colourName) return tray.colourName;
  const colour = match?.colourId ? profiles.find((p) => p.id === match.profileId)?.colours.find((c) => c.colourId === match.colourId) : undefined;
  if (match?.how === "picked" && match.colourId) {
    const picked = nameOf(colour ?? { colourId: match.colourId, name: null, stops: null });
    if (picked) return picked;
  }
  const hexes = tray.colours && tray.colours.length > 1 ? tray.colours : tray.colour ? [tray.colour] : [];
  const theirs = officialColourName(tray.infoIdx, hexes);
  if (theirs || !colour || hexes.length === 0) return theirs;
  // A gradient's id is only its first stop: a plain spool near it is not that gradient.
  if (colour.stops?.length) return key(colour.stops) === key(hexes) || (hexes.length === 1 && key([colour.stops[0]!]) === key(hexes)) ? nameOf(colour) : null;
  if (hexes.length > 1) return null;
  const hex = hexOfColourId(colour.colourId);
  const far = hex ? colourDistance(hexes[0]!, hex) : null;
  return far !== null && far <= NAME_REACH ? nameOf(colour) : null;
}

/** A live state with the names of its loaded colours. The link's own state is left as it is. */
export function withColourNames(live: PrinterState, profiles: readonly NamedProfile[], picks: ReadonlyMap<number, TrayPick>): PrinterState {
  const name = (index: number, tray: Loaded) => loadedColourName(tray, matchTray({ type: tray.type, colour: tray.colour, infoIdx: tray.infoIdx ?? null }, profiles as NamedProfile[], picks.get(index) ?? null), profiles);
  return {
    ...live,
    trays: live.trays.map((t) => (t.type ? { ...t, colourName: name(t.index, t) } : t)),
    ...(live.toolheads ? { toolheads: live.toolheads.map((h) => (h.filament?.type ? { ...h, filament: { ...h.filament, colourName: name(h.index, h.filament) } } : h)) } : {}),
  };
}
