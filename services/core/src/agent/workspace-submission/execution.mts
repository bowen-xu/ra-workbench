import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
// Original confirmed workspace input to the real model transport, tool registry and retained native session runner.
import { SubmissionError, type SubmissionRecord } from '@research-assistant/agent-core/submission';
import { ModelIdentitySerde, type ModelIdentity } from '@research-assistant/agent-core/protocol';
import { ModelError, type ModelTransport } from '@research-assistant/agent-core/model';
import { ConversationId } from '@research-assistant/agent-core/conversation';
import { OwnedToolRegistration } from '@research-assistant/agent-core/tool-registry';
import { WorkspaceSubmissionError, checkBinding, validateScope, type WorkspaceSubmissionService, type PreparedWorkspaceSubmission, type WorkspaceSubmissionReceipt } from '../workspace-submission.mts';
import { AgentModelPreparationError, AgentHost, ChatRequestPolicy } from '../model.mts';
import { AgentExecutionProfile } from '../execution-profile.mts';
import { AgentSessionService, SubmissionRunError } from '../service.mts';
import { SqliteSubmissionStore, AppImageMaterializer, read as readSubmission } from '../repository/submissions.mts';
import { SqliteConversationCatalog } from '../repository.mts';
import { SqliteSteeringStore } from '../repository/steering.mts';
import * as inputQueue from '../repository/input-queue.mts';
import { mcpRuntimeForConversation } from '../child-runtime.mts';
import { startPrepared, type SessionKind, type SessionStartFailure } from '../session-start.mts';
import { OwnedTask } from '../../runtime-plugins/native/owned-task.mts';
import type { AppStore } from '../../storage/index.mts';
import { bindingKind } from '../session-kinds.mts';
import { confirmScope } from './scope.mts';
import { isDevelopmentDataBuild } from '../../app/development-build.mts';
import { WORKSPACE_SUBMISSION_SQL as SQL } from './original-sql.mts';
import * as compaction from './compaction.mts';
import { forSubmissionWithMcpAndChild, type ChildSpawnContext } from './tools.mts';
import * as nativeAcceptance from './native-acceptance-transport.mts';

export { AgentExecutionProfile as WorkspaceExecutionProfile };

export interface WorkspaceExecutionConfirmation {
  receipt: WorkspaceSubmissionReceipt;
  contextSnapshotId: string;
  model: ModelIdentity;
}

export class WorkspaceStartError extends Error {
  constructor(readonly kind: 'Mismatch' | 'Preparation' | 'Model' | 'Run', readonly original: unknown = null) {
    super(kind === 'Mismatch' ? 'writing execution confirmation does not match the saved input' : original instanceof Error ? original.message : String(original), { cause: original });
  }
}

function startError(cause: unknown): never {
  if (cause instanceof WorkspaceStartError)
    throw cause;
  if (cause instanceof WorkspaceSubmissionError) {
    throw new WorkspaceStartError('Preparation', cause);
  }
  if (cause instanceof AgentModelPreparationError) {
    throw new WorkspaceStartError('Model', cause);
  }
  if (cause instanceof SubmissionRunError) {
    throw new WorkspaceStartError('Run', cause);
  }
  throw cause;
}
const sameModel = (a: ModelIdentity, b: ModelIdentity) => Buffer.from(ModelIdentitySerde.encode(a)).equals(Buffer.from(ModelIdentitySerde.encode(b)));

export async function startConfirmed(self: WorkspaceSubmissionService, sessions: AgentSessionService, prepared: PreparedWorkspaceSubmission, confirmation: WorkspaceExecutionConfirmation, profile: AgentExecutionProfile) {
  try {
    await validateStart(self, prepared, confirmation, profile);
    return await runPrepared(self, sessions, prepared, profile, confirmation.receipt.resource_id);
  } catch (cause) {
    startError(cause);
  }
}

export async function startQueuedConfirmed(self: WorkspaceSubmissionService, sessions: AgentSessionService, prepared: PreparedWorkspaceSubmission, confirmation: WorkspaceExecutionConfirmation, profile: AgentExecutionProfile, queueInput: readonly [string, bigint]) {
  try {
    await validateStartForQueue(self, prepared, confirmation, profile, queueInput);
    return await runPrepared(self, sessions, prepared, profile, confirmation.receipt.resource_id);
  } catch (cause) {
    startError(cause);
  }
}
/** The instructions of a session are those of the kind its conversation is bound under, as the package that provides it declares them; a store without that package provides no session of that kind. */
async function instructions(store: AppStore, conversation: string): Promise<string> {
  const kind = await bindingKind(store, conversation);
  const value = kind === null ? null : store.sessionKinds()?.instructions(kind) ?? null;
  if (value === null)
    throw new WorkspaceSubmissionError('Unavailable');
  return value;
}

