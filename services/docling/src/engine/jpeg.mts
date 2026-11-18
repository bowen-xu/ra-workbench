/**
 * Source migration of docling-core/src/jpeg.rs: libjpeg's accurate integer
 * JDCT_ISLOW, reduced integer DCTs and fancy chroma upsampling. This is the
 * original pixel algorithm used by the PDF engine, rather than a FASTDCT codec.
 */
import { Decoder } from './jpeg/decoder.mts';
import type { Image, Info } from './jpeg/types.mts';
export { JpegError, JpegError as Error } from './jpeg/types.mts';
export type { Image, Info } from './jpeg/types.mts';

export function info(bytes: Uint8Array): Info {
  const decoder = new Decoder(bytes, 1);
  decoder.run(true);
  return { width: decoder.width, height: decoder.height, components: decoder.comps.length };
}

/** Decode at 1/scale (1, 2, 4, 8); output dimensions round upward.
 * colourTransform is PDF /ColorTransform, forced on by an Adobe marker. */
export function decode(bytes: Uint8Array, colourTransform: boolean, scale: number): Image {
  const decoder = new Decoder(bytes, scale);
  decoder.run(false);
  return decoder.finish(colourTransform);
}
