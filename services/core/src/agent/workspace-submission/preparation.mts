import { isJsonObject } from '@research-assistant/agent-core/primitives';
// One source materializer for ordinary and queued compaction; the caller owns the insertion transaction.
import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { WorkspaceSubmissionError, checkBinding, type WorkspaceSubmissionRequest } from '../workspace-submission.mts';
import type { AppStore } from '../../storage/index.mts';
import type { Connection } from '../../storage/connection.mts';
import { Flow } from '../../ai/structured-resource-validation/flow.mts';
import { isWorkspaceContextError, type WorkspaceContextError, type ContextNeed, type WorkspaceContextReader } from '../workspace-context.mts';
import { InstructionReadError } from '../instructions.mts';
import { SubmissionError, ContextTextSerde, type SubmissionInput, type ContextText } from '@research-assistant/agent-core/submission';
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import { ContextIdentity, assembleContextText } from '@research-assistant/agent-core/context';
import { selectInputs } from '@research-assistant/agent-core/skills/selection';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, encodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import * as sources from '../context-session/sources.mts';
import * as grants from '../context-session/resource-grants.mts';
import * as groups from '../context-session/group-scope.mts';
import * as references from '../context-session/references.mts';
import * as workspaceResources from '../workspace-resources.mts';
import * as workspaceInstructions from '../workspace-instructions.mts';
import * as injection from '../skills/injection.mts';
import * as instructionTrust from '../repository/instruction-trust.mts';
import type { ConfirmedWorkspace } from '../repository/execution-workspaces.mts';
import { consumeInSql, RetrievalContextError } from '../retrieval-context.mts';
import { SqlRepositoryError } from '../repository/sql-error.mts';
import { Error as SourcesError } from '../context-session/index.mts';
import { ContextCatalogFailure } from '../context-catalog.mts';
import { intoWorkspaceSubmissionError } from '../workspace-submission.mts';
import { freezeRemoteCompaction } from '../config.mts';

export interface FrozenWorkspaceModel {
  identity: ModelIdentity;
  reasoningEffort: string | null;
  serviceTier: string | null;
}
export type PreparationFlow<T> = Promise<T>;
const ContextsSerde = defineSerde<readonly ContextText[]>({ kind: 'array', item: ContextTextSerde.shape });

function value(raw: string | null): JsonValue {
  if (raw === null)
    throw new SubmissionError('Corrupt');
  try {
    return decodeJsonValue(Buffer.from(raw));
  } catch {
    throw new SubmissionError('Corrupt');
  }
}

function object(value: JsonValue): Record<string, JsonValue> {
  if (!isJsonObject(value))
    throw new Error('JSON object required');
  return value;
}

function field(value: JsonValue, key: string): JsonValue | null {
  return isJsonObject(value) ? value[key] ?? null : null;
}
const json = (value: JsonValue) => new TextDecoder().decode(encodeJsonValue(value));

export function scopeError(error: unknown): WorkspaceSubmissionError {
  if (!(error instanceof SourcesError))
    throw error;
  if (error.kind === 'NativeCatalogUnavailable') {
    if (!(error.detail instanceof ContextCatalogFailure))
      throw error;
    return intoWorkspaceSubmissionError(error.detail);
  }
  return new WorkspaceSubmissionError('Input', new SubmissionError('InvalidInput'));
}

function original(cause: unknown): Flow<WorkspaceSubmissionError, ContextNeed> {
  if (cause instanceof WorkspaceSubmissionError)
    return Flow.original(cause);
  if (cause instanceof SubmissionError) {
    return Flow.original(new WorkspaceSubmissionError('Input', cause));
  }
  if (isWorkspaceContextError(cause)) {
    return Flow.original(new WorkspaceSubmissionError('Context', cause));
  }
  if (cause instanceof InstructionReadError) {
    return Flow.original(new WorkspaceSubmissionError('Instructions', cause));
  }
  throw cause;
}

