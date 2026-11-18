// image 0.25.10 imageops/sample.rs, exact crate selected by the archived lock:
// 85ab80394333c02fe689eaf900ab500fbd0c2213da414687ebf995a65d5a6104.
// Adapted under MIT; complete license is IMAGE-LICENSE-MIT in this directory.
// This is image::CatmullRom, not the separate Pillow fixed-point resize path.
import type {RgbImage} from '../image-preprocessing.mts';
const f = Math.fround;
export function catmullRomKernel(value: number): number {
  const a = Math.abs(f(value)), square = f(a * a), cube = f(square * a);
  const polynomial = a < 1 ? f(f(f(9 * cube) + f(-15 * square)) + 6)
    : a < 2 ? f(f(f(f(-3 * cube) + f(15 * square)) + f(-24 * a)) + 12) : 0;
  return f(polynomial / 6);
}
function weights(source: number, target: number): {start: number; values: Float32Array}[] {
  const ratio = f(f(source) / f(target)), sampleRatio = Math.max(ratio, 1), support = f(2 * sampleRatio);
  const output: {start: number; values: Float32Array}[] = [];
  for (let index = 0; index < target; index++) {
    const centre = f(f(f(index) + f(0.5)) * ratio);
    const left = Math.max(0, Math.min(source - 1, Math.floor(f(centre - support))));
    const right = Math.max(left + 1, Math.min(source, Math.ceil(f(centre + support))));
    const boundary = f(centre - f(0.5)), values = new Float32Array(right - left);
    let sum = 0;
    for (let i = left; i < right; i++) {const weight = catmullRomKernel(f(f(f(i) - boundary) / sampleRatio)); values[i - left] = weight; sum = f(sum + weight);}
    for (let i = 0; i < values.length; i++) values[i] = f(values[i]! / sum);
    output.push({start: left, values});
  }
  return output;
}
export function resizeCatmullRom(image: RgbImage, width: number, height: number): RgbImage {
  for (const value of [image.width, image.height, width, height]) if (!Number.isInteger(value) || value < 0 || value > 0xffff_ffff) throw new RangeError('image dimensions require u32');
  if (image.data.length !== image.width * image.height * 3) throw new RangeError('RGB image dimensions do not match its pixels');
  if (image.width === 0 || image.height === 0) return {width, height, data: new Uint8Array(width * height * 3)};
  if (width === image.width && height === image.height) return {width, height, data: image.data.slice()};
  // Original vertical_sample retains unclamped float pixels between passes.
  // Only RGB's three consumed channels are stored (the unused alpha is elided).
  const vertical = new Float32Array(image.width * height * 3), rows = weights(image.height, height);
  for (let y = 0; y < height; y++) {
    const row = rows[y]!;
    for (let x = 0; x < image.width; x++) for (let channel = 0; channel < 3; channel++) {
      let total = 0;
      for (let tap = 0; tap < row.values.length; tap++) total = f(total + f(image.data[((row.start + tap) * image.width + x) * 3 + channel]! * row.values[tap]!));
      vertical[(y * image.width + x) * 3 + channel] = total;
    }
  }
  const columns = weights(image.width, width), data = new Uint8Array(width * height * 3);
  for (let x = 0; x < width; x++) {
    const column = columns[x]!;
    for (let y = 0; y < height; y++) for (let channel = 0; channel < 3; channel++) {
      let total = 0;
      for (let tap = 0; tap < column.values.length; tap++) total = f(total + f(vertical[(y * image.width + column.start + tap) * 3 + channel]! * column.values[tap]!));
      data[(y * width + x) * 3 + channel] = Math.floor(Math.min(255, Math.max(0, total)) + 0.5);
    }
  }
  return {width, height, data};
}
