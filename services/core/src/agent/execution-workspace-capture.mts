// Original captured native workspace input and finite workspace resource index operations.
import type { WorkspaceInput, WorkspaceLease, WorkspaceStore } from './workspace.mts';
import type { WorkspaceContextError } from './workspace-context.mts';
import type { EditorVersion, FileVersion, WorkspaceIdentity, WorkspaceManifest } from '@research-assistant/agent-core/workspace';
import type { Connection } from '../storage/connection.mts';
import type { CheckpointRecord } from './workspace-checkpoint-contracts.mts';

export interface EditorBuffer {
  path: string;
  expectedDiskSha256: string;
  editor: EditorVersion;
  text: string;
}

export interface ExecutionWorkspaceRequest {
  resourceId: string;
  buffers: readonly EditorBuffer[];
}

export class ExecutionWorkspaceSnapshot {
  constructor(readonly manifest: WorkspaceManifest, readonly inputs: readonly WorkspaceInput[]) { }
  async create(store: WorkspaceStore): Promise<WorkspaceLease> {
    try {
      return await store.create(this.manifest, this.inputs);
    } catch {
      throw 'unavailable';
    }
  }
}

export interface ExecutionWorkspaceSource {
  snapshot(db: Connection, root: string, scope: WorkspaceIdentity, request: ExecutionWorkspaceRequest): Promise<ExecutionWorkspaceSnapshot>;
  checkUnregistered(db: Connection, workspaceResource: string, path: string): Promise<void>;
  checkRegistered(db: Connection, workspaceResource: string, path: string, before: FileVersion): Promise<void>;
  registerCreated(db: Connection, workspaceResource: string, path: string, actual: FileVersion): Promise<void>;
  updateRegistered(db: Connection, workspaceResource: string, path: string, before: FileVersion, actual: FileVersion | null): Promise<void>;
  readCheckpoint(db: Connection, workspaceResource: string, path: string): Promise<CheckpointRecord | null>;
}
export * as snapshot from './execution-workspace-capture/snapshot.mts';
export * as absence from './execution-workspace-capture/absence.mts';
export * as index from './execution-workspace-capture/index.mts';
export type ReadCheckpoint = ExecutionWorkspaceSource['readCheckpoint'];
