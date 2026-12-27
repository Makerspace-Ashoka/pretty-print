/**
 * Calibration prints.
 *
 * Neither slicer's CLI has a calibration mode, but both ship the test models (resources/calib), and the test
 * prints (Benchy, the cubes: resources/model and resources/handy_models), which are sliced as they are. Each test here
 * takes one of them, varies a setting per object, per layer (custom G-code before a layer) or per height band
 * (layer ranges), and says which value ended up where. server.js slices what this builds like any plate.
 *
 * Every number that reaches G-code or XML is computed here from validated numbers and formatted by `fixed`;
 * nothing from the request is ever copied into them as text.
 *
 * A builder answers { objects, customGcodes, processOverrides, filamentOverrides, values, postProcess? }:
 *   objects            for writePlate3mf (placed and scaled, bottom on the bed);
 *   customGcodes       [{ topZ, gcode }];
 *   processOverrides   process keys to set (strings);
 *   filamentOverrides  filament keys to set (arrays of strings, as the presets keep them);
 *   values             [{ label, value, where }], in the order the page lists them;
 *   postProcess        optional: rewrites the sliced 3MF's bytes (the retraction test).
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { unzipSync, zipSync, strFromU8, strToU8 } from "fflate";
import { read3mfObjects, readMesh } from "./mesh.js";
import { cutMesh } from "./cut.js";
import { runCli } from "./cli.js";
import { paPattern } from "./pa-pattern.js";

export { cutMesh };

// ---------------------------------------------------------------------------
// What each test takes (the same table as app/src/shared/calibration.ts: the slicer checks it on its own)
// ---------------------------------------------------------------------------

/** Range fields per test; null: nothing to choose. `orca`: only for printers sliced with Orca. */
export const SPECS = {
  "flow-yolo": { range: null },
  "flow-yolo-fine": { range: null },
  "pa-pattern": { range: { unit: "", decimals: 4, min: 0, max: 2, step: true, minStep: 0.001, maxValues: 50 } },
  "temp-tower": { range: { unit: "°C", decimals: 0, min: 180, max: 350, step: false, maxValues: 40 } },
  "max-flow": { range: { unit: "mm³/s", decimals: 1, min: 1, max: 80, step: true, minStep: 0.1, maxValues: 200 } },
  retraction: { range: { unit: "mm", decimals: 2, min: 0, max: 10, step: true, minStep: 0.05, maxValues: 200 } },
  vfa: { range: { unit: "mm/s", decimals: 0, min: 10, max: 500, step: true, minStep: 5, maxValues: 40 } },
  "input-shaping": { orca: true, range: { unit: "Hz", decimals: 0, min: 5, max: 200, step: false, maxValues: 200 } },
  cornering: { orca: true, range: { unit: "mm/s", decimals: 1, min: 0.5, max: 50, step: false, maxValues: 200 } },
  "print-cube": { range: null },
  "print-benchy": { range: null },
  "print-voron-cube": { range: null },
  "print-ksr": { range: null },
  "print-stringing": { range: null },
  "print-tolerance": { range: null },
  "print-calicat": { range: null },
  "print-bunny": { range: null },
};
export const TESTS = Object.keys(SPECS);

/** How many values a range prints: one per step, start and end both included. */
export function valueCount(test, r) {
  if (test === "temp-tower") return Math.round(Math.abs(r.start - r.end) / 5) + 1;
  if (!r.step) return 0;
  return Math.floor(Math.abs(r.end - r.start) / r.step + 1e-9) + 1;
}

