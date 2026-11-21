/** Original renderer sample loading/filter/codec path, render/image.rs (MIT). */
import type {PdfDictionary, PdfDocument, PdfStream} from '../objects.mts';
import {get2, getBool, getBool2, getInt, getInt2} from '../objects.mts';
import {ColorSpace} from '../color.mts';
import * as jpx from '../jpx.mts';
import {fax, filters, jpeg} from '../../raster.mts';
import {debugLog} from '../../env.mts';
import {Samples, type Loaded} from './samples.mts';
const nonnegative = (value: bigint): number => Number(value < 0n ? 0n : value);

export function loadSamples(document: PdfDocument, stream: PdfStream, resources: PdfDictionary | null, isMask: boolean, reductionShift: number): Loaded {
  const dictionary = stream.dict, width = nonnegative(getInt2(document, dictionary, 'Width', 'W') ?? 0n), height = nonnegative(getInt2(document, dictionary, 'Height', 'H') ?? 0n);
  const chain = filters.filters(document, dictionary);
  let data: Uint8Array, codec: filters.ImageCodec | null;
  try {[data, codec] = filters.apply(document, stream.content, chain);} catch (cause) {throw new Error(`filter ${String(cause)}`, {cause});}
  const rawBpc = getInt2(document, dictionary, 'BitsPerComponent', 'BPC') ?? 8n, bpcDictionary = isMask ? 1 : Number(rawBpc < 1n ? 1n : rawBpc > 16n ? 16n : rawBpc);
  const colour = get2(document, dictionary, 'ColorSpace', 'CS'), count = isMask ? 1 : colour === null ? 1 : ColorSpace.parse(document, colour, resources)?.components() ?? 1;
  if (codec === null) {
    const bpc = [1, 2, 4, 8, 16].includes(bpcDictionary) ? bpcDictionary : 8, stride = Math.ceil(width * count * bpc / 8);
    if (data.length < stride * height) {const padded = new Uint8Array(stride * height); padded.set(data); data = padded;}
    return {kind: 'Samples', samples: new Samples(width, height, bpc, count, data, stride, false, null)};
  }
  if (codec.name === 'DCTDecode') {
    const transform = (codec.parms === null ? null : getInt(document, codec.parms, 'ColorTransform')) ?? 1n;
    try {
      const image = jpeg.decode(data, transform !== 0n, 1 << Math.min(reductionShift, 3));
      return {kind: 'Samples', samples: new Samples(image.width, image.height, 8, image.channels, image.data, image.width * image.channels, image.adobeInverted, null)};
    } catch (cause) {debugLog(`docling-pdf render: JPEG not decoded (${String(cause)})`); return {kind: 'Placeholder'};}
  }
  if (codec.name === 'CCITTFaxDecode') {
    const p = codec.parms, integer = (key: string, fallback: bigint): bigint => (p === null ? null : getInt(document, p, key)) ?? fallback;
    const bool = (key: string): boolean => p !== null && (getBool(document, p, key) ?? false);
    let rows = integer('Rows', 0n); if (rows > 0xffffn) rows = 0n;
    const columns = integer('Columns', 1728n), params = {k: Number(BigInt.asIntN(32, integer('K', 0n))), endOfLine: bool('EndOfLine'), byteAlign: bool('EncodedByteAlign'), blackIs1: bool('BlackIs1'), columns: Number(columns < 1n ? 1n : columns > 65535n ? 65535n : columns), rows: nonnegative(rows)};
    const lines = fax.decode(data, params, height), stride = Math.ceil(width / 8), output = new Uint8Array(stride * height);
    for (let y = 0; y < height; y++) {const row = lines[y]; if (row != null) output.set(row.subarray(0, Math.min(stride, row.length)), y * stride); else output.fill(params.blackIs1 ? 0 : 0xff, y * stride, (y + 1) * stride);}
    return {kind: 'Samples', samples: new Samples(width, height, 1, 1, output, stride, false, null)};
  }
  if (codec.name === 'JPXDecode') {
    const indexed = !isMask && colour !== null && ColorSpace.parse(document, colour, resources)?.kind === 'Indexed', softMask = getInt(document, dictionary, 'SMaskInData') ?? 0n;
    const shift = Math.min(reductionShift, 3), target: [number, number] | null = reductionShift > 0 && width > 0 && height > 0 ? [Math.max(Math.floor(width / 2 ** shift), 1), Math.max(Math.floor(height / 2 ** shift), 1)] : null;
    try {const image = jpx.decode(data, indexed, target, count); return {kind: 'Samples', samples: new Samples(image.width, image.height, 8, image.ncomp, image.data, image.width * image.ncomp, false, softMask > 0n ? image.alpha : null)};}
    catch (cause) {debugLog(`docling-pdf render: JPX not decoded (${String(cause)})`); return {kind: 'Placeholder'};}
  }
  debugLog(`docling-pdf render: no ${codec.name} decoder, drawing a placeholder`); return {kind: 'Placeholder'};
}
