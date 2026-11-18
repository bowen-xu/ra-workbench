// Original agent/context_catalog.rs. Every catalog callback borrows the caller's connection; no owner, transaction, or arbitrary SQL enters policy.
import type {Connection} from '../storage/connection.mts';
import type {WritingResourceSource} from './writing-resources.mts';
export type ContextCatalogEntries = readonly (readonly [string, string])[];
export class ContextCatalogError extends Error {readonly kind = 'Unavailable'; constructor() {super('Unavailable'); this.name = 'ContextCatalogError';}}
export type Query = (db: Connection, query: string) => ContextCatalogEntries | Promise<ContextCatalogEntries>;
/** Original nullable callback fields. The PaperCatalogReader trait adapter below owns the original error mapping. */
export class ContextCatalogSource {
  constructor(public searchPapers: Query | null = null, public listPdfAttachments: Query | null = null, public searchManuscripts: Query | null = null) {}
}
export interface ContextCatalogFailureFields {
  readonly code: string; readonly message: string; readonly packageKey: string; readonly phase: string; readonly safeCause: string;
  readonly resourceId: string | null; readonly resourceVersion: number | null; readonly sqliteCode: string | null; readonly sqliteExtendedCode: number | null;
}
export class ContextCatalogFailure extends Error implements ContextCatalogFailureFields {
  readonly code: string; readonly packageKey: string; readonly phase: string; readonly safeCause: string;
  readonly resourceId: string | null; readonly resourceVersion: number | null; readonly sqliteCode: string | null; readonly sqliteExtendedCode: number | null;
  constructor(value: ContextCatalogFailureFields) {
    super(value.message); this.name = 'ContextCatalogFailure'; this.code = value.code; this.packageKey = value.packageKey; this.phase = value.phase; this.safeCause = value.safeCause;
    this.resourceId = value.resourceId; this.resourceVersion = value.resourceVersion; this.sqliteCode = value.sqliteCode; this.sqliteExtendedCode = value.sqliteExtendedCode;
  }
  diagnostic(): string {
    let text = `${this.code}: ${this.message}; packageKey=${this.packageKey}; phase=${this.phase}; cause=${this.safeCause}`;
    if (this.resourceId !== null) text += `; resourceId=${this.resourceId}`;
    if (this.resourceVersion !== null) text += `; resourceVersion=${this.resourceVersion}`;
    if (this.sqliteCode !== null) text += `; sqliteCode=${this.sqliteCode}`;
    if (this.sqliteExtendedCode !== null) text += `; sqliteExtendedCode=${this.sqliteExtendedCode}`;
    return text;
  }
  override toString(): string {return this.diagnostic();}
  clone(): ContextCatalogFailure {return new ContextCatalogFailure(this);}
  toJSON() {return {code: this.code, message: this.message, packageKey: this.packageKey, phase: this.phase, safeCause: this.safeCause,
    ...(this.resourceId === null ? {} : {resourceId: this.resourceId}), ...(this.resourceVersion === null ? {} : {resourceVersion: this.resourceVersion}),
    ...(this.sqliteCode === null ? {} : {sqliteCode: this.sqliteCode}), ...(this.sqliteExtendedCode === null ? {} : {sqliteExtendedCode: this.sqliteExtendedCode})};}
}
export class ContextCatalogReadError extends Error {
  constructor(readonly kind: 'Unavailable' | 'SourceUnavailable' | 'Native', readonly original: ContextCatalogFailure | null = null) {super(kind === 'Native' && original !== null ? original.diagnostic() : kind); this.name = 'ContextCatalogReadError';}
  clone(): ContextCatalogReadError {return new ContextCatalogReadError(this.kind, this.original?.clone() ?? null);}
}
/** Only literature inventory varies; Core keeps grouping and permissions. */
export interface PaperCatalogReader {
  searchPapers(db: Connection, query: string): Promise<ContextCatalogEntries>;
  listPdfAttachments(db: Connection, paper: string): Promise<ContextCatalogEntries>;
}
/** A directory lookup neither authorizes a manuscript nor freezes files for later tools. */
export interface ManuscriptCatalogReader {
  searchManuscripts(db: Connection, query: string): Promise<ContextCatalogEntries>;
  listTextPaths(db: Connection, manuscript: string): Promise<readonly string[]>;
}
export class StaticManuscriptCatalog implements ManuscriptCatalogReader {
  constructor(readonly catalog: ContextCatalogSource, readonly resources: WritingResourceSource | null) {}
  async searchManuscripts(db: Connection, query: string): Promise<ContextCatalogEntries> {
    const read = this.catalog.searchManuscripts; if (read === null) throw new ContextCatalogReadError('Unavailable');
    try {return await read(db, query);} catch {throw new ContextCatalogReadError('Unavailable');}
  }
  async listTextPaths(db: Connection, manuscript: string): Promise<readonly string[]> {
    if (this.resources === null) throw new ContextCatalogReadError('Unavailable');
    try {return await this.resources.listTextPaths(db, manuscript);} catch {throw new ContextCatalogReadError('Unavailable');}
  }
}
/** Actual port of `impl PaperCatalogReader for ContextCatalogSource`; separate from nullable fields with the same Rust names. */
export function paperCatalogReader(catalog: ContextCatalogSource): PaperCatalogReader {
  return {
    async searchPapers(db, query) {const read = catalog.searchPapers; if (read === null) throw new ContextCatalogReadError('SourceUnavailable'); try {return await read(db, query);} catch {throw new ContextCatalogReadError('Unavailable');}},
    async listPdfAttachments(db, paper) {const read = catalog.listPdfAttachments; if (read === null) throw new ContextCatalogReadError('SourceUnavailable'); try {return await read(db, paper);} catch {throw new ContextCatalogReadError('Unavailable');}},
  };
}