/** Why a range can not be sent, in words; null when it can. */
export function rangeProblem(test, r) {
  const spec = SPECS[test]?.range;
  if (!spec) return r ? "This test has no range." : null;
  if (!r || typeof r !== "object") return "Give a start and an end.";
  const { start, end, step } = r;
  if (![start, end].every((n) => typeof n === "number" && Number.isFinite(n))) return "Start and end must be numbers.";
  if (start < spec.min || start > spec.max || end < spec.min || end > spec.max) return `Keep it between ${spec.min} and ${spec.max}${spec.unit ? ` ${spec.unit}` : ""}.`;
  if (start === end) return "Start and end must differ.";
  if (test === "temp-tower") {
    if (start < end) return "A temperature tower starts hot and ends cooler.";
    if (start % 5 !== 0 || end % 5 !== 0) return "The tower's blocks are 5 °C apart: use temperatures that end in 0 or 5.";
  } else if (spec.step) {
    if (start > end) return "Start below the end.";
    if (step == null || typeof step !== "number" || !Number.isFinite(step) || step <= 0) return "Give a step above 0.";
    if (spec.minStep && step < spec.minStep - 1e-9) return `The smallest step is ${spec.minStep}.`;
  } else if (start > end) return "Start below the end.";
  if (spec.step || test === "temp-tower") {
    const n = valueCount(test, r);
    if (n > spec.maxValues) return `That is ${n} steps; ${spec.maxValues} fit on one print. Use a bigger step or a shorter range.`;
    if (n < 2) return "That range has only one step.";
  }
  return null;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const BAMBU_CALIB = process.env.BAMBU_CALIB ?? "/opt/bambu-studio/resources/calib";
const ORCA_CALIB = process.env.ORCA_CALIB ?? "/opt/orca-slicer/resources/calib";
const BAMBU_MODELS = process.env.BAMBU_MODELS ?? "/opt/bambu-studio/resources/model";
const ORCA_MODELS = process.env.ORCA_MODELS ?? "/opt/orca-slicer/resources/handy_models";

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const MINUS = "\u2212";

/** A number rounded to `d` digits, as plain text (never an exponent): the only way a number enters G-code or XML. */
export function fixed(n, d) {
  if (!Number.isFinite(n)) throw bad("A calibration value is not a number", 500);
  const text = n.toFixed(d);
  const trimmed = text.includes(".") ? text.replace(/\.?0+$/, "") : text;
  return trimmed === "-0" || trimmed === "" ? "0" : trimmed;
}
/** The same, as a number. */
export const rounded = (n, d) => Number(fixed(n, d));

const first = (v) => (Array.isArray(v) ? v[0] : v);
const num = (v, fallback) => {
  const n = Number(first(v));
  return Number.isFinite(n) && first(v) !== "" && first(v) !== null ? n : fallback;
};
/** A filament value as the presets keep it: a list, one entry per nozzle variant the preset already has. */
const like = (existing, value) => (Array.isArray(existing) && existing.length > 1 ? existing.map(() => String(value)) : [String(value)]);

/** The bed's width and depth, from the machine's printable_area; null when it has none. */
export function bedSize(machine) {
  const points = (Array.isArray(machine?.printable_area) ? machine.printable_area : []).map((p) => String(p).split("x").map(Number)).filter((p) => p.length === 2 && p.every(Number.isFinite));
  if (!points.length) return null;
  return [0, 1].map((a) => Math.max(...points.map((p) => p[a])) - Math.min(...points.map((p) => p[a])));
}

/** The bed's middle, from the machine's printable_area ("0x0", "256x0", ...). */
export function bedCentre(machine) {
  const points = (Array.isArray(machine?.printable_area) ? machine.printable_area : []).map((p) => String(p).split("x").map(Number)).filter((p) => p.length === 2 && p.every(Number.isFinite));
  if (!points.length) return [128, 128];
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}

export function boundsOf({ vertices }) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < vertices.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      if (vertices[i + k] < min[k]) min[k] = vertices[i + k];
      if (vertices[i + k] > max[k]) max[k] = vertices[i + k];
    }
  }
  return { min, max };
}

/** Column-major matrix: scaled in Z by `scaleZ`, middle of its footprint at `centre`, bottom on the bed. */
export function placeAt(mesh, centre, scaleZ = 1) {
  const { min, max } = boundsOf(mesh);
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, scaleZ, 0, centre[0] - (min[0] + max[0]) / 2, centre[1] - (min[1] + max[1]) / 2, -min[2] * scaleZ, 1];
}

/**
 * The top of the first layer that starts at or above `boundary` mm: the layer a band's G-code goes before.
 * Layers are the first layer's height, then the process's, each rounded to 3 decimals.
 */
export function topAbove(boundary, initial, layer) {
  const limit = boundary + 1e-6;
  if (!(layer > 0) || !(initial > 0)) throw bad("The process has no usable layer height", 422);
  let n = initial > limit ? 0 : Math.floor((limit - initial) / layer) + 1;
  let top = rounded(initial + n * layer, 3);
  while (top <= limit) top = rounded(initial + ++n * layer, 3);
  return top;
}

/** Custom G-code at each band start (every `band` mm, from the bed), one entry per layer top. */
function gcodeEvery(bandStarts, ctx, gcodeFor) {
  const seen = new Set();
  const out = [];
  bandStarts.forEach((z, k) => {
    const topZ = topAbove(z, ctx.initialLayer, ctx.layerHeight);
    if (seen.has(topZ)) return;
    seen.add(topZ);
    out.push({ topZ, gcode: gcodeFor(k) });
  });
  return out;
}

/** 1 mm bands from the bed. */
const bandsOf = (n, size = 1) => Array.from({ length: n }, (_, k) => k * size);

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

/** "+0.01", "−0.005", "0": a YOLO block's flow offset as the print says it. */
export const offsetLabel = (offset) => (offset > 0 ? `+${fixed(offset, 3)}` : offset < 0 ? `${MINUS}${fixed(-offset, 3)}` : "0");

