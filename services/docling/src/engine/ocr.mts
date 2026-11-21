// Original docling-pdf 2.45.7 ocr.rs model owner (MIT, Artem Kustikov).
// Pure CTC, crop and width batching retain their single ocr-prep producer.
import {existsSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import type {InferenceSession} from 'onnxruntime-node';
import {runtime} from '../inference-runtime.mts';
import type {RgbImage} from '../image-preprocessing.mts';
import type {Region} from './layout/types.mts';
import type {TextCell} from './pdfium-backend/page.mts';
import type {DetBox} from './ocr-det.mts';
import {ModelContext} from './model-context.mts';
import {TextlineCls} from './ocr-cls.mts';
import {OcrLang} from './ocr/types.mts';
import {positiveInteger} from './env.mts';
import {rotate180} from './imageops.mts';
import {timed, timedAsync} from './timing.mts';
import {f32 as f} from './document/f32.mts';
import {REC_HEIGHT, dictChars, decodeRowScored, widthBatches, batchInput, textScore,
  prepLine, regionLineCropsDet, prepRegionLines, prepRegionLinesDet, prepTableWords,
  prepTableWordsDet, type PrepLine, type LineBox} from './ocr-prep.mts';
export {OcrLang, OcrEngine, OcrMode} from './ocr/types.mts';
export type Recognized = [string, number];
type ClsState = {kind: 'unloaded'} | {kind: 'missing'} | {kind: 'ready'; model: TextlineCls};
let classifierWarned = false;

export function resolveRecPair(context: ModelContext, language: OcrLang): [string, string] {
  const chinese = ['ocr_rec.onnx', 'ppocr_keys_v1.txt'] as const;
  const english = ['ocr_rec_en.onnx', 'en_dict.txt'] as const;
  const v6 = ['ocr_rec_v6.onnx', 'ocr_rec_v6_dict.txt'] as const;
  const pair = (names: readonly [string, string]): [string, string] => [context.path(names[0]), context.path(names[1])];
  const available = (paths: readonly string[]): boolean => paths.every(path => existsSync(path));
  let selected = available(pair(v6)) ? pair(v6) : pair(language === 'ch' ? chinese : english);
  if (language !== 'ch' && !available(selected) && available(pair(chinese))) {
    console.error(`docling-pdf: English OCR model not found (${selected[0]}); falling back to the multilingual ch_ model — expect weak Latin word spacing. Fetch it with scripts/install/download_dependencies.sh`);
    selected = pair(chinese);
  }
  return [process.env.DOCLING_OCR_REC_ONNX?.trim() ? context.path(selected[0], 'DOCLING_OCR_REC_ONNX') : selected[0],
    process.env.DOCLING_OCR_DICT?.trim() ? context.path(selected[1], 'DOCLING_OCR_DICT') : selected[1]];
}

async function recognizeBatch(session: InferenceSession, chars: readonly string[], width: number,
  chunk: readonly number[], lines: readonly PrepLine[]): Promise<Recognized[]> {
  const input = new runtime.Tensor('float32', batchInput(width, chunk, lines), [chunk.length, 3, REC_HEIGHT, width]);
  let outputs: InferenceSession.ReturnType;
  try {outputs = await session.run({x: input});}
  catch (cause) {throw new Error(`ocr: rec inference: ${String(cause)}`, {cause});}
  const output = outputs[session.outputNames[0]!];
  if (output === undefined || output.type !== 'float32' || !(output.data instanceof Float32Array)) throw new Error('ocr: extract rec: expected f32 tensor');
  const timesteps = output.dims[1]!, classes = output.dims[2]!;
  const values = output.data as Float32Array;
  return chunk.map((_, i) => decodeRowScored(chars, values.subarray(i * timesteps * classes, (i + 1) * timesteps * classes), classes));
}

export class OcrModel {
  private orient = false;
  private classifier: ClsState = {kind: 'unloaded'};
  private constructor(private readonly context: ModelContext, private readonly recs: InferenceSession[], private readonly chars: string[]) {}
  static async load(context: ModelContext, language: OcrLang, requestedLanes: number): Promise<OcrModel> {
    const [model, dictionary] = resolveRecPair(context, language);
    const lanes = Math.max(1, Math.min(8, positiveInteger('DOCLING_RS_OCR_SESSIONS') ?? requestedLanes));
    const opened = await Promise.allSettled(Array.from({length: lanes}, () => context.session(model, undefined, 1)));
    const sessions: InferenceSession[] = [];
    let failure: unknown;
    for (const result of opened) if (result.status === 'fulfilled') sessions.push(result.value); else failure ??= result.reason;
    try {
      if (failure !== undefined) throw failure;
      const text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(await readFile(dictionary));
      return new OcrModel(context, sessions, dictChars(text));
    } catch (cause) {
      await Promise.allSettled(sessions.map(session => session.release()));
      throw new Error(`ocr: load ${model} / read dict ${dictionary}: ${String(cause)}`, {cause});
    }
  }
  setTextlineOrientation(enabled: boolean): void {this.orient = enabled;}
  private async cls(): Promise<TextlineCls | null> {
    if (this.classifier.kind === 'unloaded') {
      try {this.classifier = {kind: 'ready', model: await TextlineCls.load(this.context)};}
      catch (cause) {
        if (!classifierWarned) {classifierWarned = true; console.error(`warning: ${String(cause)}; text lines are cropped and turned upright but not checked for 180° (run scripts/install/download_dependencies.sh)`);}
        this.classifier = {kind: 'missing'};
      }
    }
    return this.classifier.kind === 'ready' ? this.classifier.model : null;
  }
  private async orientedLines(image: RgbImage, regions: readonly Region[], scale: number, detected: readonly DetBox[]): Promise<[LineBox[], PrepLine[]]> {
    const [boxes, sources] = regionLineCropsDet(image, regions, scale, detected);
    const cropIndices = sources.flatMap((source, i) => source.kind === 'crop' ? [i] : []);
    if (cropIndices.length) {
      const cls = await this.cls();
      if (cls !== null) {
        const crops = cropIndices.map(i => {const source = sources[i]!; if (source.kind !== 'crop') throw new Error('filtered to crops'); return source.image;});
        const flips = await timedAsync('ocr.cls', () => cls.upsideDown(crops));
        cropIndices.forEach((index, i) => {const source = sources[index]!; if (flips[i] && source.kind === 'crop') source.image = rotate180(source.image);});
      }
    }
    const outputBoxes: LineBox[] = [], lines: PrepLine[] = [];
    sources.forEach((source, i) => {
      const line = source.kind === 'crop' ? prepLine(source.image) : source.line;
      if (line !== null) {outputBoxes.push(boxes[i]!); lines.push(line);}
    });
    return [outputBoxes, lines];
  }
  async recognizeAll(lines: readonly PrepLine[]): Promise<[number, Recognized][]> {
    const batches = widthBatches(lines), lanes = Math.max(1, Math.min(this.recs.length, batches.length));
    const results: (Recognized[] | undefined)[] = Array.from({length: batches.length});
    // A lane owns one session; all lanes finish before any failure is returned.
    const settled = await Promise.allSettled(Array.from({length: lanes}, async (_, lane) => {
      for (let i = lane; i < batches.length; i += lanes) {
        const [width, chunk] = batches[i]!;
        results[i] = await recognizeBatch(this.recs[lane]!, this.chars, width, chunk, lines);
      }
    }));
    const failure = settled.find(result => result.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
    return batches.flatMap(([, chunk], batch) => {
      const recognized = results[batch];
      if (recognized === undefined) throw new Error('every batch is assigned a lane');
      return chunk.map((index, item): [number, Recognized] => [index, recognized[item]!]);
    });
  }
  async scoreLines(lines: readonly PrepLine[]): Promise<[number, number]> {
    let weighted = 0, chars = 0;
    for (const [, [text, confidence]] of await this.recognizeAll(lines)) {
      const n = Array.from(text.trim()).length; weighted = f(weighted + f(confidence * f(n))); chars += n;
    }
    return [weighted, chars];
  }
  async ocrPageWith(image: RgbImage, regions: readonly Region[], scale: number, detected: readonly DetBox[] | null): Promise<[TextCell, number][]> {
    const [boxes, lines] = detected !== null && this.orient ? await this.orientedLines(image, regions, scale, detected)
      : timed('ocr.prep', () => detected === null ? prepRegionLines(image, regions, scale) : prepRegionLinesDet(image, regions, scale, detected));
    const texts: Recognized[] = lines.map(() => ['', 0]);
    await timedAsync('ocr.rec', async () => {for (const [index, text] of await this.recognizeAll(lines)) texts[index] = text;});
    return collectCells(boxes, texts);
  }
  async ocrTableWords(image: RgbImage, regions: readonly Region[], scale: number, detected: readonly DetBox[] | null): Promise<[TextCell, number][]> {
    const [boxes, lines] = detected === null ? prepTableWords(image, regions, scale) : prepTableWordsDet(image, regions, scale, detected);
    const texts: Recognized[] = lines.map(() => ['', 0]);
    for (const [index, text] of await this.recognizeAll(lines)) texts[index] = text;
    return collectCells(boxes, texts);
  }
  async close(): Promise<void> {
    const releases = this.recs.map(session => session.release());
    if (this.classifier.kind === 'ready') releases.push(this.classifier.model.close());
    const settled = await Promise.allSettled(releases);
    const failure = settled.find(result => result.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
  }
}
function collectCells(boxes: readonly LineBox[], texts: readonly Recognized[]): [TextCell, number][] {
  const minimum = textScore(), cells: [TextCell, number][] = [];
  boxes.forEach(([l, t, r, b], i) => {
    const value = texts[i]; if (value === undefined) return;
    const [raw, confidence] = value, text = raw.trim();
    if (text && confidence >= minimum) cells.push([{text, l, t, r, b}, confidence]);
  });
  return cells;
}
