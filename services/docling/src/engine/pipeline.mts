// docling-pdf 2.45.7 lib.rs Pipeline production owner (MIT).
// Original primary/pool, warm-up, buffered/streaming ordering and page budget.
import {DoclingDocument, type Node} from './document.mts';
import {ConfidenceReport, type PageConfidence} from './confidence.mts';
import {PdfPage} from './pdfium-backend/page.mts';
import {pageCount, forEachPage} from './pdfium-backend.mts';
import {stampPageNo, mergeContinuations, StreamAssembler} from './assembly.mts';
import {Completion, PdfError} from './error.mts';
import {ModelContext} from './model-context.mts';
import {TableFormer} from './tableformer.mts';
import {PictureClassifier, CodeFormula} from './enrich.mts';
import {Worker, type PageOut} from './pipeline/worker.mts';
import {SharedModelSlot} from './pipeline/slots.mts';
import {ImageOutput, EnrichmentOptions, intraThreads, pdfIntra, pdfWorkerCount, pdfLayoutBatch, tfIntra} from './pipeline/options.mts';
import {OcrEngine, OcrLang, OcrMode, scaleFromEnv, pictureScaleFromEnv, textlineOrientationFromEnv} from './ocr/types.mts';
import {positiveInteger} from './env.mts';
import {HeadingHierarchyOptions, apply as applyHierarchy, headingPages} from './heading-hierarchy.mts';
import {extractOutline} from './outline.mts';
import {glyphStyles} from './textparse.mts';
import {report as reportTiming} from './timing.mts';
import {createApplicationPatches, type ApplicationPatches} from '../patches/index.mts';
import {renderAhead, bufferedParallel, streamingParallel, type PageWalk, type ScheduleOptions} from './pipeline/scheduler.mts';
export {Completion, ImageOutput, EnrichmentOptions, OcrEngine, OcrLang, OcrMode, HeadingHierarchyOptions};
export type {PageOut} from './pipeline/worker.mts';
export interface Converted {document: DoclingDocument; completion: Completion;}
type Range = readonly [number, number] | null;
type Emit = (nodes: Node[], links: [string, string][]) => Promise<void> | void;
const validScale = (scale: number | null): number | null => scale !== null && Number.isFinite(Math.fround(scale)) && Math.fround(scale) > 0 ? Math.fround(scale) : null;

