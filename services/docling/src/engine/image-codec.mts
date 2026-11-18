// PNG format coding stays in a mature external library. This adapter retains
// its unexpanded sample depth/palette instead of converting all input to RGBA.
// Dependency pinning and upstream Adam7 sub-byte/strict truncation differences
// remain explicit repair gates in docling-remaining-model-source-map.json.
import {decode, encode} from 'fast-png';
import type {RgbImage} from '../image-preprocessing.mts';
import {validateImage} from './imageops.mts';
import type {RawPngSamples, PngColour} from './pixel-digest/samples.mts';
export function decodePngSamples(data: Uint8Array): RawPngSamples {
  const image = decode(data, {checkCrc: true});
  const colour: PngColour = image.palette !== undefined ? 'indexed'
    : image.channels === 1 ? 'grayscale' : image.channels === 2 ? 'grayscaleAlpha'
    : image.channels === 3 ? 'rgb' : image.channels === 4 ? 'rgba'
    : (() => {throw new Error(`PNG decoder returned unsupported channels ${image.channels}`);})();
  const lineSize = Math.ceil(image.width * image.channels * image.depth / 8);
  let bytes: Uint8Array;
  if (image.depth === 16) {
    if (!(image.data instanceof Uint16Array)) throw new Error('PNG 16-bit decoder did not retain its samples');
    bytes = new Uint8Array(image.data.length * 2);
    for (let i = 0; i < image.data.length; i++) {bytes[2 * i] = image.data[i]! >>> 8; bytes[2 * i + 1] = image.data[i]! & 255;}
  } else bytes = new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength);
  if (bytes.length !== image.height * lineSize) throw new Error('PNG decoder sample length differs from image dimensions');
  return {width: image.width, height: image.height, lineSize, depth: image.depth, colour, bytes};
}
export function encodeRgbPng(image: RgbImage): Uint8Array {
  validateImage(image); return encode({width: image.width, height: image.height, data: image.data, channels: 3, depth: 8});
}
export function encodeGrayOrRgbPng(width: number, height: number, channels: 1 | 3, data: Uint8Array): Uint8Array {
  if (data.length !== width * height * channels) throw new Error('PNG image sample dimensions do not match');
  return encode({width, height, channels, data, depth: 8});
}
