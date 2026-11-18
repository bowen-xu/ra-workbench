/** Complete docling-pdf/tableformer.rs model/session/owned-cache algorithm.
 * MIT © 2026 Artem Kustikov, vendor c54f796 / upstream a90192c.
 * Original shared pure logic is forwarded from tf-core, never reimplemented. */
import {existsSync} from 'node:fs';
import type {InferenceSession, Tensor} from 'onnxruntime-node';
import type {RgbImage} from '../image-preprocessing.mts';
import type {ModelContext} from './model-context.mts';
import type {Box4} from './document.mts';
import type {TextCell} from './pdfium-backend/page.mts';
import {
  argmax, BboxBook, buildTableCells, correct, mergeSpans, preprocessInput,
  tableRows, END, START, UCEL, MAX_STEPS, MAX_ROW_TAGS, SIDE, EMBED_DIM,
  type TableCell, type TableGrid,
} from './tf-core.mts';
import {intraThreads} from './pipeline/options.mts';
import {enabled, timed, timedAsync} from './timing.mts';
import {debugLog} from './env.mts';
import {resolvedPaths, warnMissingOnce} from './tableformer/paths.mts';
import {
  N_LAYERS, KV_HEADS, KV_HEAD_DIM, disposeCache, disposeEmpty, disposeEncode,
  disposeValues, floatData, take,
  type DecodeCache, type DecoderStyle, type EmptyCache, type EncodeOut,
} from './tableformer/state.mts';
import {cropRegion, page1024} from './tableformer/crop.mts';
export {resolvedPaths} from './tableformer/paths.mts';
export {page1024} from './tableformer/crop.mts';
type Runtime = typeof import('onnxruntime-node');
const message = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause);

export class TableFormer {
  private constructor(
    private readonly runtime: Runtime, private readonly encoder: InferenceSession,
    private readonly decoder: InferenceSession, private readonly bbox: InferenceSession,
    private readonly style: DecoderStyle, private readonly batched: boolean,
  ) {}

  static async load(context: ModelContext, intra = intraThreads()): Promise<TableFormer | null> {return this.loadWith(context, intra);}
  static async loadWith(context: ModelContext, intra: number): Promise<TableFormer | null> {
    const [encoderPath, decoderPath, bboxPath] = resolvedPaths(context);
    if (enabled()) console.error(`docling-pdf: tableformer decoder: ${decoderPath}`);
    if ([encoderPath, decoderPath, bboxPath].some(path => !existsSync(path))) {warnMissingOnce(encoderPath, decoderPath, bboxPath); return null;}
    const {runtime} = await import('../inference-runtime.mts');
    const build = async (path: string, memoryPattern: boolean, threads: number): Promise<InferenceSession> => {
      try {return await runtime.InferenceSession.create(path, {executionProviders: ['cpu'], intraOpNumThreads: threads, interOpNumThreads: 1, logSeverityLevel: 3, enableMemPattern: memoryPattern});}
      catch (cause) {throw new Error(`tableformer load ${path}: ${message(cause)}`, {cause});}
    };
    const results = await Promise.allSettled([build(encoderPath, true, intra), build(decoderPath, false, 1), build(bboxPath, false, intra)]);
    const encoder = results[0], decoder = results[1], bbox = results[2];
    if (encoder?.status !== 'fulfilled' || decoder?.status !== 'fulfilled' || bbox?.status !== 'fulfilled') {
      for (const result of results) if (result.status === 'fulfilled') await result.value.release();
      return null;
    }
    const has = (name: string): boolean => decoder.value.inputNames.includes(name);
    const style: DecoderStyle = has('cross_kt_0') ? 'KvHoisted' : has('cache_k') ? 'KvStacked' : 'Legacy';
    if (style === 'KvHoisted' && !encoder.value.outputNames.includes('cross_kt_0')) {
      console.error("docling-pdf: tableformer decoder needs per-layer cross tensors (cross_kt_*) the encoder doesn't emit — re-download or re-export the model set (scripts/install/export_tableformer.py); falling back to geometric tables");
      await Promise.all([encoder.value.release(), decoder.value.release(), bbox.value.release()]);
      return null;
    }
    const tag = decoder.value.inputMetadata.find(input => input.name === 'tag');
    const leading = tag?.isTensor ? tag.shape[0] : undefined;
    const batched = style === 'KvHoisted' && (typeof leading === 'string' || typeof leading === 'number' && leading < 0);
    if (enabled() && batched) console.error("docling-pdf: tableformer decoder batches a page's tables per step");
    return new TableFormer(runtime, encoder.value, decoder.value, bbox.value, style, batched);
  }

