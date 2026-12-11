// Original context_session/preparation.rs: caller transaction owns complete frozen submission/receipt.
import type { SubmissionInput } from '@research-assistant/agent-core/submission';
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import type { Connection } from '../../storage/connection.mts';
import type { AppStore } from '../../storage/index.mts';
import type { WorkspaceContextReader } from '../workspace-context.mts';
import { contextScope } from '../workspace-resources.mts';
import { consumeIn, RetrievalScope } from '../retrieval-context.mts';
import { freezeApplication, validateMentions } from '../skills/injection.mts';
import { freezeRemoteCompaction } from '../config.mts';
import { insertIn } from '../repository/submissions.mts';
import { prepareResolvedPreviewIn } from '../repository/input-queue.mts';
import { Error, checkConversation, preview, type PrepareRequest, type Preview } from './index.mts';
import { MaterializationError } from './sources.mts';
import { grantsWithScope } from './resource-grants.mts';
import type { LabelAnswers } from './label-questions.mts';
import type { InventoryAnswers } from './inventory-questions.mts';
import type { OwnershipAnswers } from './ownership-questions.mts';
import { resolveWithContext } from './references.mts';

export async function materializeIn(tx: Connection, store: AppStore, request: PrepareRequest, model: readonly [ModelIdentity, string | null, string | null], labels?: LabelAnswers, inventories?: InventoryAnswers, ownership?: OwnershipAnswers): Promise<Preview> {
  try {
    return await materializeWithContext(tx, store, request, model, null, labels, inventories, ownership);
  } catch (cause) {
    if (cause instanceof MaterializationError) {
      throw cause.kind === 'Source' ? cause.original : new Error('SourceUnavailable');
    }
    throw cause;
  }
}

export async function materializeWithContext(tx: Connection, store: AppStore, request: PrepareRequest, model: readonly [ModelIdentity, string | null, string | null], writing: WorkspaceContextReader | null, labels?: LabelAnswers, inventories?: InventoryAnswers, ownership?: OwnershipAnswers): Promise<Preview> {
  try {
    const origins = inventories === undefined ? undefined : new Map<string, string>();
    await checkConversation(tx, request.conversationId);
    const context = await grantsWithScope(tx, request.resources, contextScope(store.workspaceResourceSource(), writing), labels, inventories, origins, ownership);
    if (request.retrieval !== null) {
      const source = store.retrievalTraceSource();
      if (source === null)
        throw new Error('SourceUnavailable');
      try {
        context.push(await consumeIn(source, tx, request.retrieval, RetrievalScope.Conversation(request.conversationId)));
      } catch {
        throw new Error('SourceUnavailable');
      }
    }
    const queuedInput = structuredClone(request.userInput);
    const userInput = [...request.userInput];
    await resolveWithContext(tx, store, userInput, context, writing, labels, inventories, origins, ownership);
    let skills, instructions;
    try {
      [skills, instructions] = await freezeApplication(store.agentConfigurationDirectory(), request.text, userInput);
      await validateMentions(store, tx, userInput, context);
    } catch {
      throw new Error('InvalidInput');
    }
    let remote;
    try {
      remote = await freezeRemoteCompaction(store.agentConfigurationDirectory(), model[0]);
    } catch {
      throw new Error('Unavailable');
    }
    const input: SubmissionInput = {
      remoteCompactionV2: remote,
      text: request.text,
      userInput,
      skillInstructions: instructions,
      model: model[0],
      reasoningEffort: model[1],
      serviceTier: model[2],
      context,
      instructions: [],
      instructionConfigs: [],
      skills,
    };
    let record, confirmation = null;
    if (request.queue !== null) {
      let state;
      try {
        [record, state] = await prepareResolvedPreviewIn(tx, request.conversationId, request.requestId, request.queue.expectedRevision, request.queue.inputId, input, queuedInput);
      } catch {
        throw new Error('ConfirmationMismatch');
      }
      confirmation = { inputId: request.queue.inputId, expectedRevision: state.revision() };
    } else {
      try {
        record = await insertIn(tx, request.conversationId, request.requestId, input);
      } catch {
        throw new Error('InvalidInput');
      }
    }
    return { ...preview(record), queue: confirmation };
  } catch (cause) {
    if (cause instanceof Error)
      throw new MaterializationError('Source', cause);
    throw cause;
  }
}