/** The YOLO blocks' values, highest offset first: the flow ratio each printed (the saved one plus its offset). */
export function yoloValues(base, offsets) {
  return [...offsets]
    .sort((a, b) => b - a)
    .map((offset) => ({ label: offsetLabel(offset), value: rounded(base + offset, 4), where: `block ${offsetLabel(offset)}` }));
}

/** Values that change every millimetre: start + k·step for k = 0 … n−1. */
export function bandValues(range, decimals, n, unit = "mm", labelOf = null) {
  return Array.from({ length: n }, (_, k) => {
    const value = rounded(range.start + k * range.step, decimals);
    return { label: labelOf ? labelOf(value, k) : `${k} ${unit}`, value, where: `${k}\u2013${k + 1} mm from the bed` };
  });
}

/** n values spread evenly from start to end. */
export function spreadValues(start, end, n, decimals) {
  return Array.from({ length: n }, (_, k) => rounded(start + (k * (end - start)) / Math.max(1, n - 1), decimals));
}

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

/** Orca ships some models as Draco (.drc); its CLI converts them to STL. Done once, then kept under the data dir. */
async function drcAsMesh(file, ctx) {
  const cached = path.join(ctx.calibDir, `${path.basename(file)}.stl`);
  if (!fs.existsSync(cached)) {
    fs.mkdirSync(ctx.calibDir, { recursive: true });
    const tmp = fs.mkdtempSync(path.join(ctx.calibDir, "drc-"));
    try {
      await runCli(["--export-stl", "--outputdir", tmp, file], { cwd: tmp, engine: "orca", timeoutMs: 5 * 60_000 });
      const dir = path.join(tmp, "stl");
      const made = fs.existsSync(dir) ? fs.readdirSync(dir).find((f) => f.endsWith(".stl")) : null;
      if (!made) throw bad("The slicer could not open its calibration model", 422);
      fs.renameSync(path.join(dir, made), cached);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  return readMesh(cached);
}

async function modelMesh(file, ctx) {
  if (!fs.existsSync(file)) throw bad("This slicer does not have that model", 422);
  return file.endsWith(".drc") ? drcAsMesh(file, ctx) : readMesh(file);
}

/**
 * A project_settings.config Bambu Studio's CLI accepts, from the app's own resources (the pressure advance pattern
 * project): the CLI only keeps a 3MF's custom G-code when it takes the file for one of its projects. Null if
 * this install has no such file. Its settings do not matter: the presets on the command line override them.
 */
let projectCache;
export function bambuProjectSettings() {
  if (projectCache === undefined) {
    const file = path.join(BAMBU_CALIB, "pressure_advance", "pa_pattern.3mf");
    try {
      const files = unzipSync(new Uint8Array(fs.readFileSync(file)), { filter: (e) => e.name === "Metadata/project_settings.config" });
      projectCache = files["Metadata/project_settings.config"] ? strFromU8(files["Metadata/project_settings.config"]) : null;
    } catch {
      projectCache = null;
    }
  }
  return projectCache;
}

// ---------------------------------------------------------------------------
// The tests
// ---------------------------------------------------------------------------

/**
 * Orca's YOLO flow test sets these on each block (Plater.cpp, adjust_settings_for_flowrate_calib). Keys a slicer
 * does not know are left out, so Bambu Studio gets the same blocks without Orca's own extras.
 */
const YOLO_OBJECT = {
  wall_loops: "1",
  only_one_wall_top: "1",
  thick_internal_bridges: "0",
  enable_extra_bridge_layer: "disabled",
  internal_bridge_density: "100%",
  sparse_infill_density: "35%",
  min_width_top_surface: "100%",
  bottom_shell_layers: "2",
  top_shell_layers: "5",
  top_shell_thickness: "0",
  bottom_shell_thickness: "0",
  detect_thin_wall: "1",
  filter_out_gap_fill: "0",
  top_surface_pattern: "archimedeanchords",
  infill_direction: "45",
  solid_infill_direction: "135",
  center_of_surface_pattern: "each_surface",
  separated_infills: "0",
  align_infill_direction_to_model: "1",
  ironing_type: "no ironing",
  seam_slope_type: "none",
  gap_fill_target: "nowhere",
  calib_flowrate_topinfill_special_order: "1",
  top_surface_fill_order: "default",
};

/**
 * Flow rate, Orca's YOLO test: eleven blocks (sixteen in the perfectionist one) each printing the saved flow ratio
 * plus a fixed amount, −0.05 … +0.05 (or −0.04 … +0.035 in 0.005 steps). The amount is on each block's top.
 */
async function yoloTest(ctx, fine) {
  const file = path.join(ORCA_CALIB, "filament_flow", fine ? "Orca-LinearFlow_fine.3mf" : "Orca-LinearFlow.3mf");
  if (!fs.existsSync(file)) throw bad("This slicer does not have the YOLO flow model", 422);
  const items = read3mfObjects(fs.readFileSync(file)).map((o) => {
    const m = /^flowrate_(m?)(\d(?:\.\d{1,3})?)$/.exec(o.name ?? "");
    return m ? { ...o, offset: (m[1] ? -1 : 1) * Number(m[2]) } : { ...o, offset: null };
  });
  if (items.filter((o) => o.offset !== null).length < 5) throw bad("The YOLO flow model is not what was expected", 422);

  const base = num(ctx.filament.filament_flow_ratio, 1);
  const nozzle = ctx.nozzle;
  // Made for a 0.4 nozzle and ten layers (2 bottom, 3 infill, 5 top): Z scaled to them, X and Y only grown, for big nozzles.
  const layer = nozzle / 2;
  const firstLayer = Math.max(ctx.initialLayer, layer);
  const scaleZ = (firstLayer + 9 * layer) / 2;
  const scaleXY = nozzle / 0.6 > 1.2 ? nozzle / 0.6 : 1;
  const infillWidth = nozzle * 1.2;
  // Top and solid infill no faster than the filament's volumetric limit allows at that line.
  const maxVol = num(ctx.filament.filament_max_volumetric_speed, 0);
  // A per-nozzle list stays as long as the preset's own (comma-joined, as a 3MF keeps it).
  const listLike = (key, value) => (Array.isArray(ctx.process[key]) ? ctx.process[key].map(() => value).join(",") : value);
  const capped = (key) => {
    const now = num(ctx.process[key], 0);
    const cap = maxVol > 0 ? Math.floor(maxVol / (layer * (infillWidth - layer * (1 - Math.PI / 4)))) : now;
    return listLike(key, fixed(now > 0 ? Math.min(now, cap) : cap, 0));
  };
  const all = {
    ...YOLO_OBJECT,
    // Rectilinear: "zig-zag" to Bambu Studio, "rectilinear" to Orca.
    sparse_infill_pattern: ctx.engine === "orca" ? "rectilinear" : "zig-zag",
    top_surface_line_width: fixed(infillWidth, 3),
    internal_solid_infill_line_width: fixed(infillWidth, 3),
    internal_solid_infill_speed: capped("internal_solid_infill_speed"),
    top_surface_speed: capped("top_surface_speed"),
    top_solid_infill_flow_ratio: listLike("top_solid_infill_flow_ratio", "1"),
  };
  // Orca (2.5) knows every one of these; Bambu Studio only those its presets have.
  const settings = Object.fromEntries(Object.entries(all).filter(([k]) => ctx.engine === "orca" || k in ctx.process));

  // The blocks stay where the model has them, the whole group on the bed's middle.
  const boxes = items.map((o) => boundsOf(o.mesh));
  const lo = [0, 1].map((a) => Math.min(...boxes.map((b) => b.min[a])));
  const hi = [0, 1].map((a) => Math.max(...boxes.map((b) => b.max[a])));
  const mid = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2];
  const objects = items.map((o, i) => ({
    name: o.name,
    mesh: o.mesh,
    filament: ctx.slot,
    transform: [scaleXY, 0, 0, 0, 0, scaleXY, 0, 0, 0, 0, scaleZ, 0, ctx.bed[0] - mid[0] * scaleXY, ctx.bed[1] - mid[1] * scaleXY, -boxes[i].min[2] * scaleZ, 1],
    settings: { ...settings, ...(o.offset === null ? {} : { print_flow_ratio: fixed((base + o.offset) / base, 5) }) },
  }));
  return {
    objects,
    customGcodes: [],
    processOverrides: Object.fromEntries(
      Object.entries({ layer_height: fixed(layer, 3), initial_layer_print_height: fixed(firstLayer, 3), alternate_extra_wall: "0", reduce_crossing_wall: "1", max_volumetric_extrusion_rate_slope: "0" }).filter(([k]) => k in ctx.process),
    ),
    filamentOverrides: {},
    values: yoloValues(base, items.filter((o) => o.offset !== null).map((o) => o.offset)),
  };
}

/** Pressure advance, Orca's pattern: chevrons drawn in G-code beside a small cube (see pa-pattern.js). */
async function paPatternTest(ctx) {
  if (num(ctx.machine.use_relative_e_distances, 1) === 0) throw bad("The pressure advance pattern needs a printer set to relative extrusion", 422);
  const built = paPattern({
    range: ctx.range,
    centre: ctx.bed,
    bedSize: bedSize(ctx.machine),
    nozzle: ctx.nozzle,
    machine: ctx.machine,
    process: ctx.process,
    filament: ctx.filament,
    bambu: ctx.engine === "bambu",
    flavor: ctx.flavor,
  });
  const { centre, size, height } = built.handle;
  return {
    objects: [{ name: "pressure advance pattern", mesh: cube(size, size, height), filament: ctx.slot, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, centre[0] - size / 2, centre[1] - size / 2, 0, 1] }],
    customGcodes: built.customGcodes,
    // Orca's suggested set-up: three walls, no skirt, no brim, so the cube is all the slicer prints.
    processOverrides: Object.fromEntries(Object.entries({ wall_loops: "3", skirt_loops: "0", brim_type: "no_brim" }).filter(([k]) => k in ctx.process)),
    filamentOverrides: {},
    values: built.values,
  };
}

