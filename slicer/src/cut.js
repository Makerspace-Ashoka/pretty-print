/**
 * Cutting a mesh to a slab of its height.
 *
 * The calibration towers are taller than the bed (a temperature tower is 350 mm) and only part of them is wanted,
 * so the part between two planes is kept and both cut faces are closed again with a flat cap.
 */
import earcut from "earcut";

/** Planes closer than this to a vertex move off it, so no cut ever runs through a corner or along a flat face. */
const NEAR = 1e-6;

/** A mesh builder that shares identical points, so what is cut stays one closed skin. */
class Points {
  constructor() {
    this.ids = new Map();
    this.xyz = [];
    this.triangles = [];
  }
  id(x, y, z) {
    const key = `${x},${y},${z}`;
    let i = this.ids.get(key);
    if (i === undefined) {
      i = this.xyz.length / 3;
      this.xyz.push(x, y, z);
      this.ids.set(key, i);
    }
    return i;
  }
}

/**
 * Keeps the part of `mesh` with zMin <= z <= zMax (either may be null: no cut on that side), closes the cut faces,
 * and drops the result so its lowest point is at z = 0. A plane within a hair of a vertex is nudged off it (by a
 * micrometre), never moved onto a flat face. The mesh has to be a closed solid; one that is not throws (status 422).
 *
 * How: every triangle is clipped to the slab, walking its edges in order and adding the point where each edge
 * crosses a plane (worked out from the edge's endpoints in index order, so the two triangles sharing an edge
 * get the same point to the last bit). The clipped edge lying in a plane is a cut segment; the segments of a
 * plane chain into loops, loops that are holes are told from outlines by signed area and containment, and each
 * outline with its holes is triangulated (earcut) into the cap.
 */
export function cutMesh(mesh, zMin, zMax) {
  const { vertices: v, triangles: t } = mesh;
  let lo = Number.isFinite(zMin) ? zMin : null;
  let hi = Number.isFinite(zMax) ? zMax : null;
  for (let guard = 0; guard < 20; guard++) {
    let moved = false;
    for (let i = 2; i < v.length; i += 3) {
      if (lo !== null && Math.abs(v[i] - lo) < NEAR) (lo = v[i] + 3.1 * NEAR), (moved = true);
      if (hi !== null && Math.abs(v[i] - hi) < NEAR) (hi = v[i] - 3.1 * NEAR), (moved = true);
    }
    if (!moved) break;
  }
  if (lo !== null && hi !== null && hi <= lo) throw Object.assign(new Error("The cut leaves nothing of the model"), { status: 422 });

  const out = new Points();
  const segments = { lo: [], hi: [] };
  /** The point where edge a→b crosses plane z, the same whichever triangle asks. */
  const crossing = (a, b, plane) => {
    const [p, q] = a < b ? [a, b] : [b, a];
    const s = (plane - v[p * 3 + 2]) / (v[q * 3 + 2] - v[p * 3 + 2]);
    return [v[p * 3] + s * (v[q * 3] - v[p * 3]), v[p * 3 + 1] + s * (v[q * 3 + 1] - v[p * 3 + 1]), plane];
  };
  const inside = (z) => (lo === null || z > lo) && (hi === null || z < hi);

  for (let i = 0; i < t.length; i += 3) {
    const ring = [];
    for (let k = 0; k < 3; k++) {
      const a = t[i + k];
      const b = t[i + ((k + 1) % 3)];
      const za = v[a * 3 + 2];
      const zb = v[b * 3 + 2];
      if (inside(za)) ring.push({ p: [v[a * 3], v[a * 3 + 1], za], plane: null });
      // The planes this edge crosses, in the order it meets them going from a to b.
      const hits = [];
      if (lo !== null && (za - lo) * (zb - lo) < 0) hits.push({ plane: "lo", z: lo });
      if (hi !== null && (za - hi) * (zb - hi) < 0) hits.push({ plane: "hi", z: hi });
      hits.sort((m, n) => (m.z - za) * Math.sign(zb - za) - (n.z - za) * Math.sign(zb - za));
      for (const h of hits) ring.push({ p: crossing(a, b, h.z), plane: h.plane });
    }
    if (ring.length < 3) continue;
    // Two crossings in a row on one plane are the new edge there.
    for (let k = 0; k < ring.length; k++) {
      const a = ring[k];
      const b = ring[(k + 1) % ring.length];
      if (a.plane && a.plane === b.plane) segments[a.plane].push([a.p, b.p]);
    }
    const ids = ring.map((r) => out.id(...r.p));
    for (let k = 1; k + 1 < ids.length; k++) {
      const [x, y, z] = [ids[0], ids[k], ids[k + 1]];
      if (x !== y && y !== z && x !== z) out.triangles.push(x, y, z);
    }
  }

  for (const plane of ["lo", "hi"]) capPlane(out, segments[plane], plane === "lo" ? -1 : 1, plane === "lo" ? lo : hi);

  let low = Infinity;
  for (let i = 2; i < out.xyz.length; i += 3) low = Math.min(low, out.xyz[i]);
  if (!out.triangles.length) throw Object.assign(new Error("The cut leaves nothing of the model"), { status: 422 });
  const vertices = Float64Array.from(out.xyz);
  for (let i = 2; i < vertices.length; i += 3) vertices[i] -= low;
  return { vertices, triangles: Uint32Array.from(out.triangles) };
}

