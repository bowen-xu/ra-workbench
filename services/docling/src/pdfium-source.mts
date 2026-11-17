import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { init } from "@embedpdf/pdfium";
import type { WrappedPdfiumModule } from "@embedpdf/pdfium";
import { rgbaToRgb, resizeImage } from "./image-preprocessing.mts";
import type { RgbImage } from "./image-preprocessing.mts";

export type Box = readonly [number, number, number, number];
export interface SourceCharacter {
  text: string;
  charspan: readonly [number, number];
  bbox: Box;
}
export interface PdfPageSource {
  pageNo: number;
  width: number;
  height: number;
  rotation: number;
  displayWidth: number;
  displayHeight: number;
  image: RgbImage;
  layoutImage: RgbImage;
  characters: SourceCharacter[];
}

export function displayBox(box: Box, width: number, height: number, rotation: number): Box {
  const [left, top, right, bottom] = box;
  if (rotation === 90) return [height - bottom, left, height - top, right];
  if (rotation === 180) return [width - right, height - bottom, width - left, height - top];
  if (rotation === 270) return [top, width - right, bottom, width - left];
  return box;
}

/** PDFium's public low-level API supplies rotation and character-level source geometry. */
export class LocalPdfium {
  private document = 0;
  private bytesPointer = 0;
  private closed = false;
  private readonly api: WrappedPdfiumModule;
  private constructor(api: WrappedPdfiumModule) { this.api = api; }

  static async open(bytes: Uint8Array): Promise<LocalPdfium> {
    const wasmBytes = await readFile(fileURLToPath(import.meta.resolve("@embedpdf/pdfium/pdfium.wasm")));
    const api = await init({ wasmBinary: Uint8Array.from(wasmBytes).buffer });
    api.PDFiumExt_Init();
    const owner = new LocalPdfium(api);
    try {
      owner.bytesPointer = api.pdfium.wasmExports.malloc(bytes.length);
      if (!owner.bytesPointer) throw new Error("DOCLING_PDF_MEMORY_FAILED input allocation");
      api.pdfium.HEAPU8.set(bytes, owner.bytesPointer);
      owner.document = api.FPDF_LoadMemDocument(owner.bytesPointer, bytes.length, "");
      if (!owner.document) throw new Error(`DOCLING_PDF_OPEN_FAILED PDFium code ${api.FPDF_GetLastError()}`);
      return owner;
    } catch (cause) {
      owner.close();
      throw cause;
    }
  }