/** A box from (0, 0, 0) to (x, y, z), as an indexed mesh. */
function cube(x, y, z) {
  const vertices = Float64Array.from([0, 0, 0, x, 0, 0, x, y, 0, 0, y, 0, 0, 0, z, x, 0, z, x, y, z, 0, y, z]);
  // Outward-facing triangles.
  const triangles = Uint32Array.from([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7]);
  return { vertices, triangles };
}

/** Temperature: the tower's blocks (10 mm, 5 °C apart, 350 °C at the bottom) from start down to end. */
async function tempTower(ctx) {
  const { start, end } = ctx.range;
  const whole = await modelMesh(path.join(BAMBU_CALIB, "temperature_tower", "temperature_tower.stl"), ctx);
  const blocks = Math.round(boundsOf(whole).max[2] / 10);
  const lowest = 350 - 5 * (blocks - 1);
  if (end < lowest) throw bad(`The temperature tower only goes down to ${lowest} \u00b0C`);
  const first = (350 - start) / 5;
  const last = (350 - end) / 5;
  const mesh = cutMesh(whole, 10 * first - 1e-4, 10 * (last + 1) + 1e-4);
  const n = last - first + 1;
  const temps = Array.from({ length: n }, (_, j) => start - 5 * j);
  return {
    objects: [{ name: "temperature tower", mesh, filament: ctx.slot, transform: placeAt(mesh, ctx.bed) }],
    customGcodes: gcodeEvery(bandsOf(n, 10), ctx, (j) => `M104 S${fixed(temps[j], 0)}`),
    processOverrides: { brim_type: "outer_only", brim_width: "5", brim_object_gap: "0" },
    filamentOverrides: { nozzle_temperature: like(ctx.filament.nozzle_temperature, start), nozzle_temperature_initial_layer: like(ctx.filament.nozzle_temperature_initial_layer, start) },
    values: temps.map((t, j) => ({ label: `${fixed(t, 0)} \u00b0C`, value: t, where: `${j * 10}\u2013${j * 10 + 10} mm from the bed` })),
  };
}