  private preprocess(image: RgbImage): Tensor {
    try {return new this.runtime.Tensor('float32', preprocessInput(image), [1, 3, SIDE, SIDE]);}
    catch (cause) {throw new Error(`tableformer: input: ${message(cause)}`, {cause});}
  }

  private async encode(image: RgbImage): Promise<EncodeOut> {
    const input = timed('tf.preprocess', () => this.preprocess(image));
    const kept: Tensor[] = [];
    let outputs: Map<string, Tensor> | undefined, complete = false;
    try {
      const result = await timedAsync('tf.encoder', async () => {
        try {return await this.encoder.run({image: input});}
        catch (cause) {throw new Error(`tableformer: encode: ${message(cause)}`, {cause});}
      });
      outputs = new Map(Object.entries(result));
      const perLayer: [string, Tensor][] = [];
      const grab = (name: string): Tensor => {const value = take(outputs!, name, `tableformer: encoder output ${name} missing`); kept.push(value); return value;};
      if (this.style === 'KvHoisted') {
        for (const prefix of ['cross_kt_', 'cross_v_']) for (let index = 0; ; index++) {
          const name = `${prefix}${index}`;
          if (!outputs.has(name)) break;
          perLayer.push([name, grab(name)]);
        }
      }
      const hoisted = this.style === 'KvHoisted';
      const encoded = {ck: hoisted ? null : grab('cross_k'), cv: hoisted ? null : grab('cross_v'), eo: grab('enc_out'), perLayer};
      if (hoisted && perLayer.length === 0) throw new Error('tableformer: encoder emitted no cross_kt_* outputs');
      complete = true; return encoded;
    } finally {
      input.dispose();
      if (outputs !== undefined) disposeValues(outputs.values());
      if (!complete) disposeValues(kept);
    }
  }

  private async decodeStep(tags: readonly bigint[], encoded: EncodeOut, cache: DecodeCache, empty: EmptyCache): Promise<[bigint, Float32Array]> {
    return timedAsync('tf.decode_step', () => this.decodeStepInner(tags, encoded, cache, empty));
  }

  private async decodeStepInner(tags: readonly bigint[], encoded: EncodeOut, cache: DecodeCache, empty: EmptyCache): Promise<[bigint, Float32Array]> {
    if (this.style === 'KvHoisted') {
      const last = tags.at(-1); if (last === undefined) throw new Error('decode starts from <start>');
      const [raws, hidden] = await this.stepKvHoisted([last], encoded.perLayer, cache, empty);
      const raw = raws[0]; if (raw === undefined) throw new Error('one decoder row');
      return [raw, hidden];
    }
    if (encoded.ck === null || encoded.cv === null) throw new Error('tableformer: stacked cross K/V missing');
    const kv = this.style === 'KvStacked';
    const last = tags.at(-1); if (last === undefined) throw new Error('decode starts from <start>');
    let tagTensor: Tensor;
    try {tagTensor = new this.runtime.Tensor('int64', BigInt64Array.from(kv ? [last] : tags), kv ? [1, 1] : [tags.length, 1]);}
    catch (cause) {throw new Error(`tableformer: ${kv ? 'tag' : 'tags'}: ${message(cause)}`, {cause});}
    let outputs: Map<string, Tensor> | undefined;
    try {
      const feeds: Record<string, Tensor> = {cross_k: encoded.ck, cross_v: encoded.cv};
      if (kv) {
        const v = cache.a !== null && cache.b !== null ? cache.b : empty[1];
        if (v === null) throw new Error('kv empty cache has both halves');
        feeds.tag = tagTensor; feeds.cache_k = cache.a !== null && cache.b !== null ? cache.a : empty[0]; feeds.cache_v = v;
      } else {feeds.tags = tagTensor; feeds.cache = cache.a ?? empty[0];}
      try {outputs = new Map(Object.entries(await this.decoder.run(feeds)));}
      catch (cause) {throw new Error(`tableformer: decode: ${message(cause)}`, {cause});}
      const raw = BigInt(argmax(floatData(outputs.get('logits'), 'logits')));
      const hidden = floatData(outputs.get('hidden'), 'hidden').slice();
      this.advanceCache(outputs, cache, kv);
      return [raw, hidden];
    } finally {tagTensor.dispose(); if (outputs !== undefined) disposeValues(outputs.values());}
  }

