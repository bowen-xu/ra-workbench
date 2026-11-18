/** Complete original image sample conversion/reduction/premultiplication (MIT). */
import {Pixmap, PremultipliedColorU8} from 'tiny-skia';
import {CmykCache, toU8} from '../color.mts';
import type {LoadedImage} from './samples.mts';
export interface DecodedImage {pixmap: Pixmap; srcWidth: number; srcHeight: number;}
type Rgb = readonly [number, number, number];
function premul(rgb: Rgb, alpha: number): PremultipliedColorU8 {
  const multiply = (value: number): number => Math.floor((value * alpha + 127) / 255);
  return PremultipliedColorU8.fromRgba(multiply(rgb[0]), multiply(rgb[1]), multiply(rgb[2]), alpha) ?? PremultipliedColorU8.TRANSPARENT;
}
export function rasterize(image: LoadedImage, fill: Rgb, target: readonly [number, number] | null, cmyk: CmykCache): DecodedImage {
  const w = image.width, h = image.height;
  const [fx, fy] = target !== null && target[0] > 0 && target[1] > 0 ? [Math.max(1, Math.floor(w / target[0])), Math.max(1, Math.floor(h / target[1]))] : [1, 1];
  const width = Math.max(1, Math.floor(w / fx)), height = Math.max(1, Math.floor(h / fy)), pixmap = Pixmap.new(width, height);
  if (pixmap === null) throw new Error('pixmap');
  const done = (): DecodedImage => ({pixmap, srcWidth: w >>> 0, srcHeight: h >>> 0});
  const pixels = pixmap.pixelsMut();
  if (image.isMask) {
    const paintOnOne = (image.decodeArray?.[0] ?? -Infinity) >= 0.5;
    if (image.samples.kind === 'Samples') {
      const samples = image.samples.samples;
      for (let oy = 0; oy < height; oy++) for (let ox = 0; ox < width; ox++) {
        let coverage = 0, count = 0;
        for (let y = oy * fy; y < Math.min((oy + 1) * fy, h); y++) for (let x = ox * fx; x < Math.min((ox + 1) * fx, w); x++) {coverage = (coverage + Number((samples.get(x, y, 0) !== 0) === paintOnOne)) >>> 0; count = (count + 1) >>> 0;}
        pixels[oy * width + ox] = premul(fill, count === 0 ? 0 : Math.floor(((coverage * 255) >>> 0) / count) & 0xff);
      }
    }
    return done();
  }
  if (image.samples.kind !== 'Samples' || image.cs === null) {for (let index = 0; index < pixels.length; index++) pixels[index] = premul([128, 128, 128], 255); return done();}
  const samples = image.samples.samples, colour = image.cs, components = Math.max(1, Math.min(samples.ncomp, colour.components())), maximum = samples.max(), defaults = colour.defaultDecode(samples.bpc);
  const decode = image.decodeArray !== null && image.decodeArray.length >= 2 * components ? [...image.decodeArray] : [...defaults];
  const isDefault = decode.slice(0, defaults.length).every((value, index) => Math.abs(value - defaults[index]!) < 1e-9), alpha = image.alpha;
  const direct = alpha === null && samples.bpc === 8 && isDefault && (colour.kind === 'DeviceGray' && samples.ncomp === 1 || colour.kind === 'DeviceRGB' && samples.ncomp === 3);
  if (direct) {
    const channels = samples.ncomp;
    for (let oy = 0; oy < height; oy++) for (let ox = 0; ox < width; ox++) {
      let r = 0, g = 0, b = 0, count = 0;
      for (let y = oy * fy; y < Math.min((oy + 1) * fy, h); y++) for (let x = ox * fx; x < Math.min((ox + 1) * fx, w); x++) {
        const index = y * samples.stride + x * channels, red = samples.data[index];
        if (red === undefined) throw new RangeError('original direct samples row');
        if (channels === 1) {r = (r + red) >>> 0; g = (g + red) >>> 0; b = (b + red) >>> 0;}
        else {const green = samples.data[index + 1], blue = samples.data[index + 2]; if (green === undefined || blue === undefined) throw new RangeError('original direct RGB samples'); r = (r + red) >>> 0; g = (g + green) >>> 0; b = (b + blue) >>> 0;}
        count = (count + 1) >>> 0;
      }
      count = Math.max(count, 1); pixels[oy * width + ox] = PremultipliedColorU8.fromRgba(Math.floor(r / count) & 0xff, Math.floor(g / count) & 0xff, Math.floor(b / count) & 0xff, 255) ?? PremultipliedColorU8.TRANSPARENT;
    }
    return done();
  }
  const memo = new Map<bigint, Rgb>();
  const convert = (values: readonly number[]): Rgb => {
    const key = values.slice(0, 4).reduce((key, value) => BigInt.asUintN(64, (key << 16n) | BigInt(value & 0xffff)), 0n), previous = memo.get(key); if (previous !== undefined) return previous;
    let rgb: Rgb;
    const at = (index: number): number => {const value = values[index]; if (value === undefined) throw new RangeError('original color sample tuple'); return value;};
    if (samples.bpc === 8 && isDefault && colour.kind === 'DeviceRGB') rgb = [at(0) & 0xff, at(1) & 0xff, at(2) & 0xff];
    else if (samples.bpc === 8 && isDefault && colour.kind === 'DeviceGray') {const gray = at(0) & 0xff; rgb = [gray, gray, gray];}
    else if (samples.bpc === 8 && isDefault && colour.kind === 'DeviceCMYK') rgb = cmyk.rgb8(at(0) & 0xff, at(1) & 0xff, at(2) & 0xff, at(3) & 0xff);
    else {
      const normalized = Array.from({length: components}, (_, channel) => decode[channel * 2]! + at(channel) * (decode[channel * 2 + 1]! - decode[channel * 2]!) / maximum), result = colour.toRgb(normalized);
      rgb = result === null ? [255, 255, 255] : [toU8(result[0]), toU8(result[1]), toU8(result[2])];
    }
    if (memo.size < 1 << 18) memo.set(key, rgb); return rgb;
  };
  const values = Array<number>(Math.max(components, 4)).fill(0);
  for (let oy = 0; oy < height; oy++) for (let ox = 0; ox < width; ox++) {
    let r = 0, g = 0, b = 0, a = 0, count = 0;
    for (let y = oy * fy; y < Math.min((oy + 1) * fy, h); y++) for (let x = ox * fx; x < Math.min((ox + 1) * fx, w); x++) {
      for (let channel = 0; channel < components; channel++) values[channel] = samples.get(x, y, channel);
      const rgb = convert(values.slice(0, Math.max(components, 1))), al = alpha === null ? 255 : alpha[y * w + x];
      if (al === undefined) throw new RangeError('original alpha plane boundary');
      r = (r + Math.floor(rgb[0] * al / 255)) >>> 0; g = (g + Math.floor(rgb[1] * al / 255)) >>> 0; b = (b + Math.floor(rgb[2] * al / 255)) >>> 0; a = (a + al) >>> 0; count = (count + 1) >>> 0;
    }
    count = Math.max(count, 1);
    pixels[oy * width + ox] = PremultipliedColorU8.fromRgba(Math.min(Math.floor(r / count), 255), Math.min(Math.floor(g / count), 255), Math.min(Math.floor(b / count), 255), Math.min(Math.floor(a / count), 255)) ?? PremultipliedColorU8.TRANSPARENT;
  }
  return done();
}
