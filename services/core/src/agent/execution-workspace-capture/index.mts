// Original finite static file index dispatch and original source failure ownership.
import type { Connection } from '../../storage/connection.mts';
import type { FileVersion } from '@research-assistant/agent-core/workspace';
import { isWorkspaceContextError, workspaceContextErrorMessage, type WorkspaceContextError } from '../workspace-context.mts';
import { WorkspaceSubmissionError } from '../workspace-submission.mts';
import { Error as WorkspaceError } from '../workspace-submission/workspace.mts';
import { NativeHostError } from '../../runtime-plugins/native/diagnostics.mts';
import type { ExecutionWorkspaceSource } from '../execution-workspace-capture.mts';

export class IndexFailure extends Error {
  constructor(readonly kind: 'Original' | 'Source', readonly original: WorkspaceContextError | NativeHostError) {
    super(typeof original === 'string' ? workspaceContextErrorMessage(original) : original.message, { cause: original });
  }
  map(original: (cause: WorkspaceContextError) => WorkspaceError) {
    if (this.kind === 'Original') {
      if (!isWorkspaceContextError(this.original))
        throw this.original;
      return original(this.original);
    }
    if (!(this.original instanceof NativeHostError))
      throw this.original;
    return WorkspaceError.from(WorkspaceSubmissionError.fromNative(this.original));
  }
}

export class FileIndex {
  private constructor(private readonly value: ExecutionWorkspaceSource | null) { }
  static original(source: ExecutionWorkspaceSource | null) {
    return new FileIndex(source);
  }
  clone(): FileIndex {
    return new FileIndex(this.value);
  }
  private source() {
    if (this.value === null)
      throw new IndexFailure('Original', 'unavailable');
    return this.value;
  }
  async checkUnregistered(db: Connection, workspaceResource: string, path: string) {
    try {
      return await this.source().checkUnregistered(db, workspaceResource, path);
    } catch (cause) {
      if (cause instanceof IndexFailure)
        throw cause;
      if (isWorkspaceContextError(cause))
        throw new IndexFailure('Original', cause);
      throw cause;
    }
  }
  async checkRegistered(db: Connection, workspaceResource: string, path: string, before: FileVersion) {
    try {
      return await this.source().checkRegistered(db, workspaceResource, path, before);
    } catch (cause) {
      if (cause instanceof IndexFailure)
        throw cause;
      if (isWorkspaceContextError(cause))
        throw new IndexFailure('Original', cause);
      throw cause;
    }
  }
  async registerCreated(db: Connection, workspaceResource: string, path: string, actual: FileVersion) {
    try {
      return await this.source().registerCreated(db, workspaceResource, path, actual);
    } catch (cause) {
      if (cause instanceof IndexFailure)
        throw cause;
      if (isWorkspaceContextError(cause))
        throw new IndexFailure('Original', cause);
      throw cause;
    }
  }
  async updateRegistered(db: Connection, workspaceResource: string, path: string, before: FileVersion, actual: FileVersion | null) {
    try {
      return await this.source().updateRegistered(db, workspaceResource, path, before, actual);
    } catch (cause) {
      if (cause instanceof IndexFailure)
        throw cause;
      if (isWorkspaceContextError(cause))
        throw new IndexFailure('Original', cause);
      throw cause;
    }
  }
}