async function runPrepared(self: WorkspaceSubmissionService, sessions: AgentSessionService, prepared: PreparedWorkspaceSubmission, profile: AgentExecutionProfile, workspaceResource: string) {
  const submissions = SqliteSubmissionStore.forApp(self.store);
  const existing = await sessions.existingSubmission(submissions, prepared.record);
  if (existing !== null)
    return existing;
  const resolvedProfile = profile.withPreparedModelLimits(prepared.model);
  let transport = await resolvedProfile.transportWithModelHistory(self.store, prepared.record, prepared.model, self.modelResolver, AgentHost.Writing);
  if (isDevelopmentDataBuild()) {
    try {
      transport = await nativeAcceptance.replace(self.store, workspaceResource, resolvedProfile.capabilities, transport);
    } catch (cause) {
      if (cause instanceof ModelError) {
        throw new AgentModelPreparationError('Transport', cause);
      }
      throw cause;
    }
  }
  const task = new OwnedTask(async () => {
    try {
      const db = await self.store.connection().catch(() => {
        throw new WorkspaceSubmissionError('Unavailable');
      });
      try {
        try {
          const row = await db.raw.get(SQL['execution.rs:run_prepared'][0], [prepared.record.conversation_id, prepared.record.request_id]);
          if (row === undefined)
            throw new WorkspaceSubmissionError('Unavailable');
          return { Ok: Boolean(Object.values(row)[0]) } as const;
        } catch (cause) {
          if (String(cause).includes('no such table'))
            return { Ok: false } as const;
          throw new WorkspaceSubmissionError('Unavailable');
        }
      } finally {
        await db.close();
      }
    } catch (cause) {
      if (cause instanceof WorkspaceSubmissionError)
        return { Err: cause } as const;
      throw cause;
    }
  });
  let result;
  try {
    result = await task.take();
  } catch {
    throw new WorkspaceSubmissionError('Unavailable');
  }
  if ('Err' in result)
    throw result.Err;
  return result.Ok ? startTransportWithImages(self, sessions, prepared.record, resolvedProfile, transport, workspaceResource) : startTransportWithWorkspace(self, sessions, prepared.record, resolvedProfile, transport, workspaceResource);
}

export async function validateStart(self: WorkspaceSubmissionService, prepared: PreparedWorkspaceSubmission, confirmation: WorkspaceExecutionConfirmation, profile: AgentExecutionProfile) {
  return validateStartForQueue(self, prepared, confirmation, profile, null);
}

export async function validateStartForQueue(self: WorkspaceSubmissionService, prepared: PreparedWorkspaceSubmission, confirmation: WorkspaceExecutionConfirmation, profile: AgentExecutionProfile, queueInput: readonly [string, bigint] | null) {
  if (self.store.workspaceResourceSource() === null && self.store.sessionKinds() === null) {
    throw new WorkspaceSubmissionError('Unavailable');
  }
  const record = prepared.record;
  if (prepared.model.isChatgpt() && profile.request_policy !== ChatRequestPolicy.ProviderDefault) {
    throw new AgentModelPreparationError('Transport', new ModelError('UnsupportedCapability'));
  }
  if (confirmation.receipt.conversation_id !== record.conversation_id || confirmation.receipt.request_id !== record.request_id || confirmation.contextSnapshotId !== record.context_snapshot_id || !sameModel(confirmation.model, record.input.model) || !sameModel(profile.model, record.input.model) || !sameModel(prepared.model.identity(), record.input.model) || prepared.model.reasoningEffort() !== record.input.reasoningEffort || prepared.model.serviceTier() !== record.input.serviceTier || record.input.reasoningEffort !== null && !profile.capabilities.reasoningEfforts.includes(record.input.reasoningEffort) || profile.max_output_tokens === 0 || profile.max_input_bytes === 0n || !profile.capabilities.tools) {
    throw new WorkspaceStartError('Mismatch');
  }
  validateScope(record, confirmation.receipt.resource_id);
  const task = new OwnedTask(async () => {
    try {
      const db = await self.store.connection().catch(() => {
        throw new WorkspaceSubmissionError('Unavailable');
      });
      try {
        await checkBinding(db.raw, record.conversation_id, confirmation.receipt.resource_id);
        if (await compaction.readIn(db.raw, record.conversation_id, record.request_id) !== null) {
          throw new SubmissionError('Conflict');
        }
        let queued;
        try {
          const row = await db.raw.get(SQL['execution.rs:validate_start_for_queue'][0], [record.conversation_id, record.request_id]);
          if (row === undefined)
            throw new Error();
          queued = Boolean(Object.values(row)[0]);
        } catch {
          throw new WorkspaceSubmissionError('Unavailable');
        }
        if (queued !== (queueInput !== null))
          throw new SubmissionError('Conflict');
        const saved = await readSubmission(db.raw, record.conversation_id, record.request_id);
        if (saved === null)
          throw new SubmissionError('NotFound');
        if (!ownedValueEqual(saved, record))
          throw new SubmissionError('Conflict');
        if (queueInput !== null) {
          try {
            await inputQueue.admitAndResumeChecked(db.raw, record.conversation_id, record.request_id, queueInput[1], queueInput[0], record.input, async (db) => {
              try {
                await checkBinding(db, record.conversation_id, confirmation.receipt.resource_id);
              } catch (cause) {
                throw new inputQueue.Error(cause instanceof WorkspaceSubmissionError && cause.kind === 'Unbound' ? 'Closed' : 'Storage');
              }
            });
          } catch (cause) {
            if (!(cause instanceof inputQueue.Error))
              throw cause;
            if (cause.kind === 'Storage')
              throw new WorkspaceSubmissionError('Unavailable');
            if (cause.kind === 'Closed')
              throw new WorkspaceSubmissionError('Unbound');
            throw new SubmissionError('Conflict');
          }
        }
        return { Ok: undefined } as const;
      } finally {
        await db.close();
      }
    } catch (cause) {
      if (cause instanceof SubmissionError) {
        return { Err: new WorkspaceSubmissionError('Input', cause) } as const;
      }
      if (cause instanceof WorkspaceSubmissionError)
        return { Err: cause } as const;
      throw cause;
    }
  });
  let result;
  try {
    result = await task.take();
  } catch {
    throw new WorkspaceSubmissionError('Unavailable');
  }
  if ('Err' in result)
    throw result.Err;
}
export const startTransport = (self: WorkspaceSubmissionService, sessions: AgentSessionService, record: SubmissionRecord, profile: AgentExecutionProfile, transport: ModelTransport) => startTransportWithWorkspace(self, sessions, record, profile, transport, '00000000-0000-0000-0000-000000000000');
export const startTransportWithWorkspace = (self: WorkspaceSubmissionService, sessions: AgentSessionService, record: SubmissionRecord, profile: AgentExecutionProfile, transport: ModelTransport, workspaceResource: string) => startTransportInner(self, sessions, record, profile, transport, false, workspaceResource);
const startTransportWithImages = (self: WorkspaceSubmissionService, sessions: AgentSessionService, record: SubmissionRecord, profile: AgentExecutionProfile, transport: ModelTransport, workspaceResource: string) => startTransportInner(self, sessions, record, profile, transport, true, workspaceResource);

