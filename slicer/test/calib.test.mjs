import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { cutMesh, topAbove, rangeProblem, valueCount, yoloValues, bandValues, spreadValues, rewriteRetractions, rewrite3mfGcode, bedCentre, fixed } from "../src/calib.js";
import { writePlate3mf } from "../src/mesh.js";
import { buildCalibration } from "../src/calib.js";

/** A box with an optional square hole through it (along Z), as an indexed mesh. */
function box(w, h, d, hole = 0) {
  const v = [];
  const t = [];
  const quad = (a, b, c, e) => t.push(a, b, c, a, c, e);
  const ring = (x0, y0, x1, y1, z) => {
    const i = v.length / 3;
    v.push(x0, y0, z, x1, y0, z, x1, y1, z, x0, y1, z);
    return i;
  };
  const outer = [ring(0, 0, w, h, 0), ring(0, 0, w, h, d)];
  // Side walls (outward normals).
  for (let k = 0; k < 4; k++) quad(outer[0] + k, outer[0] + ((k + 1) % 4), outer[1] + ((k + 1) % 4), outer[1] + k);
  if (!hole) {
    quad(outer[0], outer[0] + 3, outer[0] + 2, outer[0] + 1); // bottom, facing down
    quad(outer[1], outer[1] + 1, outer[1] + 2, outer[1] + 3);
    return { vertices: Float64Array.from(v), triangles: Uint32Array.from(t) };
  }
  const c = [w / 2 - hole / 2, h / 2 - hole / 2, w / 2 + hole / 2, h / 2 + hole / 2];
  const inner = [ring(c[0], c[1], c[2], c[3], 0), ring(c[0], c[1], c[2], c[3], d)];
  // Hole walls face the hole's middle: reversed winding.
  for (let k = 0; k < 4; k++) quad(inner[0] + ((k + 1) % 4), inner[0] + k, inner[1] + k, inner[1] + ((k + 1) % 4));
  // Annular top and bottom, a quad strip between the rings (corners joined one to one).
  for (let k = 0; k < 4; k++) {
    const n = (k + 1) % 4;
    quad(outer[0] + k, inner[0] + k, inner[0] + n, outer[0] + n); // bottom: facing down
    quad(outer[1] + k, outer[1] + n, inner[1] + n, inner[1] + k);
  }
  return { vertices: Float64Array.from(v), triangles: Uint32Array.from(t) };
}

