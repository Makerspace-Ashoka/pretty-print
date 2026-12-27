import { describe, expect, it } from "vitest";

import { rackMapping } from "@shared/nozzles";
import type { HotendReading } from "@shared/printer-state";

const h = (id: number, mounted: 0 | 1 | null): HotendReading => ({ id, diameter: 0.4, type: "HS", mounted });

describe("nozzle_mapping for an H2C", () => {
  const rack = [h(0, 0), h(1, 1), h(17, null), h(18, null)];
  it("sends the rack slot picked, else the carriage each filament was sliced for", () => {
    expect(rackMapping(rack, [{ hotend: 17, extruder: 0 }, { hotend: null, extruder: 1 }], [0, 1])).toEqual([17, 1]);
    expect(rackMapping(rack, [{ hotend: 0, extruder: 0 }], [0])).toEqual([0]);
  });
  it("falls back on the carriage when the picked hotend is no longer reported", () => {
    expect(rackMapping(rack, [{ hotend: 20, extruder: 0 }], [0])).toEqual([0]);
  });
  it("sends nothing to a printer without a rack", () => {
    expect(rackMapping([h(0, 0), h(1, 1)], [{ hotend: 0, extruder: 0 }], [0])).toBeNull();
    expect(rackMapping(undefined, [{ hotend: null, extruder: 0 }], [0])).toBeNull();
  });
});
