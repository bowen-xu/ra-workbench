import { CheckpointStoreError } from '@research-assistant/agent-core/context/checkpoint-store';
import { SkillIdentitySerde } from '@research-assistant/agent-core/skills';
import { renderSkillInstructions } from '@research-assistant/agent-core/skills/instructions';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
// Original execution/request.rs: freeze authority/history before every request and replacement.
import { createHash, randomUUID } from 'node:crypto';
import { ModelError, reconstructHistoryWithDeveloperContext, validateModelRequest, historyToolCallId, type ModelMessage, type ModelRequest, type ContentPart } from '@research-assistant/agent-core/model';
import * as toolOutput from '@research-assistant/agent-core/model/tool-output';
import { RunError } from '@research-assistant/agent-core/runner';
import type { SubmissionRecord, SubmissionStore } from '@research-assistant/agent-core/submission';
import type { ConversationProjection } from '@research-assistant/agent-core/protocol';
import * as checkpointCodec from '@research-assistant/agent-core/context/checkpoint';
import type { ContextCheckpoint } from '@research-assistant/agent-core/context/checkpoint';
import { encodeCanonicalJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { sameModel, canceled, type AgentExecution, type RequestPreparation } from '../execution.mts';
import type { AgentSessionService } from '../service.mts';
import { contextParts, incrementalContextParts } from './context-parts.mts';
import * as resources from './resource-context.mts';
import { evidenceParts, imageParts, originalUserItem } from './user-images.mts';
import { capture } from './request-history-ref.mts';

function invalid(): never {
  throw RunError.fromModel(new ModelError('InvalidRequest'));
}
const identity = (value: import('@research-assistant/agent-core/skills').SkillIdentity): string => Buffer.from(SkillIdentitySerde.encode(value)).toString();

export async function request(this: AgentExecution, service: AgentSessionService, submissions: SubmissionStore, record: SubmissionRecord, history: ConversationProjection, preparation: RequestPreparation): Promise<ModelRequest> {
  try {
    const { compactOnly, signal, materializer, toolDefinitions: tools, canonicalOut, retainedImagesOut: retained } = preparation;
    if (signal.isCancelled())
      throw RunError.fromModel(new ModelError('Canceled'));
    if (!sameModel(record.input.model, this.model))
      invalid();
    await canceled(signal, abort => this.transport.prepareContextPolicy(abort));
    let stored: ContextCheckpoint | null;
    try {
      stored = await service.activeContextCheckpoint(record.conversation_id);
    } catch {
      throw RunError.fromModel(new ModelError('Unavailable'));
    }
    if (compactOnly && this.compactionStrategy?.binding().kind === 'reset_window') {
      const messages = await this.resetContextWindow(service, record, history, stored, 'manual', signal, [], tools, this.compactionStrategy);
      return {
        capturedHistory: capture(history, history.seq()),
        requestId: record.request_id,
        model: this.model,
        messages,
        tools: [...tools],
        maxOutputTokens: this.maxOutputTokens,
        parallelToolCalls: false,
        reasoningEffort: record.input.reasoningEffort,
      };
    }
    if (stored !== null) {
      const strategy = this.compactionStrategy;
      if (strategy === null || !strategy.acceptsBinding(stored.binding)) {
        throw RunError.fromModel(new ModelError('UnsupportedCapability'));
      }
      try {
        strategy.validateStoredOutput(stored.binding, stored.output);
      } catch {
        throw RunError.fromModel(new ModelError('InvalidStream'));
      }
    }
    let checkpoint = this.consumingCheckpoint(stored);
    const prefixes = new Map<string, string[]>();
    let hookBatches;
    try {
      hookBatches = await service.compactHookContexts(record.conversation_id);
    } catch {
      throw new RunError('EventSink');
    }
    for (const batch of hookBatches) {
      if (batch.turn_id !== record.turn_id && history.turn(batch.turn_id) !== null) {
        prefixes.set(batch.turn_id, [...(prefixes.get(batch.turn_id) ?? []), ...batch.contexts]);
      }
    }
    let tail;
    try {
      tail = checkpoint === null ? null : history.contextTail(checkpoint.source_watermark);
    } catch {
      invalid();
    }
    const retainedHashes = checkpoint === null ? [] : [...checkpoint.retained, ...(checkpoint.canonical_context?.messages ?? [])].flatMap(message => message.role === 'user' || message.role === 'assistant' ? message.content.filter(part => part.type === 'image').map(part => part.sha256) : []);
    const contexts = new Map<string, ContentPart[]>();
    const userContexts = new Map<string, ContentPart[]>();
    const resourceScope = resources.ResourceContext.fromCheckpoint(checkpoint);
    const extend = (map: Map<string, ContentPart[]>, key: string, parts: readonly ContentPart[]): void => {
      map.set(key, [...(map.get(key) ?? []), ...parts]);
    };
    for (const turnId of history.turnOrder()) {
      const turn = history.turn(turnId);
      if (!turn || turn.taskKind !== 'regular')
        continue;
      const needsContext = checkpoint === null || history.turnStartedAfter(turnId, checkpoint.source_watermark);
      const tailTurn = tail?.turn(turnId);
      const needsTail = tailTurn !== undefined && tailTurn !== null && [...tailTurn.items.values()].some(item => item.kind.type === 'userMessage');
      if (!needsContext && !needsTail && retainedHashes.length === 0)
        continue;
      if (signal.isCancelled())
        throw RunError.fromModel(new ModelError('Canceled'));
      let previous;
      try {
        previous = await submissions.getHistoryInput(record.conversation_id, turnId);
      } catch {
        invalid();
      }
      if (previous.conversation_id !== record.conversation_id || previous.turn_id !== turnId || previous.context_snapshot_id !== turn.contextSnapshotId || !sameModel(previous.input.model, turn.model)) {
        invalid();
      }
      const parts = needsContext ? incrementalContextParts(previous.turn_id, previous.input, resourceScope) : [];
      const injected = new Set(previous.input.skillInstructions.map(prompt => identity(prompt.identity)));
      let steering;
      try {
        steering = await submissions.getHistorySteering(record.conversation_id, turnId);
      } catch {
        invalid();
      }
      for (const input of steering) {
        const item = turn.items.get(input.input_id);
        if (!item || !item.completed || item.kind.type !== 'userMessage' || item.text !== input.text) {
          continue;
        }
        const additions: ContentPart[] = [];
        for (const prompt of input.skill_instructions) {
          const key = identity(prompt.identity);
          if (!injected.has(key)) {
            injected.add(key);
            additions.push({ kind: 'text', text: renderSkillInstructions(prompt) });
          }
        }
        additions.push(...await evidenceParts(input.user_input, turnId, retained, submissions));
        userContexts.set(input.input_id, additions);
      }
      const evidence = await evidenceParts(previous.input.userInput, turnId, retained, submissions);
      if (evidence.length !== 0) {
        const item = originalUserItem(history, turnId);
        if (turn.items.get(item)?.text !== previous.input.text)
          invalid();
        if (needsContext || needsTail)
          extend(userContexts, item, evidence);
      }
      if ((needsContext || retainedHashes.length !== 0) && materializer !== null) {
        let images;
        try {
          images = needsContext ? await materializer.materializeHistory(record.conversation_id, turnId) : await materializer.materializeHistoryImages(record.conversation_id, turnId, [...retainedHashes]);
        } catch (cause) {
          throw RunError.fromModel(imageError(cause));
        }
        if (images.length !== 0) {
          const parts = imageParts(images);
          extend(retained, turnId, parts);
          const item = originalUserItem(history, turnId);
          if (turn.items.get(item)?.text !== previous.input.text)
            invalid();
          extend(userContexts, item, parts);
        }
      }
      contexts.set(turnId, parts);
    }
    const fragments = await service.contextFragments(record.conversation_id, stored?.window_id ?? null, stored?.source_watermark ?? 0n);
    let messages: ModelMessage[] = [{ kind: 'system', text: this.systemInstructions }];
    if (checkpoint !== null) {
      const images = new Map<string, Uint8Array>();
      for (const parts of [...contexts.values(), ...retained.values()]) {
        for (const part of parts) {
          if (part.kind === 'image') {
            images.set(createHash('sha256').update(part.bytes).digest('hex'), part.bytes);
          }
        }
      }
      const resolve = (hash: string): Uint8Array | null => images.get(hash) ?? null;
      try {
        messages.push(...(checkpoint.output.kind === 'reset_window' ? checkpointCodec.restoreResetWindow(checkpoint, resolve) : checkpoint.output.kind === 'text_summary' ? checkpointCodec.restoreTextWindow(checkpoint, resolve) : checkpoint.output.kind === 'remote_opaque' ? checkpointCodec.restoreOpaqueMessages(checkpoint, resolve) : checkpointCodec.restoreProviderWindowTail(checkpoint, resolve)));
        messages.push(...reconstructHistoryWithDeveloperContext(history, contexts, userContexts, fragments, prefixes, checkpoint.source_watermark));
      } catch {
        invalid();
      }
    } else {
      if (this.transport.tokenBudgetPolicy() !== null && this.transport.contextAccounting()?.budget !== null && this.transport.contextAccounting()?.budget !== undefined) {
        let metadata;
        try {
          metadata = await service.initialWindowMetadata(record.conversation_id, record.turn_id, signal);
        } catch (cause) {
          if (cause instanceof CheckpointStoreError && cause.code === 'Canceled') {
            throw RunError.fromModel(new ModelError('Canceled'));
          }
          if (cause instanceof CheckpointStoreError && cause.code === 'PersistenceDiagnostic') {
            throw RunError.fromModel(new ModelError('PersistenceDiagnostic', cause.diagnostic));
          }
          throw new RunError('EventSink');
        }
        messages.push({ kind: 'developer', text: metadata });
      }
      const guidance = this.transport.tokenBudgetPolicy()?.guidanceFragment();
      if (guidance != null)
        messages.push({ kind: 'developer', text: guidance });
      try {
        messages.push(...reconstructHistoryWithDeveloperContext(history, contexts, userContexts, fragments, prefixes, null));
      } catch {
        invalid();
      }
    }
    projectHistoryToolResults(messages, history, this.transport.toolOutputPolicy(), this.limits.tool_output_bytes);
    const historicalEnd = messages.length;
    const build = (messages: readonly ModelMessage[], capturedHistory = capture(history, checkpoint?.source_watermark ?? 0n)): ModelRequest => ({
      capturedHistory,
      requestId: randomUUID(),
      model: this.model,
      messages,
      tools: [...tools],
      maxOutputTokens: this.maxOutputTokens,
      parallelToolCalls: !compactOnly && tools.length > 0 && this.transport.capabilities().parallelTools,
      reasoningEffort: record.input.reasoningEffort,
      ...(compactOnly ? {} : { webSearch: this.webSearchMode }),
    });
    if (stored !== null) {
      await canceled(signal, abort => this.transport.validateCompactionWindow(stored, build([...messages], capture(history, stored.source_watermark)), abort));
    }
    if (compactOnly) {
      messages = await this.compactHistory(service, record, history, checkpoint, 'manual', signal, messages, [], tools, retained);
      return build(messages, capture(history, history.seq()));
    }
    let selected = null;
    const previousTurn = [...history.turnOrder()].reverse().find(id => id !== record.turn_id && history.turn(id)?.taskKind === 'regular');
    if (previousTurn !== undefined) {
      const previousModel = history.turn(previousTurn)?.model;
      if (!previousModel)
        invalid();
      const active = this.transport.contextAccounting()?.estimateWindow(this.model, messages, tools, checkpoint) ?? null;
      selected = await canceled(signal, abort => this.transport.preTurnCompaction(previousTurn, previousModel, active, abort));
    }
    if (canonicalOut !== null) {
      const canonical = contextParts(record);
      if (canonical.length !== 0) {
        canonicalOut.push({
          kind: 'user',
          content: canonical,
          sourceItemId: null,
        });
      }
    }
    const context = incrementalContextParts(record.turn_id, record.input, resourceScope);
    const userContent = await evidenceParts(record.input.userInput, record.turn_id, retained, submissions);
    if (materializer !== null) {
      let images;
      try {
        images = await materializer.materialize(record.conversation_id, record.request_id);
      } catch (cause) {
        throw RunError.fromModel(imageError(cause));
      }
      if (images.length !== 0) {
        const parts = imageParts(images);
        extend(retained, record.turn_id, parts);
        userContent.push(...parts);
      }
    }
    if (context.length !== 0) {
      messages.push({
        kind: 'user',
        content: context,
        sourceItemId: null,
      });
    }
    if (record.input.text !== '') {
      userContent.push({ kind: 'text', text: record.input.text });
    }
    if (userContent.length === 0)
      invalid();
    messages.push({
      kind: 'user',
      content: userContent,
      sourceItemId: null,
    });
    await this.transport.contextAccounting()?.prepareAutoCompaction(this.model, messages.slice(0, historicalEnd), tools, checkpoint);
    if (history.seq() > 0n && (selected !== null || this.shouldCompactContext(messages.slice(0, historicalEnd), tools, checkpoint))) {
      const fresh = selected === null ? null : resources.forCompaction(record, checkpoint, messages.slice(0, historicalEnd), messages.slice(historicalEnd), true);
      messages = await this.compactHistorySelected(service, record, history, checkpoint, 'pre_turn', signal, messages.slice(0, historicalEnd), messages.slice(historicalEnd), tools, retained, selected, selected !== null);
      try {
        checkpoint = await service.activeContextCheckpoint(record.conversation_id);
      } catch {
        throw new RunError('EventSink');
      }
      if (fresh !== null) {
        const end = messages.length - fresh.length;
        if (end < 0 || !ownedValueEqual(messages.slice(end), fresh))
          invalid();
        await this.transport.contextAccounting()?.prepareAutoCompaction(this.model, messages.slice(0, end), tools, checkpoint);
        if (this.shouldCompactContext(messages.slice(0, end), tools, checkpoint)) {
          messages = await this.compactHistory(service, record, history, checkpoint, 'pre_turn', signal, messages.slice(0, end), messages.slice(end), tools, retained);
          try {
            checkpoint = await service.activeContextCheckpoint(record.conversation_id);
          } catch {
            throw new RunError('EventSink');
          }
        }
      }
    }
    const hookContext = await this.runCompactSessionStart(service, record, signal);
    const goalContextXml = this.goalContextProvider !== null ? await this.goalContextProvider() : null;
    const goalContextMessages: ModelMessage[] =
      goalContextXml !== null && goalContextXml.trim() !== ''
        ? [{ kind: 'user', content: [{ kind: 'text', text: goalContextXml }], sourceItemId: null }]
        : [];
    const position = messages.length - 1;
    if (position < 0 || messages[position]?.kind !== 'user')
      invalid();
    messages.splice(position, 0, ...hookContext, ...goalContextMessages);
    this.checkContextWindow(messages, tools, checkpoint);
    if (signal.isCancelled())
      throw RunError.fromModel(new ModelError('Canceled'));
    const prepared = build(messages);
    validateModelRequest(prepared, this.transport.capabilities());
    return prepared;
  } catch (cause) {
    if (cause instanceof ModelError)
      throw RunError.fromModel(cause);
    throw cause;
  }
}
import { imageError } from '../execution.mts';

export function projectHistoryToolResults(messages: ModelMessage[], history: ConversationProjection, policy: toolOutput.ToolOutputPolicy | null, hardCap: bigint): void {
  if (policy === null) {
    if (!toolOutput.boundToolResults(messages, hardCap)) {
      throw new RunError('Budget');
    }
    return;
  }
  const facts = new Map<string, {
    full: string;
    error: boolean;
  }>();
  for (const turnId of history.turnOrder()) {
    const turn = history.turn(turnId);
    if (!turn)
      continue;
    const calls = new Map<string, string>();
    for (const [itemId, item] of turn.items) {
      if (typeof item.kind === 'object' && item.kind.type === 'toolCall' && item.completed) {
        if (calls.has(item.kind.callId)) {
          throw RunError.fromModel(new ModelError('InvalidStream'));
        }
        calls.set(item.kind.callId, historyToolCallId(itemId));
      }
    }
    for (const item of turn.items.values()) {
      if (typeof item.kind === 'object' && item.kind.type === 'toolResult' && item.kind.isError !== null && item.completed && !turn.pendingToolReceipts.has(item.kind.callId)) {
        const id = calls.get(item.kind.callId);
        if (id !== undefined) {
          if (facts.has(id))
            throw RunError.fromModel(new ModelError('InvalidStream'));
          facts.set(id, { full: item.text, error: item.kind.isError });
        }
      }
    }
  }
  for (const [index, message] of messages.entries()) {
    if (message.kind === 'toolResult') {
      const fact = facts.get(message.callId);
      const source = fact !== undefined && fact.error === message.isError && toolOutput.isBoundedToolOutput(fact.full, message.content) ? fact : null;
      const view = toolOutput.projectToolOutput(source?.full ?? message.content, source === null ? null : policy, hardCap);
      if (view === null)
        throw new RunError('Budget');
      messages[index] = { ...message, content: view };
    }
  }
}