export async function materializeSubmissionWithContext(tx: Connection, store: AppStore, request: WorkspaceSubmissionRequest, model: FrozenWorkspaceModel, workspaceReader: WorkspaceContextReader | null, confirmed: ConfirmedWorkspace): Promise<SubmissionInput> {
  try {
    const workspaceResource = request.context.resourceId;
    await checkBinding(tx, request.conversationId, workspaceResource);
    const { identity, reasoningEffort, serviceTier } = model;
    const selectedProject = request.resources.find(resource => sources.isDirectoryGroup(resource) && resource.resourceId === workspaceResource) ?? null;
    const requestContext = { ...structuredClone(request.context), files: [...request.context.files] };
    if (selectedProject) {
      let parts;
      try {
        parts = await groups.partsWithScope(tx, selectedProject, workspaceResources.contextScope(store.workspaceResourceSource() ?? null, workspaceReader));
      } catch (cause) {
        throw scopeError(cause);
      }
      requestContext.files = requestContext.files.filter(file => parts.some(part => part.selected && sources.isFileResource(part.resource) && part.resource.path === file.relativePath));
    }
    let context: ContextText[] = [];
    if (requestContext.files.length !== 0) {
      if (workspaceReader !== null) {
        try {
          context = [...await workspaceReader.selected(tx, store.workspaceResourceDirectory(), requestContext)];
        } catch (cause) {
          if (cause instanceof Flow) {
            throw cause.mapError(error => {
              if (!isWorkspaceContextError(error))
                throw error;
              return new WorkspaceSubmissionError('Context', error);
            });
          }
          throw cause;
        }
      } else {
        context = [...await store.materializeWorkspaceContextIn(tx, requestContext)];
      }
    }
    let workspaceContext = structuredClone(context);
    const extra: ContextText[] = [];
    for (const resource of request.resources) {
      let rows: readonly ContextText[];
      try {
        if ((sources.isDirectoryGroup(resource) || sources.isFileResource(resource)) && resource.resourceId === workspaceResource) {
          rows = await sources.materializeWithContext(tx, store, [resource], workspaceReader);
        } else {
          try {
            rows = await grants.grantsWithScope(tx, [resource], workspaceResources.contextScope(store.workspaceResourceSource() ?? null, workspaceReader));
          } catch (cause) {
            if (!(cause instanceof SourcesError))
              throw cause;
            throw new sources.MaterializationError('Source', cause);
          }
        }
      } catch (cause) {
        if (cause instanceof sources.MaterializationError) {
          if (cause.kind === 'Source' && cause.original instanceof SourcesError && cause.original.kind === 'SourceUnavailable') {
            continue;
          }
          if (cause.kind === 'Source' && cause.original.kind === 'NativeCatalogUnavailable') {
            throw scopeError(cause.original);
          }
          if (cause.kind === 'Workspace' && cause.original instanceof Flow) {
            if (cause.original.kind === 'need')
              throw cause.original;
            if (cause.original.kind === 'fail')
              continue;
          }
        }
        throw new SubmissionError('InvalidInput');
      }
      extra.push(...rows);
    }
    const projectKind = selectedProject?.kind ?? 'workspace';
    for (let index = 0; index < extra.length; index++) {
      const source = extra[index]!;
      let anchor: Record<string, JsonValue>;
      try {
        anchor = object(value(source.anchor));
      } catch {
        anchor = {};
      }
      anchor.supplementalContext = !(selectedProject !== null && field(anchor.contextOwner ?? null, 'kind') === projectKind && field(anchor.contextOwner ?? null, 'resourceId') === workspaceResource);
      extra[index] = { ...source, anchor: json(anchor) };
    }
    for (const source of extra) {
      const index = context.findIndex(existing => existing.sourceId === source.sourceId);
      if (index >= 0) {
        if (selectedProject !== null) {
          const existing = context[index]!;
          const anchor = object(value(existing.anchor));
          const access = object(value(source.anchor));
          for (const key of ['contextAccess', 'contextOwner', 'supplementalContext']) {
            anchor[key] = access[key] ?? null;
          }
          context[index] = { ...existing, anchor: json(anchor) };
        }
      } else {
        context.push(source);
      }
    }
    if (selectedProject !== null) {
      workspaceContext = context.filter(source => {
        try {
          const anchor = value(source.anchor);
          return field(anchor, 'workspaceId') === workspaceResource && field(anchor, 'supplementalContext') !== true;
        } catch {
          return false;
        }
      }).map(source => structuredClone(source));
    }
    if (selectedProject !== null && groups.isDynamic(selectedProject)) {
      let dynamic;
      try {
        dynamic = await grants.grantsWithScope(tx, [selectedProject], workspaceResources.contextScope(store.workspaceResourceSource() ?? null, workspaceReader));
      } catch (cause) {
        throw scopeError(cause);
      }
      for (const grant of dynamic) {
        const anchor = object(value(grant.anchor));
        anchor.supplementalContext = false;
        anchor.contextOwner = { kind: projectKind, resourceId: workspaceResource };
        try {
          anchor.contextScope = decodeJsonValue(sources.ResourceSerde.encode(groups.compact(selectedProject)));
        } catch {
          throw new SubmissionError('InvalidInput');
        }
        context.push({ ...grant, anchor: json(anchor) });
      }
    }
    const userInput = [...structuredClone(request.userInput)];
    try {
      await references.resolveWithContext(tx, store, userInput, context, workspaceReader);
    } catch (cause) {
      if (cause instanceof sources.MaterializationError) {
        if (cause.kind === 'Source') {
          if (cause.original.kind === 'NativeCatalogUnavailable') {
            throw scopeError(cause.original);
          }
          throw new SubmissionError('InvalidInput');
        }
        if (cause.kind === 'Workspace' && cause.original instanceof Flow) {
          throw cause.original.mapError(error => new WorkspaceSubmissionError('Context', error));
        }
      }
      throw cause;
    }
    if (request.retrieval !== null) {
      const trace = store.retrievalTraceSource();
      if (trace === null || trace === undefined)
        throw new SubmissionError('Conflict');
      try {
        context.push(await consumeInSql(trace, tx, request.retrieval, { kind: 'workspace', workspaceId: workspaceResource }));
      } catch (cause) {
        if (!(cause instanceof SqlRepositoryError))
          throw cause;
        if (cause.kind === 'Sql')
          throw new WorkspaceSubmissionError('Sql', cause.original);
        if (cause.kind === 'Domain' && cause.original instanceof RetrievalContextError && cause.original.kind === 'Invalid') {
          throw new SubmissionError('InvalidInput');
        }
        if (cause.kind === 'Domain' && cause.original instanceof RetrievalContextError && cause.original.kind === 'Conflict') {
          throw new SubmissionError('Conflict');
        }
        throw cause;
      }
    }
    try {
      assembleContextText(ContextIdentity.new('writing', workspaceResource, 'sha256:' + createHash('sha256').update(ContextsSerde.encode(context)).digest('hex')), request.requestId, context);
    } catch {
      throw new WorkspaceSubmissionError('Unavailable');
    }
    const trusted = await workspaceInstructions.materializeIn(tx, {
      workspaceDirectory: store.workspaceResourceDirectory(),
      userConfiguration: store.agentConfigurationDirectory(),
      sourceDirectory: store.workspaceSourceDirectory() ?? null,
    }, workspaceResource, workspaceContext, request.text, [request.sessionConfig, request.turnConfig], confirmed);
    const [applicationSkills, frozenSkillInstructions] = await injection.freezeApplication(store.agentConfigurationDirectory(), request.text, userInput);
    const workspaceItems = userInput.filter(item => item.type === 'skill' && item.identity.environment_id !== 'application');
    const skillInstructions = [...frozenSkillInstructions];
    let skills;
    try {
      skills = selectInputs(trusted.skills.map(skill => skill.descriptor), request.text, workspaceItems);
    } catch {
      throw new SubmissionError('InvalidInput');
    }
    if (skills.some(skill => skill.explicit)) {
      let root: string;
      try {
        root = join(await realpath(store.workspaceResourceDirectory()), workspaceResource, 'source');
      } catch {
        throw new WorkspaceSubmissionError('Unavailable');
      }
      skillInstructions.push(...await injection.loadPrompts(root, skills, async (identity) => {
        let trusted: boolean;
        try {
          trusted = await instructionTrust.isTrusted(tx, workspaceResource, identity, confirmed);
        } catch {
          throw new InstructionReadError('Unavailable');
        }
        if (!trusted)
          throw new InstructionReadError('Unauthorized');
      }));
    }
    skills.push(...applicationSkills);
    await injection.validateMentions(store, tx, userInput, context);
    let remoteCompactionV2;
    try {
      remoteCompactionV2 = await freezeRemoteCompaction(store.agentConfigurationDirectory(), identity);
    } catch {
      throw new WorkspaceSubmissionError('Unavailable');
    }
    return {
      remoteCompactionV2,
      userInput,
      skillInstructions,
      instructions: trusted.instructions,
      instructionConfigs: trusted.instructionConfigs,
      skills,
      text: request.text,
      model: identity,
      reasoningEffort,
      serviceTier,
      context,
    };
  } catch (cause) {
    if (cause instanceof Flow)
      throw cause;
    throw original(cause);
  }
}
