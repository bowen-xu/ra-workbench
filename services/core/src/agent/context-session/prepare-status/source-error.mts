// Original prepare_status/source_error.rs: preserve original SQL class and actual source provenance.
import { SqlImmediateDiagnostic, SqlImmediateFailure } from '../../../data-interface/sql-immediate/types.mts';
import type { ContextPrepareScopeFailure } from '../../../data-interface/sql-immediate/context-prepare/mutation.mts';
import { WorkspaceSubmissionError, WorkspaceStorageError, intoWorkspaceSubmissionError, type WorkspaceSourceDiagnostic } from '../../workspace-submission.mts';
import { Error } from '../prepare-status.mts';

export interface ContextSourceFailure {
  code: 'storage';
  reason: SqlImmediateFailure;
  contextSource: {
    conversationId: string;
    requestId: string;
    source: WorkspaceSourceDiagnostic;
  };
}

export function runtime(error: WorkspaceSubmissionError, conversation: string, request: string): Error {
  const [original, source] = error.splitSource();
  const storage = original.kind === 'Storage' && original.original instanceof WorkspaceStorageError ? original.original.intoInner() : new SqlImmediateFailure('Unavailable', SqlImmediateDiagnostic.forOperation(request, undefined, 'context-prepare-source', 'context_prepare_source_unavailable'));
  return withSource(storage, source, conversation, request);
}

export function scope(error: ContextPrepareScopeFailure, conversation: string, request: string): Error {
  const [, source] = intoWorkspaceSubmissionError(error.catalog).splitSource();
  return withSource(error.error, source, conversation, request);
}

export function withSource(error: SqlImmediateFailure, source: WorkspaceSourceDiagnostic | null, conversation: string, request: string): Error {
  return source === null ? new Error('Storage', error) : new Error('Source', {
    code: 'storage',
    reason: error,
    contextSource: {
      conversationId: conversation,
      requestId: request,
      source,
    },
  });
}
