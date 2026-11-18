// docling-core 2.45.7 pixel_digest.rs:93-169 (MIT): mode-preserving Pillow
// bytes AFTER a real PNG decoder has supplied untransformed, deinterlaced
// sample rows. This module does not parse PNG headers, chunks or compression.
export type PngColour = 'grayscale' | 'rgb' | 'indexed' | 'grayscaleAlpha' | 'rgba';
export interface RawPngSamples {
  width: number; height: number; lineSize: number; depth: 1 | 2 | 4 | 8 | 16; colour: PngColour; bytes: Uint8Array;
}
function unpack(row: Uint8Array, depth: number, width: number): Uint8Array {
  const per = 8 / depth, mask = (1 << depth) - 1, result = new Uint8Array(width);
  for (let i = 0; i < width; i++) {const shift = 8 - depth * (i % per + 1); result[i] = (row[Math.floor(i / per)]! >>> shift) & mask;}
  return result;
}
export function pilPngSamples(image: RawPngSamples): Uint8Array | null {
  const {width, height, lineSize, depth, colour, bytes} = image;
  const parts: Uint8Array[] = [];
  for (let y = 0; y < height; y++) {
    const row = bytes.subarray(y * lineSize, (y + 1) * lineSize);
    if (row.length !== lineSize) return null;
    if (colour === 'grayscale' && depth === 1) parts.push(row.slice());
    else if (colour === 'grayscale' && (depth === 2 || depth === 4)) {
      const result = unpack(row, depth, width), scale = depth === 2 ? 0x55 : 0x11;
      for (let i = 0; i < result.length; i++) result[i] = result[i]! * scale;
      parts.push(result);
    } else if (colour === 'indexed' && (depth === 1 || depth === 2 || depth === 4)) parts.push(unpack(row, depth, width));
    else if (colour === 'grayscale' && depth === 16) {
      const result = new Uint8Array(width * 2); if (row.length < result.length) return null;
      for (let i = 0; i < width; i++) {result[2 * i] = row[2 * i + 1]!; result[2 * i + 1] = row[2 * i]!;}
      parts.push(result);
    } else if (colour === 'grayscaleAlpha' && depth === 16) {
      const result = new Uint8Array(width * 4); if (row.length < result.length) return null;
      for (let i = 0; i < width; i++) {const luminance = row[4 * i]!; result.set([luminance, luminance, luminance, row[4 * i + 2]!], 4 * i);}
      parts.push(result);
    } else if ((colour === 'rgb' || colour === 'rgba') && depth === 16) {
      const samples = (colour === 'rgb' ? 3 : 4) * width, result = new Uint8Array(samples); if (row.length < samples * 2) return null;
      for (let i = 0; i < samples; i++) result[i] = row[2 * i]!;
      parts.push(result);
    } else if (depth === 8) {
      const samples = (colour === 'rgb' ? 3 : colour === 'rgba' ? 4 : colour === 'grayscaleAlpha' ? 2 : 1) * width;
      if (row.length < samples) return null; parts.push(row.slice(0, samples));
    } else return null;
  }
  const output = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0)); let offset = 0;
  for (const part of parts) {output.set(part, offset); offset += part.length;}
  return output;
}
