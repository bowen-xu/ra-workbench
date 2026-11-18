/** Complete render/image.rs image XObject/inline-image producer (MIT). */
import type {PdfDictionary, PdfDocument, PdfStream} from './objects.mts';
import {get2, getBool2, getInt2, nums} from './objects.mts';
import {ColorSpace, type CmykCache} from './color.mts';
import {LoadedImage} from './image/samples.mts';
import {loadSamples} from './image/load.mts';
import {alphaPlane} from './image/alpha.mts';
import {rasterize, type DecodedImage} from './image/rasterize.mts';
export {LoadedImage, rasterize};
export type {DecodedImage};
export function declaredSize(document: PdfDocument, dictionary: PdfDictionary): [bigint, bigint] | null {const width = getInt2(document, dictionary, 'Width', 'W'), height = getInt2(document, dictionary, 'Height', 'H'); return width === null || height === null ? null : [width, height];}
export function codecReductionShift(drawnWidth: number, drawnHeight: number, sourceWidth: bigint, sourceHeight: bigint, targetPixelsPerUnit: number): number {
  if (targetPixelsPerUnit <= 0 || sourceWidth <= 0n || sourceHeight <= 0n || drawnWidth <= 0 || drawnHeight <= 0) return 0;
  const width = drawnWidth * targetPixelsPerUnit, height = drawnHeight * targetPixelsPerUnit; let shift = 0;
  while (shift < 3) {const nextWidth = sourceWidth >> BigInt(shift + 1), nextHeight = sourceHeight >> BigInt(shift + 1); if (nextWidth < 64n || nextHeight < 64n || Number(nextWidth) < width || Number(nextHeight) < height) break; shift++;}
  return shift;
}
function mayReduceDecode(document: PdfDocument, dictionary: PdfDictionary, resources: PdfDictionary | null): boolean {
  if (getBool2(document, dictionary, 'ImageMask', 'IM') === true || dictionary.has('SMask') || dictionary.has('Mask')) return false;
  const colour = get2(document, dictionary, 'ColorSpace', 'CS'); return colour === null || ColorSpace.parse(document, colour, resources)?.kind !== 'Indexed';
}
export function load(document: PdfDocument, stream: PdfStream, resources: PdfDictionary | null, reductionShift: number): LoadedImage {
  const size = declaredSize(document, stream.dict); if (size === null) throw new Error('Width');
  const [width, height] = size; if (width <= 0n || height <= 0n || width > 1n << 16n || height > 1n << 16n || width * height > 80_000_000n) throw new Error('image size');
  const dictionary = stream.dict, isMask = getBool2(document, dictionary, 'ImageMask', 'IM') ?? false, raw = get2(document, dictionary, 'Decode', 'D'), decode = raw === null ? null : nums(document, raw);
  const shift = reductionShift > 0 && mayReduceDecode(document, dictionary, resources) ? reductionShift : 0, loaded = loadSamples(document, stream, resources, isMask, shift);
  const w = loaded.kind === 'Samples' ? loaded.samples.width : Number(width), h = loaded.kind === 'Samples' ? loaded.samples.height : Number(height);
  if (isMask) return new LoadedImage(w, h, true, decode, loaded, null, null);
  if (loaded.kind !== 'Samples') return new LoadedImage(w, h, false, decode, loaded, null, null);
  const samples = loaded.samples, colourObject = get2(document, dictionary, 'ColorSpace', 'CS');
  const guess = (): ColorSpace => samples.ncomp === 3 ? ColorSpace.DeviceRGB : samples.ncomp === 4 ? ColorSpace.DeviceCMYK : ColorSpace.DeviceGray;
  let colour = colourObject === null ? guess() : ColorSpace.parse(document, colourObject, resources) ?? guess();
  if (samples.ncomp === 4 && colour.components() !== 4) {if (samples.adobe) for (let index = 0; index < samples.data.length; index++) samples.data[index] = 255 - samples.data[index]!; colour = ColorSpace.DeviceCMYK;}
  const resolvedAlpha = alphaPlane(document, dictionary, resources, samples, w, h), alpha = resolvedAlpha ?? samples.inlineAlpha;
  if (resolvedAlpha === null) samples.inlineAlpha = null;
  return new LoadedImage(w, h, false, decode, loaded, colour, alpha);
}
export function decode(document: PdfDocument, stream: PdfStream, resources: PdfDictionary | null, fill: readonly [number, number, number], target: readonly [number, number] | null, cmyk: CmykCache): DecodedImage {return rasterize(load(document, stream, resources, 0), fill, target, cmyk);}
