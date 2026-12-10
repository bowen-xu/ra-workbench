// Original agent/writing_resources.rs, c54f796: fixed locator and finite queries borrow caller-owned SQL.
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {AppStore} from '../storage/index.mts';
import type {Connection} from '../storage/connection.mts';
import {scopedSourceDirectory} from '../scoped-text-files/legacy.mts';
import type {WritingContextReader} from './writing-context.mts';
import {ContextCatalogReadError} from './context-catalog.mts';
export interface WritingResourceFile {readonly relativePath: string; readonly kind: string; readonly sha256: string}
export type SourceDirectory = (root: string, manuscript: string) => string;
export function sourceDirectory(root: string, manuscript: string): string {try {return scopedSourceDirectory(root, manuscript);} catch (cause) {throw String(cause);}}
export interface WritingResourceSource {sourceDirectory: SourceDirectory; isTextPath(path: string): boolean; listHostFiles(db: Connection, manuscript: string): Promise<readonly WritingResourceFile[]>; listTextPaths(db: Connection, manuscript: string): Promise<readonly string[]>}
export interface WritingScopeReader {available(): void; isTextPath(path: string): boolean; listTextPaths(db: Connection, manuscript: string): Promise<readonly string[]>}
export type OwnedWritingScope = WritingScopeReader;
export async function nativeScopeForContext(_store: AppStore, _record: SubmissionRecord): Promise<OwnedWritingScope | null> {return null;}
export class WritingScope {
  private constructor(readonly kind: 'static' | 'native', readonly source: WritingResourceSource | WritingScopeReader) {}
  static Static(source: WritingResourceSource): WritingScope {return new WritingScope('static', source);}
  static Native(source: WritingScopeReader): WritingScope {return new WritingScope('native', source);}
  require(): this {if (this.kind === 'native') (this.source as WritingScopeReader).available(); return this;}
  isTextPath(path: string): boolean {return this.source.isTextPath(path);}
  async listTextPaths(db: Connection, manuscript: string): Promise<readonly string[]> {if (this.kind === 'native') return this.source.listTextPaths(db, manuscript); try {return await this.source.listTextPaths(db, manuscript);} catch {throw new ContextCatalogReadError('Unavailable');}}
}
export function contextScope(source: WritingResourceSource | null, reader: WritingContextReader | null): WritingScope | null {return reader?.resourceScope() ?? (source === null ? null : WritingScope.Static(source));}
// Original test_sources module is cfg(test), not part of the production closure.
