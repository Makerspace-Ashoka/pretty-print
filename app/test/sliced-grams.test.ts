import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { slicedGrams } from "../src/server/history/details";

describe("the weight a sliced file says", () => {
  it("reads slice_info, else the G-code's own lines", () => {
    const info = zipSync({ "Metadata/slice_info.config": strToU8('<config><plate><filament id="1" type="PLA" color="#FFFFFF" used_g="12.34" /></plate></config>') });
    expect(slicedGrams(info)).toBe(12.3);
    const gcode = zipSync({ "Metadata/plate_1.gcode": strToU8("G1 X1\n; filament used [g] = 7.5\n; filament_type = PLA\n") });
    expect(slicedGrams(gcode)).toBe(7.5);
    expect(slicedGrams(strToU8("not a zip"))).toBeNull();
  });
});
