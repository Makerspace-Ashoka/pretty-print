import { describe, expect, it } from "vitest";

import { hotendsOf } from "@server/bambu/readings";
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
  it("calls the hotend on the right carriage by the rack slot it came from", () => {
    // Ava's own report (2026-12-28): rack 2 (17) is on the right carriage. It refused a print sent with 0.
    const nozzle = { exist: 3997699, src_id: 17, tar_id: 17, info: [0, 1, 20, 19, 16, 21, 18].map((id) => ({ id, diameter: 0.4, type: "HS01" })) };
    const live = hotendsOf({ device: { nozzle } });
    expect(live.find((r) => r.id === 0)?.fromRack).toBe(2);
    expect(live.find((r) => r.id === 1)?.fromRack).toBeUndefined();
    expect(rackMapping(live, [{ hotend: 0, extruder: 0 }], [0])).toEqual([17]);
    expect(rackMapping(live, [{ hotend: null, extruder: null }], [0])).toEqual([17]);
    // Picked while it was still in the rack.
    expect(rackMapping(live, [{ hotend: 17, extruder: 0 }], [0])).toEqual([17]);
    expect(rackMapping(live, [{ hotend: 1, extruder: 1 }, { hotend: 19, extruder: 0 }], [1, 0])).toEqual([1, 19]);
  });
  it("sends nothing to a printer without a rack", () => {
    expect(rackMapping([h(0, 0), h(1, 1)], [{ hotend: 0, extruder: 0 }], [0])).toBeNull();
    expect(rackMapping(undefined, [{ hotend: null, extruder: 0 }], [0])).toBeNull();
  });
});