/** Every undirected edge used once each way: a closed, consistently wound surface. Also the enclosed volume. */
function closed(mesh) {
  const edges = new Map();
  const { vertices: v, triangles: t } = mesh;
  let volume = 0;
  for (let i = 0; i < t.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const key = `${t[i + k]}>${t[i + ((k + 1) % 3)]}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
    const [a, b, c] = [0, 1, 2].map((k) => [v[t[i + k] * 3], v[t[i + k] * 3 + 1], v[t[i + k] * 3 + 2]]);
    volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }
  for (const [key, n] of edges) {
    const [a, b] = key.split(">");
    assert.equal(n, 1, `edge ${key} used ${n} times`);
    assert.equal(edges.get(`${b}>${a}`), 1, `edge ${key} has no partner`);
  }
  return volume;
}
const zRange = ({ vertices: v }) => {
  const zs = Array.from({ length: v.length / 3 }, (_, i) => v[i * 3 + 2]);
  return [Math.min(...zs), Math.max(...zs)];
};

test("cutMesh keeps a slab of a box, closed, dropped to z=0", () => {
  const cut = cutMesh(box(10, 20, 100), 30.5, 60.25);
  const [lo, hi] = zRange(cut);
  assert.equal(lo, 0);
  assert.ok(Math.abs(hi - 29.75) < 1e-9);
  assert.ok(Math.abs(closed(cut) - 10 * 20 * 29.75) < 1e-6);
});

test("cutMesh caps the holes of a ring", () => {
  const cut = cutMesh(box(30, 30, 50, 10), 10, 20);
  assert.ok(Math.abs(closed(cut) - (900 - 100) * 10) < 1e-6);
  assert.deepEqual(zRange(cut).map((n) => Math.round(n)), [0, 10]);
});

test("cutMesh with one side only", () => {
  const top = cutMesh(box(10, 10, 10), null, 4);
  assert.ok(Math.abs(closed(top) - 400) < 1e-6);
  const bottom = cutMesh(box(10, 10, 10), 4, null);
  assert.ok(Math.abs(closed(bottom) - 600) < 1e-6);
});

test("cutMesh moves a plane off a flat face instead of cutting along it", () => {
  const cut = cutMesh(box(10, 10, 10), 0, 5); // 0 is exactly the bottom face
  assert.ok(Math.abs(closed(cut) - 500) < 1e-3);
});

test("cutMesh refuses an empty slab", () => {
  assert.throws(() => cutMesh(box(10, 10, 10), 20, 30), /nothing/);
});

test("topAbove: the first layer top strictly above a boundary", () => {
  assert.equal(topAbove(0, 0.2, 0.2), 0.2);
  assert.equal(topAbove(1, 0.2, 0.2), 1.2);
  assert.equal(topAbove(10, 0.2, 0.2), 10.2);
  assert.equal(topAbove(5, 0.3, 0.2), 5.1);
  assert.equal(topAbove(0, 0.35, 0.28), 0.35);
  assert.equal(topAbove(1, 0.32, 0.32), 1.28);
  assert.equal(topAbove(20, 0.2, 0.28), 20.08);
});

test("rangeProblem mirrors the app's rules", () => {
  assert.equal(rangeProblem("flow-yolo", null), null);
  assert.match(rangeProblem("flow-yolo", { start: 1, end: 2, step: 1 }), /no range/);
  assert.equal(rangeProblem("temp-tower", { start: 230, end: 190, step: null }), null);
  assert.match(rangeProblem("temp-tower", { start: 190, end: 230, step: null }), /hot/);
  assert.match(rangeProblem("temp-tower", { start: 232, end: 190, step: null }), /5 °C/);
  assert.match(rangeProblem("temp-tower", { start: 400, end: 190, step: null }), /between/);
  assert.equal(rangeProblem("pa-pattern", { start: 0, end: 0.1, step: 0.005 }), null);
  assert.match(rangeProblem("pa-pattern", { start: 0, end: 0.1, step: 0.001 }), /steps/);
  assert.match(rangeProblem("pa-pattern", { start: 0, end: 0.1, step: NaN }), /step/);
  assert.match(rangeProblem("pa-pattern", { start: 0, end: 0.1, step: 0.0001 }), /smallest/);
  assert.match(rangeProblem("max-flow", { start: 5, end: 5, step: 1 }), /differ/);
  assert.match(rangeProblem("vfa", { start: 40, end: 200, step: "10" }), /step/);
  assert.equal(rangeProblem("input-shaping", { start: 15, end: 110, step: null }), null);
  assert.match(rangeProblem("cornering", { start: 20, end: 1, step: null }), /below/);
  assert.match(rangeProblem("cornering", { start: Infinity, end: 1, step: null }), /numbers/);
});

test("value lists", () => {
  assert.equal(valueCount("temp-tower", { start: 230, end: 190 }), 9);
  assert.equal(valueCount("pa-pattern", { start: 0, end: 0.1, step: 0.005 }), 21);
  const flow = yoloValues(0.98, [0, 0.01, -0.01, 0.05, -0.005]);
  assert.deepEqual(flow.map((v) => v.label), ["+0.05", "+0.01", "0", "\u22120.005", "\u22120.01"]);
  assert.deepEqual(flow.map((v) => v.value), [1.03, 0.99, 0.98, 0.975, 0.97]);
  assert.equal(flow[4].where, "block \u22120.01");
  const pa = bandValues({ start: 0, end: 0.1, step: 0.002 }, 3, 51);
  assert.equal(pa[3].label, "3 mm");
  assert.equal(pa[3].value, 0.006);
  assert.equal(pa[3].where, "3\u20134 mm from the bed");
  assert.deepEqual(spreadValues(15, 110, 4, 0), [15, 47, 78, 110]);
  assert.equal(fixed(0.1 + 0.2, 3), "0.3");
  assert.equal(fixed(-0.0001, 3), "0");
  assert.equal(fixed(100, 0), "100");
  assert.deepEqual(bedCentre({ printable_area: ["0x0", "256x0", "256x256", "0x256"] }), [128, 128]);
});

const GCODE = [
  "M83",
  "G1 E-5 F1800 ; before the block: untouched",
  "; EXECUTABLE_BLOCK_START",
  "; CHANGE_LAYER",
  "; Z_HEIGHT: 0.4",
  "G1 X10 Y10 E-.38921",
  "G1 E-.04 F1800",
  "G1 X20 Y20 E.5 F3000",
  "G1 E.8 F1800",
  "G1 Z.6 F600",
  "; CHANGE_LAYER",
  "; Z_HEIGHT: 2.2",
  "G1 X10 Y10 E-.4",
  "G1 E.8 F1800",
  "G1 X20 Y20 E.5",
  "; CHANGE_LAYER",
  "; Z_HEIGHT: 3",
  "G1 E-1 F1800",
  "G1 E1 F1800",
  "; CHANGE_LAYER",
  "; Z_HEIGHT: 9",
  "G1 E-1 F1800",
  "; EXECUTABLE_BLOCK_END",
  "G1 E-1 F1800 ; after the block: untouched",
].join("\n");

test("rewriteRetractions scales retracts and deretracts by height", () => {
  const out = rewriteRetractions(GCODE, { start: 0, step: 0.5, count: 4, decimals: 2 }).split("\n");
  // z 0.4: band 0, length 0: the E word goes (the move stays), a line left with only F goes.
  assert.ok(out.includes("G1 X10 Y10"));
  assert.ok(!out.some((l) => l.startsWith("G1 E-.04")));
  assert.ok(out.indexOf("G1 E.8 F1800") > out.indexOf("; Z_HEIGHT: 2.2")); // the first deretract is gone
  assert.ok(out.includes("G1 X20 Y20 E.5 F3000")); // extrusion untouched
  assert.ok(out.includes("G1 E-5 F1800 ; before the block: untouched"));
  assert.ok(out.includes("G1 E-1 F1800 ; after the block: untouched"));
  // z 2.2: band 2 = 1.0 mm, so these lines come out as they went in
  assert.ok(out.includes("G1 X10 Y10 E-.4"));
  assert.equal(out.filter((l) => l === "G1 E.8 F1800").length, 1);
  // z 3: floor(3 - 1e-6) = 2: still 1.0 mm
  const at3 = out.slice(out.indexOf("; Z_HEIGHT: 3"));
  assert.equal(at3[1], "G1 E-1 F1800");
  // z 9: past the last value, capped at band 3 = 1.5 mm
  const at9 = out.slice(out.indexOf("; Z_HEIGHT: 9"));
  assert.equal(at9[1], "G1 E-1.5 F1800");
});

test("rewriteRetractions with absolute E shifts what follows", () => {
  const g = ["M82", "; CHANGE_LAYER", "; Z_HEIGHT: 1.2", "G1 X1 Y1 E10", "G1 E9 F1800", "G1 E10 F1800", "G1 X2 Y2 E11", "; EXECUTABLE_BLOCK_END"].join("\n");
  const out = rewriteRetractions(g, { start: 2, step: 1, count: 3, decimals: 2 }).split("\n");
  // band 1 = 3 mm: retract 1 -> 3, deretract 1 -> 3, so the move after sits at the same net: 10 + 0 -> 11 + 0
  assert.equal(out[4], "G1 E7 F1800");
  assert.equal(out[5], "G1 E10 F1800");
  assert.equal(out[6], "G1 X2 Y2 E11");
});

test("rewrite3mfGcode keeps the md5 file true", () => {
  const gcode = "; CHANGE_LAYER\n; Z_HEIGHT: 1.2\nG1 E-1 F1800\nG1 E1 F1800\n";
  const zip = Buffer.from(zipSync({ "Metadata/plate_1.gcode": strToU8(gcode), "Metadata/plate_1.gcode.md5": strToU8("OLD"), "Metadata/slice_info.config": strToU8("x") }));
  const changed = rewrite3mfGcode(zip, (g) => rewriteRetractions(g, { start: 0, step: 2, count: 3, decimals: 2 }));
  const files = unzipSync(new Uint8Array(changed));
  const text = strFromU8(files["Metadata/plate_1.gcode"]);
  assert.match(text, /G1 E-2 F1800/);
  assert.equal(strFromU8(files["Metadata/plate_1.gcode.md5"]), crypto.createHash("md5").update(files["Metadata/plate_1.gcode"]).digest("hex").toUpperCase());
  assert.equal(strFromU8(files["Metadata/slice_info.config"]), "x");
});

test("writePlate3mf: settings, layer ranges and custom G-code, escaped; nothing extra without them", () => {
  const mesh = box(10, 10, 10);
  const plain = unzipSync(writePlate3mf([{ mesh, name: "a" }]));
  assert.deepEqual(Object.keys(plain).sort(), ["3D/3dmodel.model", "Metadata/model_settings.config", "[Content_Types].xml", "_rels/.rels"]);
  assert.deepEqual(writePlate3mf([{ mesh, name: "a" }]), writePlate3mf([{ mesh, name: "a" }], null, {}));
  const files = unzipSync(
    writePlate3mf([{ mesh, name: "a", settings: { print_flow_ratio: "1.1" }, layerRanges: [{ minZ: 0, maxZ: 5, options: { outer_wall_speed: "30<" } }] }], null, { customGcodes: [{ topZ: 10.2, gcode: 'M104 S"225"' }] }),
  );
  assert.match(strFromU8(files["Metadata/model_settings.config"]), /<metadata key="print_flow_ratio" value="1.1"\/>/);
  assert.match(strFromU8(files["Metadata/layer_config_ranges.xml"]), /<range min_z="0" max_z="5"><option opt_key="outer_wall_speed">30&lt;<\/option>/);
  assert.match(strFromU8(files["Metadata/custom_gcode_per_layer.xml"]), /top_z="10.2" type="4" extruder="1" color="" extra="M104 S&quot;225&quot;"/);
  assert.throws(() => writePlate3mf([{ mesh, settings: { 'x"/><evil': "1" } }]), /setting name/);
});

test("pressure advance pattern: four layers of chevrons, one PA command per value, numbers on the tab", async () => {
  const machine = { printable_area: ["0x0", "256x0", "256x256", "0x256"], nozzle_diameter: ["0.4"], gcode_flavor: ["klipper"], retraction_length: ["0.8"], z_hop: ["0.4"] };
  const proc = { initial_layer_print_height: "0.2", layer_height: "0.2", outer_wall_speed: ["200"], outer_wall_acceleration: ["5000"], wall_loops: "2", brim_type: "auto_brim" };
  const filament = { filament_flow_ratio: ["0.98"], filament_max_volumetric_speed: ["21"] };
  const range = { start: 0, end: 0.1, step: 0.005 };
  const built = await buildCalibration({ test: "pa-pattern", range, engine: "orca", machine, process: proc, filament, slot: 1, calibDir: "/tmp" });
  assert.deepEqual(built.customGcodes.map((c) => c.topZ), [0.2, 0.4, 0.6, 0.8]);
  assert.equal(built.values.length, 21);
  assert.equal(built.values[2].value, 0.01);
  assert.equal(built.values[2].where, "chevron 3 from the left");
  assert.deepEqual(built.processOverrides, { wall_loops: "3", brim_type: "no_brim" });
  // Every layer sets each value once (the first two layers also set the start before the frame and numbers; the last resets it).
  const sets = built.customGcodes.map((c) => c.gcode.split("\n").filter((l) => l.startsWith("SET_PRESSURE_ADVANCE")).length);
  assert.deepEqual(sets, [22, 22, 21, 22]);
  assert.match(built.customGcodes[0].gcode, /SET_PRESSURE_ADVANCE ADVANCE=0\.1 ;/);
  assert.ok(built.customGcodes[1].gcode.includes("SET_VELOCITY_LIMIT ACCEL=5000"));
  // Nothing leaves the bed, and every extrusion is forward.
  for (const c of built.customGcodes) {
    for (const m of c.gcode.matchAll(/^G1 X(\S+) Y(\S+)/gm)) assert.ok(+m[1] > 0 && +m[1] < 256 && +m[2] > 0 && +m[2] < 256, m[0]);
  }
  // The cube is four layers tall, inside the frame's left end.
  const t = built.objects[0].transform;
  assert.ok(t[12] > 0 && t[12] < 128);
  const bambu = await buildCalibration({ test: "pa-pattern", range, engine: "bambu", machine: { ...machine, gcode_flavor: ["marlin"] }, process: proc, filament, slot: 1, calibDir: "/tmp" });
  assert.match(bambu.customGcodes[0].gcode, /^M900 K0\.005 L1000 M10 ;/m);
  await assert.rejects(buildCalibration({ test: "pa-pattern", range: { start: 0, end: 0.049, step: 0.001 }, engine: "orca", machine: { ...machine, printable_area: ["0x0", "180x0", "180x180", "0x180"] }, process: proc, filament, slot: 1, calibDir: "/tmp" }), /too wide/);
  await assert.rejects(buildCalibration({ test: "pa-pattern", range, engine: "orca", machine: { ...machine, use_relative_e_distances: "0" }, process: proc, filament, slot: 1, calibDir: "/tmp" }), /relative/);
});
