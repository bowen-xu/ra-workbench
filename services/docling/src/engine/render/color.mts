/** Complete original render/color.rs spaces/Lab/Neugebauer CMYK (MIT). */
import type {PdfDictionary, PdfDocument, PdfObject} from './objects.mts';
import {asDict, asStream, deref, get, getInt, name, nums, resource} from './objects.mts';
import {Function} from './function.mts';
import {min, max} from '../tf-match/f64.mts';
type Triple = readonly [number, number, number];
type Range4 = readonly [number, number, number, number];
type Space = {kind: 'DeviceGray' | 'DeviceRGB' | 'DeviceCMYK'}
  | {kind: 'Lab'; wp: Triple; range: Range4}
  | {kind: 'Indexed'; base: ColorSpace; hival: number; lookup: Uint8Array}
  | {kind: 'Separation'; n: number; alt: ColorSpace; tint: Function | null; isNone: boolean; isAll: boolean}
  | {kind: 'Pattern'; base: ColorSpace | null};
const clamp = (value: number, lo = 0, hi = 1): number => Math.min(hi, Math.max(lo, value));
const text = (value: Uint8Array): string => Buffer.from(value).toString('latin1');

export class ColorSpace {
  constructor(readonly value: Space) {}
  static readonly DeviceGray = new ColorSpace({kind: 'DeviceGray'});
  static readonly DeviceRGB = new ColorSpace({kind: 'DeviceRGB'});
  static readonly DeviceCMYK = new ColorSpace({kind: 'DeviceCMYK'});
  get kind(): Space['kind'] {return this.value.kind;}
  components(): number {switch (this.value.kind) {case 'DeviceRGB': case 'Lab': return 3; case 'DeviceCMYK': return 4; case 'Separation': return this.value.n; default: return 1;}}
  initial(): number[] {switch (this.value.kind) {case 'DeviceCMYK': return [0, 0, 0, 1]; case 'Separation': return Array<number>(this.value.n).fill(1); default: return Array<number>(this.components()).fill(0);}}
  defaultDecode(bpc: number): number[] {switch (this.value.kind) {case 'Indexed': return [0, Number((1n << BigInt(bpc)) - 1n)]; case 'Lab': return [0, 100, ...this.value.range]; default: return Array.from({length: this.components()}, () => [0, 1]).flat();}}
  static parse(document: PdfDocument, object: PdfObject, resources: PdfDictionary | null): ColorSpace | null {return this.parseDepth(document, object, resources, 0);}
  private static parseDepth(document: PdfDocument, object: PdfObject, resources: PdfDictionary | null, depth: number): ColorSpace | null {
    if (depth > 6) return null;
    const value = deref(document, object);
    const basic = (family: string): ColorSpace | null => ['DeviceGray', 'G', 'CalGray'].includes(family) ? this.DeviceGray : ['DeviceRGB', 'RGB', 'CalRGB'].includes(family) ? this.DeviceRGB : ['DeviceCMYK', 'CMYK'].includes(family) ? this.DeviceCMYK : null;
    if (value.kind === 'name') {
      const family = text(value.value), simple = basic(family); if (simple !== null) return simple;
      if (family === 'Pattern') return new ColorSpace({kind: 'Pattern', base: null});
      if (family === 'Indexed' || family === 'I') return null;
      const target = resource(document, resources, 'ColorSpace', value.value);
      return target === null ? null : this.parseDepth(document, target, null, depth + 1);
    }
    if (value.kind !== 'array') return null;
    const entries = value.value, first = entries[0], familyBytes = first === undefined ? null : name(deref(document, first));
    if (familyBytes === null) return null;
    const family = text(familyBytes), simple = basic(family); if (simple !== null) return simple;
    switch (family) {
      case 'Lab': {
        const dictionary = entries[1] === undefined ? null : asDict(document, entries[1]);
        const field = (key: string): number[] | null => {const target = dictionary === null ? null : get(document, dictionary, key); return target === null ? null : nums(document, target);};
        const white = field('WhitePoint'), limits = field('Range');
        const wp: Triple = white?.length === 3 ? [white[0]!, white[1]!, white[2]!] : [0.9505, 1, 1.089];
        const range: Range4 = limits?.length === 4 ? [limits[0]!, limits[1]!, limits[2]!, limits[3]!] : [-100, 100, -100, 100];
        return new ColorSpace({kind: 'Lab', wp, range});
      }
      case 'ICCBased': {
        const stream = entries[1] === undefined ? null : asStream(document, entries[1]), n = stream === null ? null : getInt(document, stream.dict, 'N');
        if (n === 1n) return this.DeviceGray; if (n === 4n) return this.DeviceCMYK; if (n === 3n) return this.DeviceRGB;
        const alternate = stream?.dict.get('Alternate');
        return alternate === undefined ? this.DeviceRGB : this.parseDepth(document, alternate, resources, depth + 1) ?? this.DeviceRGB;
      }
      case 'Indexed': case 'I': {
        if (entries.length < 4) return null;
        const base = this.parseDepth(document, entries[1]!, resources, depth + 1); if (base === null) return null;
        const high = deref(document, entries[2]!), rawHigh = high.kind === 'integer' ? high.value : 0n;
        const hival = Number(rawHigh < 0n ? 0n : rawHigh > 255n ? 255n : rawHigh), target = deref(document, entries[3]!);
        const lookup = target.kind === 'string' ? target.value.slice() : target.kind === 'stream' ? document.decompressStream(target.value) : null;
        return lookup === null ? null : new ColorSpace({kind: 'Indexed', base, hival, lookup});
      }
      case 'Separation': case 'DeviceN': {
        if (entries[1] === undefined) return null;
        const raw = deref(document, entries[1]), names = raw.kind === 'name' ? [raw.value] : raw.kind === 'array' ? raw.value.flatMap(entry => {const value = name(deref(document, entry)); return value === null ? [] : [value];}) : [];
        const n = raw.kind === 'array' ? Math.max(raw.value.length, 1) : 1;
        const alternate = entries[2] === undefined ? null : this.parseDepth(document, entries[2], resources, depth + 1);
        const tint = entries[3] === undefined ? null : Function.parse(document, entries[3]);
        return new ColorSpace({kind: 'Separation', n, alt: alternate ?? this.DeviceGray, tint,
          isNone: family === 'Separation' && names[0] !== undefined && text(names[0]) === 'None',
          isAll: family === 'Separation' && names[0] !== undefined && text(names[0]) === 'All'});
      }
      case 'Pattern': return new ColorSpace({kind: 'Pattern', base: entries[1] === undefined ? null : this.parseDepth(document, entries[1], resources, depth + 1)});
      case 'DeviceRGBA': return this.DeviceRGB;
      default: return null;
    }
  }
  toRgb(values: readonly number[]): Triple | null {
    const component = (index: number): number => clamp(values[index] ?? 0), space = this.value;
    switch (space.kind) {
      case 'DeviceGray': {const gray = component(0); return [gray, gray, gray];}
      case 'DeviceRGB': return [component(0), component(1), component(2)];
      case 'DeviceCMYK': return cmykToRgb(component(0), component(1), component(2), component(3));
      case 'Lab': return labToRgb(clamp(values[0] ?? 0, 0, 100), clamp(values[1] ?? 0, space.range[0], space.range[1]), clamp(values[2] ?? 0, space.range[2], space.range[3]), space.wp);
      case 'Indexed': {
        const first = values[0] ?? 0, rounded = Math.sign(first) * Math.round(Math.abs(first));
        const index = Math.min(Number.isNaN(rounded) ? 0 : Math.max(rounded, 0), space.hival), n = space.base.components();
        let components = Array.from({length: n}, (_, channel) => (space.lookup[index * n + channel] ?? 0) / 255);
        if (space.base.value.kind === 'Lab') {
          const range = space.base.value.range;
          components = [(components[0] ?? 0) * 100, range[0] + (components[1] ?? 0) * (range[1] - range[0]), range[2] + (components[2] ?? 0) * (range[3] - range[2])];
        }
        return space.base.toRgb(components);
      }
      case 'Separation': {
        if (space.isNone) return null;
        if (space.isAll || space.tint === null) {const gray = 1 - component(0); return [gray, gray, gray];}
        return space.alt.toRgb(space.tint.eval(Array.from({length: space.n}, (_, index) => component(index))));
      }
      case 'Pattern': return [0, 0, 0];
    }
  }
}

