// Adapted from docling-pdf 2.45.7 pdfium_backend.rs:18-215 (MIT).
import type {RgbImage} from '../../image-preprocessing.mts';
export interface TextCell {text: string; l: number; t: number; r: number; b: number;}
export interface LinkAnnot {l: number; t: number; r: number; b: number; uri: string;}
export interface CheckBox {l: number; t: number; r: number; b: number; checked: boolean;}
export const RENDER_SCALE = 2;
function rotateImage(image: RgbImage, clockwise: number): RgbImage {
  const odd = clockwise === 90 || clockwise === 270;
  const width = odd ? image.height : image.width, height = odd ? image.width : image.height;
  const data = new Uint8Array(image.data.length);
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    const dx = clockwise === 90 ? image.height - 1 - y : clockwise === 180 ? image.width - 1 - x : y;
    const dy = clockwise === 90 ? x : clockwise === 180 ? image.height - 1 - y : image.width - 1 - x;
    const from = (y * image.width + x) * 3, to = (dy * width + dx) * 3;
    data.set(image.data.subarray(from, from + 3), to);
  }
  return {width, height, data};
}
export class PdfPage {
  codeCells: TextCell[] = [];
  wordCells: TextCell[] = [];
  checkboxes: CheckBox[] = [];
  image: RgbImage = {width: 0, height: 0, data: new Uint8Array()};
  imageLayout: RgbImage | null = null;
  pendingImage: Promise<RgbImage> | null = null;
  links: LinkAnnot[] = [];
  rotation = 0;
  private constructor(public width: number, public height: number, public scale: number, public cells: TextCell[]) {}
  static fromCells(width: number, height: number, scale: number, cells: TextCell[]): PdfPage {
    return new PdfPage(width, height, scale, cells);
  }
  static fromCellsWithImage(width: number, height: number, scale: number, cells: TextCell[], image: RgbImage): PdfPage {
    const page = PdfPage.fromCells(width, height, scale, cells); page.image = image; return page;
  }
  async resolveImage(): Promise<void> {
    const pending = this.pendingImage;
    this.pendingImage = null;
    if (pending !== null) this.image = await pending;
  }
  unrotate(degrees: number): void {
    if (degrees === 0) return;
    const clockwise = degrees === 90 ? 270 : degrees === 180 ? 180 : 90;
    if (this.image.width > 1) this.image = rotateImage(this.image, clockwise);
    if (this.imageLayout !== null) this.imageLayout = rotateImage(this.imageLayout, clockwise);
    const width = this.width, height = this.height;
    for (const box of [...this.links, ...this.checkboxes]) {
      const {l, t, r, b} = box;
      const value = degrees === 90 ? [t, width - r, b, width - l]
        : degrees === 180 ? [width - r, height - b, width - l, height - t]
        : [height - b, l, height - t, r];
      [box.l, box.t, box.r, box.b] = value as [number, number, number, number];
    }
    if (degrees !== 180) [this.width, this.height] = [height, width];
    this.rotation = (this.rotation + degrees) % 360;
  }
}
