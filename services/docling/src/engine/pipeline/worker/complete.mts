// Complete Worker::complete_page, docling-pdf 2.45.7 lib.rs:1946-2100 (MIT).
import type {Worker, Prepared, TableRows, PageOut} from '../worker.mts';
import {modelMessage} from '../worker.mts';
import type {PdfPage} from '../../pdfium-backend/page.mts';
import type {Enrichment} from '../../assembly.mts';
import * as assembly from '../../assembly.mts';
import {CLASSIFIER_SCALE, CODE_FORMULA_SCALE, CODE_FORMULA_EXPANSION, extractCodeLanguage} from '../../enrich.mts';
import {pageConfidence} from '../../quality.mts';
import {capture} from '../../error.mts';
import {flag} from '../../env.mts';
import {timed, timedAsync} from '../../timing.mts';
const f = Math.fround;
export async function completePage(worker: Worker, index: number, page: PdfPage, prepared: Prepared, rows: TableRows): Promise<PageOut> {
  const {regions, parse, ocrConfs} = prepared;
  if (flag('DOCLING_RS_DEBUG_REGIONS')) {
    regions.forEach((region, i) => console.error(`DBG final ${region.label} ${region.score.toFixed(2)} [${region.l.toFixed(0)},${region.t.toFixed(0)},${region.r.toFixed(0)},${region.b.toFixed(0)}] rows=`, rows[i] === null ? null : [rows[i]!.rows.length, rows[i]!.rows[0]?.length ?? null]));
    console.error(`DBG cells=${page.cells.length} words=${page.wordCells.length}`);
  }
  const output: (Enrichment | null)[] = regions.map(() => null), classifier = worker.configuration.classifier;
  if (classifier !== null && regions.some(region => region.label === 'picture')) {
    await timedAsync('picture_classifier', () => classifier.use(async model => {
      if (model === null) return;
      for (let i = 0; i < regions.length; i++) {
        const region = regions[i]!; if (region.label !== 'picture') continue;
        const crop = assembly.cropRegionScaled(page, [region.l, region.t, region.r, region.b], CLASSIFIER_SCALE); if (crop === null) continue;
        const result = await capture(() => model.classify(crop));
        if (result.ok) output[i] = {kind: 'pictureClasses', classes: result.value}; else console.error(`docling-pdf: page ${index + 1}: ${modelMessage(result.error)}`);
      }
    }));
  }
  const codeFormula = worker.configuration.codeFormula, enrichment = worker.configuration.enrich;
  const wants = (label: string): boolean => label === 'code' && enrichment.code || label === 'formula' && enrichment.formula;
  if (codeFormula !== null && regions.some(region => wants(region.label))) {
    await timedAsync('code_formula', () => codeFormula.use(async model => {
      if (model === null) return;
      for (let i = 0; i < regions.length; i++) {
        const region = regions[i]!; if (!wants(region.label)) continue;
        const [left, top, right, bottom] = assembly.regionCellBbox(region, page.cells) ?? [region.l, region.t, region.r, region.b];
        const width = f(right - left), height = f(bottom - top), expansion = CODE_FORMULA_EXPANSION;
        const crop = assembly.cropRegionScaled(page, [f(left - f(width * expansion)), f(top - f(height * expansion)), f(right + f(width * expansion)), f(bottom + f(height * expansion))], CODE_FORMULA_SCALE);
        if (crop === null) continue;
        const kind = region.label === 'code' ? 'code' : 'formula', result = await capture(() => model.predict(crop, kind));
        if (result.ok) {
          if (kind === 'code') {const [text, language] = extractCodeLanguage(result.value); output[i] = {kind: 'code', text, language};}
          else output[i] = {kind: 'formula', latex: result.value};
        } else console.error(`docling-pdf: page ${index + 1}: ${modelMessage(result.error)}`);
      }
    }));
  }
  const parents = assembly.pictureParents(regions), elements = regions.filter((_, i) => parents[i] === null), confidence = pageConfidence(parse, elements, ocrConfs);
  const [nodes, links] = timed('assemble_page', () => assembly.assemblePage(page, regions, rows, output, worker.images.scale));
  return [nodes, links, confidence, worker.pageImage(index, page)];
}