  private advanceCache(outputs: Map<string, Tensor>, cache: DecodeCache, kv: boolean): void {
    const aName = kv ? 'out_cache_k' : 'out_cache';
    const a = outputs.get(aName), b = kv ? outputs.get('out_cache_v') : null;
    if (a === undefined) throw new Error(kv ? 'tableformer: out_cache_k missing' : 'tableformer: decoder output out_cache missing');
    if (kv && b === undefined) throw new Error('tableformer: out_cache_v missing');
    outputs.delete(aName); if (kv) outputs.delete('out_cache_v');
    disposeCache(cache); cache.a = a; cache.b = b ?? null;
  }

  private async stepKvHoisted(tags: readonly bigint[], perLayer: readonly (readonly [string, Tensor])[], cache: DecodeCache, empty: EmptyCache): Promise<[bigint[], Float32Array]> {
    const rows = tags.length;
    let tag: Tensor;
    try {tag = new this.runtime.Tensor('int64', BigInt64Array.from(tags), [rows, 1]);}
    catch (cause) {throw new Error(`tableformer: tag: ${message(cause)}`, {cause});}
    let outputs: Map<string, Tensor> | undefined;
    try {
      const paired = cache.a !== null && cache.b !== null;
      const v = paired ? cache.b : empty[1];
      if (v === null) throw new Error('kv empty cache has both halves');
      const feeds: Record<string, Tensor> = {tag, cache_k: paired ? cache.a! : empty[0], cache_v: v};
      for (const [name, value] of perLayer) feeds[name] = value;
      try {outputs = new Map(Object.entries(await this.decoder.run(feeds)));}
      catch (cause) {throw new Error(`tableformer: decode: ${message(cause)}`, {cause});}
      const logits = floatData(outputs.get('logits'), 'logits'), vocab = Math.floor(logits.length / rows);
      if (vocab === 0) throw new RangeError('original chunks_exact vocab must be nonzero');
      const raws: bigint[] = [];
      for (let start = 0; start + vocab <= logits.length; start += vocab) raws.push(BigInt(argmax(logits.subarray(start, start + vocab))));
      const hidden = floatData(outputs.get('hidden'), 'hidden').slice();
      this.advanceCache(outputs, cache, true); return [raws, hidden];
    } finally {tag.dispose(); if (outputs !== undefined) disposeValues(outputs.values());}
  }

  private batchCross(encoded: readonly EncodeOut[]): [string, Tensor][] {
    const first = encoded[0]; if (first === undefined) throw new RangeError('original first encoded table');
    const output: [string, Tensor][] = [];
    try {
      for (const [index, [name]] of first.perLayer.entries()) {
        const arrays: Float32Array[] = [], dims = [encoded.length, 0, 0, 0];
        let length = 0;
        for (const value of encoded) {
          const tensor = value.perLayer[index]?.[1];
          const data = floatData(tensor, name);
          if (tensor === undefined || tensor.dims.length !== 4 || tensor.dims[0] !== 1) throw new Error(`tableformer: ${name}: unexpected shape [${tensor?.dims.join(', ')}]`);
          dims[1] = tensor.dims[1]!; dims[2] = tensor.dims[2]!; dims[3] = tensor.dims[3]!;
          arrays.push(data); length += data.length;
        }
        const joined = new Float32Array(length); let offset = 0;
        for (const data of arrays) {joined.set(data, offset); offset += data.length;}
        try {output.push([name, new this.runtime.Tensor('float32', joined, dims)]);}
        catch (cause) {throw new Error(`tableformer: ${name}: ${message(cause)}`, {cause});}
      }
      return output;
    } catch (cause) {disposeValues(output.map(([, tensor]) => tensor)); throw cause;}
  }

