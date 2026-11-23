// Original prepare_status/source_error.rs: preserve original SQL class and actual source provenance.
import {SqlImmediateDiagnostic, SqlImmediateFailure} from '../../../data-interface/sql-immediate/types.mts';
import type {ContextPrepareScopeFailure} from '../../../data-interface/sql-immediate/context-prepare/mutation.mts';
import {WritingSubmissionError, WritingStorageError, type WritingSourceDiagnostic} from '../../writing-submission.mts';
import {Error} from '../prepare-status.mts';
import {intoWritingSubmissionError} from '../../../runtime-plugins/writing-projects/context/scope.mts';
export interface ContextSourceFailure {code: 'storage'; reason: SqlImmediateFailure; contextSource: {conversationId: string; requestId: string; source: WritingSourceDiagnostic}}
export function runtime(error: WritingSubmissionError, conversation: string, request: string): Error {const [original, source] = error.splitSource(); const storage = original.kind === 'Storage' && original.original instanceof WritingStorageError ? original.original.intoInner() : new SqlImmediateFailure('Unavailable', SqlImmediateDiagnostic.forOperation(request, undefined, 'context-prepare-source', 'context_prepare_source_unavailable')); return withSource(storage, source, conversation, request);}
export function scope(error: ContextPrepareScopeFailure, conversation: string, request: string): Error {const [, source] = intoWritingSubmissionError(error.catalog).splitSource(); return withSource(error.error, source, conversation, request);}
export function withSource(error: SqlImmediateFailure, source: WritingSourceDiagnostic | null, conversation: string, request: string): Error {return source === null ? new Error('Storage', error) : new Error('Source', {code: 'storage', reason: error, contextSource: {conversationId: conversation, requestId: request, source}});}
