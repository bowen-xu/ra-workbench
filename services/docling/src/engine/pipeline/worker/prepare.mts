// Complete original Worker::prepare_page, docling-pdf/lib.rs:1563-1941 (MIT).
import type {Worker, Prepared} from '../worker.mts';
import {modelMessage} from '../worker.mts';
import type {Region} from '../../layout/types.mts';
import {labelThreshold} from '../../layout/types.mts';
import type {PdfPage, TextCell} from '../../pdfium-backend/page.mts';
import type {DetBox} from '../../ocr-det.mts';
import {uncoveredLines} from '../../ocr-det.mts';
import {detLines} from '../../ocr/types.mts';
import {capture, PdfError, type Result} from '../../error.mts';
import {layoutSrc} from '../options.mts';
import {ocrInput, pageOcrScale, type OcrViewCache} from '../ocr-input.mts';
import {parseScore} from '../../quality.mts';
import {debugLog, flag} from '../../env.mts';
import {timedAsync} from '../../timing.mts';
import * as assembly from '../../assembly.mts';
import {trimText} from '../../assembly/text.mts';
const f = Math.fround;
function overlap(region: Region, cell: {l: number; t: number; r: number; b: number}): number {
  const ca = Math.max(f(f(cell.r - cell.l) * f(cell.b - cell.t)), 1);
  const x = Math.max(f(Math.min(region.r, cell.r) - Math.max(region.l, cell.l)), 0), y = Math.max(f(Math.min(region.b, cell.b) - Math.max(region.t, cell.t)), 0);
  return f(f(x * y) / ca);
}
export async function preparePage(worker: Worker, index: number, page: PdfPage, input: Region[]): Promise<Prepared> {
  const parse = parseScore(page.cells), ocrConfs: number[] = [];
  const requested = pageOcrScale(worker.ocrScale, page.width, page.height, page.scale), view: OcrViewCache = {image: null};
  if (worker.forceFullPageOcr) {page.cells = []; page.codeCells = []; page.wordCells = [];}
  let regions = input;
  if (page.cells.length !== 0) {
    const threshold = (values: readonly Region[]): Region[] => values.filter(region => region.score >= labelThreshold(region.label));
    const count = page.cells.filter(cell => trimText(cell.text) !== '').length, coverage = assembly.layoutCellCoverage(threshold(regions), page.cells);
    if (count >= 15 && coverage < f(0.5)) {
      let retry: Region[] | null;
      try {retry = await worker.layout!.predictFp32Fallback(layoutSrc(page), page.width, page.height);}
      catch (cause) {throw new PdfError('Layout', `page ${index + 1}: ${modelMessage(cause)}`, {cause});}
      if (retry !== null) {
        const next = assembly.layoutCellCoverage(threshold(retry), page.cells);
        if (next > coverage) {debugLog(`docling-pdf: page ${index + 1}: int8 layout covered ${(coverage * 100).toFixed(0)}% of the text cells; the fp32 retry covers ${(next * 100).toFixed(0)}% — using it`); regions = retry;}
      }
    }
  }
  if (flag('DOCLING_RS_DEBUG_REGIONS')) for (const r of regions) console.error(`DBG raw ${r.label} ${r.score.toFixed(2)} [${r.l.toFixed(0)},${r.t.toFixed(0)},${r.r.toFixed(0)},${r.b.toFixed(0)}]`);
  regions = regions.filter(region => region.score >= labelThreshold(region.label));
  assembly.dropFullPagePictures(regions, page.width, page.height); assembly.dedupPictures(regions);
  regions = assembly.resolve(regions);
  assembly.addOrphanRegions(regions, page.cells);
  assembly.dropFalsePictures(regions, page.cells, page.width, page.height);
  assembly.dropContainedRegulars(regions);
  assembly.reclaimHeadingBodyFooters(regions, page.width);
  const ocred = page.cells.length === 0;
  let detectorCells: TextCell[] = [];
  if (ocred) {
    assembly.mergeOverlappingRegulars(regions);
    let detected: DetBox[] = [];
    if (await worker.ocrModel() !== null) {
      const [image] = ocrInput(view, page.image, page.scale, requested);
      let result: Result<DetBox[]>;
      const pending = worker.pendingDet.get(index);
      if (pending !== undefined) {worker.pendingDet.delete(index); result = pending;}
      else {const detector = await worker.detModel(); result = detector === null ? {ok: true, value: []} : await capture(() => timedAsync('ocr.det', () => detector.detect(image)));}
      if (result.ok) detected = result.value;
      else debugLog(`docling-pdf: page ${index + 1}: text detection failed (${modelMessage(result.error)}); keeping the region-scoped OCR only`);
    }
    debugLog(`docling-pdf: page ${index + 1}: text detector found ${detected.length} line(s):`, detected.map(d => [Math.round(d.l), Math.round(d.t), Math.round(d.r), Math.round(d.b), f(Math.round(f(d.score * 100)) / 100)]));
    const lines = detLines() && detected.length !== 0 ? detected : null, ocr = await worker.ocrModel();
    if (ocr !== null) {
      const [image, scale] = ocrInput(view, page.image, page.scale, requested);
      let cells: [TextCell, number][];
      try {cells = await timedAsync('ocr.page', () => ocr.ocrPageWith(image, regions, scale, lines));}
      catch (cause) {throw new PdfError('Ocr', `page ${index + 1}: ${modelMessage(cause)}`, {cause});}
      for (const [, confidence] of cells) ocrConfs.push(confidence); page.cells = cells.map(([cell]) => cell);
      if (regions.some(region => assembly.isTableLike(region.label))) {
        const [image, scale] = ocrInput(view, page.image, page.scale, requested);
        let words: [TextCell, number][];
        try {words = await timedAsync('ocr.table_words', () => ocr.ocrTableWords(image, regions, scale, lines));}
        catch (cause) {throw new PdfError('Ocr', `page ${index + 1}: ${modelMessage(cause)}`, {cause});}
        for (const [, confidence] of words) ocrConfs.push(confidence);
        page.wordCells = words.map(([cell]) => cell); for (const cell of page.wordCells) page.cells.push({...cell});
      }
    }
    if (await worker.ocrModel() !== null) {
      const [image, scale] = ocrInput(view, page.image, page.scale, requested), uncovered = uncoveredLines(detected, scale, regions, page.cells);
      debugLog(`docling-pdf: page ${index + 1}: ${uncovered.length} of ${detected.length} detected line(s) not covered by the region pass`);
      const supplementalOcr = await worker.ocrModel();
      if (uncovered.length !== 0 && supplementalOcr !== null) {
        let cells: [TextCell, number][];
        try {cells = await timedAsync('ocr.det_lines', () => supplementalOcr.ocrPage(image, uncovered, scale));}
        catch (cause) {throw new PdfError('Ocr', `page ${index + 1}: ${modelMessage(cause)}`, {cause});}
        for (const [, confidence] of cells) ocrConfs.push(confidence); detectorCells = cells.map(([cell]) => cell);
        for (const cell of detectorCells) page.cells.push({...cell});
      }
    }
  }
  let pictureCells: TextCell[] = [];
  {
    const pageArea = Math.max(f(page.width * page.height), 1), hasText = (region: Region): boolean => page.cells.some(cell => trimText(cell.text) !== '' && overlap(region, cell) > f(0.5));
    const captioned = (region: Region): boolean => regions.some(caption => caption.label === 'caption' && f(Math.min(caption.r, region.r) - Math.max(caption.l, region.l)) > 0
      && (caption.t >= region.b && f(caption.t - region.b) <= 25 || region.t >= caption.b && f(region.t - caption.b) <= 25));
    const bare = regions.filter(region => region.label === 'picture' && f(f(f(region.r - region.l) * f(region.b - region.t)) / pageArea) >= f(0.05)
      && !hasText(region) && (ocred || !captioned(region))).map(region => ({...region, label: 'text'}));
    // Preserve Rust tuple evaluation: even an empty bare set observes the
    // same lazy recognizer state before deciding whether a pass runs.
    const ocr = await worker.ocrModel();
    if (bare.length !== 0 && ocr !== null) {
      const [image, scale] = ocrInput(view, page.image, page.scale, requested);
      let scored: [TextCell, number][];
      try {scored = await timedAsync('ocr.pictures', () => ocr.ocrPage(image, bare, scale));}
      catch (cause) {throw new PdfError('Ocr', `page ${index + 1}: ${modelMessage(cause)}`, {cause});}
      if (ocred) for (const [, confidence] of scored) ocrConfs.push(confidence);
      pictureCells = scored.map(([cell]) => cell); for (const cell of pictureCells) page.cells.push({...cell});
    }
  }
  const beforePictureOcr = page.cells.length - pictureCells.length;
  if (!worker.configuration.noTextPanels) assembly.recoverTextPanels(regions, page.cells);
  if (ocred && (pictureCells.length !== 0 || detectorCells.length !== 0)) {
    assembly.addOrphanRegions(regions, pictureCells); assembly.addOrphanRegions(regions, detectorCells); assembly.dropContainedRegulars(regions);
  } else if (!ocred && pictureCells.length !== 0) {
    const kept = regions.filter(region => region.label === 'picture'), tail = page.cells.splice(beforePictureOcr);
    for (const cell of tail) if (!kept.some(region => overlap(region, cell) > f(0.5))) page.cells.push(cell);
  }
  if (!ocred) {
    const hasText = (table: Region): boolean => page.cells.some(cell => trimText(cell.text) !== '' && overlap(table, cell) > f(0.5));
    const inPicture = (table: Region): boolean => regions.some(region => region.label === 'picture' && overlap(region, table) > f(0.5));
    const tables = regions.filter(table => assembly.isTableLike(table.label) && !hasText(table) && inPicture(table)).map(table => ({...table}));
    const ocr = await worker.ocrModel();
    if (tables.length !== 0 && ocr !== null) {
      const [image, scale] = ocrInput(view, page.image, page.scale, requested);
      let words: [TextCell, number][];
      try {words = await timedAsync('ocr.table_words', () => ocr.ocrTableWords(image, tables, scale, null));}
      catch (cause) {throw new PdfError('Ocr', `page ${index + 1}: ${modelMessage(cause)}`, {cause});}
      for (const [cell, confidence] of words) {ocrConfs.push(confidence); page.cells.push({...cell}); page.wordCells.push(cell);}
    }
  }
  assembly.fitRegionsToCells(regions, page.cells);
  return {regions, ocrConfs, parse};
}
