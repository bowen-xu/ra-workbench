/** Original ocr_det.rs detector records/constants (MIT © 2026 Artem Kustikov). */
export type Point = readonly [number, number];
export type Quad = readonly [Point, Point, Point, Point];
export const LIMIT_SIDE_LEN = 736;
export const DEFAULT_MAX_SIDE = 2000;
export const THRESH = Math.fround(0.3);
export const BOX_THRESH = Math.fround(0.5);
export const UNCLIP_RATIO = Math.fround(1.6);
export const MIN_SIZE = 3;
export const BOX_SORT_Y_THRESHOLD = 10;

export class DetBox {
  constructor(
    public l: number, public t: number, public r: number, public b: number,
    public score: number, public quad: Quad,
  ) {}

  static rect(l: number, t: number, r: number, b: number, score: number): DetBox {
    const f = Math.fround;
    l = f(l); t = f(t); r = f(r); b = f(b); score = f(score);
    return new DetBox(l, t, r, b, score, [[l, t], [r, t], [r, b], [l, b]]);
  }
}
