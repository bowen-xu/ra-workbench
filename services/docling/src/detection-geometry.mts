// Adapted from docling-pdf 2.45.7 ocr_det.rs (MIT), see ../THIRD_PARTY_NOTICES.md.
export type Point = readonly [number, number];
export type Quad = readonly [Point, Point, Point, Point];
export interface DetectionBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  score: number;
  quad: Quad;
}

function cross(origin: Point, a: Point, b: Point): number {
  return (a[0] - origin[0]) * (b[1] - origin[1]) - (a[1] - origin[1]) * (b[0] - origin[0]);
}

function hull(points: readonly Point[]): Point[] {
  const ordered = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const unique = ordered.filter((point, index) => index === 0 ||
    point[0] !== ordered[index - 1]![0] || point[1] !== ordered[index - 1]![1]);
  if (unique.length < 3) return unique;
  function chain(items: Point[]): Point[] {
    const result: Point[] = [];
    for (const point of items) {
      while (result.length >= 2 && cross(result[result.length - 2]!, result.at(-1)!, point) <= 0) result.pop();
      result.push(point);
    }
    result.pop();
    return result;
  }
  return [...chain(unique), ...chain([...unique].reverse())];
}

function orderCorners(corners: readonly Point[]): Quad {
  const sorted = [...corners].sort((a, b) => a[0] - b[0]);
  const left = sorted.slice(0, 2).sort((a, b) => a[1] - b[1]);
  const right = sorted.slice(2).sort((a, b) => a[1] - b[1]);
  return [left[0]!, right[0]!, right[1]!, left[1]!];
}

export function minimumRectangle(points: readonly Point[]): { quad: Quad; shortSide: number } | undefined {
  const boundary = hull(points);
  if (boundary.length < 3) return undefined;
  let bestArea = Infinity;
  let best: { quad: Quad; shortSide: number } | undefined;
  for (let index = 0; index < boundary.length; index++) {
    const a = boundary[index]!;
    const b = boundary[(index + 1) % boundary.length]!;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length < 1e-6) continue;
    const ux = (b[0] - a[0]) / length;
    const uy = (b[1] - a[1]) / length;
    const vx = -uy;
    const vy = ux;
    const us = boundary.map((p) => p[0] * ux + p[1] * uy);
    const vs = boundary.map((p) => p[0] * vx + p[1] * vy);
    const minU = Math.min(...us);
    const maxU = Math.max(...us);
    const minV = Math.min(...vs);
    const maxV = Math.max(...vs);
    const area = (maxU - minU) * (maxV - minV);
    if (area >= bestArea) continue;
    bestArea = area;
    const corner = (u: number, v: number): Point => [u * ux + v * vx, u * uy + v * vy];
    best = { quad: orderCorners([corner(minU, minV), corner(maxU, minV),
      corner(maxU, maxV), corner(minU, maxV)]), shortSide: Math.min(maxU - minU, maxV - minV) };
  }
  return best;
}

function inside(quad: Quad, point: Point): boolean {
  let positive = false;
  let negative = false;
  for (let index = 0; index < 4; index++) {
    const value = cross(quad[index]!, quad[(index + 1) % 4]!, point);
    positive ||= value > 1e-6;
    negative ||= value < -1e-6;
  }
  return !(positive && negative);
}

function scoreRectangle(probability: Float32Array, width: number, height: number, quad: Quad): number {
  const left = Math.max(0, Math.floor(Math.min(...quad.map((p) => p[0]))));
  const right = Math.min(width - 1, Math.ceil(Math.max(...quad.map((p) => p[0]))));
  const top = Math.max(0, Math.floor(Math.min(...quad.map((p) => p[1]))));
  const bottom = Math.min(height - 1, Math.ceil(Math.max(...quad.map((p) => p[1]))));
  let sum = 0;
  let count = 0;
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      if (inside(quad, [x, y])) {
        sum += probability[y * width + x]!;
        count++;
      }
    }
  }
  return count === 0 ? 0 : sum / count;
}

