import { describe, expect, it } from "vitest";

import { slicedSizes } from "../src/shared/nozzle-sizes";
import { fitsSize, loadedSizes, nozzleChoices, sendProblem, sizeProblem } from "../src/shared/nozzles";
import type { PrinterState } from "../src/shared/printer-state";

/** An H2C with 0.4 mm on both carriages and 0.6 and 0.2 mm in its rack. */
const live = {
  connection: "online",
  trays: [],
  nozzles: [
    { id: 0, temp: 20, target: 0, diameter: 0.4 },
    { id: 1, temp: 20, target: 0, diameter: 0.4 },
  ],
  hotends: [
    { id: 0, diameter: 0.4, type: "HS", mounted: 0 },
    { id: 1, diameter: 0.4, type: "HS", mounted: 1 },
    { id: 16, diameter: 0.6, type: "HS", mounted: null },
    { id: 17, diameter: 0.2, type: "HS", mounted: null },
  ],
} as unknown as PrinterState;
const h2c = { look: { extruders: 2, base: "bambu", spools: 1, ams: true }, link: "bambu", name: "H2C", nozzle: "0.4" } as never;

describe("an H2C's nozzle rack", () => {
  it("offers the rack's sizes as well as the mounted ones", () => {
    expect(loadedSizes(nozzleChoices(h2c, live))).toEqual(["0.2", "0.4", "0.6"]);
  });
  it("lets the right nozzle take a size from the rack, never the left", () => {
    const [right, left] = nozzleChoices(h2c, live);
    expect(right!.swaps).toEqual([0.6, 0.2]);
    expect(fitsSize(right!, "0.6")).toBe(true);
    expect(sizeProblem(left!, "0.6")).toMatch(/0.4 mm nozzle/);
    expect(sendProblem(h2c, { extruder: 0, nozzle: "0.6" }, null, live)).toBeNull();
    expect(sendProblem(h2c, { extruder: 1, nozzle: "0.6" }, null, live)).toMatch(/left nozzle is 0.4 mm/);
  });
  it("tells the slicer the right nozzle has the rack's size on", () => {
    expect(slicedSizes(live, "0.6", 0)).toEqual(["0.6", "0.4"]);
    expect(slicedSizes(live, "0.6", null)).toEqual(["0.6", "0.4"]);
    expect(slicedSizes(live, "0.4", 0)).toBeUndefined();
    expect(slicedSizes(live, "0.6", 1)).toBeUndefined();
    expect(slicedSizes(live, "0.8", 0)).toBeUndefined();
  });
});
