import {decode} from 'fast-png';
import sharp from 'sharp';
import type {RgbImage} from '../../image-preprocessing.mts';

export interface ImageReaderOptions {guessFormat?: boolean; maxImageWidth?: number; maxImageHeight?: number; maxAlloc?: number;}
export type ImageOrientation = 'NoTransforms';
export interface DecodedImage {
  readonly width: number; readonly height: number;
  readonly interleaved: {readonly data: Uint8Array; readonly stride: number} | null;
  applyOrientation(orientation: ImageOrientation): Promise<void>;
  intoRgb8(): Promise<RgbImage>;
  close(): Promise<void>;
}
export interface ImageDecoder {orientation(): Promise<ImageOrientation>; decode(): Promise<DecodedImage>; close(): Promise<void>;}
export interface ImageReader {intoDecoder(): Promise<ImageDecoder>; close(): Promise<void>;}

function rgb(bytes: Uint8Array | Uint16Array, width: number, height: number, channels: number, depth: number): RgbImage {
  const values: Uint8Array = bytes instanceof Uint16Array
    ? Uint8Array.from(bytes, value => depth === 16 ? value >>> 8 : value & 255)
    : bytes;
  const data = new Uint8Array(width * height * 3);
  for (let pixel = 0; pixel < width * height; pixel++) {
    const source = pixel * channels, target = pixel * 3;
    if (channels === 1) data[target] = data[target + 1] = data[target + 2] = values[source] ?? 0;
    else if (channels === 2) data[target] = data[target + 1] = data[target + 2] = values[source] ?? 0;
    else { data[target] = values[source] ?? 0; data[target + 1] = values[source + 1] ?? 0; data[target + 2] = values[source + 2] ?? 0; }
  }
  return {width, height, data};
}

class PngDecoder implements ImageDecoder {
  constructor(private readonly bytes: Uint8Array, private readonly options: ImageReaderOptions) {}
  async orientation(): Promise<ImageOrientation> {return 'NoTransforms';}
  async decode(): Promise<DecodedImage> {
    const image = decode(this.bytes, {checkCrc: true});
    if (this.options.maxImageWidth !== undefined && image.width > this.options.maxImageWidth ||
        this.options.maxImageHeight !== undefined && image.height > this.options.maxImageHeight) {
      throw new Error(`image dimensions ${image.width}x${image.height} exceed the configured cap`);
    }
    const data = image.data instanceof Uint16Array ? Uint8Array.from(image.data, value => value >>> 8) : new Uint8Array(image.data);
    const value = rgb(data, image.width, image.height, image.channels, image.depth);
    return {width: value.width, height: value.height, interleaved: {data: value.data, stride: value.width * 3},
      async applyOrientation() {}, async intoRgb8() {return value;}, async close() {}};
  }
  async close(): Promise<void> {}
}
class PngReader implements ImageReader {
  constructor(private readonly bytes: Uint8Array, private readonly options: ImageReaderOptions) {}
  async intoDecoder(): Promise<ImageDecoder> {return new PngDecoder(this.bytes, this.options);}
  async close(): Promise<void> {}
}
class SharpDecoder implements ImageDecoder {
  constructor(private readonly bytes: Uint8Array, private readonly options: ImageReaderOptions) {}
  async orientation(): Promise<ImageOrientation> {return 'NoTransforms';}
  async decode(): Promise<DecodedImage> {
    const source = Buffer.from(this.bytes), metadata = await sharp(source, {limitInputPixels: false}).metadata();
    const width = metadata.width, height = metadata.height;
    if (typeof width !== 'number' || typeof height !== 'number' || width <= 0 || height <= 0
      || !Number.isSafeInteger(width) || !Number.isSafeInteger(height)) throw new Error('image metadata did not contain positive dimensions');
    if (this.options.maxImageWidth !== undefined && width > this.options.maxImageWidth
      || this.options.maxImageHeight !== undefined && height > this.options.maxImageHeight) {
      throw new Error(`image dimensions ${width}x${height} exceed the configured cap`);
    }
    const allocation = width * height * 3;
    if (this.options.maxAlloc !== undefined && allocation > this.options.maxAlloc) throw new Error('image allocation exceeds the configured cap');
    const decoded = await sharp(source, {limitInputPixels: false}).rotate().toColourspace('srgb').removeAlpha().raw().toBuffer({resolveWithObject: true});
    if (decoded.info.width !== width || decoded.info.height !== height || decoded.info.channels !== 3) {
      throw new Error(`image decoder returned ${decoded.info.width}x${decoded.info.height}x${decoded.info.channels}, expected ${width}x${height}x3`);
    }
    const value: RgbImage = {width, height, data: new Uint8Array(decoded.data)};
    return {width, height, interleaved: {data: value.data, stride: width * 3}, async applyOrientation() {}, async intoRgb8() {return value;}, async close() {}};
  }
  async close(): Promise<void> {}
}
class SharpReader implements ImageReader {
  constructor(private readonly bytes: Uint8Array, private readonly options: ImageReaderOptions) {}
  async intoDecoder(): Promise<ImageDecoder> {return new SharpDecoder(this.bytes, this.options);}
  async close(): Promise<void> {}
}
export async function openImageReader(bytes: Uint8Array, options: ImageReaderOptions = {}): Promise<ImageReader> {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return new PngReader(bytes, options);
  if (options.guessFormat === false) throw new Error('non-PNG image input requires guessFormat');
  return new SharpReader(bytes, options);
}
