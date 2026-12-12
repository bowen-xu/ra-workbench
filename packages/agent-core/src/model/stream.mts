// Adapted from Codex core/src/session/turn.rs response-event handling, Apache-2.0.
// Copyright 2025 OpenAI. Port of Workbench c54f796; provider-neutral events/budgets.
import type { ModelIdentity } from '../protocol/index.mts';
import type { CompletedModelItem, ModelOutputItem, ToolCallIntent } from './types.wire.mts';
import type { ModelStreamEvent, ModelResponse, ModelOutputItemId } from './types.mts';
import { ModelError } from './types.mts';
import { validateToolIdentity } from './tool-intent.mts';
import { rustTrim, utf8Length, saturatingUsizeAdd } from '../primitives.mts';
import type { AssemblerState, StreamLimits } from './stream/state.mts';
import { checkedAdd, itemKey, sameOrder, readItem, recordNormalized } from './stream/state.mts';
import { acceptDone } from './stream/done.mts';
import { startSummary, summaryProgress } from './stream/reasoning.mts';

export type { StreamLimits } from './stream/state.mts';

export class ResponseAssembler {
  readonly #state: AssemblerState;
  #consumed = false;
  constructor(limits: StreamLimits) {
    if (limits.textBytes === 0n || limits.argumentBytes === 0n || limits.toolCalls === 0n) {
      throw new ModelError('InvalidRequest');
    }
    this.#state = {
      limits: structuredClone(limits),
      started: null,
      requestedModel: null,
      modelObserved: false,
      text: '',
      calls: new Map(),
      callOrder: [],
      messages: new Map(),
      summaries: new Map(),
      summaryTextBytes: 0n,
      summaryMetadataBytes: 0n,
      messageIdBytes: 0n,
      outputOrder: [],
      completedOrder: [],
      orderReceived: false,
      argumentBytes: 0n,
      usage: { inputTokens: null, outputTokens: null },
      completed: null,
      endTurn: null,
      failed: false,
      doneItems: [],
      nativeBytes: 0n,
    };
  }
  static new(limits: StreamLimits): ResponseAssembler {
    return new ResponseAssembler(limits);
  }
  partialText(): string {
    return this.#state.text;
  }
  withRequestedModel(model: ModelIdentity): this {
    this.#state.requestedModel = structuredClone(model);
    return this;
  }
  completedItems(): CompletedModelItem[] {
    return structuredClone(this.#state.doneItems);
  }
  /** Done-boundary items remain usable after later I/O fails, as in the original. */
  completedItem(event: ModelStreamEvent): CompletedModelItem | null {
    const state = this.#state;
    if (event.kind === 'outputItemDone') {
      const last = state.doneItems.at(-1);
      if (last === undefined)
        throw new ModelError('InvalidStream');
      return structuredClone(last);
    }
    let id: ModelOutputItemId;
    if (event.kind === 'assistantMessageCompleted') {
      id = { kind: 'message', id: event.itemId };
    } else if (event.kind === 'toolCallCompleted') {
      id = { kind: 'toolCall', id: event.callId };
    } else {
      return null;
    }
    return {
      canonicalItemId: null,
      normalized: readItem(state, id),
      native: null,
    };
  }
  push(event: ModelStreamEvent): void {
    try {
      if (this.#consumed)
        throw new ModelError('InvalidStream');
      this.apply(structuredClone(event));
    } catch (error) {
      this.#state.failed = true;
      throw error;
    }
  }
  private apply(event: ModelStreamEvent): void {
    const s = this.#state;
    if (s.failed || s.completed !== null)
      throw new ModelError('InvalidStream');
    if (event.kind === 'startedWithoutModel') {
      if (s.requestedModel === null || s.started !== null || event.responseId === '') {
        throw new ModelError('InvalidStream');
      }
      s.started = [event.responseId, structuredClone(s.requestedModel)];
      return;
    }
    if (event.kind === 'started') {
      if (s.started !== null || event.responseId === '' || rustTrim(event.actualModel.modelId) === '' || rustTrim(event.actualModel.providerId) === '') {
        throw new ModelError('InvalidStream');
      }
      s.started = [event.responseId, event.actualModel];
      s.modelObserved = true;
      return;
    }
    if (s.started === null)
      throw new ModelError('InvalidStream');
    if (s.orderReceived && event.kind !== 'usage' && event.kind !== 'completed') {
      throw new ModelError('InvalidStream');
    }
    switch (event.kind) {
      case 'modelIdentityObserved':
        if (event.model.providerId !== s.started[1].providerId || rustTrim(event.model.modelId) === '') {
          throw new ModelError('InvalidStream');
        }
        s.started = [s.started[0], event.model];
        s.modelObserved = true;
        return;
      case 'textDelta':
        if (s.messages.size !== 0)
          throw new ModelError('InvalidStream');
        this.checkText(event.text);
        s.text += event.text;
        return;
      case 'assistantMessageStarted':
        if (event.itemId === '' || s.messages.has(event.itemId) || s.summaries.has(event.itemId) || (s.text !== '' && s.messages.size === 0) || event.phase === 'reasoning') {
          throw new ModelError('InvalidStream');
        }
        s.messageIdBytes = checkedAdd(s.messageIdBytes, saturatingUsizeAdd(utf8Length(event.itemId), 1n));
        if (s.messageIdBytes > s.limits.textBytes)
          throw new ModelError('BudgetExceeded');
        s.outputOrder.push({ kind: 'message', id: event.itemId });
        s.messages.set(event.itemId, { message: {
            itemId: event.itemId,
            text: '',
            phase: event.phase,
          }, complete: false });
        return;
      case 'assistantTextDelta': {
        const pending = s.messages.get(event.itemId);
        if (pending === undefined || pending.complete)
          throw new ModelError('InvalidStream');
        this.checkText(event.text);
        pending.message = { ...pending.message, text: pending.message.text + event.text };
        s.text += event.text;
        return;
      }
      case 'assistantMessageCompleted': {
        const pending = s.messages.get(event.itemId);
        if (pending === undefined || pending.complete || event.phase === 'reasoning') {
          throw new ModelError('InvalidStream');
        }
        pending.message = { ...pending.message, phase: event.phase ?? pending.message.phase };
        pending.complete = true;
        s.completedOrder.push({ kind: 'message', id: event.itemId });
        recordNormalized(s, { kind: 'message', id: event.itemId });
        return;
      }
      case 'outputItemDone':
        acceptDone(s, event.item, event => this.apply(event));
        return;
      case 'reasoningSummaryStarted':
        startSummary(s, event.itemId);
        return;
      case 'reasoningSummaryPartAdded':
        summaryProgress(s, event.itemId, event.summaryIndex, null);
        return;
      case 'reasoningSummaryDelta':
        summaryProgress(s, event.itemId, event.summaryIndex, event.text);
        return;
      case 'outputOrder': {
        const expected = new Set(s.outputOrder.map(itemKey));
        const actual = new Set(event.items.map(itemKey));
        if (event.items.length !== s.outputOrder.length || event.items.length !== actual.size || expected.size !== actual.size || [...expected].some(item => !actual.has(item)) || (s.completedOrder.length !== 0 && !sameOrder(event.items, s.completedOrder))) {
          throw new ModelError('InvalidStream');
        }
        s.outputOrder = [...event.items];
        s.orderReceived = true;
        return;
      }
      case 'toolCallStarted':
        validateToolIdentity(event.callId, event.name);
        if (s.calls.has(event.callId))
          throw new ModelError('InvalidStream');
        if (BigInt(s.calls.size) >= s.limits.toolCalls) {
          throw new ModelError('BudgetExceeded');
        }
        s.callOrder.push(event.callId);
        s.outputOrder.push({ kind: 'toolCall', id: event.callId });
        s.calls.set(event.callId, {
          name: event.name,
          namespace: null,
          json: '',
          complete: false,
        });
        return;
      case 'toolArgumentsDelta': {
        const call = s.calls.get(event.callId);
        if (call === undefined || call.complete)
          throw new ModelError('InvalidStream');
        if (saturatingUsizeAdd(s.argumentBytes, utf8Length(event.delta)) > s.limits.argumentBytes) {
          throw new ModelError('BudgetExceeded');
        }
        s.argumentBytes += utf8Length(event.delta);
        call.json += event.delta;
        return;
      }
      case 'toolCallCompleted': {
        const call = s.calls.get(event.callId);
        if (call === undefined || call.complete)
          throw new ModelError('InvalidStream');
        call.complete = true;
        s.completedOrder.push({ kind: 'toolCall', id: event.callId });
        recordNormalized(s, { kind: 'toolCall', id: event.callId });
        return;
      }
      case 'usage': {
        const next = event.usage, old = s.usage;
        if (next.inputTokens !== null && old.inputTokens !== null && next.inputTokens < old.inputTokens || next.outputTokens !== null && old.outputTokens !== null && next.outputTokens < old.outputTokens) {
          throw new ModelError('InvalidStream');
        }
        s.usage = {
          inputTokens: next.inputTokens ?? old.inputTokens,
          outputTokens: next.outputTokens ?? old.outputTokens,
        };
        return;
      }
      case 'completed': {
        const strict = event.reason === 'stop' || event.reason === 'toolCalls';
        if (strict && ([...s.calls.values()].some(call => !call.complete) || [...s.messages.values()].some(message => !message.complete) || [...s.summaries.values()].some(summary => summary.complete === null))) {
          throw new ModelError('IncompleteStream');
        }
        if (strict && ((event.reason === 'toolCalls') === (s.calls.size === 0))) {
          throw new ModelError('InvalidStream');
        }
        s.completed = event.reason;
        s.endTurn = event.endTurn;
        return;
      }
    }
  }
  private checkText(delta: string): void {
    const s = this.#state;
    if (saturatingUsizeAdd(saturatingUsizeAdd(utf8Length(s.text), s.summaryTextBytes), utf8Length(delta)) > s.limits.textBytes) {
      throw new ModelError('BudgetExceeded');
    }
  }
  /** Consume this stream; finish errors never retract completedItems already received. */
  finish(): ModelResponse {
    const s = this.#state;
    if (this.#consumed || s.failed)
      throw new ModelError('InvalidStream');
    this.#consumed = true;
    if (s.completed === null)
      throw new ModelError('IncompleteStream');
    if (s.completed === 'length')
      throw new ModelError('Truncated');
    if (s.completed === 'filtered')
      throw new ModelError('Filtered');
    if (s.started === null)
      throw new ModelError('IncompleteStream');
    const callsById = new Map<string, ToolCallIntent>();
    for (const callId of s.callOrder) {
      const call = s.calls.get(callId);
      if (call === undefined)
        throw new ModelError('InvalidStream');
      s.calls.delete(callId);
      callsById.set(callId, {
        callId,
        name: call.name,
        rawArgumentsJson: call.json,
        namespace: call.namespace,
      });
    }
    const output: ModelOutputItem[] = s.completedOrder.map(item => {
      if (item.kind === 'message') {
        const pending = s.messages.get(item.id);
        if (pending === undefined)
          throw new ModelError('InvalidStream');
        s.messages.delete(item.id);
        return { type: 'message', ...pending.message };
      }
      if (item.kind === 'toolCall') {
        const call = callsById.get(item.id);
        if (call === undefined)
          throw new ModelError('InvalidStream');
        return { type: 'toolCall', ...call };
      }
      const pending = s.summaries.get(item.id);
      if (pending?.complete == null)
        throw new ModelError('InvalidStream');
      s.summaries.delete(item.id);
      return { type: 'reasoningSummary', ...pending.complete };
    });
    const toolCalls = output.flatMap(item => {
      if (item.type !== 'toolCall')
        return [];
      const { type: _, ...call } = item;
      return [call];
    });
    if (s.messages.size !== 0)
      throw new ModelError('InvalidStream');
    const text = output.some(item => item.type === 'message') ? output.flatMap(item => item.type === 'message' ? [item.text] : []).join('') : s.text;
    return {
      responseId: s.started[0],
      actualModel: s.started[1],
      actualModelObserved: s.modelObserved,
      text,
      output,
      toolCalls,
      usage: s.usage,
      endTurn: s.endTurn,
    };
  }
}
