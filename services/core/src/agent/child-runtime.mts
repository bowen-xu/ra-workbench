import { decodeJsonValue, isJsonObject, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
// Original agent/child_runtime.rs, c54f796: shared native scheduling and cancellation around existing host runner.
import { randomUUID } from 'node:crypto';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { isNilUuid, compareRustStrings, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { ConversationBinding } from '@research-assistant/agent-core/conversation';
import { RunError, ToolOutcomeDiagnostic, type RunLimits } from '@research-assistant/agent-core/runner';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { SubtaskSpec } from '@research-assistant/agent-core/subtasks';
import type { AppStore } from '../storage/index.mts';
import type { Connection } from '../storage/connection.mts';
import type { SqliteConversationCatalog } from './repository/catalog.mts';
import { SqliteSubmissionStore, retryFrozenIn } from './repository/submissions.mts';
import * as subtasks from './repository/subtasks.mts';
import { read as readApproval } from './repository/mcp-approvals.mts';
import { readFromRoot } from './mcp-config.mts';
import type { McpToolProvider } from './mcp-runtime.mts';
import type { AgentSessionService, OwnedTurn } from './service.mts';
import type { TaskCompletion } from './tasks.mts';
import { archive as archiveChild } from './child-archive.mts';
import * as notifications from './child-runtime/notifications.mts';

export class RuntimeUnavailable extends Error {
  constructor() {
    super('child runtime unavailable');
  }
}

export function runtimeIdentitiesMatch(installed: readonly (readonly [string, string, string])[], configured: [string, string, string][]): boolean {
  const compare = (a: readonly string[], b: readonly string[]): number => {
    for (let index = 0; index < 3; index++) {
      const result = compareRustStrings(a[index]!, b[index]!);
      if (result !== 0)
        return result;
    }
    return 0;
  };
  const original = [...installed].sort(compare);
  configured.sort(compare);
  return ownedValueEqual(original, configured);
}

export interface SpecInputs {
  parent_conversation_id: string;
  child_conversation_id: string;
  parent_context_snapshot_id: string;
  child_context_snapshot_id: string;
  parent_depth: number;
  parent_model_calls: bigint;
  parent_tool_calls: bigint;
  child_model_calls: bigint;
  child_tool_calls: bigint;
  parent_approved_servers: ReadonlySet<string>;
  child_approved_servers: ReadonlySet<string>;
}

export interface ParentBounds {
  depth: number;
  model_calls: bigint;
  tool_calls: bigint;
}

export class TrackingFailure {
  toJSON(): Readonly<Record<string, JsonValue>> {
    const value = decodeJsonValue(TrackingFailureSerde.encode(this));
    if (!isJsonObject(value)) {
      throw new TypeError('tracking failure must encode an object');
    }
    return value;
  }
  constructor(readonly childConversationId: string, readonly requestId: string, readonly turnId: string, readonly contextSnapshotId: string) { }
  toolError(expectedChild: string, parent: string, parentTurn: string, parentContext: string): RunError {
    if (this.childConversationId !== expectedChild) {
      return new RunError('ToolOutcomeUnknown');
    }
    try {
      return new RunError('ToolOutcomeUnknownDiagnostic', ToolOutcomeDiagnostic.tryFromValue({
        code: 'CHILD_TRACKING_UNCONFIRMED',
        phase: 'child-tracking',
        safeCause: 'child_cancellation_unconfirmed',
        conversationId: parent,
        requestId: this.requestId,
        turnId: parentTurn,
        contextSnapshotId: parentContext,
        childConversationId: this.childConversationId,
        childTurnId: this.turnId,
        childContextSnapshotId: this.contextSnapshotId,
      }));
    } catch {
      return new RunError('ToolOutcomeUnknown');
    }
  }
}
export const TrackingFailureSerde = defineSerde<TrackingFailure>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    childConversationId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    turnId: { shape: { kind: 'uuid' } },
    contextSnapshotId: { shape: { kind: 'uuid' } },
  },
});

export class ResumePreparationError extends Error {
  constructor(readonly kind: 'InvalidIdentity' | 'ParentBinding' | 'ChildBinding' | 'Task' | 'Submission' | 'ContextSnapshot') {
    super(kind);
  }
}

export async function resolveParentBounds(store: AppStore, conversation: string, context: string, rootLimits: RunLimits): Promise<ParentBounds> {
  let record;
  try {
    const guard = await store.sharedAgentConnection().lock();
    try {
      record = await subtasks.findByChild(guard.raw, conversation);
    } finally {
      await guard.close();
    }
  } catch {
    throw new RuntimeUnavailable();
  }
  if (record !== null) {
    if (record.status !== 'running' || record.child_context_snapshot_id !== context) {
      throw new RuntimeUnavailable();
    }
    return {
      depth: record.depth,
      model_calls: BigInt(record.model_calls),
      tool_calls: BigInt(record.tool_calls),
    };
  }
  return {
    depth: 0,
    model_calls: rootLimits.model_calls === null || rootLimits.model_calls > 16n ? 16n : rootLimits.model_calls,
    tool_calls: rootLimits.tool_calls === null || rootLimits.tool_calls > 64n ? 64n : rootLimits.tool_calls,
  };
}

