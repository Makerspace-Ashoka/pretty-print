import { describe, expect, it } from "vitest";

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

describe("bambu objects", () => {
  it("reads the plate's objects with their boxes and the ones it skipped", () => {
    const objects = bambuObjects(SLICE_INFO, PLATE_JSON, 1, [220]);
    expect(objects).toEqual([
      { id: "140", name: "Cube & lid", skipped: false, outline: [[10, 20], [30, 20], [30, 40], [10, 40]] },
      { id: "220", name: "Benchy", skipped: true, outline: [[100, 100], [150, 100], [150, 130], [100, 130]] },
    ]);
  });

  it("picks the plate being printed", () => {
    expect(bambuObjects(SLICE_INFO, {}, 2, []).map((o) => [o.id, o.skipped, o.outline])).toEqual([["301", true, null]]);
  });

  it("reads the plate number from gcode_file", () => {
    expect(plateIndexOf("/data/Metadata/plate_2.gcode")).toBe(2);
    expect(plateIndexOf(null)).toBeNull();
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
