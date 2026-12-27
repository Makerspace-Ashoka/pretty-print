import { describe, expect, it } from "vitest";

import { ownModelRequest } from "../src/server/calibration-request";
import { TESTS, taskNameOf } from "../src/shared/calibration";

describe("ownModelRequest", () => {
  const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 100, 90, 0, 1];
  const common = { machine: "M", engine: "orca" as const, process: "P", filamentOverrides: { nozzle_temperature: ["215"] }, extruder: null, bedType: "Textured PEI Plate", output: "plates/calib-x.3mf", job: "calibration:r1" };
  const request = ownModelRequest({ name: "bracket.stl", matrix, file: "models/abc.stl" }, "Generic PLA", common);

  it("is a one-object plate placed as given, not arranged", () => {
    expect(request.objects).toEqual([{ file: "models/abc.stl", name: "bracket.stl", transforms: [matrix] }]);
    expect(request.arrange).toBe(false);
    expect(request.overrides).toEqual({});
  });

  it("slices with the profile's filament and its settings, under the run's job", () => {
    expect(request.filaments).toEqual(["Generic PLA"]);
    expect(request.filamentOverrides).toEqual([{ nozzle_temperature: ["215"] }]);
    expect(request.job).toBe("calibration:r1");
    expect(request.output).toBe("plates/calib-x.3mf");
  });

  it("is a print test the tracker finds by its job name", () => {
    expect(TESTS["own-model"].kind).toBe("print");
    expect(taskNameOf("own-model")).toBe("Calibration · Upload a model");
  });
});
