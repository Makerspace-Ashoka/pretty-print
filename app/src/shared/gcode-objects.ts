/*
 * Where each object of a print really is, read from its G-code: the walls of
 * its first layer (what the bed map draws) and the outline of everything it
 * prints (what is clicked). Objects are known by the labels slicers put
 * around their moves:
 *   Bambu Studio  "; start printing object, unique label id: 28" … "; stop printing object, unique label id: 28"
 *   Orca/Klipper  "EXCLUDE_OBJECT_START NAME=cube_id_0_copy_0" … "EXCLUDE_OBJECT_END"
 * The Bambu label id is what the printer skips by; the Klipper name is too.
 */

export type Point = [number, number];

export type GcodeObject = {
  /** Bambu: the label id. Klipper: the name, upper-cased as Klipper keeps it. */
  id: string;
  /** The first layer's walls (or all of its lines when the slicer did not mark walls), as runs of points. */
  paths: Point[][];
  /** The convex hull of every line it prints, on any layer. */
  hull: Point[];
  /** min x, min y, max x, max y of every line it prints. */
  box: [number, number, number, number];
};

const START_BAMBU = /^;\s*start printing object, unique label id:\s*(\d+)/i;
const STOP_BAMBU = /^;\s*stop printing object, unique label id:/i;
const START_KLIPPER = /^EXCLUDE_OBJECT_START\s+NAME=(?:"([^"]+)"|'([^']+)'|(\S+))/i;
const STOP_KLIPPER = /^EXCLUDE_OBJECT_END/i;
/** Bambu "; FEATURE: Outer wall", Orca and Prusa ";TYPE:External perimeter". */
const FEATURE = /^;\s*(?:FEATURE|TYPE)\s*:\s*(.+)$/i;
const WALL = /wall|perimeter/i;

/** A grid this fine (mm) is plenty for an outline, and keeps the point set small. */
const GRID = 0.5;
/** Points closer than this on one run are dropped from the drawing. */
const MIN_STEP = 0.35;
/** The most points drawn per object; more are thinned evenly. */
const MAX_POINTS = 3000;

type Building = {
  wall: Point[][];
  all: Point[][];
  cells: Set<string>;
  firstZ: number | null;
  box: [number, number, number, number];
};

const WORDS: Record<string, RegExp> = Object.fromEntries(["X", "Y", "Z", "E", "I", "J"].map((l) => [l, new RegExp(`(?:^|\\s)${l}(-?\\d*\\.?\\d+)`, "i")]));
const word = (line: string, letter: string): number | null => {
  const m = WORDS[letter]!.exec(line);
  return m ? Number(m[1]) : null;
};

/** Reads G-code line by line; `result` gives the objects it found, in the order they first printed. */
export class GcodeObjectReader {
  private objects = new Map<string, Building>();
  private current: Building | null = null;
  private absolute = true;
  private absoluteE = true;
  private x = 0;
  private y = 0;
  private z = 0;
  private e = 0;
  private wall = false;
  private marked = false;
  /** The run being drawn now: broken by travel, a new layer, a new object or a new feature. */
  private run: Point[] | null = null;

  line(raw: string) {
    const line = raw.trim();
    if (!line) return;
    if (line.charCodeAt(0) === 59 /* ; */) return this.comment(line);
    const head = /^([GM]\d+)/i.exec(line)?.[1]?.toUpperCase();
    if (!head) {
      if (START_KLIPPER.test(line)) {
        const m = START_KLIPPER.exec(line)!;
        this.enter((m[1] ?? m[2] ?? m[3]!).toUpperCase());
      } else if (STOP_KLIPPER.test(line)) this.leave();
      return;
    }
    const code = line.split(";")[0]!;
    switch (head) {
      case "G90":
        this.absolute = true;
        this.absoluteE = true;
        return;
      case "G91":
        this.absolute = false;
        this.absoluteE = false;
        return;
      case "M82":
        this.absoluteE = true;
        return;
      case "M83":
        this.absoluteE = false;
        return;
      case "G92": {
        const e = word(code, "E");
        if (e !== null) this.e = e;
        return;
      }
      case "G0":
      case "G1":
      case "G2":
      case "G3":
        return this.move(head, code);
    }
  }

  private comment(line: string) {
    const bambu = START_BAMBU.exec(line);
    if (bambu) return this.enter(bambu[1]!);
    if (STOP_BAMBU.test(line)) return this.leave();
    const feature = FEATURE.exec(line);
    if (feature) {
      this.marked = true;
      this.wall = WALL.test(feature[1]!);
      this.run = null;
    }
  }

  private enter(id: string) {
    let o = this.objects.get(id);
    if (!o) {
      o = { wall: [], all: [], cells: new Set(), firstZ: null, box: [Infinity, Infinity, -Infinity, -Infinity] };
      this.objects.set(id, o);
    }
    this.current = o;
    this.run = null;
  }

  private leave() {
    this.current = null;
    this.run = null;
  }

