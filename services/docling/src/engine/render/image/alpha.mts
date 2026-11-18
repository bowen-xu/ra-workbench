/** Original soft/stencil/colour-key alpha plane owner, render/image.rs (MIT). */
import type {PdfDictionary, PdfDocument} from '../objects.mts';
import {asStream, deref, get2, getInt, num, nums} from '../objects.mts';
import {loadSamples} from './load.mts';
import type {Samples} from './samples.mts';
const dimension = (value: bigint): number => Number(value < 0n ? 0n : value);
const integer = (value: number): bigint => Number.isNaN(value) ? 0n : value <= -9223372036854775808 ? -0x8000_0000_0000_0000n : value >= 9223372036854775807 ? 0x7fff_ffff_ffff_ffffn : BigInt(Math.trunc(value));
export function alphaPlane(document: PdfDocument, dictionary: PdfDictionary, resources: PdfDictionary | null, samples: Samples, width: number, height: number): Uint8Array | null {
  const softObject = dictionary.get('SMask'), soft = softObject === undefined ? null : asStream(document, softObject);
  if (soft !== null) {
    const w = dimension(getInt(document, soft.dict, 'Width') ?? 0n), h = dimension(getInt(document, soft.dict, 'Height') ?? 0n);
    if (w > 0 && h > 0 && w * h <= 80_000_000) {
      let loaded: ReturnType<typeof loadSamples> | null; try {loaded = loadSamples(document, soft, resources, false, 0);} catch {loaded = null;}
      if (loaded?.kind === 'Samples') {
        const mask = loaded.samples, rawDecode = get2(document, soft.dict, 'Decode', 'D'), decode = rawDecode === null ? null : nums(document, rawDecode), invert = (decode?.[0] ?? -Infinity) >= 0.5, maximum = mask.max(), plane = new Uint8Array(width * height).fill(255);
        for (let y = 0; y < height; y++) {const my = Math.min(Math.floor(y * mask.height / Math.max(height, 1)), Math.max(0, mask.height - 1)); for (let x = 0; x < width; x++) {const mx = Math.min(Math.floor(x * mask.width / Math.max(width, 1)), Math.max(0, mask.width - 1)), raw = mask.get(mx, my, 0) / maximum; plane[y * width + x] = Math.round((invert ? 1 - raw : raw) * 255);}}
        return plane;
      }
    }
  }
  const raw = dictionary.get('Mask'), maskObject = raw === undefined ? null : deref(document, raw);
  if (maskObject?.kind === 'stream') {
    const stream = maskObject.value, w = dimension(getInt(document, stream.dict, 'Width') ?? 0n), h = dimension(getInt(document, stream.dict, 'Height') ?? 0n);
    if (w > 0 && h > 0 && w * h <= 80_000_000) {
      let loaded: ReturnType<typeof loadSamples> | null; try {loaded = loadSamples(document, stream, resources, true, 0);} catch {loaded = null;}
      if (loaded?.kind === 'Samples') {
        const bits = loaded.samples, rawDecode = get2(document, stream.dict, 'Decode', 'D'), decode = rawDecode === null ? null : nums(document, rawDecode), onePaints = (decode?.[0] ?? -Infinity) >= 0.5, plane = new Uint8Array(width * height).fill(255);
        for (let y = 0; y < height; y++) {const my = Math.min(Math.floor(y * bits.height / Math.max(height, 1)), Math.max(0, bits.height - 1)); for (let x = 0; x < width; x++) {const mx = Math.min(Math.floor(x * bits.width / Math.max(width, 1)), Math.max(0, bits.width - 1)), value = bits.get(mx, my, 0) !== 0; if (onePaints ? !value : value) plane[y * width + x] = 0;}}
        return plane;
      }
    }
    return null;
  }
  if (maskObject?.kind === 'array') {
    const ranges = maskObject.value.flatMap(value => {const numeric = num(deref(document, value)); return numeric === null ? [] : [integer(numeric)];}), count = samples.ncomp;
    if (ranges.length < 2 * count) return null;
    const plane = new Uint8Array(width * height).fill(255);
    for (let y = 0; y < Math.min(height, samples.height); y++) for (let x = 0; x < Math.min(width, samples.width); x++) {
      let masked = true; for (let channel = 0; channel < count; channel++) {const value = BigInt(samples.get(x, y, channel)); if (value < ranges[channel * 2]! || value > ranges[channel * 2 + 1]!) {masked = false; break;}}
      if (masked) plane[y * width + x] = 0;
    }
    return plane;
  }
  return null;
}
