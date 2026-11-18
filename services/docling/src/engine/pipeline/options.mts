// docling-pdf 2.45.7 lib.rs:380-404,619-628,725-760,2093-2197 (MIT).
import {cpuBudget, positiveInteger} from '../env.mts';
import type {PdfPage} from '../pdfium-backend/page.mts';
import type {LayoutSrc} from '../layout/types.mts';
export class ImageOutput {constructor(public scale: number | null = null, public pageImages = false) {}}
export class EnrichmentOptions {
  constructor(public pictureClassification = false, public code = false, public formula = false) {}
  any(): boolean {return this.pictureClassification || this.code || this.formula;}
}
export function layoutSrc(page: PdfPage): LayoutSrc {
  return page.imageLayout === null ? {kind: 'raw', image: page.image} : {kind: 'pageImage', image: page.imageLayout};
}
export const RAPIDOCR_MAX_SIDE = 2000;
export function intraThreads(): number {return positiveInteger('DOCLING_RS_PDF_THREADS') ?? cpuBudget();}
export function tfIntra(): number {return positiveInteger('DOCLING_RS_TF_INTRA') ?? intraThreads();}
export function pdfIntra(): number {return positiveInteger('DOCLING_RS_PDF_INTRA') ?? (intraThreads() >= 2 ? 2 : 1);}
export function pdfWorkerCount(): number {return positiveInteger('DOCLING_RS_PDF_WORKERS') ?? Math.max(1, Math.min(16, Math.floor(intraThreads() / pdfIntra())));}
/** Application mode is pinned CPU FP32, so original prefers_batching is false. */
export function pdfLayoutBatch(): number {return positiveInteger('DOCLING_RS_PDF_LAYOUT_BATCH') ?? 1;}