function expandRectangle(quad: Quad): Quad {
  const width = Math.hypot(quad[1][0] - quad[0][0], quad[1][1] - quad[0][1]);
  const height = Math.hypot(quad[2][0] - quad[1][0], quad[2][1] - quad[1][1]);
  const distance = width * height * 1.6 / (2 * (width + height));
  const centerX = quad.reduce((sum, point) => sum + point[0], 0) / 4;
  const centerY = quad.reduce((sum, point) => sum + point[1], 0) / 4;
  const ux = (quad[1][0] - quad[0][0]) / width;
  const uy = (quad[1][1] - quad[0][1]) / width;
  const vx = (quad[3][0] - quad[0][0]) / height;
  const vy = (quad[3][1] - quad[0][1]) / height;
  const halfWidth = width / 2 + distance;
  const halfHeight = height / 2 + distance;
  const corner = (u: number, v: number): Point => [centerX + u * ux + v * vx, centerY + u * uy + v * vy];
  return [corner(-halfWidth, -halfHeight), corner(halfWidth, -halfHeight),
    corner(halfWidth, halfHeight), corner(-halfWidth, halfHeight)];
}

/** DB threshold, dilation, contour rectangle, score and unclip from the archived pipeline. */
export function decodeDetections(probability: Float32Array, width: number, height: number,
  sourceWidth: number, sourceHeight: number): DetectionBox[] {
  if (probability.length !== width * height) throw new Error("DOCLING_DETECTOR_OUTPUT_INVALID probability shape");
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      mask[index] = Number(probability[index]! > 0.3 || (x > 0 && probability[index - 1]! > 0.3) ||
        (y > 0 && probability[index - width]! > 0.3) ||
        (x > 0 && y > 0 && probability[index - width - 1]! > 0.3));
    }
  }
  const seen = new Uint8Array(width * height);
  const boxes: DetectionBox[] = [];
  for (let start = 0; start < mask.length && boxes.length < 1000; start++) {
    if (!mask[start] || seen[start]) continue;
    const stack = [start];
    const boundary: Point[] = [];
    seen[start] = 1;
    while (stack.length > 0) {
      const index = stack.pop()!;
      const x = index % width;
      const y = Math.floor(index / width);
      if (x === 0 || y === 0 || x + 1 === width || y + 1 === height ||
          !mask[index - 1] || !mask[index + 1] || !mask[index - width] || !mask[index + width]) boundary.push([x, y]);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const neighbour = ny * width + nx;
          if (mask[neighbour] && !seen[neighbour]) {
            seen[neighbour] = 1;
            stack.push(neighbour);
          }
        }
      }
    }
    const rectangle = minimumRectangle(boundary);
    if (!rectangle || rectangle.shortSide < 3) continue;
    const score = scoreRectangle(probability, width, height, rectangle.quad);
    if (score < 0.5) continue;
    const expanded = expandRectangle(rectangle.quad);
    const mapped = expanded.map(([x, y]): Point => [
      Math.max(0, Math.min(sourceWidth, Math.round(x / width * sourceWidth))),
      Math.max(0, Math.min(sourceHeight, Math.round(y / height * sourceHeight))),
    ]) as unknown as Quad;
    const lineWidth = Math.hypot(mapped[1][0] - mapped[0][0], mapped[1][1] - mapped[0][1]);
    const lineHeight = Math.hypot(mapped[3][0] - mapped[0][0], mapped[3][1] - mapped[0][1]);
    if (Math.floor(lineWidth) <= 3 || Math.floor(lineHeight) <= 3) continue;
    boxes.push({ left: Math.min(...mapped.map((p) => p[0])), top: Math.min(...mapped.map((p) => p[1])),
      right: Math.max(...mapped.map((p) => p[0])), bottom: Math.max(...mapped.map((p) => p[1])), score, quad: mapped });
  }
  boxes.sort((a, b) => a.top - b.top || a.left - b.left);
  for (let index = 0; index < boxes.length - 1; index++) {
    for (let upper = index; upper >= 0; upper--) {
      const a = boxes[upper]!;
      const b = boxes[upper + 1]!;
      if (Math.abs(b.top - a.top) >= 10 || b.left >= a.left) break;
      boxes[upper] = b;
      boxes[upper + 1] = a;
    }
  }
  return boxes;
}
