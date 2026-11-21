// Complete original enrich.rs model stages (MIT, Artem Kustikov).
// Tokenizer dependency installation and model-output parity are deferred to the
// centralized repair pass; this source never downloads a model or tokenizer.
import {existsSync} from 'node:fs';
import {readFile, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import type {InferenceSession, Tensor} from 'onnxruntime-node';
import {Tokenizer} from '@huggingface/tokenizers';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {runtime} from '../inference-runtime.mts';
import type {RgbImage} from '../image-preprocessing.mts';
import type {PictureClass} from './document.mts';
import {ModelContext} from './model-context.mts';
import {resizeTriangle} from './imageops.mts';
import {encodeRgbPng} from './image-codec.mts';
import {flag, nonempty} from './env.mts';
import {floatOutput, requiredOutput, floatCompare} from './enrich/tensor.mts';
import {TILE, IMAGE_SEQ_LEN, imagePrompt, preprocessIdefics3, postProcess} from './enrich/preprocess.mts';
export {extractCodeLanguage} from './enrich/preprocess.mts';
const f = Math.fround;
export const CLASSIFIER_SCALE = 2, CODE_FORMULA_SCALE = f(1.67), CODE_FORMULA_EXPANSION = f(0.18);
export const PICTURE_CLASSES = ['logo', 'photograph', 'icon', 'engineering_drawing', 'line_chart', 'bar_chart', 'other', 'table', 'flow_chart', 'screenshot_from_computer', 'signature', 'screenshot_from_manual', 'geographical_map', 'pie_chart', 'page_thumbnail', 'stamp', 'music', 'calendar', 'qr_code', 'bar_code', 'full_page_image', 'scatter_plot', 'chemistry_structure', 'topographical_map', 'crossword_puzzle', 'box_plot'];
const SIDE = 224, MEAN = [0.485, 0.456, 0.406].map(f), STD = [0.47853944, 0.4732864, 0.47434163].map(f);
function graph(context: ModelContext, name: string, key?: string): string {
  if (key !== undefined && nonempty(key) !== null) return context.path(name + '.onnx', key);
  const int8 = context.path(name + '_int8.onnx'); return !flag('DOCLING_RS_FP32') && existsSync(int8) ? int8 : context.path(name + '.onnx');
}
export class PictureClassifier {
  private constructor(private readonly session: InferenceSession) {}
  static async load(context: ModelContext, intra: number): Promise<PictureClassifier | null> {
    const path = graph(context, 'picture_classifier', 'DOCLING_PICTURE_CLASSIFIER_ONNX');
    if (!existsSync(path)) {console.error(`docling-pdf: picture classifier model not found (${path}); picture classification skipped. Run scripts/install/download_dependencies.sh.`); return null;}
    try {return new PictureClassifier(await context.session(path, undefined, intra));}
    catch (cause) {console.error(`docling-pdf: picture classifier load ${path}: ${String(cause)}`); return null;}
  }
  async classify(crop: RgbImage): Promise<PictureClass[]> {
    const resized = resizeTriangle(crop, SIDE, SIDE), n = SIDE * SIDE, data = new Float32Array(3 * n);
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) data[c * n + i] = f(f(f(resized.data[i * 3 + c]! / 255) - MEAN[c]!) / STD[c]!);
    let out: InferenceSession.ReturnType;
    try {out = await this.session.run({input: new runtime.Tensor('float32', data, [1, 3, SIDE, SIDE])});}
    catch (cause) {throw new Error(`picture classifier: inference: ${String(cause)}`, {cause});}
    const logits = floatOutput(out, this.session.outputNames[0]!, 'picture classifier: output');
    let max = -Infinity; for (const value of logits) if (!Number.isNaN(value)) max = Math.max(max, value);
    const exponents = Float32Array.from(logits, value => f(Math.exp(f(value - max)))); let sum = 0;
    for (const value of exponents) sum = f(sum + value);
    return Array.from(exponents, (value, i) => ({className: PICTURE_CLASSES[i] ?? 'other', confidence: f(value / sum)})).sort((a, b) => floatCompare(b.confidence, a.confidence));
  }
  async close(): Promise<void> {await this.session.release();}
}
const IMAGE_TOKEN_ID = 100270n, EOS_ID = 100338n, MODEL_MAX_LEN = 8192, HIDDEN = 576, N_LAYERS = 30, N_KV = 3, HEAD_DIM = 64;
let debugCropIndex = 0;
export type CodeFormulaKind = 'code' | 'formula';
export class CodeFormula {
  private constructor(private readonly vision: InferenceSession, private readonly embed: InferenceSession,
    private readonly decoder: InferenceSession, private readonly tokenizer: Tokenizer) {}
  static async load(context: ModelContext, intra: number): Promise<CodeFormula | null> {
    const directory = nonempty('DOCLING_CODE_FORMULA_DIR') ?? context.path('code_formula');
    const child = (name: string): string => {
      const int8 = resolve(directory, name + '_int8.onnx'); return !flag('DOCLING_RS_FP32') && existsSync(int8) ? int8 : resolve(directory, name + '.onnx');
    };
    const paths = ['vision', 'embed', 'decoder_kv'].map(child);
    for (const path of paths) if (!existsSync(path)) {console.error(`docling-pdf: CodeFormula model not found (${path}); code/formula enrichment skipped. Run scripts/install/download_dependencies.sh.`); return null;}
    const sessions: InferenceSession[] = [];
    try {
      const json = decodeJsonValue(await readFile(resolve(directory, 'tokenizer.json')));
      if (json === null || typeof json !== 'object' || Array.isArray(json)) throw new Error('code-formula: tokenizer requires an object');
      const tokenizer = new Tokenizer(json, {clean_up_tokenization_spaces: false});
      for (const path of paths) sessions.push(await context.session(path, undefined, intra));
      return new CodeFormula(sessions[0]!, sessions[1]!, sessions[2]!, tokenizer);
    } catch (cause) {await Promise.allSettled(sessions.map(session => session.release())); console.error(`docling-pdf: CodeFormula load: ${String(cause)}`); return null;}
  }
  private async embedIds(ids: readonly bigint[]): Promise<Float32Array> {
    const out = await this.embed.run({input_ids: new runtime.Tensor('int64', BigInt64Array.from(ids), [1, ids.length])});
    return floatOutput(out, 'inputs_embeds', 'code-formula: embed output').slice();
  }
  async predict(crop: RgbImage, kind: CodeFormulaKind): Promise<string> {
    const dump = nonempty('DOCLING_RS_ENRICH_DEBUG');
    if (dump !== null) {const index = debugCropIndex++; try {await writeFile(resolve(dump, `rs_crop_${index}.png`), encodeRgbPng(crop));} catch { /* Original optional debug save ignores errors. */ }}
    const [tiles, rows, columns] = preprocessIdefics3(crop), nTiles = tiles.length / (3 * TILE * TILE);
    const vision = await this.vision.run({pixel_values: new runtime.Tensor('float32', tiles, [nTiles, 3, TILE, TILE])});
    const features = floatOutput(vision, 'image_features', 'code-formula: vision output').slice();
    const prompt = `<|start_of_role|>user:${imagePrompt(rows, columns)}<${kind}><end_of_utterance>\nassistant:`;
    const ids = this.tokenizer.encode(prompt, {add_special_tokens: false}).ids.map(BigInt), seq = ids.length;
    const embeddings = await this.embedIds(ids), positionsOfImages = ids.flatMap((id: bigint, i: number) => id === IMAGE_TOKEN_ID ? [i] : []);
    if (positionsOfImages.length !== nTiles * IMAGE_SEQ_LEN) throw new Error(`code-formula: ${positionsOfImages.length} image tokens for ${nTiles} tiles`);
    positionsOfImages.forEach((position: number, i: number) => embeddings.set(features.subarray(i * HIDDEN, (i + 1) * HIDDEN), position * HIDDEN));
    const empty = (): Tensor => new runtime.Tensor('float32', new Float32Array(), [N_LAYERS, 1, N_KV, 0, HEAD_DIM]);
    let cache: [Tensor, Tensor] | null = null, pastLength = 0, positions = Array.from({length: seq}, (_, i) => BigInt(i));
    let input = embeddings, inputSeq = seq; const outputIds: number[] = [];
    for (let step = 0; step < Math.max(0, MODEL_MAX_LEN - seq); step++) {
      const out: InferenceSession.ReturnType = await this.decoder.run({inputs_embeds: new runtime.Tensor('float32', input, [1, inputSeq, HIDDEN]),
        position_ids: new runtime.Tensor('int64', BigInt64Array.from(positions), [1, positions.length]), past_k: cache?.[0] ?? empty(), past_v: cache?.[1] ?? empty()});
      const logits = floatOutput(out, 'logits', 'code-formula: logits');
      let best = -1;
      for (let i = 0; i < logits.length; i++) if (best < 0 || floatCompare(logits[i]!, logits[best]!) >= 0) best = i;
      const next = best < 0 ? EOS_ID : BigInt(best);
      // Session-produced KV tensors are forwarded as owners, never copied.
      cache = [requiredOutput(out, 'new_k'), requiredOutput(out, 'new_v')]; pastLength += inputSeq;
      if (next === EOS_ID) break;
      outputIds.push(Number(next)); input = await this.embedIds([next]); inputSeq = 1; positions = [BigInt(pastLength)];
    }
    return postProcess(outputIds.length ? this.tokenizer.decode(outputIds, {skip_special_tokens: false, clean_up_tokenization_spaces: false}) : '');
  }
  async close(): Promise<void> {
    const settled = await Promise.allSettled([this.vision.release(), this.embed.release(), this.decoder.release()]);
    const failure = settled.find(result => result.status === 'rejected'); if (failure?.status === 'rejected') throw failure.reason;
  }
}
