import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** A binary STL of a w × d × h box from (x0, y0, z0). */
function boxStl(file, [w, d, h], [x0, y0, z0] = [0, 0, 0]) {
  const p = (x, y, z) => [x0 + x * w, y0 + y * d, z0 + z * h];
  const c = [p(0, 0, 0), p(1, 0, 0), p(1, 1, 0), p(0, 1, 0), p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)];
  const tris = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  const buf = Buffer.alloc(84 + tris.length * 50);
  buf.writeUInt32LE(tris.length, 80);
  tris.forEach((t, i) => t.forEach((v, j) => c[v].forEach((n, k) => buf.writeFloatLE(n, 84 + i * 50 + 12 + j * 12 + k * 4))));
  fs.writeFileSync(file, buf);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "test-prints-"));
boxStl(path.join(dir, "3DBenchy.stl"), [60, 31, 48], [-30, -15, 5]);
boxStl(path.join(dir, "Bambu_Cube.stl"), [30, 30, 30]);
process.env.BAMBU_MODELS = dir;
const { buildCalibration, SPECS } = await import("../src/calib.js");

const machine = { printable_area: ["0x0", "256x0", "256x256", "0x256"], nozzle_diameter: ["0.4"] };
const args = (test, extra = {}) => ({ test, range: null, engine: "bambu", machine, process: { layer_height: "0.2" }, filament: {}, slot: 1, calibDir: dir, ...extra });

test("a test print is the shipped model, centred on the bed and on it, with nothing changed and no values", async () => {
  const built = await buildCalibration(args("print-benchy"));
  assert.equal(built.objects.length, 1);
  assert.equal(built.objects[0].name, "3DBenchy");
  const t = built.objects[0].transform;
  // The box runs −30…30, −15…16, 5…53: moved so its middle is the bed's (128, 128) and its bottom at 0.
  assert.deepEqual([t[12], t[13], t[14]], [128, 127.5, -5]);
  assert.deepEqual([built.values, built.customGcodes, built.processOverrides, built.filamentOverrides], [[], [], {}, {}]);
  assert.equal((await buildCalibration(args("print-cube"))).objects[0].name, "Bambu cube");
});

test("a test print takes no range, and refuses a bed it does not fit", async () => {
  await assert.rejects(buildCalibration(args("print-benchy", { range: { start: 1, end: 2, step: 1 } })), /no range/);
  await assert.rejects(buildCalibration(args("print-benchy", { machine: { ...machine, printable_area: ["0x0", "50x0", "50x50", "0x50"] } })), /does not fit/);
  for (const id of ["print-cube", "print-benchy", "print-voron-cube", "print-ksr", "print-stringing", "print-tolerance", "print-calicat", "print-bunny"]) assert.ok(SPECS[id], id);
});
