// docling-pdf 2.45.7 lib.rs Worker/Recognizer production owner (MIT).
import type {Node, PictureImage} from '../document.mts';
import type {PageConfidence} from '../confidence.mts';
import {ModelContext} from '../model-context.mts';
import {LayoutModel} from '../layout.mts';
import type {Region} from '../layout/types.mts';
import {PdfPage, type TextCell} from '../pdfium-backend/page.mts';
import {OcrModel} from '../ocr.mts';
import {OcrEngine, OcrLang} from '../ocr/types.mts';
import {TesseractOcr, TesseractOptions} from '../tesseract.mts';
import {DetModel, type DetBox} from '../ocr-det.mts';
import {TableFormer} from '../tableformer.mts';
import type {PictureClassifier, CodeFormula} from '../enrich.mts';
import type {SharedModelSlot} from './slots.mts';
import {ImageOutput, EnrichmentOptions, layoutSrc} from './options.mts';
import {ocrInput, pageOcrScale} from './ocr-input.mts';
import type {Staged, PoolWorker, Indexed} from './scheduler.mts';
import {capture, PdfError, type Result} from '../error.mts';
import * as assembly from '../assembly.mts';
import * as quality from '../quality.mts';
import * as orient from '../orient.mts';
import {debugLog} from '../env.mts';
import {timedAsync} from '../timing.mts';
import {preparePage} from './worker/prepare.mts';
import {completePage} from './worker/complete.mts';
export type PageOut = readonly [Node[], [string, string][], PageConfidence, PictureImage | null];
export interface Prepared {regions: Region[]; ocrConfs: number[]; parse: number | null;}
export type TableRows = (assembly.TableGrid | null)[];
export interface WorkerConfiguration {
  intra: number; tables: SharedModelSlot<TableFormer> | null; classifier: SharedModelSlot<PictureClassifier> | null; codeFormula: SharedModelSlot<CodeFormula> | null;
  enrich: EnrichmentOptions; noOcr: boolean; skipOcr: boolean; forceFullPageOcr: boolean; noTextPanels: boolean;
  ocrLang: OcrLang; ocrEngine: OcrEngine; tesseractLang: string | null; ocrScale: number | null; textlineOrientation: boolean; images: ImageOutput;
}
export const modelMessage = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause);
export class Recognizer {
  constructor(readonly kind: 'ppocr' | 'tesseract', readonly model: OcrModel | TesseractOcr) {}
  ocrPage(image: Parameters<OcrModel['ocrPageWith']>[0], regions: Region[], scale: number): Promise<[TextCell, number][]> {return this.ocrPageWith(image, regions, scale, null);}
  ocrPageWith(image: Parameters<OcrModel['ocrPageWith']>[0], regions: Region[], scale: number, detected: readonly DetBox[] | null): Promise<[TextCell, number][]> {
    return this.model instanceof OcrModel ? this.model.ocrPageWith(image, regions, scale, detected) : this.model.ocrPage(image, regions, scale);
  }
  ocrTableWords(image: Parameters<OcrModel['ocrPageWith']>[0], regions: Region[], scale: number, detected: readonly DetBox[] | null): Promise<[TextCell, number][]> {return this.model.ocrTableWords(image, regions, scale, this.kind === 'ppocr' ? detected : null);}
  setTextlineOrientation(enabled: boolean): void {if (this.model instanceof OcrModel) this.model.setTextlineOrientation(enabled);}
  close(): Promise<void> {return this.model.close();}
}
type ModelState<Model> = {kind: 'unloaded'} | {kind: 'missing'} | {kind: 'ready'; model: Model};
let warnedOcrMissing = false;
export class Worker implements PoolWorker<PdfPage, Prepared, TableRows, PageOut> {
  private ocr: ModelState<Recognizer> = {kind: 'unloaded'};
  private detector: ModelState<DetModel> = {kind: 'unloaded'};
  private readonly retired: Promise<Result<void>>[] = [];
  readonly pendingDet = new Map<number, Result<DetBox[]>>();
  layout: LayoutModel | null = null;
  images: ImageOutput;
  forceFullPageOcr: boolean;
  ocrScale: number | null;
  private closed = false;
  private constructor(readonly context: ModelContext | null, readonly configuration: WorkerConfiguration) {
    this.images = configuration.images; this.forceFullPageOcr = configuration.forceFullPageOcr; this.ocrScale = configuration.ocrScale;
  }
  static async load(context: ModelContext | null, configuration: WorkerConfiguration): Promise<Worker> {
    const worker = new Worker(context, configuration);
    if (!configuration.noOcr) {
      try {worker.layout = await LayoutModel.load(worker.resources(), configuration.intra);}
      catch (cause) {throw new PdfError('Layout', modelMessage(cause), {cause});}
    }
    return worker;
  }
  resources(): ModelContext {if (this.context === null) throw new PdfError('Pdfium', 'no selected model directory was configured for this worker'); return this.context;}
  private retire(model: Recognizer): void {this.retired.push(capture(() => model.close()));}
  private resetOcr(): void {if (this.ocr.kind === 'ready') this.retire(this.ocr.model); this.ocr = {kind: 'unloaded'};}
  setOcrLanguage(language: OcrLang): void {if (this.configuration.ocrLang !== language) {this.configuration.ocrLang = language; this.resetOcr();}}
  setOcrEngine(engine: OcrEngine): void {if (this.configuration.ocrEngine !== engine) {this.configuration.ocrEngine = engine; this.resetOcr();}}
  setTesseractLanguage(language: string | null): void {if (this.configuration.tesseractLang !== language) {this.configuration.tesseractLang = language; if (this.configuration.ocrEngine === 'tesseract') this.resetOcr();}}
  setTextlineOrientation(enabled: boolean): void {this.configuration.textlineOrientation = enabled; if (this.ocr.kind === 'ready') this.ocr.model.setTextlineOrientation(enabled);}
  async ocrModel(): Promise<Recognizer | null> {
    if (this.configuration.skipOcr) return null;
    if (this.ocr.kind === 'unloaded') {
      try {
        const model = this.configuration.ocrEngine === 'ppocr'
          ? new Recognizer('ppocr', await OcrModel.load(this.resources(), this.configuration.ocrLang, this.configuration.intra))
          : new Recognizer('tesseract', await TesseractOcr.load(TesseractOptions.fromEnv(this.configuration.tesseractLang), this.configuration.intra));
        model.setTextlineOrientation(this.configuration.textlineOrientation); this.ocr = {kind: 'ready', model};
      } catch (cause) {
        if (this.forceFullPageOcr) throw new PdfError('Ocr', modelMessage(cause), {cause});
        if (!warnedOcrMissing) {
          warnedOcrMissing = true;
          const hint = this.configuration.ocrEngine === 'ppocr' ? 'run scripts/install/download_dependencies.sh for the model' : 'install tesseract-ocr with the language pack, or use --ocr-engine ppocr';
          console.error(`warning: OCR model unavailable (${modelMessage(cause)}); continuing without OCR — scanned pages and text inside images will come back empty (${hint})`);
        }
        this.ocr = {kind: 'missing'};
      }
    }
    return this.ocr.kind === 'ready' ? this.ocr.model : null;
  }
  async detModel(): Promise<DetModel | null> {
    if (this.configuration.skipOcr) return null;
    if (this.detector.kind === 'unloaded') {
      try {this.detector = {kind: 'ready', model: await DetModel.load(this.resources(), this.configuration.intra)};}
      catch (cause) {debugLog(`docling-pdf: text detection unavailable (${modelMessage(cause)}); OCR stays region-scoped`); this.detector = {kind: 'missing'};}
    }
    return this.detector.kind === 'ready' ? this.detector.model : null;
  }
  async process(index: number, page: PdfPage): Promise<PageOut> {
    if (this.configuration.noOcr) {
      const parse = quality.parseScore(page.cells), regions: Region[] = []; assembly.addOrphanRegions(regions, page.cells);
      const [nodes, links] = assembly.assemblePage(page, regions, regions.map(() => null), regions.map(() => null), this.images.scale);
      return [nodes, links, quality.pageConfidence(parse, regions, []), this.pageImage(index, page)];
    }
    await this.normalizeOrientation(index, page);
    const detected = await this.detCandidates([[index, page]]);
    let regions: Region[];
    try {regions = await this.detectAlongside(detected, () => timedAsync('layout.predict', () => this.layout!.predict(layoutSrc(page), page.width, page.height)));}
    catch (cause) {throw new PdfError('Layout', `page ${index + 1}: ${modelMessage(cause)}`, {cause});}
    await page.resolveImage();
    const prepared = await preparePage(this, index, page, regions), rows = await this.tableRowsBlocking(page, prepared);
    return this.completePage(index, page, prepared, rows);
  }
  pageImage(index: number, page: PdfPage): PictureImage | null {
    if (!this.images.pageImages) return null;
    const image = assembly.pageImage(page, this.images.scale); if (image === null) debugLog(`page ${index + 1}: no page bitmap for the page image`); return image;
  }
  private async detCandidates(pages: readonly Indexed<PdfPage>[]): Promise<Indexed<PdfPage>[]> {
    const scanned = pages.filter(([index, page]) => page.cells.length === 0 && page.image.width > 1 && !this.pendingDet.has(index));
    return scanned.length === 0 || await this.ocrModel() === null || await this.detModel() === null ? [] : scanned;
  }
  private async detectAlongside<Value>(pages: readonly Indexed<PdfPage>[], layout: () => Promise<Value>): Promise<Value> {
    if (this.detector.kind !== 'ready' || pages.length === 0) return layout();
    const detector = this.detector.model;
    const detecting = capture(async () => {
      const outputs: [number, Result<DetBox[]>][] = [];
      for (const [index, page] of pages) {
        const [image] = ocrInput({image: null}, page.image, page.scale, pageOcrScale(this.ocrScale, page.width, page.height, page.scale));
        outputs.push([index, await capture(() => timedAsync('ocr.det', () => detector.detect(image)))]);
      }
      return outputs;
    });
    const output = await capture(layout), detection = await detecting;
    if (detection.ok) for (const [index, result] of detection.value) this.pendingDet.set(index, result);
    else for (const [index] of pages) this.pendingDet.set(index, {ok: false, error: 'ocr-det: detection thread panicked'});
    if (!output.ok) throw output.error; return output.value;
  }
  private async normalizeOrientation(index: number, page: PdfPage): Promise<void> {
    const scanned = page.cells.length === 0 && page.wordCells.length === 0 && page.codeCells.length === 0;
    if (this.configuration.noOcr || this.configuration.skipOcr || !scanned || page.image.width <= 1 || !orient.enabled() || await this.ocrModel() === null) return;
    const detector = await this.detModel(); let boxes: DetBox[] = [];
    if (detector !== null) {
      const result = await capture(() => timedAsync('orient.det', () => detector.detect(page.image)));
      if (result.ok) boxes = result.value; else debugLog(`docling-pdf: page ${index + 1}: text detection failed (${modelMessage(result.error)}); probing projection strips`);
    }
    const scale = pageOcrScale(this.ocrScale, page.width, page.height, page.scale), ocr = await this.ocrModel(); if (ocr === null) return;
    const degrees = await timedAsync('orient.detect', () => orient.detect(page.image, ocr, page.scale, boxes));
    if (degrees !== 0) {debugLog(`docling-pdf: page ${index + 1}: content rotated ${degrees}° in the raster; un-rotating before layout/OCR`); page.unrotate(degrees);}
    else if (boxes.length !== 0 && (scale === null || Math.abs(Math.fround(scale - page.scale)) <= Math.fround(1e-3))) this.pendingDet.set(index, {ok: true, value: boxes});
  }
  async processBatch(items: readonly Indexed<PdfPage>[]): Promise<Result<Staged<Prepared, PageOut>>[]> {
    if (this.configuration.noOcr) return Promise.all(items.map(([index, page]) => capture(async () => ({kind: 'done' as const, output: await this.process(index, page)}))));
    for (const [index, page] of items) {
      const normalized = await capture(() => this.normalizeOrientation(index, page));
      if (!normalized.ok) return items.map(() => ({ok: false, error: new PdfError('Ocr', modelMessage(normalized.error))}));
    }
    const candidates = await capture(() => this.detCandidates(items));
    if (!candidates.ok) return items.map(() => ({ok: false, error: new PdfError('Ocr', modelMessage(candidates.error))}));
    const result = await capture(() => this.detectAlongside(candidates.value, () => timedAsync('layout.predict', () => this.layout!.predictBatch(items.map(([, page]) => [layoutSrc(page), page.width, page.height])))));
    if (!result.ok) return items.map(([index]) => ({ok: false, error: new PdfError('Layout', `page ${index + 1}: ${modelMessage(result.error)}`)}));
    const output: Result<Staged<Prepared, PageOut>>[] = [];
    for (let i = 0; i < Math.min(items.length, result.value.length); i++) {
      const [index, page] = items[i]!;
      output.push(await capture(async () => {
        await page.resolveImage(); const prepared = await preparePage(this, index, page, result.value[i]!), rows = await this.tableRowsTry(page, prepared);
        return rows === null ? {kind: 'needsTables', prepared} : {kind: 'done', output: await this.completePage(index, page, prepared, rows)};
      }));
    }
    return output;
  }
  private needsTables(regions: readonly Region[]): boolean {return this.configuration.tables !== null && regions.some(region => assembly.isTableLike(region.label));}
  private async predictTables(model: TableFormer | null, page: PdfPage, regions: readonly Region[]): Promise<TableRows> {
    const rows: TableRows = regions.map(() => null); if (model === null) return rows;
    const frame = TableFormer.page1024(page.image), indices = regions.flatMap((region, i) => assembly.isTableLike(region.label) ? [i] : []);
    const boxes = indices.map(i => {const r = regions[i]!; return [r.l, r.t, r.r, r.b] as [number, number, number, number];});
    const grids = await model.predictTablesOn(page.image.height, frame, boxes, page.wordCells);
    for (let i = 0; i < Math.min(indices.length, grids.length); i++) rows[indices[i]!] = grids[i]!;
    return rows;
  }
  async tableRowsBlocking(page: PdfPage, prepared: Prepared): Promise<TableRows> {
    const slot = this.configuration.tables;
    return slot !== null && this.needsTables(prepared.regions) ? timedAsync('tableformer', () => slot.use(model => this.predictTables(model, page, prepared.regions))) : prepared.regions.map(() => null);
  }
  async tableRowsTry(page: PdfPage, prepared: Prepared): Promise<TableRows | null> {
    const slot = this.configuration.tables;
    if (slot === null || !this.needsTables(prepared.regions)) return prepared.regions.map(() => null);
    const result = slot.tryUse(model => timedAsync('tableformer', () => this.predictTables(model, page, prepared.regions)));
    return result === null ? null : result;
  }
  completePage(index: number, page: PdfPage, prepared: Prepared, rows: TableRows): Promise<PageOut> {return completePage(this, index, page, prepared, rows);}
  async close(): Promise<void> {
    if (this.closed) return; this.closed = true;
    const owned: {close(): Promise<void>}[] = [];
    if (this.layout !== null) {owned.push(this.layout); this.layout = null;}
    if (this.ocr.kind === 'ready') owned.push(this.ocr.model); this.ocr = {kind: 'missing'};
    if (this.detector.kind === 'ready') owned.push(this.detector.model); this.detector = {kind: 'missing'};
    this.pendingDet.clear();
    const results = await Promise.all([...this.retired, ...owned.map(model => capture(() => model.close()))]);
    const failed = results.find(result => !result.ok); if (failed !== undefined && !failed.ok) throw failed.error;
  }
}
