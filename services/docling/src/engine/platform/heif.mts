import sharp from 'sharp';

export interface HeifHandle {readonly width: number; readonly height: number;}
export interface HeifImage {readonly width: number; readonly height: number; readonly stride: number; readonly interleaved: {readonly data: Uint8Array; readonly stride: number} | null; close(): Promise<void>;}
export interface HeifContext {primaryImageHandle(): Promise<HeifHandle>; decode(handle: HeifHandle, options: {colourSpace: 'rgb'; chroma: 'rgb'}): Promise<HeifImage>; close(): Promise<void>;}

/** Decode HEIF/HEIC through the pinned sharp/libvips prebuilt platform package.
 * The public adapter retains the original context/handle lifetime so callers
 * cannot accidentally keep a native image owner after the page is released. */
export async function openHeif(bytes: Uint8Array): Promise<HeifContext> {
  const input = Buffer.from(bytes);
  const metadata = await sharp(input, {limitInputPixels: false}).metadata();
  const width = metadata.width, height = metadata.height;
  if (typeof width !== 'number' || typeof height !== 'number' || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new Error('HEIF metadata did not contain positive dimensions');
  }
  let closed = false;
  return {
    async primaryImageHandle() {
      if (closed) throw new Error('HEIF context is closed');
      return {width, height};
    },
    async decode(handle, options) {
      if (closed) throw new Error('HEIF context is closed');
      if (options.colourSpace !== 'rgb' || options.chroma !== 'rgb') throw new Error('HEIF decoder only supports RGB output');
      if (handle.width !== width || handle.height !== height) throw new Error('HEIF image handle does not belong to this context');
      const decoded = await sharp(input, {limitInputPixels: false})
        .toColourspace('srgb').removeAlpha().raw().toBuffer({resolveWithObject: true});
      if (decoded.info.channels !== 3 || decoded.info.width !== width || decoded.info.height !== height) {
        throw new Error(`HEIF decoder returned ${decoded.info.width}x${decoded.info.height}x${decoded.info.channels}, expected ${width}x${height}x3`);
      }
      const data = new Uint8Array(decoded.data);
      return {
        width, height, stride: width * 3,
        interleaved: {data, stride: width * 3},
        async close() {},
      };
    },
    async close() {closed = true;},
  };
}
