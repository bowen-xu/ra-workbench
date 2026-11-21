/** Original default page renderer, render/mod.rs:1–193 (MIT).
 * Canvas/text/image semantics remain in the original content interpreter. */
import type {Pixmap} from 'tiny-skia';
import type {RgbImage} from '../image-preprocessing.mts';
import type {PdfMeta} from './pdf-meta.mts';
import type {ObjectId, PdfDictionary, PdfDocument} from './pdf/object-model.mts';
import {pageBox} from './textparse.mts';
import {rotate180, rotate270} from './imageops.mts';
import {timed} from './timing.mts';
import {Mat} from './render/geom.mts';
import {Interp, Shared} from './render/content.mts';
export * as color from './render/color.mts';
export * as content from './render/content.mts';
export * as font from './render/font/index.mts';
export * as function_ from './render/function.mts';
export * as geom from './render/geom.mts';
export * as image from './render/image.mts';
export * as jpx from './render/jpx.mts';
export * as objects from './render/objects.mts';
export * as prepass from './render/prepass.mts';
export function pixelsForExtent(extent: number): number {
  const value = Math.max(Math.ceil(extent - 1e-6), 1);
  return Number.isNaN(value) ? 0 : value >= 0xffff_ffff ? 0xffff_ffff : Math.trunc(value);
}
export class Renderer {
  constructor(readonly meta: PdfMeta, private readonly shared: Shared = Shared.default()) {}
  static new(meta: PdfMeta): Renderer {return new Renderer(meta, Shared.default());}
  static withBitmapHint(meta: PdfMeta, hint: number): Renderer {return new Renderer(meta, Shared.withBitmapHint(hint));}
  renderScaled(index: number, scale: number): RgbImage | null {
    const geometry = this.meta.geometry(index); if (geometry === null) return null;
    return this.render(index, pixelsForExtent(geometry.width * scale), pixelsForExtent(geometry.height * scale));
  }
  render(index: number, width: number, height: number): RgbImage | null {return this.renderWithHint(index, width, height, this.shared.bitmapHint());}
  renderWithHint(index: number, width: number, height: number, bitmapHint: number): RgbImage | null {
    if (width === 0 || height === 0 || width > 1 << 15 || height > 1 << 15) return null;
    const document = this.meta.doc(), pageId = this.meta.pageId(index); if (pageId === null) return null;
    const pageObject = document.getObject(pageId); if (pageObject?.kind !== 'dictionary') return null;
    const geometry = this.meta.geometry(index); if (geometry === null) return null;
    const box = pageBox(document, pageId), [cw, ch] = geometry.rotation === 90 || geometry.rotation === 270 ? [height, width] : [width, height];
    const sx = cw / Math.max(box.w, 1e-6), sy = ch / Math.max(box.h, 1e-6), base = new Mat(sx, 0, 0, -sy, -box.l * sx, ch + box.b * sy);
    const bytes = document.getPageContent(pageId), resources = pageResources(document, pageId), interpreter = Interp.new(document, cw, ch, this.shared, bitmapHint);
    if (interpreter === null) return null;
    timed('render.content', () => {interpreter.runPage(bytes, resources, base); interpreter.runWidgets(pageObject.value, base);});
    const canvas = interpreter.intoCanvas(), rgb = timed('render.finish', () => toRgb(canvas));
    return rotate(rgb, geometry.rotation);
  }
}
export function renderPage(meta: PdfMeta, index: number, scale: number): RgbImage | null {return Renderer.new(meta).renderScaled(index, scale);}
export function renderPageSized(meta: PdfMeta, index: number, width: number, height: number): RgbImage | null {return Renderer.new(meta).render(index, width, height);}
function pageResources(document: PdfDocument, pageId: ObjectId): PdfDictionary | null {
  const [inline, ids] = document.getPageResources(pageId); if (inline !== null) return inline;
  for (const id of ids) {const value = document.getObject(id); if (value?.kind === 'dictionary') return value.value;}
  return null;
}
function toRgb(pixmap: Pixmap): RgbImage {
  const width = pixmap.width(), height = pixmap.height(), data: Uint8Array = pixmap.data(), rgb = new Uint8Array(width * height * 3);
  for (let index = 0; index < width * height; index++) {
    const alpha = data[index * 4 + 3]!;
    for (let channel = 0; channel < 3; channel++) rgb[index * 3 + channel] = alpha === 0 ? 255 : Math.min(data[index * 4 + channel]! + 255 - alpha, 255);
  }
  return {width, height, data: rgb};
}
function rotate(image: RgbImage, rotation: number): RgbImage {
  if (rotation === 180) return rotate180(image);
  if (rotation === 270) return rotate270(image);
  if (rotation !== 90) return image;
  const output = new Uint8Array(image.data.length);
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) output.set(image.data.subarray((y * image.width + x) * 3, (y * image.width + x + 1) * 3), (x * image.height + image.height - y - 1) * 3);
  return {width: image.height, height: image.width, data: output};
}
