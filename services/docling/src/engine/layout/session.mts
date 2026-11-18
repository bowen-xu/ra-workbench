/** Complete original layout.rs LayoutModel owner; official Node ORT (MIT). */
import {existsSync} from 'node:fs';
import type {InferenceSession} from 'onnxruntime-node';
import {resizeImage} from '../../image-preprocessing.mts';
import {resizeTriangle} from '../imageops.mts';
import {flag, nonempty} from '../env.mts';
import {enabled} from '../timing.mts';
import {intraThreads, pdfLayoutBatch} from '../pipeline/options.mts';
import type {ModelContext} from '../model-context.mts';
import type {LayoutSrc, Region} from './types.mts';
import {decodeLayout, SIDE} from './decode.mts';
export type LayoutPage = readonly [LayoutSrc, number, number];
const message = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause);
let warned = false;

export class LayoutModel {
  private batchUnsupported = false;
  private fp32: InferenceSession | null = null;
  private constructor(private readonly context: ModelContext, private readonly session: InferenceSession, private readonly fp32Path: string | null, private readonly intra: number) {}

  static async load(context: ModelContext, intra = intraThreads()): Promise<LayoutModel> {return this.loadWith(context, intra);}
  static async loadWith(context: ModelContext, intra: number): Promise<LayoutModel> {
    const fp32 = context.path('layout_heron.onnx'), int8 = context.path('layout_heron_int8.onnx');
    const override = nonempty('DOCLING_LAYOUT_ONNX');
    const path = override === null ? !flag('DOCLING_RS_FP32') && existsSync(int8) ? int8 : fp32 : context.path('layout_heron.onnx', 'DOCLING_LAYOUT_ONNX');
    if (enabled()) console.error(`docling-pdf: layout model: ${path}`);
    const fallback = override === null && path !== fp32 && existsSync(fp32) ? fp32 : null;
    return new LayoutModel(context, await this.openSession(path, intra), fallback, intra);
  }

  private static async openSession(path: string, intra: number): Promise<InferenceSession> {
    if (!existsSync(path)) throw new Error(`layout: model not found at ${path} — PDF/image conversion needs the ONNX models: fetch them with scripts/install/download_dependencies.sh from a docling.rs checkout (https://github.com/docling-project/docling.rs), or set DOCLING_LAYOUT_ONNX. A digital PDF's embedded text layer converts without models in text-layer-only mode (CLI: --text-layer-only)`);
    const {runtime} = await import('../../inference-runtime.mts');
    const options: InferenceSession.SessionOptions = {executionProviders: ['cpu'], intraOpNumThreads: intra, interOpNumThreads: 1, logSeverityLevel: 3};
    if (pdfLayoutBatch() === 1) options.freeDimensionOverrides = {batch: 1};
    try {return await runtime.InferenceSession.create(path, options);}
    catch (cause) {throw new Error(`layout: load ${path}: ${message(cause)}`, {cause});}
  }

  async predictFp32Fallback(image: LayoutSrc, pageWidth: number, pageHeight: number): Promise<Region[] | null> {
    if (this.fp32Path === null) return null;
    if (this.fp32 === null) {
      if (enabled()) console.error(`docling-pdf: loading fp32 layout fallback: ${this.fp32Path}`);
      this.fp32 = await LayoutModel.openSession(this.fp32Path, this.intra);
    }
    const result = (await LayoutModel.runOn(this.fp32, [[image, pageWidth, pageHeight]])).pop();
    if (result === undefined) throw new Error('one result per input page');
    return result;
  }

  async predict(image: LayoutSrc, pageWidth: number, pageHeight: number): Promise<Region[]> {
    const result = (await this.predictBatch([[image, pageWidth, pageHeight]])).pop();
    if (result === undefined) throw new Error('one result per input page');
    return result;
  }

  async predictBatch(pages: readonly LayoutPage[]): Promise<Region[][]> {
    if (pages.length > 1 && this.batchUnsupported) return this.predictSingly(pages);
    try {return await this.runBatch(pages);}
    catch (cause) {
      if (pages.length <= 1) throw cause;
      if (!warned) {
        warned = true;
        console.error(`docling-pdf: layout model rejected a ${pages.length}-page batch (${message(cause)}); falling back to per-page inference (same output, lower throughput) — re-export with scripts/install/export_layout.py for batched layout, or set DOCLING_RS_PDF_LAYOUT_BATCH=1`);
      }
      this.batchUnsupported = true;
      return this.predictSingly(pages);
    }
  }

  private async predictSingly(pages: readonly LayoutPage[]): Promise<Region[][]> {
    const results: Region[][] = [];
    for (const page of pages) {
      const result = (await this.runBatch([page])).pop();
      if (result === undefined) throw new Error('one result');
      results.push(result);
    }
    return results;
  }

  private async runBatch(pages: readonly LayoutPage[]): Promise<Region[][]> {return LayoutModel.runOn(this.session, pages);}

  private static async runOn(session: InferenceSession, pages: readonly LayoutPage[]): Promise<Region[][]> {
    if (pages.length === 0) return [];
    const count = SIDE * SIDE, batch = pages.length, data = new Float32Array(batch * 3 * count), f = Math.fround;
    for (const [pageIndex, [source]] of pages.entries()) {
      const resized = source.kind === 'pageImage' ? resizeImage(source.image, SIDE, SIDE, 'bilinear') : resizeTriangle(source.image, SIDE, SIDE);
      const offset = pageIndex * 3 * count;
      for (let index = 0; index < count; index++) {
        data[offset + index] = f(resized.data[index * 3]! / 255);
        data[offset + count + index] = f(resized.data[index * 3 + 1]! / 255);
        data[offset + 2 * count + index] = f(resized.data[index * 3 + 2]! / 255);
      }
    }
    const {runtime} = await import('../../inference-runtime.mts');
    let input: InstanceType<typeof runtime.Tensor>;
    try {input = new runtime.Tensor('float32', data, [batch, 3, SIDE, SIDE]);}
    catch (cause) {throw new Error(`layout: input tensor: ${message(cause)}`, {cause});}
    let outputs: InferenceSession.ReturnType | undefined;
    try {
      try {outputs = await session.run({pixel_values: input});}
      catch (cause) {throw new Error(`layout: inference: ${message(cause)}`, {cause});}
      const logits = outputs.logits, boxes = outputs.pred_boxes;
      if (logits === undefined || logits.type !== 'float32' || !(logits.data instanceof Float32Array)) throw new Error('layout: extract logits: expected float32 tensor');
      if (boxes === undefined || boxes.type !== 'float32' || !(boxes.data instanceof Float32Array)) throw new Error('layout: extract boxes: expected float32 tensor');
      const queries = logits.dims[1], classes = logits.dims[2];
      if (queries === undefined || classes === undefined) throw new RangeError('layout: original logits shape boundary');
      const all: Region[][] = [];
      for (const [index, [, width, height]] of pages.entries()) {
        const start = index * queries * classes, end = (index + 1) * queries * classes;
        if (end > logits.data.length || (index + 1) * queries * 4 > boxes.data.length) throw new RangeError('layout: original per-page output slice boundary');
        all.push(decodeLayout(logits.data.subarray(start, end), boxes.data.subarray(index * queries * 4, (index + 1) * queries * 4), queries, classes, width, height));
      }
      return all;
    } finally {
      input.dispose();
      if (outputs !== undefined) for (const output of Object.values(outputs)) output.dispose();
    }
  }

  async close(): Promise<void> {try {await this.session.release();} finally {await this.fp32?.release(); this.fp32 = null;}}
  async [Symbol.asyncDispose](): Promise<void> {await this.close();}
}
