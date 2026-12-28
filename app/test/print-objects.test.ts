import { describe, expect, it } from "vitest";

import { gcodeObjects, matchBoxes } from "@shared/gcode-objects";
import { bambuObjects, klipperObjects, niceKlipperName, plateIndexOf, skipBlocked, skipProblem, PRUSA_NO_SKIP, type PrintObject } from "@shared/print-objects";
import { blankState } from "@server/links/types";

const SLICE_INFO = `<?xml version="1.0" encoding="UTF-8"?>
<config>
  <plate>
    <metadata key="index" value="1"/>
    <object identify_id="140" name="Cube &amp; lid" skipped="false" />
    <object identify_id="220" name="Benchy" skipped="false" />
  </plate>
  <plate>
    <metadata key="index" value="2"/>
    <object identify_id="301" name="Other plate" skipped="true" />
  </plate>
</config>`;

const PLATE_JSON = { bbox_objects: [{ id: 140, name: "Cube & lid", bbox: [10, 20, 30, 40] }, { id: 220, name: "Benchy", bbox: [100, 100, 150, 130] }] };

const GCODE = [
  "G90",
  "M83",
  "; CHANGE_LAYER",
  "G1 Z.2",
  "; start printing object, unique label id: 8",
  "; FEATURE: Outer wall",
  "G1 X10 Y20 F3000",
  "G1 X30 Y20 E1",
  "G1 X30 Y40 E1",
  "G1 X10 Y40 E1",
  "G1 X10 Y20 E1",
  "; FEATURE: Sparse infill",
  "G1 X20 Y30 E1",
  "; stop printing object, unique label id: 8",
  "; start printing object, unique label id: 12",
  "; FEATURE: Outer wall",
  "G1 X100 Y100",
  "G1 X150 Y100 E1",
  "G1 X150 Y130 E1",
  "G1 X100 Y130 E-1",
  "; stop printing object, unique label id: 12",
  "G1 Z.4",
  "; start printing object, unique label id: 8",
  "G1 X10 Y20",
  "G1 X35 Y20 E1",
  "; stop printing object, unique label id: 8",
].join("\n");

describe("bambu objects", () => {
  it("takes ids and shapes from the G-code and names from the box in the same place", () => {
    const objects = bambuObjects(gcodeObjects(GCODE), "", PLATE_JSON, 1, [12]);
    expect(objects.map((o) => [o.id, o.name, o.skipped])).toEqual([
      ["8", "Cube & lid", false],
      ["12", "Benchy", true],
    ]);
    // First-layer walls only: the infill and the second layer are left out of the drawing…
    expect(objects[0]!.paths).toEqual([[[10, 20], [30, 20], [30, 40], [10, 40], [10, 20]]]);
    // …but the outline covers every layer (x reaches 35 on layer two).
    expect(Math.max(...objects[0]!.outline!.map((p) => p[0]))).toBe(35);
    // A retraction while moving is not printing.
    expect(objects[1]!.paths).toEqual([[[100, 100], [150, 100], [150, 130]]]);
  });

  it("names by slice_info when Bambu Studio listed the label ids", () => {
    const xml = SLICE_INFO.replace('identify_id="140"', 'identify_id="8"').replace('identify_id="220"', 'identify_id="12"');
    expect(bambuObjects(gcodeObjects(GCODE), xml, {}, 1, []).map((o) => o.name)).toEqual(["Cube & lid", "Benchy"]);
  });

  it("reads the plate number from gcode_file", () => {
    expect(plateIndexOf("/data/Metadata/plate_2.gcode")).toBe(2);
    expect(plateIndexOf(null)).toBeNull();
  });
});

describe("gcode objects", () => {
  it("reads Klipper's labels, relative moves and arcs", () => {
    const found = gcodeObjects(
      ["G91", "EXCLUDE_OBJECT_START NAME=cube_id_0_copy_0", "G1 X10 E1", "G1 Y10 E1", "G90", "M82", "G92 E0", "G3 X0 Y20 I-10 J0 E1", "EXCLUDE_OBJECT_END NAME=cube_id_0_copy_0"].join("\n"),
    );
    expect(found.map((o) => o.id)).toEqual(["CUBE_ID_0_COPY_0"]);
    const xs = found[0]!.paths.flat().map((p) => p[0]);
    // The arc, centred on (0, 10), runs anticlockwise from (10, 10) to (0, 20) in many points, never past x = 10.
    expect(Math.max(...xs)).toBeCloseTo(10);
    expect(found[0]!.paths.flat().length).toBeGreaterThan(8);
  });

  it("matches each object to the box it overlaps most", () => {
    const found = gcodeObjects(GCODE);
    expect(matchBoxes(found, [[99, 99, 151, 131], [9, 19, 31, 41]])).toEqual([1, 0]);
  });
});

describe("klipper objects", () => {
  it("reads exclude_object", () => {
    const objects = klipperObjects({
      objects: [
        { name: "CUBE.STL_ID_0_COPY_0", center: [5, 5], polygon: [[0, 0], [10, 0], [10, 10], [0, 10]] },
        { name: "CUBE.STL_ID_0_COPY_1", polygon: [] },
      ],
      excluded_objects: ["CUBE.STL_ID_0_COPY_1"],
      current_object: "CUBE.STL_ID_0_COPY_0",
    });
    expect(objects).toEqual([
      { id: "CUBE.STL_ID_0_COPY_0", name: "cube", skipped: false, current: true, outline: [[0, 0], [10, 0], [10, 10], [0, 10]] },
      { id: "CUBE.STL_ID_0_COPY_1", name: "cube (2)", skipped: true, current: false, outline: null },
    ]);
  });

  it("names objects in words", () => {
    expect(niceKlipperName("PLAIN_NAME")).toBe("PLAIN NAME");
  });
});

describe("skip rules", () => {
  const objects: PrintObject[] = [
    { id: "a", name: "A", skipped: false, outline: null },
    { id: "b", name: "B", skipped: false, outline: null },
    { id: "c", name: "C", skipped: true, outline: null },
  ];
  it("refuses skipping every object left", () => {
    expect(skipProblem(["a", "b"], objects)).toMatch(/Cancel the print/);
    expect(skipProblem(["a"], objects)).toBeNull();
    expect(skipProblem(["c"], objects)).toMatch(/already/);
    expect(skipProblem(["z"], objects)).toMatch(/not in this print/);
  });

  it("only while printing, and never through PrusaLink", () => {
    const live = { ...blankState(), connection: "online" as const, commandsAllowed: true, gcodeState: "RUNNING" };
    expect(skipBlocked({ configured: true, link: "bambu", live })).toBeNull();
    expect(skipBlocked({ configured: true, link: "moonraker", live: { ...live, gcodeState: "PAUSE" } })).toBeNull();
    expect(skipBlocked({ configured: true, link: "bambu", live: { ...live, gcodeState: "IDLE" } })).toBe("Nothing is printing.");
    expect(skipBlocked({ configured: true, link: "prusalink", live })).toBe(PRUSA_NO_SKIP);
  });
});