  private move(head: string, code: string) {
    const nx = word(code, "X");
    const ny = word(code, "Y");
    const nz = word(code, "Z");
    const ne = word(code, "E");
    const from: Point = [this.x, this.y];
    const to: Point = [nx === null ? this.x : this.absolute ? nx : this.x + nx, ny === null ? this.y : this.absolute ? ny : this.y + ny];
    if (nz !== null) {
      const z = this.absolute ? nz : this.z + nz;
      if (z !== this.z) this.run = null;
      this.z = z;
    }
    let extruding = false;
    if (ne !== null) {
      extruding = this.absoluteE ? ne > this.e + 1e-6 : ne > 1e-6;
      this.e = this.absoluteE ? ne : this.e + ne;
    }
    const moved = to[0] !== from[0] || to[1] !== from[1];
    this.x = to[0];
    this.y = to[1];
    if (!moved) return;
    if (!extruding || !this.current) {
      this.run = null;
      return;
    }
    const points = head === "G2" || head === "G3" ? arcPoints(from, to, word(code, "I") ?? 0, word(code, "J") ?? 0, head === "G2") : [to];
    this.draw(this.current, from, points);
  }

  private draw(o: Building, from: Point, points: Point[]) {
    for (const p of [from, ...points]) {
      o.cells.add(`${Math.round(p[0] / GRID)},${Math.round(p[1] / GRID)}`);
      if (p[0] < o.box[0]) o.box[0] = p[0];
      if (p[1] < o.box[1]) o.box[1] = p[1];
      if (p[0] > o.box[2]) o.box[2] = p[0];
      if (p[1] > o.box[3]) o.box[3] = p[1];
    }
    if (o.firstZ === null) o.firstZ = this.z;
    if (Math.abs(this.z - o.firstZ) > 1e-3) return;
    const list = this.marked && this.wall ? o.wall : o.all;
    if (!this.run || this.runList !== list) {
      this.run = [from];
      this.runList = list;
      list.push(this.run);
    }
    for (const p of points) {
      const last = this.run[this.run.length - 1]!;
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) >= MIN_STEP) this.run.push(p);
    }
  }

  private runList: Point[][] | null = null;

  result(): GcodeObject[] {
    const out: GcodeObject[] = [];
    for (const [id, o] of this.objects) {
      if (o.cells.size === 0) continue;
      const cells = [...o.cells].map((c) => c.split(",").map((n) => Number(n) * GRID) as Point);
      const paths = (o.wall.length ? o.wall : o.all).filter((r) => r.length >= 2);
      out.push({ id, paths: thin(paths), hull: convexHull(cells), box: o.box });
    }
    return out;
  }
}

/** Every object in a whole G-code text. */
export function gcodeObjects(text: string): GcodeObject[] {
  const reader = new GcodeObjectReader();
  let at = 0;
  while (at < text.length) {
    let end = text.indexOf("\n", at);
    if (end === -1) end = text.length;
    reader.line(text.slice(at, end));
    at = end + 1;
  }
  return reader.result();
}

/** Points along a G2 (clockwise) or G3 arc from `from` to `to`, centred at from + (i, j). */
function arcPoints(from: Point, to: Point, i: number, j: number, clockwise: boolean): Point[] {
  const cx = from[0] + i;
  const cy = from[1] + j;
  const r = Math.hypot(i, j);
  if (r < 1e-6) return [to];
  const a0 = Math.atan2(from[1] - cy, from[0] - cx);
  let a1 = Math.atan2(to[1] - cy, to[0] - cx);
  if (clockwise && a1 >= a0) a1 -= 2 * Math.PI;
  if (!clockwise && a1 <= a0) a1 += 2 * Math.PI;
  const steps = Math.max(2, Math.min(32, Math.ceil((Math.abs(a1 - a0) * r) / 1)));
  const out: Point[] = [];
  for (let k = 1; k < steps; k++) {
    const a = a0 + ((a1 - a0) * k) / steps;
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  out.push(to);
  return out;
}

/** Keep at most MAX_POINTS points over all runs, taking every n-th, ends kept; rounded to 0.01 mm. */
function thin(paths: Point[][]): Point[][] {
  const total = paths.reduce((n, r) => n + r.length, 0);
  const every = Math.max(1, Math.ceil(total / MAX_POINTS));
  const round = (p: Point): Point => [Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100];
  return paths.map((r) => (every === 1 ? r : r.filter((_, k) => k % every === 0 || k === r.length - 1)).map(round)).filter((r) => r.length >= 2);
}

/** Andrew's monotone chain, counter-clockwise. */
export function convexHull(points: Point[]): Point[] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length <= 2) return p;
  const cross = (o: Point, a: Point, b: Point) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Point[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: Point[] = [];
  for (const q of p.reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, q) <= 0) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/**
 * Which of `boxes` (min x, min y, max x, max y) each G-code object is, by how much they overlap: the 3MF's
 * own ids for its boxes are not the label ids. Returns the box index per object, or -1.
 */
export function matchBoxes(objects: GcodeObject[], boxes: Array<[number, number, number, number]>): number[] {
  const area = (b: [number, number, number, number]) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
  const pairs: Array<[number, number, number]> = [];
  objects.forEach((o, i) =>
    boxes.forEach((b, k) => {
      const w = Math.min(o.box[2], b[2]) - Math.max(o.box[0], b[0]);
      const h = Math.min(o.box[3], b[3]) - Math.max(o.box[1], b[1]);
      if (w <= 0 || h <= 0) return;
      const inter = w * h;
      pairs.push([inter / (area(o.box) + area(b) - inter || 1), i, k]);
    }),
  );
  // Best overlaps first, each box and object used once.
  pairs.sort((a, b) => b[0] - a[0]);
  const out = objects.map(() => -1);
  const taken = new Set<number>();
  for (const [, i, k] of pairs) {
    if (out[i] !== -1 || taken.has(k)) continue;
    out[i] = k;
    taken.add(k);
  }
  return out;
}
