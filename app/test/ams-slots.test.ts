import { describe, expect, it } from "vitest";

import { slotsOf } from "@client/pages/printers/art/parts";
import type { AmsTray } from "@shared/printer-state";

const tray = (unit: number, slot: number, colour: string | null, index = unit * 4 + slot): AmsTray => ({ index, unit, slot, extruder: 0, type: colour ? "PLA" : null, colour, colours: null, infoIdx: null, remain: null, name: null });

const box = [tray(0, 0, "#1C1C1C"), tray(0, 1, "#FFFFFF"), tray(0, 2, "#00AE42"), tray(0, 3, null)];
const outside = tray(-1, 0, "#D93B2B", 255);
const colours = (slots: ReturnType<typeof slotsOf>) => slots.map((s) => s && s.colour);

describe("slotsOf", () => {
  it("keeps showing the box when nothing is loaded, though tray 255 is also the outside spool", () => {
    expect(colours(slotsOf([...box, outside], outside))).toEqual(["#1C1C1C", "#FFFFFF", "#00AE42", null]);
    expect(colours(slotsOf([...box, outside], undefined))).toEqual(["#1C1C1C", "#FFFFFF", "#00AE42", null]);
  });

  it("shows the unit being printed from", () => {
    const second = [tray(1, 0, "#2B5FD9"), tray(1, 1, null), tray(1, 2, null), tray(1, 3, null)];
    expect(colours(slotsOf([...box, ...second], second[0]))).toEqual(["#2B5FD9", null, null, null]);
  });

  it("passes over an empty unit when nothing is loaded", () => {
    const empty = [0, 1, 2, 3].map((slot) => tray(0, slot, null));
    expect(colours(slotsOf([...empty, tray(1, 0, "#2B5FD9")], undefined))).toEqual(["#2B5FD9", null, null, null]);
  });

  it("draws blank spools when the printer has said nothing", () => {
    expect(slotsOf([], undefined)).toEqual(Array.from({ length: 4 }, () => ({ colour: null, remain: null })));
  });
});
