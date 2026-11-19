// Original core/agent/retrieval_context.rs, c54f796: consume an existing trace, never execute retrieval.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {retrievalContext, type ContextText} from '@research-assistant/agent-core/submission';
import {rustTrim, hasControl} from '@research-assistant/agent-core/primitives';
import type {Connection} from '../storage/connection.mts';
import {SqlRepositoryError} from './repository/sql-error.mts';
export class RetrievalContextError extends Error {
  constructor(readonly kind: 'Invalid' | 'Conflict') {super(kind === 'Invalid' ? 'retrieval selection is invalid' : 'retrieval trace is unavailable or no longer matches its scope'); this.name = 'RetrievalContextError';}
}
export class RetrievalSelection {
  constructor(readonly traceId: string, readonly query: string) {}
  validate(): void {if (rustTrim(this.traceId) === '' || Buffer.byteLength(this.traceId) > 160 || hasControl(this.traceId) || rustTrim(this.query) === '' || Buffer.byteLength(this.query) > 16_384 || hasControl(this.query)) throw new RetrievalContextError('Invalid');}
}
export const RetrievalSelectionSerde = defineSerde<RetrievalSelection>({kind: 'transform', shape: {kind: 'struct', denyUnknown: true, fields: {traceId: {shape: {kind: 'string'}}, query: {shape: {kind: 'string'}}}}, decode(value) {const selection = value as {traceId: string; query: string}; return new RetrievalSelection(selection.traceId, selection.query);}, encode(value) {const selection = value as RetrievalSelection; return {traceId: selection.traceId, query: selection.query};}});
export type RetrievalScope = {kind: 'conversation'; conversationId: string} | {kind: 'paper'; paperId: string; snapshotId: string} | {kind: 'manuscript'; manuscriptId: string} | {kind: 'note'; resourceId: string; anchorKey: string};
export const RetrievalScope = {Conversation: (conversationId: string): RetrievalScope => ({kind: 'conversation', conversationId}), Paper: (paperId: string, snapshotId: string): RetrievalScope => ({kind: 'paper', paperId, snapshotId}), Manuscript: (manuscriptId: string): RetrievalScope => ({kind: 'manuscript', manuscriptId}), Note: (resourceId: string, anchorKey: string): RetrievalScope => ({kind: 'note', resourceId, anchorKey})};
/** Owned values from the existing preview trace loader, preserving the original representation. */
export interface LoadedRetrievalContext {traceId: string; contextText: string}
/** Operations borrow the caller's SQL connection. No connection creation or commit escapes this port. */
export interface RetrievalTraceSource {
  loadForScope(connection: Connection, traceId: string, scopeId: string | null, query: string): Promise<LoadedRetrievalContext>;
  markSent(connection: Connection, traceId: string): Promise<void>;
}
export async function consumeIn(source: RetrievalTraceSource, connection: Connection, selection: RetrievalSelection, scope: RetrievalScope): Promise<ContextText> {
  try {return await consumeInSql(source, connection, selection, scope);} catch (cause) {throw (cause as SqlRepositoryError<RetrievalContextError>).domainOr(new RetrievalContextError('Conflict'));}
}
export async function consumeInSql(source: RetrievalTraceSource, connection: Connection, selection: RetrievalSelection, scope: RetrievalScope): Promise<ContextText> {
  try {selection.validate();} catch (cause) {throw SqlRepositoryError.domain(cause);}
  let scopeId: string | null, resourceId: string, anchor: JsonValue;
  switch (scope.kind) {
    case 'conversation': scopeId = null; resourceId = 'global-research'; anchor = {conversationId: scope.conversationId, traceId: selection.traceId, query: selection.query}; break;
    case 'paper': scopeId = scope.paperId; resourceId = scope.paperId; anchor = {paperId: scope.paperId, snapshotId: scope.snapshotId, traceId: selection.traceId, query: selection.query}; break;
    case 'manuscript': scopeId = null; resourceId = 'global-research'; anchor = {manuscriptId: scope.manuscriptId, traceId: selection.traceId, query: selection.query}; break;
    case 'note': scopeId = null; resourceId = scope.resourceId; anchor = {[scope.anchorKey]: scope.resourceId, traceId: selection.traceId, query: selection.query}; break;
  }
  const loaded = await source.loadForScope(connection, selection.traceId, scopeId, selection.query);
  let context: ContextText;
  try {context = retrievalContext(loaded.traceId, resourceId, 'trace:' + loaded.traceId, selection.query, loaded.contextText, Buffer.from(encodeCanonicalJsonValue(anchor)).toString('utf8'));} catch {throw SqlRepositoryError.domain(new RetrievalContextError('Invalid'));}
  await source.markSent(connection, selection.traceId);
  return context;
}
