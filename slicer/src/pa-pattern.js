/**
 * The pressure advance pattern: Orca's "PA Pattern" test (src/libslic3r/calib.cpp, CalibPressureAdvancePattern),
 * written out the way Orca's GUI does it. Neither CLI can make it: the pattern is not a model but G-code, put in
 * as custom G-code before each of its four layers, next to a small cube the slicer prints so those layers exist.
 *
 * On the bed: a frame, then one chevron (three nested walls, 90° corner, 30 mm sides) per pressure advance value,
 * left to right, each printed after its own PA command. Above them a filled tab with every other value written on
 * it, then the flow (mm³/s) and acceleration the chevrons ran at. The chevron with the sharpest corner wins.
 *
 * Every number reaching G-code goes through `fixed`.
 */
import { fixed } from "./calib.js";

const WALLS = 3;
const LAYERS = 4;
const SIDE = 30; // chevron side length
const HALF_ANGLE = Math.PI / 4; // half of the 90° corner
const PATTERN_SPACING = 2;
const ENCROACHMENT = 1 / 3;
const HANDLE = 5; // the cube the slicer prints
const HANDLE_SPACING = 1.2;
const DIGIT = 2; // digit segment length
const DIGIT_GAP = 1;
const MAX_DIGITS = 5;
const GLYPH_PAD_X = 1;
const GLYPH_PAD_Y = 1;

const first = (v) => (Array.isArray(v) ? v[0] : v);
const num = (v, fallback) => {
  const raw = first(v);
  const n = Number(typeof raw === "string" ? raw.replace(/%$/, "") : raw);
  return raw !== "" && raw != null && Number.isFinite(n) ? n : fallback;
};

/** mm³ per mm of a line (Slic3r's flow model: a rectangle with round ends). */
const mm3PerMm = (width, height) => height * (width - height * (1 - Math.PI / 4));
/** Centre-to-centre distance of touching lines. */
const spacingOf = (width, height) => width - height * (1 - Math.PI / 4);

/** How Orca writes a number on the print: `%g` with `precision` significant digits, at most 5 characters. */
export function numberText(value, precision = 6) {
  const p = Math.max(1, value >= 1000 ? precision : precision - 1);
  return String(Number(value.toPrecision(Math.min(p, 21))));
}

/** The G-code this printer takes to set pressure advance or acceleration, as Orca's GCodeWriter writes it. */
export function paCommand(k, { bambu, flavor }) {
  const v = fixed(k, 4);
  if (bambu) return `M900 K${v} L1000 M10 ; Override pressure advance value`;
  if (flavor === "klipper") return `SET_PRESSURE_ADVANCE ADVANCE=${v} ; Override pressure advance value`;
  if (flavor === "reprapfirmware") return `M572 D0 S${v} ; Override pressure advance value`;
  return `M900 K${v} ; Override pressure advance value`;
}
function accelCommand(a, { flavor }) {
  const v = fixed(Math.max(1, Math.round(a)), 0);
  if (flavor === "klipper") return `SET_VELOCITY_LIMIT ACCEL=${v}`;
  if (flavor === "reprapfirmware" || flavor === "marlin2") return `M204 P${v}`;
  return `M204 S${v}`;
}

/** A writer that keeps the nozzle's place and writes relative-E moves. */
class Writer {
  constructor(opts) {
    this.o = opts;
    this.lines = [];
    this.x = 0;
    this.y = 0;
    this.f = null;
  }
  out(line) {
    this.lines.push(line);
  }
  take() {
    const text = this.lines.join("\n");
    this.lines = [];
    return text;
  }
  speed(mmPerMin) {
    this.out(`G1 F${fixed(mmPerMin, 0)}`);
  }
  travelZ(z) {
    this.out(`G1 Z${fixed(z, 3)} F${fixed(this.o.zTravel * 60, 0)}`);
  }
  /** Retract, (hop,) travel, (drop,) unretract: Orca's move_to. */
  moveTo(x, y, hopZ = null, layerZ = null) {
    const { retract, retractSpeed, deretractSpeed, travel } = this.o;
    if (retract > 0) this.out(`G1 E-${fixed(retract, 5)} F${fixed(retractSpeed * 60, 0)}`);
    if (hopZ !== null && layerZ !== null && hopZ > layerZ + 1e-6) this.travelZ(hopZ);
    this.out(`G1 X${fixed(x, 3)} Y${fixed(y, 3)} F${fixed(travel * 60, 0)}`);
    if (hopZ !== null && layerZ !== null && hopZ > layerZ + 1e-6) this.travelZ(layerZ);
    if (retract > 0) this.out(`G1 E${fixed(retract, 5)} F${fixed(deretractSpeed * 60, 0)}`);
    this.x = x;
    this.y = y;
  }
  /** A line to (x, y) at `ePerMm`, `speed` mm/min. */
  line(x, y, ePerMm, speed) {
    const e = Math.hypot(x - this.x, y - this.y) * ePerMm;
    this.speed(speed);
    this.out(`G1 X${fixed(x, 3)} Y${fixed(y, 3)} E${fixed(e, 5)}`);
    this.x = x;
    this.y = y;
  }
}

