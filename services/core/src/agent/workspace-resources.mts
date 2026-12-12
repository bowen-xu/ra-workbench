// Original agent/workspace_resources, c54f796: fixed locator and finite queries borrow caller-owned SQL.
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { AppStore } from '../storage/index.mts';
import type { Connection } from '../storage/connection.mts';
import { scopedSourceDirectory } from '../scoped-text-files/legacy.mts';
import type { WorkspaceContextReader } from './workspace-context.mts';
import { ContextCatalogReadError } from './context-catalog.mts';

export interface WorkspaceResourceFile {
  readonly relativePath: string;
  readonly kind: string;
  readonly sha256: string;
}
export type SourceDirectory = (root: string, workspaceResource: string) => string;

export function sourceDirectory(root: string, workspaceResource: string): string {
  try {
    return scopedSourceDirectory(root, workspaceResource);
  } catch (cause) {
    throw String(cause);
  }
}

export interface WorkspaceResourceSource {
  sourceDirectory: SourceDirectory;
  isTextPath(path: string): boolean;
  listHostFiles(db: Connection, workspaceResource: string): Promise<readonly WorkspaceResourceFile[]>;
  listTextPaths(db: Connection, workspaceResource: string): Promise<readonly string[]>;
}

export interface WorkspaceScopeReader {
  available(): void;
  isTextPath(path: string): boolean;
  listTextPaths(db: Connection, workspaceResource: string): Promise<readonly string[]>;
}
export type OwnedWorkspaceScope = WorkspaceScopeReader;

export async function nativeScopeForContext(_store: AppStore, _record: SubmissionRecord): Promise<OwnedWorkspaceScope | null> {
  return null;
}

export class WorkspaceScope {
  private constructor(readonly kind: 'static' | 'native', readonly source: WorkspaceResourceSource | WorkspaceScopeReader) { }
  static Static(source: WorkspaceResourceSource): WorkspaceScope {
    return new WorkspaceScope('static', source);
  }
  static Native(source: WorkspaceScopeReader): WorkspaceScope {
    return new WorkspaceScope('native', source);
  }
  require(): this {
    if (this.kind === 'native')
      (this.source as WorkspaceScopeReader).available();
    return this;
  }
  isTextPath(path: string): boolean {
    return this.source.isTextPath(path);
  }
  async listTextPaths(db: Connection, workspaceResource: string): Promise<readonly string[]> {
    if (this.kind === 'native') {
      return this.source.listTextPaths(db, workspaceResource);
    }
    try {
      return await this.source.listTextPaths(db, workspaceResource);
    } catch {
      throw new ContextCatalogReadError('Unavailable');
    }
  }
}

export function contextScope(source: WorkspaceResourceSource | null, reader: WorkspaceContextReader | null): WorkspaceScope | null {
  return reader?.resourceScope() ?? (source === null ? null : WorkspaceScope.Static(source));
}
// Original test_sources module is cfg(test), not part of the production closure.
