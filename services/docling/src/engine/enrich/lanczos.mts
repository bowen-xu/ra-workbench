// image 0.25.10 sample.rs Lanczos3 f32 vertical/horizontal sampler.
// MIT adaptation, see ../IMAGE-LICENSE-MIT; matches the original image crate
// arithmetic order. Pixel oracles belong to the later consistency pass.
import type {RgbImage} from '../../image-preprocessing.mts';
import {validateImage} from '../imageops.mts';
const f = Math.fround;
function sinc(value: number): number {const a = f(value * f(Math.PI)); return value === 0 ? 1 : f(f(Math.sin(a)) / a);}
function kernel(value: number): number {return Math.abs(value) < 3 ? f(sinc(value) * sinc(f(value / 3))) : 0;}
function weights(source: number, target: number): {start: number; values: Float32Array}[] {
  const ratio = f(f(source) / f(target)), sampleRatio = Math.max(1, ratio), support = f(3 * sampleRatio);
  return Array.from({length: target}, (_, index) => {
    const centre = f(f(f(index) + f(0.5)) * ratio), left = Math.max(0, Math.min(source - 1, Math.floor(f(centre - support))));
    const right = Math.max(left + 1, Math.min(source, Math.ceil(f(centre + support)))), boundary = f(centre - f(0.5)), values = new Float32Array(right - left);
    let sum = 0;
    for (let x = left; x < right; x++) {const value = kernel(f(f(f(x) - boundary) / sampleRatio)); values[x - left] = value; sum = f(sum + value);}
    for (let x = 0; x < values.length; x++) values[x] = f(values[x]! / sum);
    return {start: left, values};
  });
}
export function resizeLanczos3(image: RgbImage, width: number, height: number): RgbImage {
  validateImage(image);
  for (const value of [width, height]) if (!Number.isInteger(value) || value < 0 || value > 0xffff_ffff) throw new RangeError('image dimensions require u32');
  if (image.width === 0 || image.height === 0) return {width, height, data: new Uint8Array(width * height * 3)};
  if (image.width === width && image.height === height) return {width, height, data: image.data.slice()};
  const rows = weights(image.height, height), vertical = new Float32Array(image.width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < image.width; x++) for (let c = 0; c < 3; c++) {
    const row = rows[y]!; let total = 0;
    for (let tap = 0; tap < row.values.length; tap++) total = f(total + f(image.data[((row.start + tap) * image.width + x) * 3 + c]! * row.values[tap]!));
    vertical[(y * image.width + x) * 3 + c] = total;
  }
  const columns = weights(image.width, width), data = new Uint8Array(width * height * 3);
  for (let x = 0; x < width; x++) for (let y = 0; y < height; y++) for (let c = 0; c < 3; c++) {
    const column = columns[x]!; let total = 0;
    for (let tap = 0; tap < column.values.length; tap++) total = f(total + f(vertical[(y * image.width + column.start + tap) * 3 + c]! * column.values[tap]!));
    data[(y * width + x) * 3 + c] = Math.floor(Math.max(0, Math.min(255, total)) + 0.5);
  }
  return {width, height, data};
}
