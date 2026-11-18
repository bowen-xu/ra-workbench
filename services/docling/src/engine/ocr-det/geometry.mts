/** Original rotating-calipers / DB polygon geometry, ocr_det.rs:358–554 (MIT). */
import {f32 as f, f32Min as min, f32Max as max} from '../document/f32.mts';
import {UNCLIP_RATIO, type Point, type Quad} from './types.mts';
const MAX = f(3.4028234663852886e38);
const MIN = -MAX;
const bits = new DataView(new ArrayBuffer(4));

/** Rust f32::total_cmp, required by the original corner/hull/sorted-box order. */
export function totalCompare(left: number, right: number): number {
  bits.setFloat32(0, left, false); const l = bits.getInt32(0, false);
  bits.setFloat32(0, right, false); const r = bits.getInt32(0, false);
  const a = l ^ (l < 0 ? 0x7fff_ffff : 0), b = r ^ (r < 0 ? 0x7fff_ffff : 0);
  return a < b ? -1 : a > b ? 1 : 0;
}

export function orderCorners(corners: Quad): Quad {
  const sorted = [...corners].sort((a, b) => totalCompare(a[0], b[0]));
  const [a, b, c, d] = sorted;
  if (a === undefined || b === undefined || c === undefined || d === undefined) throw new Error('four original rectangle corners');
  const [tl, bl] = b[1] > a[1] ? [a, b] : [b, a];
  const [tr, br] = d[1] > c[1] ? [c, d] : [d, c];
  return [tl, tr, br, bl];
}

const cross = (o: Point, a: Point, b: Point): number => f(f(f(a[0] - o[0]) * f(b[1] - o[1])) - f(f(a[1] - o[1]) * f(b[0] - o[0])));
function convexHull(points: readonly Point[]): Point[] {
  const sorted = [...points].sort((a, b) => totalCompare(a[0], b[0]) || totalCompare(a[1], b[1]));
  const unique = sorted.filter((point, index) => index === 0 || point[0] !== sorted[index - 1]![0] || point[1] !== sorted[index - 1]![1]);
  if (unique.length < 3) return unique;
  const lower: Point[] = [], upper: Point[] = [];
  for (const point of unique) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, point) <= 0) lower.pop();
    lower.push(point);
  }
  for (const point of [...unique].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, point) <= 0) upper.pop();
    upper.push(point);
  }
  lower.pop(); upper.pop();
  return [...lower, ...upper];
}

export function minAreaRect(points: readonly Point[]): [Quad, number] | null {
  const hull = convexHull(points);
  if (hull.length === 0) return null;
  if (hull.length <= 2) {
    const a = hull[0]!, b = hull[hull.length - 1]!;
    return [orderCorners([a, b, b, a]), 0];
  }
  let best: {area: number; corners: Quad; shortest: number} | null = null;
  for (let index = 0; index < hull.length; index++) {
    const p = hull[index]!, q = hull[(index + 1) % hull.length]!;
    const ex = f(q[0] - p[0]), ey = f(q[1] - p[1]), length = f(Math.sqrt(f(f(ex * ex) + f(ey * ey))));
    if (length < f(1e-6)) continue;
    const ux = f(ex / length), uy = f(ey / length), vx = -uy, vy = ux;
    let umin = MAX, umax = MIN, vmin = MAX, vmax = MIN;
    for (const [x, y] of hull) {
      const u = f(f(x * ux) + f(y * uy)), v = f(f(x * vx) + f(y * vy));
      umin = min(umin, u); umax = max(umax, u); vmin = min(vmin, v); vmax = max(vmax, v);
    }
    const width = f(umax - umin), height = f(vmax - vmin), area = f(width * height);
    if (best === null || area < best.area) {
      const corner = (u: number, v: number): Point => [f(f(u * ux) + f(v * vx)), f(f(u * uy) + f(v * vy))];
      best = {area, corners: [corner(umin, vmin), corner(umax, vmin), corner(umax, vmax), corner(umin, vmax)], shortest: min(width, height)};
    }
  }
  return best === null ? null : [orderCorners(best.corners), best.shortest];
}

function insideConvex(quad: Quad, point: Point): boolean {
  let positive = false, negative = false;
  for (let index = 0; index < 4; index++) {
    const a = quad[index]!, b = quad[(index + 1) % 4]!;
    const value = f(f(f(b[0] - a[0]) * f(point[1] - a[1])) - f(f(b[1] - a[1]) * f(point[0] - a[0])));
    positive ||= value > f(1e-6); negative ||= value < f(-1e-6);
  }
  return !(positive && negative);
}

export function boxScoreFast(probability: Float32Array | readonly number[], width: number, height: number, quad: Quad): number {
  const clamp = (value: number, maximum: number): number => Math.max(0, Math.min(value, f(maximum)));
  const xmin = clamp(Math.floor(quad.reduce((value, point) => min(value, point[0]), MAX)), width - 1);
  const xmax = clamp(Math.ceil(quad.reduce((value, point) => max(value, point[0]), MIN)), width - 1);
  const ymin = clamp(Math.floor(quad.reduce((value, point) => min(value, point[1]), MAX)), height - 1);
  const ymax = clamp(Math.ceil(quad.reduce((value, point) => max(value, point[1]), MIN)), height - 1);
  let sum = 0, count = 0;
  for (let y = ymin; y <= ymax; y++) for (let x = xmin; x <= xmax; x++) {
    if (insideConvex(quad, [f(x), f(y)])) {sum += probability[y * width + x]!; count++;}
  }
  return count === 0 ? 0 : f(sum / count);
}

export function side(a: Point, b: Point): number {
  const x = f(a[0] - b[0]), y = f(a[1] - b[1]);
  return f(Math.sqrt(f(f(x * x) + f(y * y))));
}

export function unclip(quad: Quad): [Quad, number] | null {
  const width = side(quad[0], quad[1]), height = side(quad[1], quad[2]), perimeter = f(2 * f(width + height));
  if (perimeter < f(1e-6)) return null;
  const distance = f(f(f(width * height) * UNCLIP_RATIO) / perimeter);
  let cx = 0, cy = 0;
  for (const [x, y] of quad) {cx = f(cx + x); cy = f(cy + y);}
  cx = f(cx / 4); cy = f(cy / 4);
  const [ux, uy] = width > f(1e-6) ? [f(f(quad[1][0] - quad[0][0]) / width), f(f(quad[1][1] - quad[0][1]) / width)] : [1, 0];
  const [vx, vy] = height > f(1e-6) ? [f(f(quad[2][0] - quad[1][0]) / height), f(f(quad[2][1] - quad[1][1]) / height)] : [-uy, ux];
  const halfWidth = f(f(width / 2) + distance), halfHeight = f(f(height / 2) + distance);
  const corner = (su: number, sv: number): Point => [
    f(f(cx + f(f(su * halfWidth) * ux)) + f(f(sv * halfHeight) * vx)),
    f(f(cy + f(f(su * halfWidth) * uy)) + f(f(sv * halfHeight) * vy)),
  ];
  return [orderCorners([corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)]), min(f(width + f(2 * distance)), f(height + f(2 * distance)))];
}
