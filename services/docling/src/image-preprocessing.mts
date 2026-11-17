// Adapted from docling-pdf 2.45.7 resample.rs and ocr_prep.rs (MIT).
// The source revision and complete notice are in ../THIRD_PARTY_NOTICES.md.
export interface RgbImage {
  width: number;
  height: number;
  data: Uint8Array;
}

export type ResizeFilter = "bilinear" | "bicubic";
const precision = 2 ** 22;

function kernel(value: number, filter: ResizeFilter): number {
  const x = Math.abs(value);
  if (filter === "bilinear") return Math.max(0, 1 - x);
  if (x < 1) return (1.5 * x - 2.5) * x * x + 1;
  if (x < 2) return -0.5 * (((x - 5) * x + 8) * x - 4);
  return 0;
}

function coefficients(source: number, target: number, filter: ResizeFilter) {
  const scale = source / target;
  const filterScale = Math.max(1, scale);
  const support = (filter === "bilinear" ? 1 : 2) * filterScale;
  return Array.from({ length: target }, (_, index) => {
    const center = (index + 0.5) * scale;
    const start = Math.max(0, Math.trunc(center - support + 0.5));
    const end = Math.min(source, Math.trunc(center + support + 0.5));
    const weights = Array.from({ length: end - start }, (_, offset) =>
      kernel((start + offset - center + 0.5) / filterScale, filter));
    const sum = weights.reduce((total, weight) => total + weight, 0);
    return { start, weights: weights.map((weight) => {
      const scaled = weight / sum * precision;
      return Math.trunc(scaled + (scaled < 0 ? -0.5 : 0.5));
    }) };
  });
}

function validateImage(image: RgbImage): void {
  if (!Number.isSafeInteger(image.width) || !Number.isSafeInteger(image.height) ||
      image.width <= 0 || image.height <= 0 || image.data.length !== image.width * image.height * 3) {
    throw new Error("DOCLING_IMAGE_INVALID invalid RGB image dimensions");
  }
}

/** Pillow-compatible fixed-point, separable 8-bit resize, including intermediate rounding. */
export function resizeImage(image: RgbImage, width: number, height: number, filter: ResizeFilter): RgbImage {
  validateImage(image);
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new Error("DOCLING_IMAGE_INVALID invalid resize dimensions");
  }
  let horizontal = image.data;
  if (width !== image.width) {
    horizontal = new Uint8Array(width * image.height * 3);
    const columns = coefficients(image.width, width, filter);
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < width; x++) {
        const column = columns[x]!;
        for (let channel = 0; channel < 3; channel++) {
          let sum = precision / 2;
          for (let tap = 0; tap < column.weights.length; tap++) {
            sum += image.data[(y * image.width + column.start + tap) * 3 + channel]! * column.weights[tap]!;
          }
          horizontal[(y * width + x) * 3 + channel] = Math.max(0, Math.min(255, Math.floor(sum / precision)));
        }
      }
    }
  }
  if (height === image.height) return { width, height, data: horizontal.slice() };
  const output = new Uint8Array(width * height * 3);
  const rows = coefficients(image.height, height, filter);
  const stride = width * 3;
  for (let y = 0; y < height; y++) {
    const row = rows[y]!;
    for (let x = 0; x < stride; x++) {
      let sum = precision / 2;
      for (let tap = 0; tap < row.weights.length; tap++) {
        sum += horizontal[(row.start + tap) * stride + x]! * row.weights[tap]!;
      }
      output[y * stride + x] = Math.max(0, Math.min(255, Math.floor(sum / precision)));
    }
  }
  return { width, height, data: output };
}

export function rgbaToRgb(data: Uint8Array, width: number, height: number): RgbImage {
  if (data.length !== width * height * 4) throw new Error("DOCLING_IMAGE_INVALID invalid RGBA buffer");
  const rgb = new Uint8Array(width * height * 3);
  for (let pixel = 0; pixel < width * height; pixel++) {
    const alpha = data[pixel * 4 + 3]! / 255;
    for (let channel = 0; channel < 3; channel++) {
      rgb[pixel * 3 + channel] = Math.round(data[pixel * 4 + channel]! * alpha + 255 * (1 - alpha));
    }
  }
  return { width, height, data: rgb };
}

export function cropImage(image: RgbImage, left: number, top: number, right: number, bottom: number): RgbImage {
  const x0 = Math.max(0, Math.floor(left));
  const y0 = Math.max(0, Math.floor(top));
  const x1 = Math.min(image.width, Math.ceil(right));
  const y1 = Math.min(image.height, Math.ceil(bottom));
  if (x1 <= x0 || y1 <= y0) throw new Error("DOCLING_IMAGE_INVALID empty crop");
  const width = x1 - x0;
  const height = y1 - y0;
  const data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    data.set(image.data.subarray(((y + y0) * image.width + x0) * 3,
      ((y + y0) * image.width + x1) * 3), y * width * 3);
  }
  return { width, height, data };
}

export function imageTensor(image: RgbImage, divisor: number, offset = 0): Float32Array {
  const pixels = image.width * image.height;
  const data = new Float32Array(pixels * 3);
  for (let pixel = 0; pixel < pixels; pixel++) {
    for (let channel = 0; channel < 3; channel++) {
      data[channel * pixels + pixel] = image.data[pixel * 3 + channel]! / divisor + offset;
    }
  }
  return data;
}
