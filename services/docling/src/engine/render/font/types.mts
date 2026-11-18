/** Original font program/outline declarations, not a second parser implementation. */
import type * as tinySkia from 'tiny-skia';
import type { Mat } from '../geom.mts';
import type { ObjectId, PdfDictionary } from '../../pdf/object-model.mts';
import type { Type1Font } from './type1.mts';
import type { FallbackFace } from './fallback.mts';
export interface GlyphPath { path: tinySkia.Path | null; advance: number }
export interface Type3 { fontMatrix: Mat; charProcs: Map<string, ObjectId>; resources: PdfDictionary | null }
export type Program = { kind: 'Sfnt'; data: Uint8Array; matrix: Mat; cidToGid: Map<number, number> | null; hasCmap: boolean; hasGlyf: boolean; names: Map<string, number> }
  | { kind: 'Cff'; data: Uint8Array; matrix: Mat; cidToGid: Map<number, number> | null; names: Map<string, number> }
  | { kind: 'Type1'; font: Type1Font; matrix: Mat }
  | { kind: 'Fallback'; face: FallbackFace; matrix: Mat }
  | { kind: 'None' };
export type CidToGid = { kind: 'Identity' } | { kind: 'Map'; data: Uint8Array };
