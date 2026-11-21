import type {RgbImage} from '../../image-preprocessing.mts';
/** No native SIMD addon is selected yet; the caller's reviewed Catmull-Rom fallback remains authoritative. */
export function resizeCatmullRomSimd(_image: RgbImage, _width: number, _height: number): RgbImage | null {return null;}