  private emptyCache(rows: number): EmptyCache {
    try {
      if (this.style !== 'Legacy') {
        const make = (): Tensor => new this.runtime.Tensor('float32', new Float32Array(0), [N_LAYERS, rows, KV_HEADS, 0, KV_HEAD_DIM]);
        return [make(), make()];
      }
      return [new this.runtime.Tensor('float32', new Float32Array(0), [N_LAYERS, 0, 1, EMBED_DIM]), null];
    } catch (cause) {throw new Error(`tableformer: empty ${this.style === 'Legacy' ? '' : 'kv '}cache: ${message(cause)}`, {cause});}
  }

  private async decodeBatch(encoded: readonly EncodeOut[]): Promise<BboxBook[]> {
    const batch = encoded.length, cross = this.batchCross(encoded);
    const books = Array.from({length: batch}, () => BboxBook.new()), active = Array<boolean>(batch).fill(true), last = Array<bigint>(batch).fill(START);
    const cache: DecodeCache = {a: null, b: null}, empty = this.emptyCache(batch);
    try {
      await timedAsync('tf.decode_loop', async () => {
        for (let step = 0; step < MAX_STEPS; step++) {
          if (!active.some(value => value)) break;
          const [raws, hidden] = await timedAsync('tf.decode_step', () => this.stepKvHoisted(last, cross, cache, empty));
          for (let table = 0; table < batch; table++) {
            if (!active[table]) continue;
            const book = books[table], raw = raws[table];
            if (book === undefined || raw === undefined || (table + 1) * EMBED_DIM > hidden.length) throw new RangeError('original batched hidden/row boundary');
            if (book.step(raw, hidden.subarray(table * EMBED_DIM, (table + 1) * EMBED_DIM))) {
              const tag = book.tags.at(-1); if (tag === undefined) throw new Error('step pushed a tag'); last[table] = tag;
            } else {active[table] = false; last[table] = END;}
          }
        }
      });
      return books;
    } finally {disposeValues(cross.map(([, tensor]) => tensor)); disposeCache(cache); disposeEmpty(empty);}
  }

  async predictOtsl(image: RgbImage): Promise<bigint[]> {
    const encoded = await this.encode(image), tags = [START], output: bigint[] = [];
    let previousUp = false;
    const cache: DecodeCache = {a: null, b: null}, empty = this.emptyCache(1);
    try {
      while (output.length < MAX_STEPS) {
        const [raw] = await this.decodeStep(tags, encoded, cache, empty), tag = correct(raw, previousUp);
        if (tag === END) break;
        output.push(tag); tags.push(tag); previousUp = tag === UCEL;
      }
      return output;
    } finally {disposeEncode(encoded); disposeCache(cache); disposeEmpty(empty);}
  }

  async predictTableStructure(image: RgbImage): Promise<TableCell[]> {
    const encoded = await this.encode(image), book = BboxBook.new();
    const cache: DecodeCache = {a: null, b: null}, empty = this.emptyCache(1);
    try {
      await timedAsync('tf.decode_loop', async () => {
        while (book.otsl.length < MAX_STEPS) {
          const [raw, hidden] = await this.decodeStep(book.tags, encoded, cache, empty);
          if (!book.step(raw, hidden)) break;
        }
      });
      return await this.finishTable(book, encoded.eo);
    } finally {disposeEncode(encoded); disposeCache(cache); disposeEmpty(empty);}
  }

