import { describe, expect, it } from "vitest";

import { rowWords } from "@client/pages/plate/send-rows";
import { loadedColourName, officialColourName, withColourNames, type NamedProfile } from "@server/colour-names";
import { matchTray } from "@server/profile-match";
import type { PrinterState } from "@shared/printer-state";

const colour = (colourId: string, name: string | null = null, stops: string[] | null = null) => ({ colourId, name, stops });
const profiles: NamedProfile[] = [
  { id: "pla", name: "eSUN PLA", filamentType: "PLA", filamentId: null, colours: [colour("#1A2B3C", "Midnight"), colour("#00AA00"), colour("red")] },
  { id: "silk", name: "eSUN Silk", filamentType: "PLA-Silk", filamentId: null, colours: [colour("#C81E1E", "Magic Red Blue", ["#C81E1E", "#1E3CC8"])] },
];
const name = (tray: { type: string | null; colour: string | null; colours?: string[]; infoIdx?: string; colourName?: string }, pick: { profileId: string; colourId: string | null } | null = null) =>
  loadedColourName(tray, matchTray({ infoIdx: null, ...tray }, profiles, pick), profiles);

describe("the name of a loaded colour", () => {
  it("is Bambu's own for its spools, on the exact filament and colour only", () => {
    expect(officialColourName("GFA00", ["#ff6a13"])).toBe("Orange");
    expect(officialColourName("GFA00", ["#FF6A14"])).toBeNull();
    // A see-through one, which the printer reports without how see-through it is.
    expect(officialColourName("GFG01", ["#FF911A"])).toBe("Translucent Orange");
    expect(officialColourName("GFL99", ["#FF6A13"])).toBeNull();
    expect(name({ type: "PLA", colour: "#FF6A13", infoIdx: "GFA00" })).toBe("Orange");
  });
  it("is the printer's own word before anything else", () => expect(name({ type: "PLA", colour: "#FF6A13", infoIdx: "GFA00", colourName: "Sunset" })).toBe("Sunset"));
  it("is the admin's pick before Bambu's", () => expect(name({ type: "PLA", colour: "#FF6A13", infoIdx: "GFA00" }, { profileId: "pla", colourId: "#1A2B3C" })).toBe("Midnight"));
  it("is a profile colour's when that is as good as the same shade", () => {
    expect(name({ type: "PLA", colour: "#1C2D3E" })).toBe("Midnight");
    expect(name({ type: "PLA", colour: "#4A5B6C" })).toBeNull();
  });
  it("is not made up: a bare hex code is no name", () => {
    expect(name({ type: "PLA", colour: "#00AA00" })).toBeNull();
    expect(name({ type: "TPU", colour: "#00AA00" })).toBeNull();
    expect(name({ type: null, colour: "#1A2B3C" })).toBeNull();
  });
  it("is a gradient's only for that gradient", () => {
    expect(name({ type: "PLA-Silk", colour: "#C81E1E" })).toBe("Magic Red Blue");
    expect(name({ type: "PLA-Silk", colour: "#C81E1E", colours: ["#C81E1E", "#1E3CC8"] })).toBe("Magic Red Blue");
    expect(name({ type: "PLA-Silk", colour: "#C82020" })).toBeNull();
    expect(name({ type: "PLA-Silk", colour: "#C81E1E", colours: ["#C81E1E", "#FFFFFF"] })).toBeNull();
  });
});

it("names trays and toolheads without touching the link's own state", () => {
  const live = {
    trays: [{ index: 0, unit: 0, slot: 0, extruder: 0, type: "PLA", colour: "#1A2B3C", infoIdx: null, remain: null, name: null }],
    toolheads: [{ index: 0, temp: null, target: null, active: false, filament: { type: "PLA", colour: "#1A2B3C", name: "eSUN" } }, { index: 1, temp: null, target: null, active: false, filament: null }],
  } as unknown as PrinterState;
  const named = withColourNames(live, profiles, new Map());
  expect(named.trays[0]!.colourName).toBe("Midnight");
  expect(named.toolheads!.map((h) => h.filament?.colourName)).toEqual(["Midnight", undefined]);
  expect(live.trays[0]).not.toHaveProperty("colourName");
});

it("says the colour once in the send dialog", () => {
  const spool = { key: "tray-0", tray: 0, type: "PLA", colour: "#FF6A13", colourName: "Orange", remain: 80, place: "AMS 1 · slot 1", loaded: true };
  expect(rowWords({ ...spool, name: "PLA Basic" })).toEqual({ title: "PLA Basic", detail: "Orange · AMS 1 · slot 1 · 80% left" });
  expect(rowWords({ ...spool, name: "eSUN Orange" }).detail).toBe("AMS 1 · slot 1 · 80% left");
});