const areaOf = (loop) => {
  let a = 0;
  for (let i = 0; i < loop.length; i++) {
    const [p, q] = [loop[i], loop[(i + 1) % loop.length]];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
};

function inLoop(point, loop) {
  let hit = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const [a, b] = [loop[i], loop[j]];
    if (a[1] > point[1] !== b[1] > point[1] && point[0] < ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0]) hit = !hit;
  }
  return hit;
}

/** Closes one cut plane: `facing` is the cap's normal along Z (-1 for the bottom, +1 for the top). */
function capPlane(out, segments, facing, z) {
  if (!segments.length) return;
  const key = (p) => `${p[0]},${p[1]}`;
  const from = new Map();
  for (const s of segments) {
    if (key(s[0]) === key(s[1])) continue;
    if (!from.has(key(s[0]))) from.set(key(s[0]), []);
    from.get(key(s[0])).push(s);
  }
  const used = new Set();
  const loops = [];
  for (const first of [...from.values()].flat()) {
    if (used.has(first)) continue;
    const loop = [first[0]];
    let seg = first;
    for (;;) {
      used.add(seg);
      const next = (from.get(key(seg[1])) ?? []).find((s) => !used.has(s));
      if (key(seg[1]) === key(first[0])) break;
      if (!next) throw Object.assign(new Error("The model is not a closed solid, so it can not be cut"), { status: 422 });
      loop.push(seg[1]);
      seg = next;
    }
    if (loop.length >= 3) loops.push(loop);
  }
  // Seen along the cut, a bottom cap's loops run anticlockwise round solid (and clockwise round holes); a top cap's the other way.
  const sign = facing < 0 ? 1 : -1;
  const info = loops.map((loop) => ({ loop, area: areaOf(loop) * sign }));
  const outlines = info.filter((l) => l.area > 0);
  const holes = info.filter((l) => l.area < 0);
  const mine = new Map(outlines.map((o) => [o, []]));
  for (const h of holes) {
    const owner = outlines.filter((o) => inLoop(h.loop[0], o.loop)).sort((a, b) => a.area - b.area)[0];
    if (owner) mine.get(owner).push(h);
  }
  for (const [outline, its] of mine) {
    const ring = [outline, ...its];
    const flat = [];
    const holeAt = [];
    const points = [];
    for (const r of ring) {
      if (r !== outline) holeAt.push(points.length);
      for (const p of r.loop) {
        flat.push(p[0], p[1]);
        points.push(p);
      }
    }
    const tri = earcut(flat, holeAt, 2);
    for (let i = 0; i < tri.length; i += 3) {
      const [a, b, c] = [points[tri[i]], points[tri[i + 1]], points[tri[i + 2]]];
      const turn = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (turn === 0) continue;
      const ids = [out.id(a[0], a[1], z), out.id(b[0], b[1], z), out.id(c[0], c[1], z)];
      // Facing down means clockwise seen from above.
      if ((turn > 0) === (facing > 0)) out.triangles.push(...ids);
      else out.triangles.push(ids[0], ids[2], ids[1]);
    }
  }
}
