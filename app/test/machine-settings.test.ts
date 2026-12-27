import { describe, expect, it } from "vitest";

import { bedFromMachine, checkMachineOverrides } from "../src/server/machine-settings";
import { GCODE_MAX, VALUE_MAX, zMovesOf } from "../src/shared/machine-settings";
import type { PrinterBed } from "../src/shared/geometry/printers";

const stock = {
  printable_area: ["0x0", "350x0", "350x350", "0x350"],
  printable_height: "330",
  machine_max_acceleration_x: ["20000", "20000"],
  machine_start_gcode: "G28",
  nozzle_diameter: ["0.4"],
  some_odd_key: "1",
};
const check = (o: Record<string, string | string[]>) => checkMachineOverrides(o, stock);
const refused = (o: Record<string, string | string[]>) => {
  try {
    check(o);
  } catch (e) {
    return (e as Error).message;
  }
  return null;
};

describe("checkMachineOverrides", () => {
  it("refuses a locked key", () => expect(refused({ nozzle_diameter: ["0.6"] })).toMatch(/fixed by the printer's preset/));
  it("refuses a key neither in the preset nor curated", () => expect(refused({ made_up_key: "1" })).toMatch(/not a setting/));
  it("takes a key only the stock preset has", () => expect(check({ some_odd_key: "2" })).toEqual({ some_odd_key: "2" }));
  it("refuses a bad number", () => expect(refused({ printable_height: "tall" })).toBeTruthy());
  it("refuses a bad number in a motion list", () => expect(refused({ machine_max_acceleration_x: ["1", "x"] })).toMatch(/number/));
  it("refuses oversize G-code and oversize values", () => {
    expect(refused({ machine_start_gcode: "G".repeat(GCODE_MAX + 1) })).toMatch(/too long/);
    expect(check({ machine_start_gcode: "G".repeat(GCODE_MAX) })).toBeTruthy();
    expect(refused({ some_odd_key: "x".repeat(VALUE_MAX + 1) })).toMatch(/too long/);
  });
  it("allows newlines in G-code only, and never control characters or NUL", () => {
    expect(check({ machine_start_gcode: "G28\nG1 X1\r\n\tM84" })).toBeTruthy();
    expect(refused({ some_odd_key: "a\nb" })).toMatch(/one line/);
    expect(refused({ machine_start_gcode: "G28\u0007" })).toMatch(/not allowed/);
    expect(refused({ machine_start_gcode: "G28\0" })).toMatch(/not allowed/);
    expect(refused({ some_odd_key: "a\0b" })).toMatch(/not allowed/);
  });
  it("checks the bed shape", () => {
    expect(refused({ printable_area: ["0x0", "0x0", "0x0"] })).toMatch(/rectangle/);
    expect(refused({ printable_area: ["0x0", "9999x0", "9999x300", "0x300"] })).toMatch(/rectangle/);
    expect(refused({ printable_area: "nonsense" })).toMatch(/rectangle/);
    expect(refused({ printable_height: "0" })).toMatch(/height/);
    expect(refused({ printable_height: "5000" })).toMatch(/height/);
    expect(check({ printable_area: ["0x0", "300x0", "300x300", "0x300"] })).toBeTruthy();
  });
  it("keeps only real changes", () => {
    expect(check({ printable_height: "330", machine_max_acceleration_x: ["20000", "20000"], printable_area: stock.printable_area })).toEqual({});
    expect(check({ printable_height: "310", machine_start_gcode: "G28" })).toEqual({ printable_height: "310" });
    // "330" and ["330"] differ in shape: a real change.
    expect(check({ printable_height: ["330"] })).toEqual({ printable_height: ["330"] });
  });
  it("refuses too many keys", () => {
    const many = Object.fromEntries(Array.from({ length: 301 }, (_, i) => [`k${i}`, "1"]));
    expect(refused(many)).toMatch(/Too many/);
  });
});

describe("bedFromMachine", () => {
  const old: PrinterBed = { name: "Voron 2.4 350", width: 350, depth: 350, height: 330, origin: [0, 0], excludeAreas: [], keepClearAreas: [[1, 2, 3, 4]], extruderAreas: undefined };
  it("takes size, height and exclusions from the merged values", () => {
    const bed = bedFromMachine(old, stock, { printable_area: ["5x10", "305x10", "305x260", "5x260"], printable_height: "310", bed_exclude_area: ["0x0", "20x0", "20x20", "0x20"] });
    expect(bed).toMatchObject({ name: "Voron 2.4 350", width: 300, depth: 250, height: 310, origin: [5, 10], excludeAreas: [[0, 0, 20, 20]], keepClearAreas: [[1, 2, 3, 4]] });
  });
  it("goes back to the stock bed when the changes are cleared", () => {
    const changed = bedFromMachine(old, stock, { printable_area: ["0x0", "200x0", "200x200", "0x200"], printable_height: "100" });
    expect(changed).toMatchObject({ width: 200, depth: 200, height: 100 });
    expect(bedFromMachine(changed, stock, {})).toMatchObject({ width: 350, depth: 350, height: 330, origin: [0, 0], excludeAreas: [] });
  });
});

describe("zMovesOf", () => {
  it.each([
    ["Voron", "Voron 2.4 350", "toolhead"],
    ["Voron", "Voron 0.2", "bed"],
    ["Bambu Lab", "Bambu Lab A1", "toolhead"],
    ["Bambu Lab", "Bambu Lab H2C", "bed"],
    ["Prusa", "Prusa CORE One", "bed"],
    ["Creality", "Creality Ender-3 V3", "toolhead"],
    ["Snapmaker", "Snapmaker U1", "bed"],
  ])("%s %s moves the %s", (brand, model, moves) => expect(zMovesOf(brand, model)).toBe(moves));
});