/** Seven-segment digits, drawn bottom to top (Orca's DrawDigitMode::Bottom_To_Top). */
function drawDigit(w, sx, sy, c, lineWidth, ePerMm, speed) {
  const len = DIGIT;
  const gap = lineWidth / 2;
  //  1-------2-------5
  //  |       |       |
  //  0-------3-------4
  const p0 = [sx, sy];
  const p0_5 = [sx, sy + len / 2];
  const p1 = [sx, sy + len];
  const p2 = [sx + len, sy + len];
  const p3 = [sx + len, sy];
  const p4 = [sx + len * 2, sy];
  const p4_5 = [sx + len * 2, sy + len / 2];
  const p5 = [sx + len * 2, sy + len];
  const gapP0 = [p0[0] + gap, p0[1]];
  const gapP2 = [p2[0], p2[1] + gap];
  const go = (p) => w.moveTo(p[0], p[1]);
  const to = (p) => w.line(p[0], p[1], ePerMm, speed);
  const strokes = {
    0: () => (go(p0), to(p1), to(p5), to(p4), to(gapP0)),
    1: () => (go(p0_5), to(p4_5)),
    2: () => (go(p0), to(p1), to(p2), to(p3), to(p4), to(p5)),
    3: () => (go(p0), to(p1), to(p5), to(p4), go(gapP2), to(p3)),
    4: () => (go(p0), to(p3), to(p2), go(p1), to(p5)),
    5: () => (go(p1), to(p0), to(p3), to(p2), to(p5), to(p4)),
    6: () => (go(p1), to(p0), to(p4), to(p5), to(p2), to(p3)),
    7: () => (go(p0), to(p1), to(p5)),
    8: () => (go(p2), to(p3), to(p4), to(p5), to(p1), to(p0), to(p3)),
    9: () => (go(p5), to(p1), to(p0), to(p3), to(p2)),
    ".": () => (go(p4_5), to([p4_5[0] - len / 2, p4_5[1]])),
  };
  strokes[c]?.();
}

function drawNumber(w, sx, sy, value, digits, lineWidth, ePerMm, speed) {
  const text = numberText(value, digits).slice(0, digits);
  [...text].forEach((c, i) => drawDigit(w, sx, sy + i * (DIGIT + DIGIT_GAP), c, lineWidth, ePerMm, speed));
}

/** A box's perimeters (Orca's draw_box), and if `filled`, 45° lines inside. */
function drawBox(w, minX, minY, sizeX, sizeY, { walls, height, lineWidth, ePerMm, speed, filled = false }) {
  const spacing = spacingOf(lineWidth, height);
  const fit = Math.floor(Math.min(sizeX, sizeY) / 2 / spacing);
  const n = Math.max(1, Math.min(walls, fit));
  let x = minX;
  let y = minY;
  w.moveTo(x, y);
  for (let i = 0; i < n; i++) {
    if (i) {
      x += spacing;
      y += spacing;
      w.moveTo(x, y);
    }
    const sx = sizeX - i * spacing * 2;
    const sy = sizeY - i * spacing * 2;
    w.line(x, (y += sy), ePerMm, speed);
    w.line((x += sx), y, ePerMm, speed);
    w.line(x, (y -= sy), ePerMm, speed);
    w.line((x -= sx), y, ePerMm, speed);
  }
  if (!filled) return;
  // 45° lines (x − y = c) across the inside, joined end to end.
  const inset = spacing * (n - 1) + lineWidth * (1 - ENCROACHMENT);
  const [x0, y0, x1, y1] = [minX + inset, minY + inset, minX + sizeX - inset, minY + sizeY - inset];
  if (x1 <= x0 || y1 <= y0) return;
  const step = spacing / Math.sin(Math.PI / 4);
  let flip = false;
  for (let c = x0 - y1 + step; c < x1 - y0; c += step) {
    // The segment of x − y = c inside the box.
    const a = [Math.max(x0, y0 + c), 0];
    a[1] = a[0] - c;
    const b = [Math.min(x1, y1 + c), 0];
    b[1] = b[0] - c;
    if (b[0] - a[0] < 1e-3) continue;
    const [from, to] = flip ? [b, a] : [a, b];
    w.moveTo(from[0], from[1]);
    w.line(to[0], to[1], ePerMm, speed);
    flip = !flip;
  }
}

