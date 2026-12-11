// Original core/agent/retrieval_context.rs, c54f796: consume an existing trace, never execute retrieval.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { retrievalContext, type ContextText } from '@research-assistant/agent-core/submission';
import { rustTrim, hasControl } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../storage/connection.mts';
import { SqlRepositoryError } from './repository/sql-error.mts';

export class RetrievalContextError extends Error {
  constructor(readonly kind: 'Invalid' | 'Conflict') {
    super(kind === 'Invalid' ? 'retrieval selection is invalid' : 'retrieval trace is unavailable or no longer matches its scope');
    this.name = 'RetrievalContextError';
  }
}

export class RetrievalSelection {
  constructor(readonly traceId: string, readonly query: string) { }
  validate(): void {
    if (rustTrim(this.traceId) === '' || Buffer.byteLength(this.traceId) > 160 || hasControl(this.traceId) || rustTrim(this.query) === '' || Buffer.byteLength(this.query) > 16384 || hasControl(this.query)) {
      throw new RetrievalContextError('Invalid');
    }
  }
}
export const RetrievalSelectionSerde = defineSerde<RetrievalSelection>({
  kind: 'transform',
  shape: {
    kind: 'struct',
    denyUnknown: true,
    fields: { traceId: { shape: { kind: 'string' } }, query: { shape: { kind: 'string' } } },
  },
  decode(value) {
    const selection = value as {
      traceId: string;
      query: string;
    };
    return new RetrievalSelection(selection.traceId, selection.query);
  },
  encode(value) {
    const selection = value as RetrievalSelection;
    return { traceId: selection.traceId, query: selection.query };
  },
});
export type RetrievalScope = {
  kind: 'conversation';
  conversationId: string;
} | {
  kind: 'source';
  sourceId: string;
  snapshotId: string;
} | {
  kind: 'workspace';
  workspaceId: string;
} | {
  kind: 'note';
  resourceId: string;
  anchorKey: string;
};
export const RetrievalScope = {
  Conversation: (conversationId: string): RetrievalScope => ({ kind: 'conversation', conversationId }),
  Source: (sourceId: string, snapshotId: string): RetrievalScope => ({
    kind: 'source',
    sourceId,
    snapshotId,
  }),
  Workspace: (workspaceId: string): RetrievalScope => ({ kind: 'workspace', workspaceId }),
  Note: (resourceId: string, anchorKey: string): RetrievalScope => ({
    kind: 'note',
    resourceId,
    anchorKey,
  }),
};
/** Owned values from the existing preview trace loader, preserving the original representation. */
export interface LoadedRetrievalContext {
  traceId: string;
  contextText: string;
}
/** Operations borrow the caller's SQL connection. No connection creation or commit escapes this port. */
export interface RetrievalTraceSource {
  loadForScope(connection: Connection, traceId: string, scopeId: string | null, query: string): Promise<LoadedRetrievalContext>;
  markSent(connection: Connection, traceId: string): Promise<void>;
}

export async function consumeIn(source: RetrievalTraceSource, connection: Connection, selection: RetrievalSelection, scope: RetrievalScope): Promise<ContextText> {
  try {
    return await consumeInSql(source, connection, selection, scope);
  } catch (cause) {
    throw (cause as SqlRepositoryError<RetrievalContextError>).domainOr(new RetrievalContextError('Conflict'));
  }
}

export async function consumeInSql(source: RetrievalTraceSource, connection: Connection, selection: RetrievalSelection, scope: RetrievalScope): Promise<ContextText> {
  let scopeId: string | null;
  let resourceId: string;
  let anchor: Record<string, string>;
  switch (scope.kind) {
    case 'conversation':
      scopeId = null;
      resourceId = 'global-research';
      anchor = { conversationId: scope.conversationId };
      break;
    case 'source':
      scopeId = scope.sourceId;
      resourceId = scope.sourceId;
      anchor = { sourceId: scope.sourceId, snapshotId: scope.snapshotId };
      break;
    case 'workspace':
      scopeId = null;
      resourceId = 'global-research';
      anchor = { workspaceId: scope.workspaceId };
      break;
    case 'note':
      scopeId = null;
      resourceId = scope.resourceId;
      anchor = { [scope.anchorKey]: scope.resourceId };
      break;
  }
  return consumeScopedInSql(source, connection, selection, {
    scopeId,
    resourceId,
    anchor,
  });
}

export async function consumeScopedInSql(source: RetrievalTraceSource, connection: Connection, selection: RetrievalSelection, scope: {
  readonly scopeId: string | null;
  readonly resourceId: string;
  readonly anchor: Readonly<Record<string, string>>;
}): Promise<ContextText> {
  try {
    selection.validate();
  } catch (cause) {
    throw SqlRepositoryError.domain(cause);
  }
  const anchor: JsonValue = {
    ...scope.anchor,
    traceId: selection.traceId,
    query: selection.query,
  };
  const loaded = await source.loadForScope(connection, selection.traceId, scope.scopeId, selection.query);
  let context: ContextText;
  try {
    context = retrievalContext(loaded.traceId, scope.resourceId, 'trace:' + loaded.traceId, selection.query, loaded.contextText, Buffer.from(encodeCanonicalJsonValue(anchor)).toString('utf8'));
  } catch {
    throw SqlRepositoryError.domain(new RetrievalContextError('Invalid'));
  }
  await source.markSent(connection, selection.traceId);
  return context;
}