  get pageCount(): number {
    if (!this.document) throw new Error("DOCLING_PDF_CLOSED document is closed");
    return this.api.FPDF_GetPageCount(this.document);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.document) this.api.FPDF_CloseDocument(this.document);
    if (this.bytesPointer) this.api.pdfium.wasmExports.free(this.bytesPointer);
    this.document = 0;
    this.bytesPointer = 0;
    this.api.FPDF_DestroyLibrary();
  }

  page(index: number, scale = 3): PdfPageSource {
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.pageCount) throw new Error("DOCLING_PDF_PAGE_INVALID index");
    const page = this.api.FPDF_LoadPage(this.document, index);
    if (!page) throw new Error(`DOCLING_PDF_PAGE_FAILED page ${index + 1}`);
    try {
      const rotation = this.api.FPDFPage_GetRotation(page) * 90;
      const displayWidth = this.api.FPDF_GetPageWidth(page);
      const displayHeight = this.api.FPDF_GetPageHeight(page);
      const width = rotation % 180 === 0 ? displayWidth : displayHeight;
      const height = rotation % 180 === 0 ? displayHeight : displayWidth;
      if (![width, height].every((value) => Number.isFinite(value) && value > 0)) {
        throw new Error(`DOCLING_PDF_PAGE_INVALID page ${index + 1} dimensions`);
      }
      const image = this.render(page, width, height, scale, (4 - rotation / 90) % 4);
      // The archived layout path rendered at 1.5x then applied Pillow BICUBIC to 1x.
      const layoutRender = this.render(page, width, height, 1.5, (4 - rotation / 90) % 4);
      const layoutImage = resizeImage(layoutRender, Math.floor(width), Math.floor(height), "bicubic");
      return { pageNo: index + 1, width, height, displayWidth, displayHeight, rotation,
        image, layoutImage, characters: this.characters(page, displayWidth, displayHeight) };
    } finally {
      this.api.FPDF_ClosePage(page);
    }
  }

  private render(page: number, pageWidth: number, pageHeight: number, scale: number, rotation: number): RgbImage {
    const width = Math.ceil(pageWidth * scale);
    const height = Math.ceil(pageHeight * scale);
    if (!Number.isFinite(scale) || scale <= 0 || width * height > 40_000_000) {
      throw new Error("DOCLING_PDF_RENDER_BUDGET image exceeds 40 million pixels");
    }
    const pointer = this.api.pdfium.wasmExports.malloc(width * height * 4);
    if (!pointer) throw new Error("DOCLING_PDF_MEMORY_FAILED bitmap allocation");
    let bitmap = 0;
    try {
      bitmap = this.api.FPDFBitmap_CreateEx(width, height, 4, pointer, width * 4);
      if (!bitmap) throw new Error("DOCLING_PDF_RENDER_FAILED bitmap creation");
      this.api.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
      this.api.FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, rotation, 1 | 2 | 16);
      const rgba = this.api.pdfium.HEAPU8.slice(pointer, pointer + width * height * 4);
      return rgbaToRgb(rgba, width, height);
    } finally {
      if (bitmap) this.api.FPDFBitmap_Destroy(bitmap);
      this.api.pdfium.wasmExports.free(pointer);
    }
  }

  private characters(page: number, width: number, height: number): SourceCharacter[] {
    const textPage = this.api.FPDFText_LoadPage(page);
    if (!textPage) throw new Error("DOCLING_PDF_TEXT_FAILED text page creation");
    const pointer = this.api.pdfium.wasmExports.malloc(40);
    if (!pointer) {
      this.api.FPDFText_ClosePage(textPage);
      throw new Error("DOCLING_PDF_MEMORY_FAILED text geometry allocation");
    }
    try {
      const result: SourceCharacter[] = [];
      let offset = 0;
      for (let index = 0; index < this.api.FPDFText_CountChars(textPage); index++) {
        const unicode = this.api.FPDFText_GetUnicode(textPage, index);
        if (unicode === 0 || unicode > 0x10ffff) continue;
        const text = String.fromCodePoint(unicode);
        const charspan: readonly [number, number] = [offset, offset + 1];
        offset++;
        if (!this.api.FPDFText_GetCharBox(textPage, index, pointer, pointer + 8, pointer + 16, pointer + 24)) continue;
        const values = new DataView(this.api.pdfium.HEAPU8.buffer);
        const left = values.getFloat64(pointer, true);
        const right = values.getFloat64(pointer + 8, true);
        const bottom = values.getFloat64(pointer + 16, true);
        const top = values.getFloat64(pointer + 24, true);
        const coordinates = [[left, bottom], [right, bottom], [left, top], [right, top]].map(([x, y]) => {
          if (!this.api.FPDF_PageToDevice(page, 0, 0, Math.round(width * 1000), Math.round(height * 1000), 0,
            x!, y!, pointer + 32, pointer + 36)) throw new Error("DOCLING_PDF_COORDINATE_FAILED page transform");
          const view = new DataView(this.api.pdfium.HEAPU8.buffer);
          return [view.getInt32(pointer + 32, true) / 1000, view.getInt32(pointer + 36, true) / 1000];
        });
        result.push({ text, charspan, bbox: [Math.min(...coordinates.map((p) => p[0]!)),
          Math.min(...coordinates.map((p) => p[1]!)), Math.max(...coordinates.map((p) => p[0]!)),
          Math.max(...coordinates.map((p) => p[1]!))] });
      }
      return result;
    } finally {
      this.api.pdfium.wasmExports.free(pointer);
      this.api.FPDFText_ClosePage(textPage);
    }
  }
}
