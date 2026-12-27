import assert from "node:assert/strict";
import test from "node:test";

import { machineOverridesOf, machineValuesOf } from "../src/presets.js";

test("only a plain object of string or string[] values is taken", () => {
  assert.deepEqual(machineOverridesOf(null), {});
  assert.deepEqual(machineOverridesOf([1]), {});
  assert.deepEqual(machineOverridesOf("x"), {});
  assert.deepEqual(machineOverridesOf({ a_b: "1", list: ["1", "2"], n: 5, o: { x: 1 }, mixed: ["1", 2], "Bad Key": "1", "../x": "1" }), { a_b: "1", list: ["1", "2"] });
});

test("the slicer's own plan values win over the admin's changes", () => {
  const merged = machineValuesOf({ nozzle_diameter: ["0.9"], printable_height: "310" }, { nozzle_diameter: ["0.4"] });
  assert.deepEqual(merged, { nozzle_diameter: ["0.4"], printable_height: "310" });
  assert.deepEqual(machineValuesOf(undefined, { a: "1" }), { a: "1" });
});
