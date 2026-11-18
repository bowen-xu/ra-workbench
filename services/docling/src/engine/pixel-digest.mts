// Complete docling-core/pixel_digest.rs production owner, MIT (fixed c54f796).
import {createHash} from 'node:crypto';
import type {PictureImage} from './document/picture.mts';
import {decode as decodeJpegImage, type Image} from './jpeg.mts';
import {decodePngSamples, encodeGrayOrRgbPng} from './image-codec.mts';
import {pilPngSamples} from './pixel-digest/samples.mts';
export {encodeRgbPng} from './image-codec.mts';
export function sha256Hex(bytes: Uint8Array): string {return createHash('sha256').update(bytes).digest('hex');}
export function isPng(bytes: Uint8Array): boolean {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10]; return signature.every((value, index) => bytes[index] === value);
}
function decodeJpeg(data: Uint8Array): Image | null {
  if (data[0] !== 255 || data[1] !== 216) return null;
  try {const image = decodeJpegImage(data, true, 1); return image.channels === 1 || image.channels === 3 ? image : null;}
  catch {return null;}
}
export function pilPngBytes(data: Uint8Array): Uint8Array | null {
  try {return pilPngSamples(decodePngSamples(data));} catch {return null;}
}
export function pilBytes(data: Uint8Array): Uint8Array | null {return isPng(data) ? pilPngBytes(data) : decodeJpeg(data)?.data ?? null;}
export function imageDigest(data: Uint8Array): string {return sha256Hex(pilBytes(data) ?? data);}
export function assetPng(data: Uint8Array): Uint8Array | null {
  if (isPng(data)) return data.slice();
  const image = decodeJpeg(data); if (image === null) return null;
  if (image.channels !== 1 && image.channels !== 3) return null;
  try {return encodeGrayOrRgbPng(image.width, image.height, image.channels, image.data);} catch {return null;}
}
export function doclingDataUri(image: PictureImage): [string, string] {
  const png = assetPng(image.data);
  return png !== null && !isPng(image.data) ? ['image/png', `data:image/png;base64,${Buffer.from(png).toString('base64')}`] : [image.mimetype, image.dataUri()];
}