/**
 * Max volumetric speed: a vase printed at a speed that makes the flow v mm³/s in each millimetre.
 *
 * The slicers refuse a vase whose layers have different print settings, so a layer range per millimetre (the
 * natural way) is out. The wall speed is set once instead, and every band's start has an M220 (speed percent;
 * Bambu, Marlin and Klipper all take it). The base speed is the geometric mean of the speeds wanted, so the
 * percentages spread both ways (a 1 to 25 mm³/s run goes from about 20% to 500%, not 4% to 100%).
 */
async function maxFlow(ctx) {
  const { range } = ctx;
  const n = valueCount("max-flow", range);
  const mesh = await modelMesh(path.join(ORCA_CALIB, "volumetric_speed", "SpeedTestStructure.drc"), ctx);
  const nozzle = ctx.nozzle;
  const lw = rounded(nozzle * 1.75, 3);
  const lh = rounded(Math.min(nozzle * 0.8, num(ctx.machine.max_layer_height, Infinity)), 3);
  const { min, max } = boundsOf(mesh);
  const values = bandValues(range, 1, n);
  // The cross section of one extruded line in mm² (a rounded rectangle): flow = speed × this.
  const area = (lw - lh * (1 - Math.PI / 4)) * lh;
  const wanted = values.map((v) => v.value / area);
  const base = rounded(Math.sqrt(Math.min(...wanted) * Math.max(...wanted)), 1);
  return {
    objects: [{ name: "max flow", mesh, filament: ctx.slot, transform: placeAt(mesh, ctx.bed, n / (max[2] - min[2])) }],
    customGcodes: gcodeEvery(bandsOf(n), ctx, (k) => `M220 S${fixed(Math.max(1, (wanted[k] / base) * 100), 0)}`),
    processOverrides: {
      spiral_mode: "1", wall_loops: "1", top_shell_layers: "0", bottom_shell_layers: "1", sparse_infill_density: "0%",
      outer_wall_line_width: fixed(lw, 3), layer_height: fixed(lh, 3), outer_wall_speed: fixed(base, 1),
    },
    filamentOverrides: { filament_max_volumetric_speed: like(ctx.filament.filament_max_volumetric_speed, 200), ...noCoolingSlowdown(ctx) },
    values,
  };
}

