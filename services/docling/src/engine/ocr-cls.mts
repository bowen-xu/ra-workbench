// Complete original docling-pdf/ocr_cls.rs production algorithm (MIT).
import type {InferenceSession} from 'onnxruntime-node';
import {runtime} from '../inference-runtime.mts';
import type {RgbImage} from '../image-preprocessing.mts';
import {resizeBilinear} from './ocr-det.mts';
import {ModelContext} from './model-context.mts';
import {f32 as f} from './document/f32.mts';
export const CLS_H = 80, CLS_W = 160, CLS_BATCH = 6, CLS_THRESH = f(0.9);
export function resolveClsPath(context: ModelContext): string {return context.path('ocr_textline_ori.onnx', 'DOCLING_OCR_TEXTLINE_ORI_ONNX');}
export function prepCls(crop: RgbImage): Float32Array {
  const n = CLS_H * CLS_W, data = new Float32Array(3 * n);
  if (crop.width === 0 || crop.height === 0) return data;
  const width = Math.max(1, Math.min(CLS_W, Math.ceil(f(f(CLS_H) * f(f(crop.width) / f(crop.height))))));
  const resized = resizeBilinear(crop, width, CLS_H);
  for (let y = 0; y < CLS_H; y++) for (let x = 0; x < width; x++) {
    const i = y * CLS_W + x, source = (y * width + x) * 3;
    data[i] = f(f(resized.data[source + 2]! / f(127.5)) - 1);
    data[n + i] = f(f(resized.data[source + 1]! / f(127.5)) - 1);
    data[2 * n + i] = f(f(resized.data[source]! / f(127.5)) - 1);
  }
  return data;
}
export function clsBatches(crops: readonly RgbImage[]): number[][] {
  const ratio = (i: number): number => f(f(crops[i]!.width) / f(Math.max(1, crops[i]!.height)));
  const order = crops.map((_, i) => i).sort((a, b) => ratio(a) - ratio(b)), batches: number[][] = [];
  for (let i = 0; i < order.length; i += CLS_BATCH) batches.push(order.slice(i, i + CLS_BATCH));
  return batches;
}
export function isUpsideDown(probabilities: readonly number[] | Float32Array): boolean {
  return probabilities.length === 2 && probabilities[1]! > probabilities[0]! && probabilities[1]! > CLS_THRESH;
}
export class TextlineCls {
  private constructor(private readonly session: InferenceSession) {}
  static async load(context: ModelContext): Promise<TextlineCls> {
    return new TextlineCls(await context.session('ocr_textline_ori.onnx', 'DOCLING_OCR_TEXTLINE_ORI_ONNX', 1));
  }
  async upsideDown(crops: readonly RgbImage[]): Promise<boolean[]> {
    const out = crops.map(() => false), plane = 3 * CLS_H * CLS_W;
    for (const batch of clsBatches(crops)) {
      const data = new Float32Array(batch.length * plane);
      batch.forEach((index, offset) => data.set(prepCls(crops[index]!), offset * plane));
      const output = await this.session.run({[this.session.inputNames[0]!]: new runtime.Tensor('float32', data, [batch.length, 3, CLS_H, CLS_W])});
      const tensor = output[this.session.outputNames[0]!];
      if (tensor === undefined || tensor.type !== 'float32' || !(tensor.data instanceof Float32Array) || tensor.dims[1] !== 2) throw new Error(`ocr-cls: unexpected output shape ${tensor?.dims}`);
      const values = tensor.data as Float32Array;
      batch.forEach((index, k) => {out[index] = isUpsideDown(values.subarray(k * 2, k * 2 + 2));});
    }
    return out;
  }
  async close(): Promise<void> {await this.session.release();}
}
