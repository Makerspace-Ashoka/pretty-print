import { describe, expect, it } from "vitest";

import { basedOnOther, presetEnding, presetLabels, presetName } from "../src/shared/preset-names";

describe("stock preset names", () => {
  it("leaves off the slicer's ending", () => {
    expect(presetName("Generic PLA @BBL H2C 0.4 nozzle")).toBe("Generic PLA");
    expect(presetName("eSUN PLA+ @System")).toBe("eSUN PLA+");
    expect(presetName("eSUN PLA-Silk")).toBe("eSUN PLA-Silk");
    expect(presetEnding("Generic PLA @BBL P2S")).toBe("BBL P2S");
    expect(presetEnding("Generic PLA")).toBeNull();
  });
  it("says Based on only for another profile", () => {
    expect(basedOnOther({ name: "Generic PLA", base: "Generic PLA @System" })).toBe(false);
    expect(basedOnOther({ name: "eSUN PLA+", base: "eSUN PLA+ @System" })).toBe(false);
    expect(basedOnOther({ name: "eSUN PLA-Silk", base: "Generic PLA Silk @BBL P2S" })).toBe(true);
  });
  it("keeps the ending only where two clean names clash", () => {
    const labels = presetLabels(["Generic PLA @System", "Generic PLA @BBL H2C", "eSUN PETG @System"]);
    expect(labels.get("Generic PLA @System")).toEqual({ name: "Generic PLA", ending: "System" });
    expect(labels.get("Generic PLA @BBL H2C")).toEqual({ name: "Generic PLA", ending: "BBL H2C" });
    expect(labels.get("eSUN PETG @System")).toEqual({ name: "eSUN PETG", ending: null });
  });
});