/** A thin layer's cooling slowdown would change the speeds being tested. */
function noCoolingSlowdown(ctx) {
  return "slow_down_for_layer_cooling" in ctx.filament ? { slow_down_for_layer_cooling: like(ctx.filament.slow_down_for_layer_cooling, 0) } : {};
}

/** Retraction: the tower cut to its height; every retract and deretract is made the length of its millimetre afterwards. */
async function retractionTower(ctx) {
  const { range } = ctx;
  const n = valueCount("retraction", range);
  const whole = await modelMesh(path.join(BAMBU_CALIB, "retraction", "retraction_tower.stl"), ctx);
  const height = 1.4 + (range.end - range.start) / range.step;
  if (height >= boundsOf(whole).max[2]) throw bad("That range is taller than the retraction tower");
  const mesh = cutMesh(whole, null, height);
  return {
    objects: [{ name: "retraction tower", mesh, filament: ctx.slot, transform: placeAt(mesh, ctx.bed) }],
    customGcodes: [],
    processOverrides: {},
    filamentOverrides: { filament_retraction_length: like(ctx.filament.filament_retraction_length, 1) },
    values: bandValues(range, 2, n),
    postProcess: (zip) => rewrite3mfGcode(zip, (gcode) => rewriteRetractions(gcode, { start: range.start, step: range.step, count: n, decimals: 2 })),
  };
}

/** VFA: a tower printed at a new speed every 5 mm. */
async function vfa(ctx) {
  const { range } = ctx;
  const n = valueCount("vfa", range);
  const mesh = await modelMesh(path.join(BAMBU_CALIB, "vfa", "VFA.stl"), ctx);
  const { min, max } = boundsOf(mesh);
  const values = bandValues(range, 0, n, "mm/s", (v) => `${fixed(v, 0)} mm/s`).map((v, k) => ({ ...v, where: `${k * 5}\u2013${k * 5 + 5} mm from the bed` }));
  return {
    objects: [
      {
        name: "VFA",
        mesh,
        filament: ctx.slot,
        transform: placeAt(mesh, ctx.bed, (5 * n) / (max[2] - min[2])),
        layerRanges: values.map((v, k) => ({ minZ: 5 * k, maxZ: 5 * k + 5, options: { extruder: ctx.slotText, layer_height: fixed(ctx.layerHeight, 3), outer_wall_speed: fixed(v.value, 0) } })),
      },
    ],
    customGcodes: [],
    processOverrides: { wall_loops: "1", top_shell_layers: "0", bottom_shell_layers: "1", sparse_infill_density: "0%" },
    filamentOverrides: noCoolingSlowdown(ctx),
    values,
  };
}

/** Input shaping and cornering: the model's own height in 1 mm bands, a new setting at each. */
async function stepped(ctx, { file, decimals, unit, gcodeFor, process }) {
  const { range } = ctx;
  const mesh = await modelMesh(file, ctx);
  const height = boundsOf(mesh).max[2] - boundsOf(mesh).min[2];
  const n = Math.floor(height + 1e-9);
  const spec = SPECS[ctx.test].range;
  if (n < 2 || n > spec.maxValues) throw bad("The calibration model has an unexpected height", 422);
  const list = spreadValues(range.start, range.end, n, decimals);
  return {
    objects: [{ name: ctx.test, mesh, filament: ctx.slot, transform: placeAt(mesh, ctx.bed) }],
    customGcodes: gcodeEvery(bandsOf(n), ctx, (k) => gcodeFor(list[k])),
    processOverrides: process,
    filamentOverrides: {},
    values: list.map((v, k) => ({ label: `${fixed(v, decimals)} ${unit}`, value: v, where: `${k}\u2013${k + 1} mm from the bed` })),
  };
}

const inputShaping = (ctx) =>
  stepped(ctx, {
    file: path.join(ORCA_CALIB, "input_shaping", "ringing_tower.drc"),
    decimals: 0,
    unit: "Hz",
    gcodeFor: (f) => (ctx.flavor === "klipper" ? `SET_INPUT_SHAPER SHAPER_FREQ_X=${fixed(f, 0)} SHAPER_FREQ_Y=${fixed(f, 0)}` : `M593 F${fixed(f, 0)}`),
    process: { outer_wall_speed: "150", wall_loops: "1", sparse_infill_density: "0%", top_shell_layers: "0" },
  });

const cornering = (ctx) =>
  stepped(ctx, {
    file: path.join(ORCA_CALIB, "cornering", "SCV-V2.drc"),
    decimals: 1,
    unit: "mm/s",
    gcodeFor: (v) => (ctx.flavor === "klipper" ? `SET_VELOCITY_LIMIT SQUARE_CORNER_VELOCITY=${fixed(v, 1)}` : `M205 X${fixed(v, 1)} Y${fixed(v, 1)}`),
    process: { outer_wall_speed: "150", wall_loops: "1", sparse_infill_density: "0%", top_shell_layers: "0" },
  });

