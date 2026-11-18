// Original raster/mod.rs M/FRect and CStretchEngine Rect, MIT.
import {Rect} from './stretch.mts';
const f = Math.fround;
export const sat = (value: number): number => Number.isNaN(value) ? 0 : Math.max(-2147483648, Math.min(2147483647, Math.trunc(value)));
export const toByte = (value: number): number => Number.isNaN(value) ? 0 : Math.floor(f(f(Math.min(1, Math.max(0, value))) * 255) + 0.5);
export type Point = readonly [number, number];
export class M {
  static readonly ID = new M(1, 0, 0, 1, 0, 0);
  constructor(readonly a: number, readonly b: number, readonly c: number, readonly d: number, readonly e: number, readonly f: number) {}
  then(r: M): M {return new M(f(f(this.a*r.a)+f(this.b*r.c)), f(f(this.a*r.b)+f(this.b*r.d)), f(f(this.c*r.a)+f(this.d*r.c)), f(f(this.c*r.b)+f(this.d*r.d)), f(f(f(this.e*r.a)+f(this.f*r.c))+r.e), f(f(f(this.e*r.b)+f(this.f*r.d))+r.f));}
  apply(x: number, y: number): Point {return [f(f(f(this.a*x)+f(this.c*y))+this.e), f(f(f(this.b*x)+f(this.d*y))+this.f)];}
  static fromArray(v: readonly number[]): M | null {return v.length !== 6 || v.some(x => !Number.isFinite(x)) ? null : new M(v[0]!,v[1]!,v[2]!,v[3]!,v[4]!,v[5]!);}
}
export class FRect {
  constructor(public left: number, public bottom: number, public right: number, public top: number) {}
  static fromPoints(points: readonly Point[]): FRect {
    const p = points[0]!; const r = new FRect(p[0], p[1], p[0], p[1]);
    for (const [x,y] of points.slice(1)) {r.left=Math.min(r.left,x);r.right=Math.max(r.right,x);r.bottom=Math.min(r.bottom,y);r.top=Math.max(r.top,y);} return r;
  }
  normalize(): void {if(this.left>this.right)[this.left,this.right]=[this.right,this.left];if(this.bottom>this.top)[this.bottom,this.top]=[this.top,this.bottom];}
  intersect(other: FRect): void {
    this.normalize(); const o = new FRect(other.left,other.bottom,other.right,other.top);o.normalize();
    this.left=Math.max(this.left,o.left);this.bottom=Math.max(this.bottom,o.bottom);this.right=Math.min(this.right,o.right);this.top=Math.min(this.top,o.top);
    if(this.left>this.right||this.bottom>this.top)this.left=this.bottom=this.right=this.top=0;
  }
  outer(): Rect {const r=new Rect(sat(Math.floor(this.left)),sat(Math.floor(this.bottom)),sat(Math.ceil(this.right)),sat(Math.ceil(this.top)));r.normalize();return r;}
}