/**
 * Builds the pattern. `range` is { start, end, step }; `centre` the bed's middle; `machine`, `process` and
 * `filament` the resolved configs. Answers { handle: { centre, size, height }, customGcodes: [{ topZ, gcode }],
 * values } or throws when it would not fit the bed.
 */
export function paPattern({ range, centre, bedSize, nozzle, machine, process, filament, bambu, flavor }) {
  const count = Math.floor((range.end - range.start) / range.step + 1e-9) + 1;
  const values = Array.from({ length: count }, (_, j) => Number(fixed(range.start + j * range.step, 4)));

  // Orca's suggested set-up for this test: 112.5% lines, 140% on the first layer, 30 mm/s first layer.
  const lineWidth = nozzle * 1.125;
  const firstWidth = nozzle * 1.4;
  const firstHeight = num(process.initial_layer_print_height, 0.2);
  const layerHeight = num(process.layer_height, 0.2);
  const zOffset = num(machine.z_offset, 0);
  const firstSpeed = 30;
  const filamentArea = Math.PI * (num(filament.filament_diameter, 1.75) / 2) ** 2;
  const flowRatio = num(filament.filament_flow_ratio, 1);
  const ePerMm = (width, height) => (mm3PerMm(width, height) * flowRatio) / filamentArea;
  // find_optimal_PA_speed: at least 100 mm/s, no more than the filament's volumetric limit allows.
  const maxVolumetric = num(filament.filament_max_volumetric_speed, 0);
  const wallSpeed = num(process.outer_wall_speed, 100);
  const cap = maxVolumetric > 0 ? maxVolumetric / mm3PerMm(lineWidth, layerHeight) : Infinity;
  const speed = Math.floor(Math.min(Math.max(100, wallSpeed), cap));
  const accel = num(process.outer_wall_acceleration, num(process.default_acceleration, 0));
  const flowValue = speed * mm3PerMm(lineWidth, layerHeight) * flowRatio;

  const spacing = spacingOf(lineWidth, layerHeight);
  const firstSpacing = spacingOf(firstWidth, firstHeight);
  const angleSpacing = spacing / Math.sin(HALF_ANGLE);
  const frameY = Math.sin(HALF_ANGLE) * SIDE * 2;
  const shift = (WALLS - 1) * firstSpacing + firstWidth + GLYPH_PAD_X;
  const objectX = count * ((WALLS - 1) * angleSpacing) + (count - 1) * (PATTERN_SPACING + lineWidth) + Math.cos(HALF_ANGLE) * SIDE + firstSpacing * WALLS;
  const printX = objectX + shift;

  // Every other value is written, then the flow and the acceleration: the longest says how tall the tab is.
  const labels = [...values.filter((_, j) => j % 2 === 0), ...(accel > 0 ? [accel] : [])];
  const digits = Math.min(MAX_DIGITS, Math.max(...labels.map((v) => numberText(v).length)));
  const numbersY = digits * DIGIT + (digits - 1) * DIGIT_GAP;
  const tabY = numbersY + firstSpacing + GLYPH_PAD_Y * 2;
  const printY = frameY + firstSpacing + tabY;
  // The flow and acceleration go two and four chevrons past the last one.
  const glyphX = (j) => start[0] + shift + j * (WALLS - 1) * angleSpacing + j * lineWidth + j * PATTERN_SPACING + (WALLS * angleSpacing) / 2 - (lineWidth + 2 * DIGIT) / 2;
  const widest = printX + 4 * ((WALLS - 1) * angleSpacing + lineWidth + PATTERN_SPACING) + DIGIT * 2;

  if (bedSize && (widest > bedSize[0] - 10 || printY > bedSize[1] - 10)) {
    throw Object.assign(new Error(`${count} values are too wide for this bed. Use a bigger step or a shorter range.`), { status: 400 });
  }
  const start = [centre[0] - widest / 2, centre[1] - printY / 2];

  const opts = {
    retract: num(machine.retraction_length, 0.8),
    retractSpeed: num(machine.retraction_speed, 30),
    deretractSpeed: num(machine.deretraction_speed, 0) || num(machine.retraction_speed, 30),
    travel: Math.min(num(process.travel_speed, 200), 500),
    zTravel: Math.min(num(process.travel_speed_z, 0) || num(process.travel_speed, 200), 30),
  };
  const hop = num(machine.z_hop, 0.4);
  const w = new Writer(opts);
  const say = { bambu, flavor };
  const customGcodes = [];
  const layerTop = (i) => Number(fixed(firstHeight + i * layerHeight, 3));

  for (let i = 0; i < LAYERS; i++) {
    const z = firstHeight + zOffset + i * layerHeight;
    const hopZ = z + hop;
    const height = i === 0 ? firstHeight : layerHeight;
    w.out("; start pressure advance pattern for layer");
    if (i === 0) {
      w.moveTo(start[0], start[1]);
      w.travelZ(z);
      w.out(paCommand(range.start, say));
      // The anchoring frame, then the tab the numbers go on.
      const box = { walls: WALLS, height: firstHeight, lineWidth: firstWidth, ePerMm: ePerMm(firstWidth, firstHeight), speed: firstSpeed * 60 };
      drawBox(w, start[0], start[1], printX, frameY, box);
      drawBox(w, start[0], start[1] + frameY + firstSpacing, printX, tabY, { ...box, filled: true });
    } else {
      w.travelZ(z);
    }
    if (i === 1) {
      w.out(paCommand(range.start, say));
      const e = ePerMm(lineWidth, layerHeight);
      const y = start[1] + frameY + GLYPH_PAD_Y + lineWidth;
      for (let j = 0; j < count; j += 2) drawNumber(w, glyphX(j), y, values[j], digits, lineWidth, e, firstSpeed * 60);
      drawNumber(w, glyphX(count + 1), y, flowValue, digits, lineWidth, e, firstSpeed * 60);
      if (accel > 0) drawNumber(w, glyphX(count + 3), y, accel, digits, lineWidth, e, firstSpeed * 60);
    }

    let toX = start[0] + shift;
    let toY = start[1];
    let side = SIDE;
    if (i === 0) {
      // Shrink the first layer to sit inside the frame.
      const inset = firstSpacing * (WALLS - 1) + firstWidth * (1 - ENCROACHMENT);
      const shrink = inset / Math.sin(HALF_ANGLE);
      side = SIDE - shrink;
      toX += shrink * Math.sin(Math.PI / 2 - HALF_ANGLE);
      toY += inset;
    } else if (accel > 0) {
      w.out(accelCommand(accel, say));
    }
    const startY = toY;
    w.moveTo(toX, toY, hopZ, z);
    const e = ePerMm(lineWidth, height);
    const f = (i === 0 ? firstSpeed : speed) * 60;
    for (let j = 0; j < count; j++) {
      w.out(paCommand(values[j], say));
      for (let k = 0; k < WALLS; k++) {
        toX += Math.cos(HALF_ANGLE) * side;
        toY += Math.sin(HALF_ANGLE) * side;
        w.line(toX, toY, e, f);
        toX -= Math.cos(HALF_ANGLE) * side;
        toY += Math.sin(HALF_ANGLE) * side;
        w.line(toX, toY, e, f);
        toY = startY;
        if (k !== WALLS - 1) toX += angleSpacing;
        else if (j !== count - 1) toX += PATTERN_SPACING + lineWidth;
        else continue;
        w.moveTo(toX, toY, hopZ, z);
      }
    }
    if (i === LAYERS - 1) w.out(paCommand(range.start, say));
    w.out("; end pressure advance pattern for layer");
    customGcodes.push({ topZ: layerTop(i), gcode: w.take() });
  }

  return {
    // The cube sits inside the frame's left end, by the first chevron's open side.
    handle: { centre: [start[0] + HANDLE_SPACING + HANDLE / 2, start[1] + frameY / 2], size: HANDLE, height: layerTop(LAYERS - 1) },
    customGcodes,
    values: values.map((value, j) => ({
      label: fixed(value, 4),
      value,
      where: `chevron ${j + 1} from the left`,
    })),
  };
}