/**
 * Test prints: models the slicers ship for trying a printer out, printed as they are with the profile. Each is
 * one or more files side by side on the bed's middle (`gap` mm apart along X), scaled by `scale`. The cube is
 * the slicer's own: Bambu Studio's on a Bambu printer, Orca's on the others.
 */
const TEST_PRINTS = {
  "print-cube": (engine) => (engine === "orca" ? [{ file: path.join(ORCA_MODELS, "OrcaCube_v2.drc"), name: "Orca cube" }] : [{ file: path.join(BAMBU_MODELS, "Bambu_Cube.stl"), name: "Bambu cube" }]),
  "print-benchy": () => [{ file: path.join(BAMBU_MODELS, "3DBenchy.stl"), name: "3DBenchy" }],
  "print-voron-cube": () => [{ file: path.join(ORCA_MODELS, "Voron_Design_Cube_v7.drc"), name: "Voron design cube" }],
  "print-ksr": () => [{ file: path.join(BAMBU_MODELS, "ksr_FDMTest.stl"), name: "KSR FDM test" }],
  "print-stringing": () => [{ file: path.join(ORCA_MODELS, "Orca_stringhell.drc"), name: "stringing test" }],
  "print-tolerance": () => [
    { file: path.join(ORCA_MODELS, "OrcaToleranceTest.drc"), name: "tolerance test" },
    { file: path.join(ORCA_MODELS, "OrcaPlug_v2.drc"), name: "tolerance plug" },
  ],
  "print-calicat": () => [{ file: path.join(ORCA_MODELS, "calicat.drc"), name: "calicat" }],
  "print-bunny": () => [{ file: path.join(ORCA_MODELS, "Stanford_Bunny.drc"), name: "Stanford bunny", scale: 0.5 }],
};

async function testPrint(ctx) {
  const parts = TEST_PRINTS[ctx.test](ctx.engine);
  const gap = 8;
  const meshes = await Promise.all(parts.map((p) => modelMesh(p.file, ctx)));
  const sizes = meshes.map((m, i) => {
    const { min, max } = boundsOf(m);
    const s = parts[i].scale ?? 1;
    return { min, max, s, width: (max[0] - min[0]) * s, depth: (max[1] - min[1]) * s };
  });
  const total = sizes.reduce((w, b) => w + b.width, 0) + gap * (sizes.length - 1);
  const bed = bedSize(ctx.machine);
  if (bed && (total > bed[0] - 10 || Math.max(...sizes.map((b) => b.depth)) > bed[1] - 10)) throw bad("That test print does not fit this printer's bed", 422);
  let x = ctx.bed[0] - total / 2;
  const objects = parts.map((p, i) => {
    const { min, max, s, width } = sizes[i];
    const centre = [x + width / 2, ctx.bed[1]];
    x += width + gap;
    return {
      name: p.name,
      mesh: meshes[i],
      filament: ctx.slot,
      transform: [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, centre[0] - ((min[0] + max[0]) / 2) * s, centre[1] - ((min[1] + max[1]) / 2) * s, -min[2] * s, 1],
    };
  });
  return { objects, customGcodes: [], processOverrides: {}, filamentOverrides: {}, values: [] };
}

const BUILDERS = {
  ...Object.fromEntries(Object.keys(TEST_PRINTS).map((id) => [id, testPrint])),
  "flow-yolo": (ctx) => yoloTest(ctx, false),
  "flow-yolo-fine": (ctx) => yoloTest(ctx, true),
  "pa-pattern": paPatternTest,
  "temp-tower": tempTower,
  "max-flow": maxFlow,
  retraction: retractionTower,
  vfa,
  "input-shaping": inputShaping,
  cornering,
};

/**
 * Builds one calibration plate. `input`:
 *   test, range, engine;
 *   machine, process, filament   the resolved configs (the filament with the profile's changes applied);
 *   slot                         the filament slot the objects print in (1 unless a nozzle was chosen);
 *   calibDir                     where converted models are kept.
 * Throws (status 400) for a test or range this printer can not run.
 */
export async function buildCalibration(input) {
  const { test, range, engine, machine, process: proc, filament, slot, calibDir } = input;
  if (!BUILDERS[test]) throw bad(`Unknown calibration test "${String(test).slice(0, 40)}"`);
  if (SPECS[test].orca && engine !== "orca") throw bad("This test needs a printer sliced with OrcaSlicer");
  const problem = rangeProblem(test, range ?? null);
  if (problem) throw bad(problem);
  const nozzle = num(machine.nozzle_diameter, 0.4);
  const ctx = {
    test, range, engine, machine, process: proc, filament, calibDir,
    slot, slotText: String(slot),
    bed: bedCentre(machine),
    nozzle: nozzle > 0 ? nozzle : 0.4,
    flavor: String(first(machine.gcode_flavor) ?? "marlin"),
    initialLayer: num(proc.initial_layer_print_height, 0.2),
    layerHeight: num(proc.layer_height, 0.2),
  };
  const built = await BUILDERS[test](ctx);
  return built;
}

