// docling-pdf 2.45.7 lib.rs:770-815 (MIT), the original RapidOCR resolution
// and cached Pillow bicubic path (distinct from picture CatmullRom crops).
import {resizeImage, type RgbImage} from '../../image-preprocessing.mts';
import {RAPIDOCR_MAX_SIDE} from './options.mts';
const f = Math.fround;
export function pageOcrScale(requested: number | null, width: number, height: number, scale: number): number | null {
  if (requested !== null || scale !== 1) return requested;
  const longest = Math.max(width, height); if (longest <= 0) return null;
  const selected = Math.min(3, f(RAPIDOCR_MAX_SIDE / longest));
  return Math.abs(f(selected - 1)) > f(1e-3) ? selected : null;
}
export interface OcrViewCache {image: RgbImage | null;}
export function ocrInput(cache: OcrViewCache, image: RgbImage, scale: number, requested: number | null): readonly [RgbImage, number] {
  if (requested !== null && Math.abs(f(requested - scale)) > f(1e-3) && image.width > 1) {
    const ratio = f(requested / scale);
    if (cache.image === null) cache.image = resizeImage(image, Math.max(1, Math.round(f(f(image.width) * ratio))), Math.max(1, Math.round(f(f(image.height) * ratio))), 'bicubic');
    return [cache.image, requested];
  }
  return [image, scale];
}