export function labToRgb(l: number, a: number, b: number, white: Triple): Triple {
  const m = (l + 16) / 116, ll = m + a / 500, n = m - b / 200;
  const g = (x: number): number => x >= 6 / 29 ? x * x * x : 108 / 841 * (x - 4 / 29);
  const x = white[0] * g(ll), y = white[1] * g(m), z = white[2] * g(n);
  return [linearToSrgb(3.2406 * x - 1.5372 * y - 0.4986 * z), linearToSrgb(-0.9689 * x + 1.8758 * y + 0.0415 * z), linearToSrgb(0.0557 * x - 0.2040 * y + 1.0570 * z)];
}
function srgbToLinear(value: number): number {return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;}
function linearToSrgb(value: number): number {value = clamp(value); return value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055;}
interface CmykModel {encodedPositive: number[][]; negative: number[][]; yuleNielsen: Triple; inkTone: Triple; black: number[][];}
let model: CmykModel | undefined;
function cmykModel(): CmykModel {
  if (model !== undefined) return model;
  const yuleNielsen: Triple = [1.553623, 1.348579, 1.536033];
  const corners = [[1, 1, 1], [-0.179803, 0.419937, 0.868289], [0.869084, -0.001406, 0.268871], [0.039807, 0.023510, 0.277328], [1.052223, 0.853703, 0.007227], [-0.074325, 0.403406, 0.078689], [0.879638, 0.012292, 0.011953], [0.043065, 0.031199, 0.032550]];
  const encodedPositive = corners.map(row => row.map((value, channel) => max(value, 0) ** (1 / yuleNielsen[channel]!))), negative = corners.map(row => row.map(value => min(value, 0)));
  const ramp = [[255, 255, 255], [225, 226, 228], [199, 200, 202], [173, 174, 178], [147, 149, 152], [123, 125, 128], [99, 99, 102], [69, 70, 71], [35, 31, 32]];
  return model = {encodedPositive, negative, yuleNielsen, inkTone: [1.176647, 1.212366, 1.145622], black: ramp.map(row => row.map(value => srgbToLinear(value / 255)))};
}
export function cmykToRgb(c: number, m: number, y: number, k: number): Triple {
  const source = cmykModel(), area = [clamp(c) ** (1 / source.inkTone[0]), clamp(m) ** (1 / source.inkTone[1]), clamp(y) ** (1 / source.inkTone[2])];
  const weights = Array.from({length: 8}, (_, index) => ((index & 1) !== 0 ? area[0]! : 1 - area[0]!) * ((index & 2) !== 0 ? area[1]! : 1 - area[1]!) * ((index & 4) !== 0 ? area[2]! : 1 - area[2]!));
  const kx = clamp(k) * 8, k0 = Math.min(Number.isNaN(kx) ? 0 : Math.trunc(kx), 7), fraction = kx - k0;
  const channels: number[] = [];
  for (let channel = 0; channel < 3; channel++) {
    let mixed = 0, offset = 0;
    for (const [index, weight] of weights.entries()) {mixed += weight * source.encodedPositive[index]![channel]!; offset += weight * source.negative[index]![channel]!;}
    const linear = max(mixed, 0) ** source.yuleNielsen[channel]! + offset, transmittance = source.black[k0]![channel]! * (1 - fraction) + source.black[k0 + 1]![channel]! * fraction;
    channels.push(linearToSrgb(linear * transmittance));
  }
  return [channels[0]!, channels[1]!, channels[2]!];
}
export class CmykCache {
  private readonly map = new Map<number, readonly [number, number, number]>();
  rgb8(c: number, m: number, y: number, k: number): readonly [number, number, number] {
    const key = ((c * 0x1000000) + (m << 16) + (y << 8) + k) >>> 0, found = this.map.get(key); if (found !== undefined) return found;
    const rgb = cmykToRgb(c / 255, m / 255, y / 255, k / 255), result: Triple = [toU8(rgb[0]), toU8(rgb[1]), toU8(rgb[2])];
    if (this.map.size < 1 << 16) this.map.set(key, result); return result;
  }
}
export function toU8(value: number): number {const scaled = clamp(value) * 255; return Number.isNaN(scaled) ? 0 : Math.round(scaled);}