// ---------------------------------------------------------------------------
// The retraction test's G-code
// ---------------------------------------------------------------------------

const E_WORD = /^E(-?\d*\.?\d+)$/;

/**
 * Rewrites a retraction tower's G-code so each millimetre retracts a different length. The slice is made with a
 * 1 mm retraction, so the length wanted at a layer is that scaled: from the first `; CHANGE_LAYER` to
 * `; EXECUTABLE_BLOCK_END`, every move with a negative E (a retract, or the wipe moves a Bambu spreads it over) and
 * every plain positive E move with no X, Y or Z (the deretract) has its E multiplied by the length for the height
 * it is at: start + band·step, band = whole millimetres below the layer's top (capped at the last value).
 * A length of 0 takes the E out; a line left with nothing but F goes. Extruding moves are left alone.
 * Works for relative E (M83) and absolute E (M82): there the moves after a changed retraction are shifted to match.
 * Height comes from `; Z_HEIGHT:` (Bambu) or `;Z:` (Orca).
 */
export function rewriteRetractions(gcode, { start, step, count, decimals = 2 }) {
  let active = false;
  let ended = false;
  let relative = false;
  let z = 0;
  // Absolute E: the E the slicer wrote last, and how far this file's E has been moved from the slicer's by changed retractions.
  let eWas = 0;
  let offset = 0;
  const lengthAt = (height) => {
    const band = Math.max(0, Math.min(count - 1, Math.floor(height - 1e-6)));
    return rounded(start + band * step, decimals);
  };
  const out = [];
  for (const line of gcode.split("\n")) {
    if (line.startsWith("; CHANGE_LAYER") || line.startsWith(";LAYER_CHANGE")) active = !ended;
    if (line.startsWith("; EXECUTABLE_BLOCK_END")) ended = true;
    const zm = /^;\s*Z_HEIGHT:\s*(\S+)/.exec(line) ?? /^;Z:(\S+)/.exec(line);
    if (zm && Number.isFinite(Number(zm[1]))) z = Number(zm[1]);
    if (/^M82(\s|$)/.test(line)) relative = false;
    else if (/^M83(\s|$)/.test(line)) relative = true;
    const g92 = /^G92\s[^;]*\bE(-?\d*\.?\d+)/.exec(line);
    if (g92) {
      eWas = Number(g92[1]);
      offset = 0;
      out.push(line);
      continue;
    }

    const m = /^(G[01])(\s[^;]*)?(;.*)?$/.exec(line);
    const words = m ? (m[2] ?? "").trim().split(/\s+/).filter(Boolean) : [];
    const at = words.findIndex((w) => E_WORD.test(w));
    if (!m || at < 0) {
      out.push(line);
      continue;
    }
    const e = Number(E_WORD.exec(words[at])[1]);
    const delta = relative ? e : e - eWas;
    const moves = words.some((w) => /^[XYZ]/.test(w));
    const scaled = active && !ended && (delta < 0 || (delta > 0 && !moves)) ? delta * lengthAt(z) : delta;
    offset += scaled - delta;
    eWas = e;
    const target = relative ? scaled : e + offset;
    if (relative ? scaled === delta : offset === 0) {
      out.push(line);
      continue;
    }
    if (scaled === 0 && delta !== 0) {
      // No retraction here: the E word goes, and a line with no move left goes too.
      const rest = words.filter((_, i) => i !== at);
      if (!rest.every((w) => /^F/.test(w))) out.push(`${m[1]} ${rest.join(" ")}${m[3] ? ` ${m[3]}` : ""}`);
      continue;
    }
    words[at] = `E${fixed(target, 5)}`;
    out.push(`${m[1]} ${words.join(" ")}${m[3] ? ` ${m[3]}` : ""}`);
  }
  return out.join("\n");
}

/** Runs `change` on the G-code inside a sliced 3MF and writes the 3MF back with the G-code's md5 file made to match. */
export function rewrite3mfGcode(zip, change) {
  const files = unzipSync(new Uint8Array(zip));
  const name = Object.keys(files).find((k) => /^Metadata\/plate_\d+\.gcode$/.test(k));
  if (!name) throw bad("The sliced file has no G-code to change", 422);
  const bytes = strToU8(change(strFromU8(files[name])));
  files[name] = bytes;
  files[`${name}.md5`] = strToU8(crypto.createHash("md5").update(bytes).digest("hex").toUpperCase());
  return Buffer.from(zipSync(files, { level: 1 }));
}
