import { describe, expect, it } from "vitest";

import {
  bedProblems,
  bedText,
  changedTabs,
  firmwareHints,
  insertText,
  mmText,
  originProblem,
  otherKeys,
  sameOverrides,
  saveInput,
  shapeOf,
  sizeProblem,
  tabOfKey,
  valueProblem,
  writeBed,
} from "../src/client/pages/printer/machine-logic";
import { BED_MAX, GCODE_MAX, VALUE_MAX, bedFromArea } from "../src/shared/machine-settings";

const AREA = ["0x0", "350x0", "350x350", "0x350"];

describe("the bed boxes", () => {
  it("reads printable_area into four boxes and back", () => {
    const shape = bedFromArea(AREA)!;
    const text = bedText(shape);
    expect(text).toEqual({ width: "350", depth: "350", originX: "0", originY: "0" });
    expect(shapeOf({ ...text, width: "300" })).toEqual({ width: 300, depth: 350, originX: 0, originY: 0 });
  });

  it("writes nothing when the boxes say the stock bed, however the slicer spelled it", () => {
    expect(writeBed(["0.0x0.0", "350.0x0", "350x350.00", "0x350"], { width: 350, depth: 350, originX: 0, originY: 0 })).toBeUndefined();
  });

  it("writes a changed bed in the stock value's own shape", () => {
    const shape = { width: 300, depth: 310.5, originX: -5, originY: 0 };
    expect(writeBed(AREA, shape)).toEqual(["-5x0", "295x0", "295x310.5", "-5x310.5"]);
    expect(writeBed(AREA.join(","), shape)).toBe("-5x0,295x0,295x310.5,-5x310.5");
  });

  it("says what is wrong with a side, the height or the origin", () => {
    expect(sizeProblem("")).toBe("Give a size in mm.");
    expect(sizeProblem("abc")).toBe("A number, in mm.");
    expect(sizeProblem("0.5")).toBe("At least 1 mm.");
    expect(sizeProblem(String(BED_MAX + 1))).toBe(`At most ${BED_MAX} mm.`);
    expect(sizeProblem(" 270.5 ")).toBeNull();
    expect(originProblem("-5")).toBeNull();
    expect(originProblem("x")).toBe("A number, in mm.");
    expect(bedProblems({ width: "0", depth: "350", originX: "0", originY: "" })).toEqual({ width: "At least 1 mm.", originY: "Give a number, 0 for the corner." });
    expect(shapeOf({ width: "0", depth: "350", originX: "0", originY: "0" })).toBeNull();
  });

  it("writes numbers without trailing zeros", () => {
    expect(mmText(310)).toBe("310");
    expect(mmText(310.456)).toBe("310.46");
  });
});

describe("what Klipper says", () => {
  const bed = { width: 270, depth: 270, originX: 0, originY: 0 };

  it("offers Klipper's Z height either way, never the other way round", () => {
    const [hint] = firmwareHints({ x: 300, y: 300, z: 310 }, bed, 325);
    expect(hint).toMatchObject({ axis: "Z", message: "Klipper says Z reaches 310 mm; the slicer has 325 mm.", action: "Use 310 mm", set: { key: "height", text: "310" } });
    expect(firmwareHints({ x: 300, y: 300, z: 330 }, bed, 325)[0]?.set).toEqual({ key: "height", text: "330" });
  });

  it("stays quiet within half a millimetre", () => {
    expect(firmwareHints({ x: 270, y: 270, z: 270.4 }, bed, 270)).toEqual([]);
  });

  it("speaks up about X and Y only when the slicer's bed reaches further than the firmware", () => {
    expect(firmwareHints({ x: 300, y: 300, z: 270 }, bed, 270)).toEqual([]);
    const hints = firmwareHints({ x: 260, y: 250, z: 270 }, { ...bed, originY: -5 }, 270);
    expect(hints.map((h) => h.axis)).toEqual(["X", "Y"]);
    expect(hints[0]).toMatchObject({ message: "Klipper says X reaches 260 mm; the slicer has 270 mm.", set: { key: "width", text: "260" } });
    // The origin counts: the bed starts 5 mm before 0, so it may be 255 mm deep to reach Y 250.
    expect(hints[1]).toMatchObject({ message: "Klipper says Y reaches 250 mm; the slicer has 265 mm.", action: "Use 255 mm", set: { key: "depth", text: "255" } });
  });

  it("says nothing without the firmware's word", () => {
    expect(firmwareHints(null, bed, 270)).toEqual([]);
  });
});

