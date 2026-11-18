/** Full original JPX adapter, render/jpx.rs:1–120 (MIT).
 * The original mature JPEG2000 decoder import awaits supported precompiled
 * distribution in the binding phase; no replacement decoder or placeholder. */
import {Image, DecoderContext, DecodeSettings} from 'hayro-jpeg2000';
export type Color = 'Gray' | 'Rgb' | 'Cmyk' | 'Other';
export interface Decoded {width: number; height: number; ncomp: number; data: Uint8Array; alpha: Uint8Array | null; color: Color;}
export function decode(bytes: Uint8Array, indexed: boolean, target: readonly [number, number] | null): Decoded {
  const settings = {...DecodeSettings.default(), resolvePaletteIndices: !indexed, targetResolution: target};
  let image: Image;
  try {image = Image.new(bytes, settings);} catch (cause) {throw new Error(`jpx: ${String(cause)}`, {cause});}
  const color: Color = image.colorSpace() === 'Gray' ? 'Gray' : image.colorSpace() === 'RGB' ? 'Rgb' : image.colorSpace() === 'CMYK' ? 'Cmyk' : 'Other';
  let decoded: ReturnType<Image['decode']>;
  try {decoded = image.decode(DecoderContext.default());} catch (cause) {throw new Error(`jpx: ${String(cause)}`, {cause});}
  const width = image.width(), height = image.height(), channels = decoded.components().length;
  if (width === 0 || height === 0 || channels === 0) throw new Error('jpx: empty image');
  const interleaved: Uint8Array = decoded.dataU8();
  if (interleaved.length !== width * height * channels) throw new Error(`jpx: ${interleaved.length} samples for ${width}x${height}x${channels}`);
  const hasAlpha = image.hasAlpha() && channels >= 2, ncomp = hasAlpha ? channels - 1 : channels;
  if (!hasAlpha) return {width, height, ncomp, data: interleaved, alpha: null, color};
  const data = new Uint8Array(width * height * ncomp), alpha = new Uint8Array(width * height);
  for (let index = 0; index < width * height; index++) {
    data.set(interleaved.subarray(index * channels, index * channels + ncomp), index * ncomp);
    alpha[index] = interleaved[index * channels + ncomp]!;
  }
  return {width, height, ncomp, data, alpha, color};
}
