// Complete production docling-pdf 2.45.7 pdf_meta.rs:1-261 (MIT).
import type {LinkAnnot} from './pdfium-backend/page.mts';
import {OpenError, openDocument, pageBox} from './textparse.mts';
import {array, dictionary, deref, nameIs, number, reference, stringBytes, type PdfDictionary, type PdfDocument, type PdfObject, type ObjectId} from './pdf/object-model.mts';
import {PdfError} from './error.mts';
export class PageGeom {
  constructor(public width: number, public height: number, public rotation: number) {}
  unrotated(): readonly [number, number] {return this.rotation === 90 || this.rotation === 270 ? [this.height, this.width] : [this.width, this.height];}
}
export class PdfMeta {
  private constructor(private readonly document: PdfDocument, private readonly pages: ObjectId[]) {}
  static async open(bytes: Uint8Array): Promise<PdfMeta | null> {try {return await PdfMeta.openWithPassword(bytes, null);} catch {return null;}}
  static async openWithPassword(bytes: Uint8Array, password: string | null): Promise<PdfMeta | null> {
    try {
      const document = await openDocument(bytes, password), pages = [...document.getPages()].sort(([a], [b]) => a - b).map(([, id]) => id);
      return new PdfMeta(document, pages);
    } catch (cause) {
      if (cause instanceof OpenError && cause.kind === 'Unreadable') return null;
      if (cause instanceof OpenError && cause.kind === 'Password') throw new PdfError('Encrypted', password === null ? 'NeedPassword' : 'WrongPassword', {cause});
      throw cause;
    }
  }
  pageCount(): number {return this.pages.length;}
  doc(): PdfDocument {return this.document;}
  pageId(index: number): ObjectId | null {return this.pages[index] ?? null;}
  geometry(index: number): PageGeom | null {
    const id = this.pages[index]; if (id === undefined) return null;
    const box = pageBox(this.document, id), rotation = this.rotation(id), swapped = rotation === 90 || rotation === 270;
    return new PageGeom(swapped ? box.h : box.w, swapped ? box.w : box.h, rotation);
  }
  links(index: number): LinkAnnot[] {
    const id = this.pages[index]; if (id === undefined) return [];
    const box = pageBox(this.document, id), top = box.top(), output: LinkAnnot[] = [];
    const page = this.pageDictionary(id), annotations = array(deref(this.document, page?.get('Annots'))); if (annotations === null) return output;
    for (const annotation of annotations) {
      const dict = dictionary(deref(this.document, annotation)); if (dict === null || !nameIs(dict.get('Subtype'), 'Link')) continue;
      const action = dictionary(deref(this.document, dict.get('A'))); if (action === null || !nameIs(action.get('S'), 'URI')) continue;
      const uriBytes = stringBytes(deref(this.document, action.get('URI'))); if (uriBytes === null) continue;
      const uri = new TextDecoder('utf-8', {ignoreBOM: true}).decode(uriBytes);
      if (!['http://', 'https://', 'mailto:', 'tel:'].some(scheme => uri.startsWith(scheme))) continue;
      const rect = array(deref(this.document, dict.get('Rect'))); if (rect === null) continue;
      const values = rect.flatMap(object => {const value = number(deref(this.document, object)); return value === null ? [] : [Math.fround(value)];});
      if (values.length !== 4 || values.some(value => !Number.isFinite(value))) continue;
      const [a, b, c, d] = values as [number, number, number, number], x0 = Math.min(a, c), y0 = Math.min(b, d), x1 = Math.max(a, c), y1 = Math.max(b, d);
      output.push({l: Math.fround(x0 - box.l), t: Math.fround(top - y1), r: Math.fround(x1 - box.l), b: Math.fround(top - y0), uri});
    }
    return output;
  }
  private rotation(page: ObjectId): number {
    let id = page;
    for (let depth = 0; depth < 32; depth++) {
      const dict = this.pageDictionary(id); if (dict === null) return 0;
      const object = deref(this.document, dict.get('Rotate'));
      if (object !== null) {
        const value = number(object) ?? 0;
        const integer = Number.isNaN(value) ? 0n : value >= Number(0x7fff_ffff_ffff_ffffn) ? 0x7fff_ffff_ffff_ffffn
          : value <= Number(-0x8000_0000_0000_0000n) ? -0x8000_0000_0000_0000n : BigInt(Math.trunc(value));
        let quarter = integer / 90n % 4n; if (quarter < 0n) quarter += 4n; return Number(quarter * 90n);
      }
      const parent = reference(dict.get('Parent')); if (parent === null) return 0; id = parent;
    }
    return 0;
  }
  private pageDictionary(id: ObjectId): PdfDictionary | null {return dictionary(this.document.getObject(id));}
  private dereference(object: PdfObject): PdfObject | null {return deref(this.document, object);}
}
