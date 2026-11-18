/** Original content.rs graphic/text/path state and shared document caches (MIT). */
import {BlendMode, FillRule, LineCap, LineJoin, Mask, PathBuilder} from 'tiny-skia';
import type {ObjectId, PdfDictionary, PdfDocument, PdfObject, PdfStream} from '../../pdf/object-model.mts';
import {ColorSpace, CmykCache} from '../color.mts';
import {FontCache, type LoadedFont} from '../font/index.mts';
import {Box2, Mat} from '../geom.mts';
import {load, type LoadedImage} from '../image.mts';
export interface TextState {font: LoadedFont | null; size: number; charSpacing: number; wordSpacing: number; hscale: number; leading: number; rise: number; renderMode: bigint;}
export class GState {
  fillCs = ColorSpace.DeviceGray; strokeCs = ColorSpace.DeviceGray;
  fillRgb: readonly [number, number, number] | null = [0, 0, 0]; strokeRgb: readonly [number, number, number] | null = [0, 0, 0];
  fillPattern: PdfObject | null = null; strokePattern: PdfObject | null = null;
  lineWidth = 1; lineCap = LineCap.Butt; lineJoin = LineJoin.Miter; miterLimit = 10;
  dash: [number[], number] | null = null; fillAlpha = 1; strokeAlpha = 1; blend = BlendMode.SourceOver;
  clipMask: Mask | null = null; fixedColor = false; groupAlpha = 1; groupBlend = BlendMode.SourceOver;
  text: TextState = {font: null, size: 0, charSpacing: 0, wordSpacing: 0, hscale: 1, leading: 0, rise: 0, renderMode: 0n};
  constructor(public ctm: Mat, public clipBox: Box2) {}
  clone(): GState {const copy = Object.assign(new GState(this.ctm, this.clipBox), this); copy.text = {...this.text}; copy.dash = this.dash === null ? null : [[...this.dash[0]], this.dash[1]]; return copy;}
  effFillAlpha(): number {return this.fillAlpha * this.groupAlpha;}
  effStrokeAlpha(): number {return this.strokeAlpha * this.groupAlpha;}
  effBlend(): BlendMode {return this.blend === BlendMode.SourceOver ? this.groupBlend : this.blend;}
}
export class PathState {
  builder = PathBuilder.new(); current: readonly [number, number] | null = null; start: readonly [number, number] | null = null;
  rects: [number, number, number, number][] = []; onlyRects = true; pendingClip: FillRule | null = null; empty = true;
  static new(): PathState {return new PathState();}
}
const IMAGE_BUDGET = 256 << 20;
export class Shared {
  private readonly fonts = new FontCache(); readonly cmyk = new CmykCache();
  private readonly images = new Map<string, LoadedImage>(); private imageBytes = 0;
  private hint = 1;
  static default(): Shared {return new Shared();}
  static withBitmapHint(hint: number): Shared {const shared = new Shared(); shared.hint = hint; return shared;}
  bitmapHint(): number {return this.hint;}
  font(document: PdfDocument, object: PdfObject): LoadedFont | null {return this.fonts.get(document, object);}
  loadImage(document: PdfDocument, stream: PdfStream, id: ObjectId | null, resources: PdfDictionary | null, reductionShift: number): LoadedImage {
    const key = id === null ? null : `${id[0]}:${id[1]}:${reductionShift}`;
    const previous = key === null ? undefined : this.images.get(key); if (previous !== undefined) return previous;
    const image = load(document, stream, resources, reductionShift);
    if (key !== null) {
      const bytes = image.bytes();
      if (this.imageBytes + bytes > IMAGE_BUDGET) {this.images.clear(); this.imageBytes = 0;}
      if (bytes <= IMAGE_BUDGET) {this.imageBytes += bytes; this.images.set(key, image);}
    }
    return image;
  }
}
