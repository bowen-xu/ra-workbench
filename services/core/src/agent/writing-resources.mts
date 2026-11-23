// Original agent/writing_resources.rs, c54f796: fixed locator and finite queries borrow caller-owned SQL.
import type {HostResourceFile} from '@research-assistant/workbench-backend-sdk/writing-project';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {AppStore} from '../storage/index.mts';
import type {Connection} from '../storage/connection.mts';
import {manuscriptSourceDirectory} from '../scoped-text-files/legacy.mts';
import type {WritingContextReader} from './writing-context.mts';
import {ContextCatalogReadError} from './context-catalog.mts';
import {writingScope} from './context-session/permissions.mts';
import {resource} from './context-session/resource-grants.mts';
export type WritingResourceFile = HostResourceFile;
export type SourceDirectory = (root: string, manuscript: string) => string;
export function sourceDirectory(root: string, manuscript: string): string {try {return manuscriptSourceDirectory(root, manuscript);} catch (cause) {throw String(cause);}}
export interface WritingResourceSource {sourceDirectory: SourceDirectory; isTextPath(path: string): boolean; listHostFiles(db: Connection, manuscript: string): Promise<readonly WritingResourceFile[]>; listTextPaths(db: Connection, manuscript: string): Promise<readonly string[]>}
export interface WritingScopeReader {available(): void; isTextPath(path: string): boolean; listTextPaths(db: Connection, manuscript: string): Promise<readonly string[]>}
export type OwnedWritingScope = WritingScopeReader;
export async function nativeScopeForContext(store: AppStore, record: SubmissionRecord): Promise<OwnedWritingScope | null> {const needed = writingScope(record) !== null || record.input.context.some(source => resource(source)?.kind === 'manuscript'); if (!needed) return null; const binding = store.nativeWritingContext(); if (binding === null || binding === undefined) return null; const {ScopeResourceResult} = await import('../runtime-plugins/writing-projects/context/scope.mts'); try {return new ScopeResourceResult({ok: true, value: await binding.scopeResources()});} catch (cause) {if (!(cause instanceof ContextCatalogReadError)) throw cause; return new ScopeResourceResult({ok: false, error: cause});}}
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
