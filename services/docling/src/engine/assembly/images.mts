// docling-pdf 2.45.7 assemble.rs:2589-2690 (MIT). Image format coding is
// delegated to the reviewed codec owner; no handwritten PNG/JPEG parser.
import {PictureImage, type Box4} from '../document.mts';
import type {Region} from '../layout/types.mts';
import type {PdfPage} from '../pdfium-backend/page.mts';
import type {RgbImage} from '../../image-preprocessing.mts';
import {encodeRgbPng} from '../pixel-digest.mts';
import {resizeCatmullRom} from '../resample.mts';
const f = Math.fround;
const u32 = (value: number): number => Number.isNaN(value) ? 0 : Math.min(0xffff_ffff, Math.max(0, Math.trunc(value)));
const roundU32 = (value: number): number => u32(Math.sign(value) * Math.floor(Math.abs(value) + 0.5));
function crop(image: RgbImage, x: number, y: number, width: number, height: number): RgbImage {
  const data = new Uint8Array(width * height * 3);
  for (let row = 0; row < height; row++) data.set(image.data.subarray(((y + row) * image.width + x) * 3, ((y + row) * image.width + x + width) * 3), row * width * 3);
  return {width, height, data};
}
export function cropRegionScaled(page: PdfPage, [l, t, r, b]: Box4, targetScale: number): RgbImage | null {
  const scale = page.scale, image = page.image, x = u32(Math.max(f(l * scale), 0)), y = u32(Math.max(f(t * scale), 0));
  if (x >= image.width || y >= image.height) return null;
  const width = Math.min(u32(f(f(r - Math.max(l, 0)) * scale)), image.width - x), height = Math.min(u32(f(f(b - Math.max(t, 0)) * scale)), image.height - y);
  if (width === 0 || height === 0) return null;
  const sub = crop(image, x, y, width, height), tw = Math.max(roundU32(f(f(f(width) / scale) * targetScale)), 1), th = Math.max(roundU32(f(f(f(height) / scale) * targetScale)), 1);
  return tw === width && th === height ? sub : resizeCatmullRom(sub, tw, th);
}
export function rescale(image: RgbImage, widthPoints: number, heightPoints: number, to: number): RgbImage {
  const width = Math.max(roundU32(f(widthPoints * to)), 1), height = Math.max(roundU32(f(heightPoints * to)), 1);
  return width === image.width && height === image.height ? image : resizeCatmullRom(image, width, height);
}
export function pngImage(image: RgbImage, scale: number): PictureImage | null {
  try {return new PictureImage('image/png', image.width, image.height, encodeRgbPng(image), PictureImage.dpiForScale(scale));}
  catch {return null;} // Original image::write_to(...).ok()? drops only encoding failure.
}
export function pageImage(page: PdfPage, scale: number | null): PictureImage | null {
  if (page.image.width === 0 || page.image.height === 0 || page.scale <= 0) return null;
  const chosen = scale ?? page.scale;
  return pngImage(rescale(page.image, page.width, page.height, chosen), chosen);
}
export function cropRegion(page: PdfPage, region: Region, scale: number | null): PictureImage | null {
  const ownScale = page.scale, image = page.image, x = u32(Math.max(f(region.l * ownScale), 0)), y = u32(Math.max(f(region.t * ownScale), 0));
  if (x >= image.width || y >= image.height) return null;
  const width = Math.min(u32(f(f(region.r - region.l) * ownScale)), image.width - x), height = Math.min(u32(f(f(region.b - region.t) * ownScale)), image.height - y);
  if (width === 0 || height === 0) return null;
  const sub = crop(image, x, y, width, height);
  return scale !== null && Math.abs(f(scale - ownScale)) > 2 ** -23
    ? pngImage(rescale(sub, f(f(width) / ownScale), f(f(height) / ownScale), scale), scale) : pngImage(sub, ownScale);
}
