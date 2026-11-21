/** Full original JPX adapter, render/jpx.rs:1–120 (MIT). */
import {JpxImage, type Tile} from 'jpeg2000';
export type Color = 'Gray' | 'Rgb' | 'Cmyk' | 'Other';
export interface Decoded {width: number; height: number; ncomp: number; data: Uint8Array; alpha: Uint8Array | null; color: Color;}
export function decode(bytes: Uint8Array, indexed: boolean, target: readonly [number, number] | null, expectedComponents: number | null = null): Decoded {
  const image = new JpxImage();
  try {image.parse(Buffer.from(bytes));} catch (cause) {throw new Error(`jpx: ${String(cause)}`, {cause});}
  const width = image.width, height = image.height, channels = image.componentsCount;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0 || channels <= 0) throw new Error('jpx: empty image');
  const full = interleaveTiles(image.tiles, width, height, channels);
  const resized = target === null ? {width, height, data: full} : resize(full, width, height, channels, target);
  const alphaChannels = (expectedComponents !== null && expectedComponents > 0 && channels === expectedComponents + 1) || (expectedComponents === null && channels === 4);
  const ncomp = alphaChannels ? (expectedComponents ?? channels - 1) : channels;
  const color: Color = indexed ? 'Other' : expectedComponents === 1 || (expectedComponents === null && ncomp === 1) ? 'Gray' : expectedComponents === 3 || (expectedComponents === null && ncomp === 3) ? 'Rgb' : expectedComponents === 4 && !alphaChannels ? 'Cmyk' : 'Other';
  if (!alphaChannels) return {width: resized.width, height: resized.height, ncomp, data: resized.data, alpha: null, color};
  const data = new Uint8Array(resized.width * resized.height * ncomp), alpha = new Uint8Array(resized.width * resized.height);
  for (let index = 0; index < alpha.length; index++) {
    const source = index * channels; data.set(resized.data.subarray(source, source + ncomp), index * ncomp); alpha[index] = resized.data[source + ncomp]!;
  }
  return {width: resized.width, height: resized.height, ncomp, data, alpha, color};
}

function interleaveTiles(tiles: readonly Tile[], width: number, height: number, channels: number): Uint8Array {
  const output = new Uint8Array(width * height * channels);
  for (const tile of tiles) {
    if (!Number.isSafeInteger(tile.left) || !Number.isSafeInteger(tile.top) || !Number.isSafeInteger(tile.width) || !Number.isSafeInteger(tile.height) || tile.left < 0 || tile.top < 0 || tile.left + tile.width > width || tile.top + tile.height > height || tile.items.length !== tile.width * tile.height * channels) throw new Error('jpx: invalid tile');
    for (let y = 0; y < tile.height; y++) {
      const from = y * tile.width * channels, to = ((tile.top + y) * width + tile.left) * channels;
      output.set(tile.items.subarray(from, from + tile.width * channels), to);
    }
  }
  return output;
}

function resize(data: Uint8Array, width: number, height: number, channels: number, target: readonly [number, number]): {width: number; height: number; data: Uint8Array} {
  const nextWidth = Math.max(1, Math.min(width, Math.floor(target[0]))), nextHeight = Math.max(1, Math.min(height, Math.floor(target[1])));
  if (nextWidth === width && nextHeight === height) return {width, height, data};
  const output = new Uint8Array(nextWidth * nextHeight * channels);
  for (let y = 0; y < nextHeight; y++) for (let x = 0; x < nextWidth; x++) {
    const sourceX = Math.min(width - 1, Math.floor(x * width / nextWidth)), sourceY = Math.min(height - 1, Math.floor(y * height / nextHeight));
    const from = (sourceY * width + sourceX) * channels, to = (y * nextWidth + x) * channels; output.set(data.subarray(from, from + channels), to);
  }
  return {width: nextWidth, height: nextHeight, data: output};
}