describe("tabs and changes", () => {
  const stock = { printable_height: "250", machine_max_speed_x: ["500", "500"], retraction_length: ["0.8"], machine_start_gcode: "G28", silent_mode: "0" };

  it("knows each key's tab", () => {
    expect(tabOfKey("printable_area")).toBe("Bed");
    expect(tabOfKey("machine_end_gcode")).toBe("G-code");
    expect(tabOfKey("machine_max_jerk_z")).toBe("Motion");
    expect(tabOfKey("z_hop_types")).toBe("Extruder");
    expect(tabOfKey("silent_mode")).toBe("All settings");
  });

  it("puts a dot only on tabs with a real change", () => {
    const tabs = changedTabs(stock, { machine_max_speed_x: ["600", "600"], retraction_length: ["0.8"], silent_mode: "1" }, false);
    expect([...tabs].sort()).toEqual(["All settings", "Motion"]);
    expect([...changedTabs(stock, {}, true)]).toEqual(["Bed"]);
  });

  it("compares changes whatever the key order", () => {
    expect(sameOverrides({ a: "1", b: ["2"] }, { b: ["2"], a: "1" })).toBe(true);
    expect(sameOverrides({ a: "1" }, { a: ["1"] })).toBe(false);
  });

  it("lists under All settings only what no other tab shows, without bookkeeping", () => {
    const keys = otherKeys({ ...stock, inherits: "x", name: "y", time_lapse_gcode: "", extruder_clearance_height_to_rod: "36" }, { bed_exclude_area: ["0x0"] });
    expect(keys).not.toContain("printable_height");
    expect(keys).not.toContain("machine_start_gcode");
    expect(keys).not.toContain("inherits");
    expect(keys).toEqual(expect.arrayContaining(["silent_mode", "time_lapse_gcode", "extruder_clearance_height_to_rod", "bed_exclude_area"]));
  });

  it("checks a changed value before the server does", () => {
    expect(valueProblem("retraction_length", ["0.8", "x"])).toBe("Length needs a number.");
    expect(valueProblem("silent_mode", "a\nb")).toBe("Silent mode must be on one line.");
    expect(valueProblem("machine_start_gcode", "G28\nG1 Z5")).toBeNull();
    expect(valueProblem("machine_start_gcode", "x".repeat(GCODE_MAX + 1))).toBe("Start is too long.");
    expect(valueProblem("silent_mode", "x".repeat(VALUE_MAX + 1))).toBe("Silent mode is too long.");
  });

  it("saves only what differs from stock, and the Z choice only when it is not the model's", () => {
    const draft = { printable_height: "250", retraction_length: ["1.2"] };
    expect(saveInput(stock, draft, "bed", "bed")).toEqual({ overrides: { retraction_length: ["1.2"] }, zMoves: null });
    expect(saveInput(stock, {}, "toolhead", "bed")).toEqual({ overrides: {}, zMoves: "toolhead" });
  });
});

describe("putting a placeholder in at the cursor", () => {
  it("replaces the selection and lands after what went in", () => {
    expect(insertText("G28\nM104 S", 10, 10, "[nozzle_temperature_initial_layer]")).toEqual({ value: "G28\nM104 S[nozzle_temperature_initial_layer]", cursor: 44 });
    expect(insertText("abcdef", 1, 3, "X")).toEqual({ value: "aXdef", cursor: 2 });
  });

  it("keeps a cursor past the end in bounds", () => {
    expect(insertText("ab", 9, 9, "c")).toEqual({ value: "abc", cursor: 3 });
  });

  it("refuses to grow a script past its limit", () => {
    expect(insertText("abc", 3, 3, "de", 4)).toBeNull();
  });
});
