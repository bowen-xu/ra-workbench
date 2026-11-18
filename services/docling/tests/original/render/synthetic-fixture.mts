// Complete original render/mod.rs synthetic PDF construction and pixel helpers (MIT).
// Document construction/saveTo belongs to the same pending mature PDF parser/writer adapter.
import assert from 'node:assert/strict'; import {readFileSync} from 'node:fs';
import {Document} from '../../../src/engine/pdf/object-parser.mts';
import type {PdfObject, PdfDictionary, ObjectId} from '../../../src/engine/pdf/object-model.mts';
import {idKey} from '../../../src/engine/pdf/object-model.mts';
import {PdfMeta} from '../../../src/engine/pdf-meta.mts';
import {renderPage, renderPageSized, Renderer} from '../../../src/engine/render.mts';
import type {RgbImage} from '../../../src/engine/image-preprocessing.mts';
export {Document, PdfMeta, renderPageSized, Renderer};
export const dict = (values: Readonly<Record<string, PdfObject>> = {}): Map<string, PdfObject> => new Map(Object.entries(values));
export const dictionary = (values: Readonly<Record<string, PdfObject>> = {}): PdfObject => ({kind: 'dictionary', value: dict(values)});
export const name = (value: string): PdfObject => ({kind: 'name', value: Buffer.from(value, 'latin1')});
export const int = (value: number | bigint): PdfObject => ({kind: 'integer', value: BigInt(value)});
export const real = (value: number): PdfObject => ({kind: 'real', value: Math.fround(value)});
export const bool = (value: boolean): PdfObject => ({kind: 'boolean', value});
export const array = (value: PdfObject[]): PdfObject => ({kind: 'array', value});
export const ints = (value: readonly number[]): PdfObject => array(value.map(int));
export const ref = (id: ObjectId): PdfObject => ({kind: 'reference', id});
export const stream = (dictionary: PdfDictionary, content: Uint8Array | string): PdfObject => ({kind: 'stream', value: {dict: dictionary, content: typeof content === 'string' ? Buffer.from(content) : content}});
export function synth(document: Document, media: readonly [number, number, number, number], pageExtra: PdfDictionary, resources: PdfDictionary, content: string): Uint8Array {return synthBytes(document, media, pageExtra, resources, Buffer.from(content));}
export function synthBytes(document: Document, media: readonly [number, number, number, number], pageExtra: PdfDictionary, resources: PdfDictionary, content: Uint8Array): Uint8Array {
  const pagesId = document.newObjectId(), resourceId = document.addObject({kind: 'dictionary', value: resources}), contentId = document.addObject(stream(dict(), content));
  const page = dict({Type: name('Page'), Parent: ref(pagesId), MediaBox: array(media.map(real)), Contents: ref(contentId), Resources: ref(resourceId)});
  for (const [key, value] of pageExtra) page.set(key, value);
  const pageId = document.addObject({kind: 'dictionary', value: page}); document.objects.set(idKey(pagesId), {id: pagesId, value: dictionary({Type: name('Pages'), Kids: array([ref(pageId)]), Count: int(1)})});
  const catalogId = document.addObject(dictionary({Type: name('Catalog'), Pages: ref(pagesId)})); document.trailer.set('Root', ref(catalogId)); const output: number[] = []; document.saveTo(output); return Uint8Array.from(output);
}
export function page(resources: PdfDictionary, content: string): Uint8Array {return synth(Document.withVersion('1.5'), [0, 0, 200, 100], dict(), resources, content);}
export async function render(bytes: Uint8Array): Promise<RgbImage> {const meta = await PdfMeta.open(bytes); assert.ok(meta !== null, 'object model'); const image = renderPage(meta, 0, 1); assert.ok(image !== null, 'render'); return image;}
export type RGB = readonly [number, number, number];
export function px(image: RgbImage, x: number, y: number): RGB {const at = (y * image.width + x) * 3, red = image.data[at], green = image.data[at + 1], blue = image.data[at + 2]; assert.ok(red !== undefined && green !== undefined && blue !== undefined); return [red, green, blue];}
export function near(a: RGB, b: RGB, tolerance: number): boolean {return a.every((value, index) => Math.abs(value - b[index]) <= tolerance);}
export const WHITE: RGB = [255, 255, 255], RED: RGB = [255, 0, 0];
export function inkIn(image: RgbImage, x0: number, y0: number, x1: number, y1: number): number {let count = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (!px(image, x, y).every((value, index) => value === WHITE[index])) count++; return count;}
export const jpxFixture = (file: string): Buffer => readFileSync(new URL(`./fixtures/jpx/${file}`, import.meta.url));