export class Pipeline {
  private primaryWorker: Worker | null = null;
  private pool: Worker[] = [];
  private readonly tables: SharedModelSlot<TableFormer>;
  private readonly classifier: SharedModelSlot<PictureClassifier>;
  private readonly codeFormula: SharedModelSlot<CodeFormula>;
  private readonly targetWorkers = pdfWorkerCount();
  private readonly parallelMin = positiveInteger('DOCLING_RS_PDF_PARALLEL_MIN') ?? 4;
  private disableTables = false;
  private disableMl = false;
  private skipRecognition = false;
  private forceOcr = false;
  private disableTextPanels = false;
  private enrichment = new EnrichmentOptions();
  private pageRange: Range = null;
  private language = OcrLang.fromEnv();
  private engine = OcrEngine.fromEnv();
  private tesseractLanguage: string | null = null;
  private ocrRenderScale = scaleFromEnv();
  private pictureRenderScale = pictureScaleFromEnv();
  private orient = textlineOrientationFromEnv();
  private mode = OcrMode.fromEnv();
  private images = new ImageOutput();
  private hierarchy = new HeadingHierarchyOptions();
  private progress: ((done: number, selected: number) => void) | null = null;
  private timeoutMs: number | null = null;
  private readonly operations = new Set<Promise<unknown>>();
  private closing: Promise<void> | null = null;
  private closed = false;
  private constructor(private readonly context: ModelContext | null, private readonly patches: ApplicationPatches) {
    this.tables = new SharedModelSlot(() => TableFormer.load(this.resources(), tfIntra()), cause => console.error(`docling-pdf: TableFormer: ${String(cause)}`));
    this.classifier = new SharedModelSlot(() => PictureClassifier.load(this.resources(), tfIntra()), cause => console.error(`docling-pdf: picture classifier: ${String(cause)}`));
    this.codeFormula = new SharedModelSlot(() => CodeFormula.load(this.resources(), tfIntra()), cause => console.error(`docling-pdf: CodeFormula: ${String(cause)}`));
  }
  static async new(context: ModelContext | null = null, patches = createApplicationPatches()): Promise<Pipeline> {return new Pipeline(context, patches);}
  private resources(): ModelContext {
    if (this.context === null) throw new PdfError('Pdfium', 'no selected model directory was configured for this pipeline');
    return this.context;
  }
  private loadedWorkers(): Worker[] {return this.primaryWorker === null ? [...this.pool] : [this.primaryWorker, ...this.pool];}
  private owned<Value>(operation: () => Promise<Value>): Promise<Value> {
    if (this.closed) return Promise.reject(new PdfError('Pdfium', 'pipeline is closed'));
    const promise = operation(); this.operations.add(promise);
    return promise.finally(() => {this.operations.delete(promise);});
  }
  documentTimeout(timeoutMs: number | null): this {this.timeoutMs = timeoutMs; return this;}
  setDocumentTimeout(timeoutMs: number | null): void {this.timeoutMs = timeoutMs;}
  private deadline(): number | null {return this.timeoutMs === null ? null : performance.now() + this.timeoutMs;}
  private completion(timedOut: boolean, done: number, selected: number): Completion {
    return timedOut && this.timeoutMs !== null ? Completion.timeout(done, selected, this.timeoutMs) : Completion.complete();
  }
  headingHierarchy(options: HeadingHierarchyOptions): this {this.hierarchy = options; return this;}
  setHeadingHierarchy(options: HeadingHierarchyOptions): void {this.hierarchy = options;}
  private async applyHeadingHierarchy(nodes: Node[], bytes: Uint8Array | null): Promise<void> {
    if (!this.hierarchy.enabled) return;
    const outline = bytes !== null && this.hierarchy.useBookmarks ? await extractOutline(bytes) : [];
    const styles = bytes !== null && this.hierarchy.useStyle ? await glyphStyles(bytes, headingPages(nodes)) : new Map();
    applyHierarchy(nodes, outline, styles, this.hierarchy);
  }
  setCancelFlag(flag: AbortSignal | null): void {this.patches.buffered.control.setCancelFlag(flag);}
  private checkCancelled(): void {
    try {this.patches.buffered.control.checkCancelled();}
    catch (cause) {throw new PdfError('Pdfium', 'conversion cancelled', {cause});}
  }
  setProgress(progress: ((done: number, selected: number) => void) | null): void {this.progress = progress;}
  pages(range: Range): this {this.pageRange = range; return this;}
  setPages(range: Range): void {this.pageRange = range;}
  private resolveRange(total: number): Range {
    if (this.pageRange === null) return null;
    const [first, last] = this.pageRange;
    if (first === 0 || last < first || !Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 0 || last < 0) throw new PdfError('Pdfium', `invalid page range ${first}-${last} (pages are 1-based, first <= last)`);
    if (first > total) throw new PdfError('Pdfium', `page range ${first}-${last} is outside the document (${total} page(s))`);
    return [first - 1, Math.min(last, total) - 1];
  }
  ocrLang(language: OcrLang | null): this {this.setOcrLang(language); return this;}
  setOcrLang(language: OcrLang | null): void {this.language = language ?? OcrLang.fromEnv(); for (const worker of this.loadedWorkers()) worker.setOcrLanguage(this.language);}
  ocrEngine(engine: OcrEngine | null): this {this.setOcrEngine(engine); return this;}
  setOcrEngine(engine: OcrEngine | null): void {this.engine = engine ?? OcrEngine.fromEnv(); for (const worker of this.loadedWorkers()) worker.setOcrEngine(this.engine);}
  tesseractLang(language: string | null): this {this.setTesseractLang(language); return this;}
  setTesseractLang(language: string | null): void {this.tesseractLanguage = language; for (const worker of this.loadedWorkers()) worker.setTesseractLanguage(language);}
  enrichments(options: EnrichmentOptions): this {this.enrichment = new EnrichmentOptions(options.pictureClassification, options.code, options.formula); return this;}
  noTableFormer(disable: boolean): this {this.disableTables = disable; return this;}
  noTextPanels(disable: boolean): this {this.disableTextPanels = disable; return this;}
  noOcr(disable: boolean): this {this.disableMl = disable; return this;}
  skipOcr(disable: boolean): this {this.skipRecognition = disable; return this;}
  forceFullPageOcr(force: boolean): this {this.forceOcr = force; return this;}
  ocrMode(mode: OcrMode | null): this {this.mode = mode ?? OcrMode.fromEnv(); return this;}
  setForceFullPageOcr(force: boolean): void {this.forceOcr = force; this.syncOcrConfig();}
  setOcrMode(mode: OcrMode | null): void {this.mode = mode ?? OcrMode.fromEnv(); this.syncOcrConfig();}
  setOcrScale(scale: number | null): void {this.ocrRenderScale = validScale(scale) ?? scaleFromEnv(); this.syncOcrConfig();}
  ocrScale(scale: number | null): this {this.ocrRenderScale = validScale(scale) ?? scaleFromEnv(); return this;}
  pictureOcrScale(scale: number | null): this {this.setPictureOcrScale(scale); return this;}
  setPictureOcrScale(scale: number | null): void {this.pictureRenderScale = validScale(scale) ?? pictureScaleFromEnv();}
  ocrTextlineOrientation(enabled: boolean): this {this.setOcrTextlineOrientation(enabled); return this;}
  setOcrTextlineOrientation(enabled: boolean | null): void {this.orient = enabled ?? textlineOrientationFromEnv(); this.syncOcrConfig();}
  private extractTextLayer(): boolean {return this.disableMl || !(this.forceOcr || OcrMode.forcesFullPage(this.mode));}
  private syncOcrConfig(): void {
    for (const worker of this.loadedWorkers()) {worker.forceFullPageOcr = this.forceOcr || OcrMode.forcesFullPage(this.mode); worker.ocrScale = this.ocrRenderScale; worker.setTextlineOrientation(this.orient);}
  }
  imagesScale(scale: number | null): this {this.setImages(new ImageOutput(scale, this.images.pageImages)); return this;}
  generatePageImages(enabled: boolean): this {this.setImages(new ImageOutput(this.images.scale, enabled)); return this;}
  setImages(images: ImageOutput): void {this.images = new ImageOutput(validScale(images.scale), images.pageImages); for (const worker of this.loadedWorkers()) worker.images = this.images;}
  private tablesSlot(): SharedModelSlot<TableFormer> | null {return this.disableTables || this.disableMl ? null : this.tables;}
  private async loadWorker(intra: number): Promise<Worker> {
    return Worker.load(this.context, {intra, tables: this.tablesSlot(), classifier: !this.disableMl && this.enrichment.pictureClassification ? this.classifier : null,
      codeFormula: !this.disableMl && (this.enrichment.code || this.enrichment.formula) ? this.codeFormula : null,
      enrich: new EnrichmentOptions(this.enrichment.pictureClassification, this.enrichment.code, this.enrichment.formula), noOcr: this.disableMl, skipOcr: this.skipRecognition, forceFullPageOcr: this.forceOcr || OcrMode.forcesFullPage(this.mode), noTextPanels: this.disableTextPanels,
      ocrLang: this.language, ocrEngine: this.engine, tesseractLang: this.tesseractLanguage, ocrScale: this.ocrRenderScale, textlineOrientation: this.orient, images: new ImageOutput(this.images.scale, this.images.pageImages)});
  }
  private async primary(): Promise<Worker> {return this.primaryWorker ??= await this.loadWorker(intraThreads());}
  private async ensurePoolFor(pages: number): Promise<void> {
    const wanted = Math.min(Math.max(pages, 2), this.targetWorkers), need = Math.max(0, wanted - this.pool.length);
    if (need === 0) return;
    // Join all loads even when one failed, then preserve original ordered
    // insertion/error selection and release unadopted successful sessions.
    const loaded = await Promise.allSettled(Array.from({length: need}, () => this.loadWorker(pdfIntra())));
    let failure: PromiseRejectedResult | null = null;
    for (const result of loaded) {
      if (failure !== null) {if (result.status === 'fulfilled') await result.value.close();}
      else if (result.status === 'fulfilled') this.pool.push(result.value);
      else failure = result;
    }
    if (failure !== null) throw failure.reason;
  }
  warmUp(): Promise<void> {return this.owned(async () => {await this.primary(); const tables = this.tablesSlot(); if (tables !== null) await tables.warmUp();});}
  warmUpAll(): Promise<void> {return this.owned(async () => {await this.warmUp(); if (this.targetWorkers >= 2) await this.ensurePoolFor(this.targetWorkers);});}
  private walk(bytes: Uint8Array, password: string | null, range: Range): PageWalk<PdfPage> {
    return deliver => forEachPage(bytes, password, !this.disableMl, this.extractTextLayer(), range, deliver);
  }
  private schedule(deadline: number | null, cancel: AbortSignal | null): ScheduleOptions {return {deadline, cancel, layoutBatch: pdfLayoutBatch()};}
  private appendPage(document: DoclingDocument, confidence: Map<number, PageConfidence>, index: number, output: PageOut): void {
    const [nodes, links, conf, image] = output; stampPageNo(nodes, index + 1);
    if (image !== null) document.pageImages.set(index + 1, image);
    for (const node of nodes) document.nodes.push(node); for (const link of links) document.links.push(link); confidence.set(index + 1, conf);
  }
  private async finishDocument(document: DoclingDocument, confidence: Map<number, PageConfidence>, bytes: Uint8Array | null): Promise<void> {
    mergeContinuations(document.nodes); await this.applyHeadingHierarchy(document.nodes, bytes); document.confidence = ConfidenceReport.fromPages(confidence);
  }
  convert(bytes: Uint8Array, password: string | null, name: string): Promise<DoclingDocument> {return this.convertOutcome(bytes, password, name).then(result => result.document);}
  convertOutcome(bytes: Uint8Array, password: string | null, name: string): Promise<Converted> {
    return this.owned(async () => {
      this.checkCancelled();
      const deadline = this.deadline(), pages = await pageCount(bytes, password), range = this.resolveRange(pages), selected = range === null ? pages : range[1] - range[0] + 1;
      const result = this.targetWorkers >= 2 && selected >= this.parallelMin ? await this.convertParallel(bytes, password, name, range, selected, deadline)
        : await this.convertSerial(bytes, password, name, range, selected, deadline);
      this.checkCancelled(); reportTiming();
      return {document: result.document, completion: this.completion(result.timedOut, result.done, selected)};
    });
  }
  private async convertSerial(bytes: Uint8Array, password: string | null, name: string, range: Range, selected: number, deadline: number | null): Promise<{document: DoclingDocument; done: number; timedOut: boolean}> {
    const document = new DoclingDocument(name), confidence = new Map<number, PageConfidence>(), progress = this.progress, cancel = this.patches.buffered.control.snapshot(), worker = await this.primary(); let done = 0;
    const timedOut = await renderAhead(this.walk(bytes, password, range), deadline, cancel, async (index, page) => {
      this.appendPage(document, confidence, index, await worker.process(index, page)); done++; progress?.(done, selected);
    });
    await this.finishDocument(document, confidence, bytes); return {document, done, timedOut};
  }
  private async convertParallel(bytes: Uint8Array, password: string | null, name: string, range: Range, selected: number, deadline: number | null): Promise<{document: DoclingDocument; done: number; timedOut: boolean}> {
    await this.ensurePoolFor(selected);
    const workers = this.pool; this.pool = [];
    try {
      const result = await bufferedParallel(this.walk(bytes, password, range), workers, selected, this.schedule(deadline, this.patches.buffered.control.snapshot()), this.progress);
      const document = new DoclingDocument(name), confidence = new Map<number, PageConfidence>();
      for (const [index, output] of result.pages) this.appendPage(document, confidence, index, output);
      await this.finishDocument(document, confidence, bytes); return {document, done: result.done, timedOut: result.timedOut};
    } finally {this.pool = workers;}
  }
  async convertStreaming(bytes: Uint8Array, password: string | null, name: string, emit: Emit): Promise<void> {await this.convertStreamingOutcome(bytes, password, name, emit);}
  convertStreamingOutcome(bytes: Uint8Array, password: string | null, _name: string, emit: Emit): Promise<Completion> {
    return this.owned(async () => {
      const deadline = this.deadline(), pages = await pageCount(bytes, password), range = this.resolveRange(pages), selected = range === null ? pages : range[1] - range[0] + 1;
      const assembler = new StreamAssembler(); let result: {done: number; timedOut: boolean};
      if (this.targetWorkers >= 2 && selected >= this.parallelMin) {
        await this.ensurePoolFor(selected); const workers = this.pool; this.pool = [];
        try {result = await streamingParallel(this.walk(bytes, password, range), workers, range?.[0] ?? 0, this.schedule(deadline, null), async (_index, [nodes, links]) => {await emit(assembler.push(nodes), links);});}
        finally {this.pool = workers;}
      } else {
        const worker = await this.primary(); let done = 0;
        const timedOut = await renderAhead(this.walk(bytes, password, range), deadline, null, async (index, page) => {const [nodes, links] = await worker.process(index, page); done++; await emit(assembler.push(nodes), links);});
        result = {done, timedOut};
      }
      await emit(assembler.finish(), []); reportTiming(); return this.completion(result.timedOut, result.done, selected);
    });
  }
  processPages(pages: PdfPage[], name: string): Promise<DoclingDocument> {
    return this.owned(async () => {
      const document = new DoclingDocument(name), confidence = new Map<number, PageConfidence>(), worker = await this.primary();
      for (const [index, page] of pages.entries()) this.appendPage(document, confidence, index, await worker.process(index, page));
      await this.finishDocument(document, confidence, null); return document;
    });
  }
  close(): Promise<void> {
    if (this.closing !== null) return this.closing;
    this.closed = true;
    this.closing = (async () => {
      await Promise.allSettled([...this.operations]);
      const workers = this.loadedWorkers(); this.primaryWorker = null; this.pool = [];
      const results = await Promise.allSettled([...workers.map(worker => worker.close()), this.tables.close(), this.classifier.close(), this.codeFormula.close()]);
      const failure = results.find(result => result.status === 'rejected'); if (failure?.status === 'rejected') throw failure.reason;
    })();
    return this.closing;
  }
}