  private async finishTable(book: BboxBook, encodedOutput: Tensor): Promise<TableCell[]> {
    if (book.runaway()) {debugLog(`docling-pdf: tableformer: no row break in ${MAX_ROW_TAGS} tags; geometric table fallback`); return [];}
    if (book.n === 0) return [];
    let hidden: Tensor;
    try {hidden = new this.runtime.Tensor('float32', Float32Array.from(book.hiddens), [book.n, EMBED_DIM]); book.hiddens = [];}
    catch (cause) {throw new Error(`tableformer: tag_h: ${message(cause)}`, {cause});}
    let result: InferenceSession.ReturnType | undefined;
    try {
      result = await timedAsync('tf.bbox', async () => {
        try {return await this.bbox.run({enc_out: encodedOutput, tag_h: hidden});}
        catch (cause) {throw new Error(`tableformer: bbox: ${message(cause)}`, {cause});}
      });
      const raw = floatData(result.boxes, 'boxes'), boxes: Box4[] = [];
      for (let index = 0; index + 4 <= raw.length; index += 4) boxes.push([raw[index]!, raw[index + 1]!, raw[index + 2]!, raw[index + 3]!]);
      const logits = floatData(result.classes, 'classes'), classes: bigint[] = [];
      for (let index = 0; index + 3 <= logits.length; index += 3) classes.push(BigInt(argmax(logits.subarray(index, index + 3))));
      const [merged, mergedClasses] = mergeSpans(boxes, classes, book.merge);
      return buildTableCells(book.otsl, merged, mergedClasses);
    } finally {hidden.dispose(); if (result !== undefined) disposeValues(Object.values(result));}
  }

  static page1024(image: RgbImage): RgbImage {return page1024(image);}
  async predictTableRows(image: RgbImage, region: Box4, words: readonly TextCell[]): Promise<TableGrid | null> {
    const frame = TableFormer.page1024(image);
    return this.predictTableRowsOn(image.height, frame, region, words);
  }
  async predictTableRowsOn(pageHeight: number, frame: RgbImage, region: Box4, words: readonly TextCell[]): Promise<TableGrid | null> {
    const crop = cropRegion(pageHeight, frame, region); if (crop === null) return null;
    let cells: TableCell[];
    try {cells = await timedAsync('tableformer.structure', () => this.predictTableStructure(crop));}
    catch {return null;}
    return cells.length === 0 ? null : tableRows(cells, region, words);
  }

  async predictTablesOn(pageHeight: number, frame: RgbImage, regions: readonly Box4[], words: readonly TextCell[]): Promise<(TableGrid | null)[]> {
    const output = Array<TableGrid | null>(regions.length).fill(null), crops: [number, RgbImage][] = [];
    for (const [index, region] of regions.entries()) {const crop = cropRegion(pageHeight, frame, region); if (crop !== null) crops.push([index, crop]);}
    if (this.batched && crops.length > 1) {
      try {
        const cells = await timedAsync('tableformer.structure', () => this.predictStructuresBatched(crops.map(([, crop]) => crop)));
        for (const [position, [index]] of crops.entries()) {
          const structure = cells[position], region = regions[index];
          if (structure === undefined || region === undefined) throw new RangeError('original batched table result');
          if (structure.length !== 0) output[index] = tableRows(structure, region, words);
        }
        return output;
      } catch (cause) {debugLog(`docling-pdf: tableformer batched decode failed (${message(cause)}); decoding tables one by one`);}
    }
    for (const [index, crop] of crops) {
      let cells: TableCell[];
      try {cells = await timedAsync('tableformer.structure', () => this.predictTableStructure(crop));} catch {continue;}
      const region = regions[index]; if (region === undefined) throw new RangeError('original table region');
      if (cells.length !== 0) output[index] = tableRows(cells, region, words);
    }
    return output;
  }

  private async predictStructuresBatched(crops: Iterable<RgbImage>): Promise<TableCell[][]> {
    const encoded: EncodeOut[] = [];
    try {
      for (const crop of crops) encoded.push(await this.encode(crop));
      const books = await this.decodeBatch(encoded), output: TableCell[][] = [];
      for (const [index, book] of books.entries()) {
        const table = encoded[index]; if (table === undefined) throw new RangeError('original encoded table');
        output.push(await this.finishTable(book, table.eo));
      }
      return output;
    } finally {for (const table of encoded) disposeEncode(table);}
  }

  async close(): Promise<void> {await Promise.all([this.encoder.release(), this.decoder.release(), this.bbox.release()]);}
  async [Symbol.asyncDispose](): Promise<void> {await this.close();}
}