export async function prepareResume(store: AppStore, catalog: SqliteConversationCatalog, parent: string, child: string, binding: ConversationBinding): Promise<readonly [subtasks.Record, SubmissionRecord]> {
  if ([parent, child].some(isNilUuid)) {
    throw new ResumePreparationError('InvalidIdentity');
  }
  try {
    await catalog.read(parent, binding);
  } catch {
    throw new ResumePreparationError('ParentBinding');
  }
  try {
    await catalog.read(child, binding);
  } catch {
    throw new ResumePreparationError('ChildBinding');
  }
  let task;
  try {
    const guard = await store.sharedAgentConnection().lock();
    try {
      task = await subtasks.findByChild(guard.raw, child);
    } finally {
      await guard.close();
    }
  } catch {
    throw new ResumePreparationError('Task');
  }
  if (task === null || task.parent_conversation_id !== parent || task.status !== 'recovery_required') {
    throw new ResumePreparationError('Task');
  }
  let record;
  try {
    record = await SqliteSubmissionStore.forApp(store).latestForConversation(child);
  } catch {
    throw new ResumePreparationError('Submission');
  }
  if (record.context_snapshot_id !== task.child_context_snapshot_id) {
    throw new ResumePreparationError('ContextSnapshot');
  }
  return [task, record];
}

export async function claimResume(store: AppStore, child: string): Promise<boolean> {
  return notifications.write(store, new RuntimeUnavailable(), async (db) => {
    try {
      const parent = await notifications.parent(db, child);
      const changed = await subtasks.claimForResume(db, child);
      return [changed, changed ? parent : null];
    } catch {
      throw new RuntimeUnavailable();
    }
  });
}

export async function createRetrySubmission(store: AppStore, child: string, previous: SubmissionRecord, copyScope: (tx: Connection, retry: SubmissionRecord) => Promise<void>): Promise<SubmissionRecord> {
  if (child !== previous.conversation_id)
    throw new RuntimeUnavailable();
  const sourceRequest = previous.request_id;
  const sourceContext = previous.context_snapshot_id;
  const retryRequest = randomUUID();
  return notifications.write(store, new RuntimeUnavailable(), async (db) => {
    let parent;
    try {
      parent = await notifications.parent(db, child);
    } catch {
      throw new RuntimeUnavailable();
    }
    if (parent === null)
      throw new RuntimeUnavailable();
    try {
      await db.exec('BEGIN DEFERRED');
    } catch {
      throw new RuntimeUnavailable();
    }
    try {
      let retry;
      try {
        retry = await retryFrozenIn(db, child, sourceRequest, retryRequest);
      } catch {
        throw new RuntimeUnavailable();
      }
      await copyScope(db, retry);
      let changed;
      try {
        changed = await subtasks.bindRetryContext(db, child, sourceContext, retry.context_snapshot_id);
      } catch {
        throw new RuntimeUnavailable();
      }
      if (!changed)
        throw new RuntimeUnavailable();
      try {
        await db.exec('COMMIT');
      } catch {
        throw new RuntimeUnavailable();
      }
      return [retry, parent];
    } catch (cause) {
      try {
        await db.exec('ROLLBACK');
      } catch { /* Original transaction drop cleanup. */
        /* Original transaction drop cleanup. */
      }
      throw cause;
    }
  });
}

export async function releaseResume(store: AppStore, child: string): Promise<void> {
  try {
    await notifications.write(store, new RuntimeUnavailable(), async (db) => {
      const parent = await notifications.parent(db, child);
      const changed = await subtasks.releaseResumeClaim(db, child);
      return [undefined, changed ? parent : null];
    });
  } catch { /* Original best-effort release leaves durable recovery state observable. */
    /* Original best-effort release leaves durable recovery state observable. */
  }
}

export function boundedSpecs(input: SpecInputs): readonly [SubtaskSpec, SubtaskSpec] {
  const parent: SubtaskSpec = {
    parent_conversation_id: input.parent_conversation_id,
    child_conversation_id: input.parent_conversation_id,
    parent_context_snapshot_id: input.parent_context_snapshot_id,
    child_context_snapshot_id: input.parent_context_snapshot_id,
    depth: input.parent_depth,
    model_calls: input.parent_model_calls,
    tool_calls: input.parent_tool_calls,
    approved_servers: new Set(input.parent_approved_servers),
  };
  const child: SubtaskSpec = {
    parent_conversation_id: input.parent_conversation_id,
    child_conversation_id: input.child_conversation_id,
    parent_context_snapshot_id: input.parent_context_snapshot_id,
    child_context_snapshot_id: input.child_context_snapshot_id,
    depth: Math.min(input.parent_depth + 1, 255),
    model_calls: input.child_model_calls < parent.model_calls ? input.child_model_calls : parent.model_calls,
    tool_calls: input.child_tool_calls < parent.tool_calls ? input.child_tool_calls : parent.tool_calls,
    approved_servers: new Set(input.child_approved_servers),
  };
  return [parent, child];
}