async function startTransportInner(self: WorkspaceSubmissionService, sessions: AgentSessionService, record: SubmissionRecord, profile: AgentExecutionProfile, transport: ModelTransport, withImages: boolean, workspaceResource: string) {
  // The package that provides the conversation's kind confirms the scope before Core takes its connection; the transaction then checks the binding alone.
  await confirmScope(self, record.conversation_id, workspaceResource);
  const submissions = SqliteSubmissionStore.forApp(self.store);
  const existing = await sessions.existingSubmission(submissions, record);
  if (existing !== null)
    return existing;
  await using mcp = await mcpRuntimeForConversation(self.store, sessions, record.conversation_id, transport.supportsNamespaceTools());
  const approved = mcp?.approvedServers() ?? new Set<string>();
  const context: ChildSpawnContext | null = self.modelResolver === null ? null : {
    store: self.store,
    catalog: SqliteConversationCatalog.fromAppStore(self.store),
    service: self.clone(),
    models: self.modelResolver,
    sessions,
    parentConversationId: record.conversation_id,
    parentTurnId: record.turn_id,
    contextSnapshotId: record.context_snapshot_id,
    resourceId: workspaceResource,
    approvedServers: approved,
  };
  let tools;
  try {
    tools = await forSubmissionWithMcpAndChild(self.store, record, sessions, mcp, context);
  } catch (cause) {
    const raced = await sessions.existingSubmission(submissions, record);
    if (raced !== null)
      return raced;
    throw cause;
  }
  // One tail for every kind (`session-start.mts`). This kind composes its tools itself, with the host's execution tools and their hook workspace, and on the host's platform the file workspace its source tools read through. A spill tool that cannot be prepared is a run to recover from; anything else is what it is, as before.
  const kind: SessionKind = {
    host: AgentHost.Writing,
    instructions: await instructions(self.store, record.conversation_id),
    executionTools: false,
    hooks: self.modelResolver !== null,
    goalModeAllowedByDefault: false,
  };
  const failed = (phase: SessionStartFailure, cause: unknown): Error => {
    if (phase === 'tools')
      return new SubmissionRunError('RecoveryRequired');
    throw cause;
  };
  const conversation = ConversationId.fromUuid(record.conversation_id);
  const steering = () => new SqliteSteeringStore(self.store.sharedAgentConnection());
  return startPrepared(self.store, self.modelResolver, sessions, kind, {
    record,
    profile,
    transport,
    mcp,
    tools: new OwnedToolRegistration(tools.definitions(), tools),
    workspace: tools.hookWorkspace(),
    ...(tools.fileWorkspace() !== null ? { fileWorkspace: tools.fileWorkspace() } : {}),
  }, execution => withImages ? execution.startWithImagesAndSteering(sessions, submissions, new AppImageMaterializer(self.store), conversation, record.request_id, steering()) : execution.startWithSteering(sessions, submissions, conversation, record.request_id, steering()), failed);
}
