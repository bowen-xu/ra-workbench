import type {RgbImage} from '../../image-preprocessing.mts';
import {resizeCatmullRom} from '../resample.mts';
/** Portable platform implementation. A future native accelerator can replace
 * this producer without changing the renderer's Catmull-Rom byte contract. */
export function resizeCatmullRomSimd(image: RgbImage, width: number, height: number): RgbImage {
  return resizeCatmullRom(image, width, height);
}