export async function persistRunning(store: AppStore, spec: SubtaskSpec): Promise<void> {
  await notifications.write(store, new RuntimeUnavailable(), async (db) => {
    try {
      await subtasks.insert(db, spec);
    } catch {
      throw new RuntimeUnavailable();
    }
    return [undefined, spec.parent_conversation_id];
  });
}
/** Original Unix MCP owner check. Invalid configuration clears the stale installed runtime. */
export async function mcpRuntimeForConversation(store: AppStore, sessions: AgentSessionService, conversation: string, namespaceTools = false): Promise<McpToolProvider | null> {
  await using runtime = await sessions.mcpRuntime();
  if (runtime === null)
    return null;
  let identities: [string, string, string][] | null = null;
  try {
    const configured = await readFromRoot(store.agentConfigurationDirectory());
    if (configured !== null) {
      const guard = await store.sharedAgentConnection().lock();
      try {
        const current: [string, string, string][] = [];
        for (const server of configured.filter(server => server.enabled)) {
          let approval;
          try {
            approval = await readApproval(guard.raw, server.serverId);
          } catch {
            continue;
          }
          if (approval !== null && approval.environment_id === server.environmentId && approval.revision === server.revision) {
            current.push([server.serverId, server.environmentId, server.revision]);
          }
        }
        identities = current;
      } finally {
        await guard.close();
      }
    }
  } catch {
    identities = null;
  }
  if (identities === null || !runtimeIdentitiesMatch(runtime.identities(), identities)) {
    await sessions.clearMcpRuntime();
    return null;
  }
  let childScope: ReadonlySet<string> | null = null;
  try {
    const guard = await store.sharedAgentConnection().lock();
    try {
      childScope = (await subtasks.findByChild(guard.raw, conversation))?.approved_servers ?? null;
    } finally {
      await guard.close();
    }
  } catch { /* Preserve the original optional child-row observation. */
    /* Preserve the original optional child-row observation. */
  }
  await using selected = childScope === null ? runtime.retain() : runtime.scoped(childScope);
  return namespaceTools ? selected.namespacedView() : selected.retain();
}

export async function failAndArchive(store: AppStore, catalog: SqliteConversationCatalog, child: string, request: string): Promise<void> {
  await finish(store, child, 'Failed');
  await archiveChild(store, catalog, child, request);
}

export function trackStarted(store: AppStore, sessions: AgentSessionService, parent: string, child: string, owned: OwnedTurn): void {
  try {
    sessions.tasks().linkChild(parent, child);
  } catch {
    try {
      sessions.tasks().cancel(child, owned.task.runId());
    } catch { /* Original cancellation request is best effort; terminal watcher still owns receipt. */
      /* Original cancellation request is best effort; terminal watcher still owns receipt. */
    }
    spawnFinish(store, child, owned);
    throw new RuntimeUnavailable();
  }
  spawnFinish(store, child, owned);
}

export function trackStartedAfterRestart(store: AppStore, sessions: AgentSessionService, parent: string, child: string, owned: OwnedTurn): void {
  let linked = true;
  try {
    if (sessions.tasks().hasActive(parent)) {
      sessions.tasks().linkChild(parent, child);
    }
  } catch {
    linked = false;
  }
  if (!linked) {
    try {
      sessions.tasks().cancel(child, owned.task.runId());
    } catch { /* Original best-effort cancellation. */
      /* Original best-effort cancellation. */
    }
    spawnFinish(store, child, owned);
    throw new RuntimeUnavailable();
  }
  spawnFinish(store, child, owned);
}

function spawnFinish(store: AppStore, child: string, owned: OwnedTurn): void {
  void (async () => {
    await finish(store, child, await owned.task.wait());
  })().catch(() => {
    /* Original detached Tokio task's join result is not observed. */
  });
}

async function finish(store: AppStore, child: string, completion: TaskCompletion): Promise<void> {
  const status: subtasks.Status = completion === 'Completed' ? 'completed' : completion === 'Canceled' ? 'canceled' : completion === 'Failed' ? 'failed' : 'recovery_required';
  try {
    await notifications.write(store, new RuntimeUnavailable(), async (db) => {
      const parent = await notifications.parent(db, child);
      await subtasks.finish(db, child, status);
      return [undefined, parent];
    });
  } catch { /* Original terminal reconciliation is best effort and durable row remains retryable. */
    /* Original terminal reconciliation is best effort and durable row remains retryable. */
  }
}
