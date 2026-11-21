/** Original ocr_det.rs ml session owner, adapted to official Node CPU ORT (MIT). */
import {existsSync} from 'node:fs';
import type {InferenceSession} from 'onnxruntime-node';
import type {RgbImage} from '../../image-preprocessing.mts';
import type {ModelContext} from '../model-context.mts';
import {timed, timedAsync} from '../timing.mts';
import {prepDetInput} from './preprocess.mts';
import {dbBoxes} from './postprocess.mts';
import type {DetBox} from './types.mts';

export function resolveDetPath(context: ModelContext): string {
  return context.path('ocr_det.onnx', 'DOCLING_OCR_DET_ONNX');
}
const message = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause);

export class DetModel {
  private constructor(private readonly session: InferenceSession) {}

  static async load(context: ModelContext, intra: number): Promise<DetModel> {
    const path = resolveDetPath(context);
    if (!existsSync(path)) throw new Error(`text detection model not found at ${path}`);
    try {return new DetModel(await context.session('ocr_det.onnx', 'DOCLING_OCR_DET_ONNX', Math.max(intra, 1)));}
    catch (cause) {throw new Error(`ocr-det: load ${path}: ${message(cause)}`, {cause});}
  }

  async detect(image: RgbImage): Promise<DetBox[]> {
    const prepared = timed('ocr.det.prep', () => prepDetInput(image));
    if (prepared === null) return [];
    const [data, width, height] = prepared;
    const {runtime} = await import('../../inference-runtime.mts');
    let input: InstanceType<typeof runtime.Tensor>;
    try {input = new runtime.Tensor('float32', data, [1, 3, height, width]);}
    catch (cause) {throw new Error(`ocr-det: input: ${message(cause)}`, {cause});}
    let outputs: InferenceSession.ReturnType | undefined;
    try {
      const inputName = this.session.inputNames[0];
      if (inputName === undefined) throw new Error('ocr-det: input: model has no input');
      outputs = await timedAsync('ocr.det.net', async () => {
        try {return await this.session.run({[inputName]: input});}
        catch (cause) {throw new Error(`ocr-det: run: ${message(cause)}`, {cause});}
      });
      const outputName = this.session.outputNames[0], output = outputName === undefined ? undefined : outputs[outputName];
      if (output === undefined || output.type !== 'float32' || !(output.data instanceof Float32Array)) {
        throw new Error('ocr-det: output: expected f32 tensor');
      }
      const dims = output.dims, ph = dims[2], pw = dims[3];
      if (dims.length !== 4 || ph === undefined || pw === undefined) throw new Error(`ocr-det: unexpected output shape [${dims.join(', ')}]`);
      return timed('ocr.det.post', () => dbBoxes(output.data as Float32Array, pw, ph, image.width, image.height));
    } finally {
      input.dispose();
      if (outputs !== undefined) for (const output of Object.values(outputs)) output.dispose();
    }
  }

  async close(): Promise<void> {await this.session.release();}
  async [Symbol.asyncDispose](): Promise<void> {await this.close();}
}
