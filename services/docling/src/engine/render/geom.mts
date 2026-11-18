/** Original renderer f64 affine geometry, render/geom.rs (MIT). */
import {Transform} from 'tiny-skia';
import {min, max} from '../tf-match/f64.mts';
export class Mat {
  static readonly IDENTITY = new Mat(1, 0, 0, 1, 0, 0);
  constructor(readonly a: number, readonly b: number, readonly c: number, readonly d: number, readonly e: number, readonly f: number) {}
  static new(a: number, b: number, c: number, d: number, e: number, f: number): Mat {return new Mat(a, b, c, d, e, f);}
  static scale(x: number, y: number): Mat {return new Mat(x, 0, 0, y, 0, 0);}
  static translate(x: number, y: number): Mat {return new Mat(1, 0, 0, 1, x, y);}
  static fromSlice(values: readonly number[]): Mat | null {
    if (values.length !== 6 || values.some(value => !Number.isFinite(value))) return null;
    return new Mat(values[0]!, values[1]!, values[2]!, values[3]!, values[4]!, values[5]!);
  }
  then(right: Mat): Mat {return new Mat(
    this.a * right.a + this.b * right.c, this.a * right.b + this.b * right.d,
    this.c * right.a + this.d * right.c, this.c * right.b + this.d * right.d,
    this.e * right.a + this.f * right.c + right.e, this.e * right.b + this.f * right.d + right.f,
  );}
  apply(x: number, y: number): [number, number] {return [this.a * x + this.c * y + this.e, this.b * x + this.d * y + this.f];}
  applyVec(x: number, y: number): [number, number] {return [this.a * x + this.c * y, this.b * x + this.d * y];}
  det(): number {return this.a * this.d - this.b * this.c;}
  meanScale(): number {return Math.sqrt(Math.abs(this.det()));}
  maxScale(): number {return max(Math.hypot(this.a, this.b), Math.hypot(this.c, this.d));}
  invert(): Mat | null {
    const determinant = this.det(); if (Math.abs(determinant) < 1e-12 || !Number.isFinite(determinant)) return null;
    const a = this.d / determinant, b = -this.b / determinant, c = -this.c / determinant, d = this.a / determinant;
    return new Mat(a, b, c, d, -(this.e * a + this.f * c), -(this.e * b + this.f * d));
  }
  isFinite(): boolean {return [this.a, this.b, this.c, this.d, this.e, this.f].every(Number.isFinite);}
  toTs(): Transform {return Transform.fromRow(...[this.a, this.b, this.c, this.d, this.e, this.f].map(Math.fround));}
  unitBbox(): [number, number, number, number] {
    const points = [this.apply(0, 0), this.apply(1, 0), this.apply(0, 1), this.apply(1, 1)];
    const first = points[0]!; let l = first[0], t = first[1], r = l, b = t;
    for (const [x, y] of points.slice(1)) {l = min(l, x); t = min(t, y); r = max(r, x); b = max(b, y);}
    return [l, t, r, b];
  }
}
export class Box2 {
  constructor(readonly x0: number, readonly y0: number, readonly x1: number, readonly y1: number) {}
  static new(x0: number, y0: number, x1: number, y1: number): Box2 {return new Box2(min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1));}
  intersect(other: Box2): Box2 {return new Box2(max(this.x0, other.x0), max(this.y0, other.y0), min(this.x1, other.x1), min(this.y1, other.y1));}
  isEmpty(): boolean {return !(this.x1 > this.x0 && this.y1 > this.y0);}
  width(): number {return max(this.x1 - this.x0, 0);}
  height(): number {return max(this.y1 - this.y0, 0);}
  transformed(matrix: Mat): Box2 {
    const points = [matrix.apply(this.x0, this.y0), matrix.apply(this.x1, this.y0), matrix.apply(this.x0, this.y1), matrix.apply(this.x1, this.y1)];
    const first = points[0]!; let l = first[0], t = first[1], r = l, b = t;
    for (const [x, y] of points.slice(1)) {l = min(l, x); t = min(t, y); r = max(r, x); b = max(b, y);}
    return new Box2(l, t, r, b);
  }
}
