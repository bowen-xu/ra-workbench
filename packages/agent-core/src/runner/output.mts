// Original runner/output.rs: completed output is canonical; UI draft fragments grant no authority.
import type { ModelStreamEvent, ModelResponse, CompletedModelItem } from '../model/types.mts';
import { ModelError } from '../model/types.mts';
import { validateCompletedModelItem } from '../model/completed.mts';
import { NativeItemData } from '../protocol/native-item.mts';
import { MAX_EVENT_NAME_CHARS } from '../protocol/event.mts';
import type { ItemKind, AssistantMessagePhase } from '../protocol/index.mts';
import { ReasoningSummaryDraft } from '../protocol/reasoning.mts';
import { rustTrim, utf8Length } from '../primitives.mts';
import { RunError } from './error.mts';
import type { TurnRunner } from './turn-runner.mts';
import type { RunRequest } from './state.mts';
import { observeSummary, type SummaryOutput } from './output/reasoning.mts';

export class OutputItems {
  legacy: string | null = null;
  readonly native = new Map<string, string>();
  readonly nativeText = new Map<string, string>();
  readonly summaries = new Map<string, SummaryOutput>();
  ordinal = 0;
  textGrowth(event: ModelStreamEvent): bigint {
    if (event.kind === 'reasoningSummaryDelta') {
      return this.summaries.get(event.itemId)?.complete === false ? utf8Length(event.text) : 0n;
    }
    if (event.kind === 'textDelta' || event.kind === 'assistantTextDelta') {
      return utf8Length(event.text);
    }
    if (event.kind !== 'outputItemDone')
      return 0n;
    const item = event.item.normalized;
    if (item?.type === 'reasoningSummary') {
      return this.summaries.get(item.itemId)?.draft.additionalFinalBytes(item.text, item.parts) ?? utf8Length(item.text);
    }
    if (item?.type !== 'message')
      return 0n;
    const previous = this.nativeText.get(item.itemId) ?? '';
    return utf8Length(item.text.startsWith(previous) ? item.text.slice(previous.length) : item.text);
  }
  async observe(runner: TurnRunner, turnId: string, event: ModelStreamEvent): Promise<void> {
    switch (event.kind) {
      case 'reasoningSummaryStarted':
      case 'reasoningSummaryPartAdded':
      case 'reasoningSummaryDelta':
        await observeSummary(this, runner, turnId, event);
        break;
      case 'textDelta':
        if (event.text !== '') {
          let id = this.legacy;
          if (id === null) {
            id = runner.ids.nextId();
            await runner.sink.emit({
              type: 'itemStarted',
              turnId,
              itemId: id,
              kind: { type: 'assistantMessage' },
            });
            this.legacy = id;
          }
          await runner.emitText(turnId, id, event.text);
        }
        break;
      case 'assistantMessageStarted': {
        const id = runner.ids.nextId();
        this.native.set(event.itemId, id);
        this.nativeText.set(event.itemId, '');
        await runner.sink.emit({
          type: 'itemStarted',
          turnId,
          itemId: id,
          kind: { type: 'assistantMessage' },
        });
        if (event.phase !== null) {
          await runner.sink.emit({
            type: 'itemPhaseChanged',
            turnId,
            itemId: id,
            phase: event.phase,
            native: true,
          });
        }
        break;
      }
      case 'assistantTextDelta': {
        const id = this.native.get(event.itemId);
        const old = this.nativeText.get(event.itemId);
        if (id === undefined || old === undefined) {
          throw RunError.fromModel(new ModelError('InvalidStream'));
        }
        await runner.emitText(turnId, id, event.text);
        this.nativeText.set(event.itemId, old + event.text);
        break;
      }
      case 'outputItemDone': {
        const message = event.item.normalized;
        if (message?.type !== 'message')
          break;
        const id = this.native.get(message.itemId);
        if (id === undefined)
          break;
        const old = this.nativeText.get(message.itemId);
        if (old === undefined) {
          throw RunError.fromModel(new ModelError('InvalidStream'));
        }
        if (message.text.startsWith(old) && message.text.length > old.length) {
          await runner.emitText(turnId, id, message.text.slice(old.length));
        }
        // Corrections replace the draft through ItemAccepted, never append as a delta.
        this.nativeText.set(message.itemId, message.text);
        break;
      }
    }
  }
  async accept(runner: TurnRunner, turnId: string, attemptId: string, item: CompletedModelItem, callId: string | null): Promise<string> {
    validateCompletedModelItem(item);
    let itemId: string;
    let kind: ItemKind;
    let text: string;
    let phase: AssistantMessagePhase | null = null;
    let providerItemId: string | null;
    const normalized = item.normalized;
    if (normalized?.type === 'reasoningSummary') {
      const draft = this.summaries.get(normalized.itemId);
      if (draft !== undefined) {
        draft.complete = true;
        draft.draft = new ReasoningSummaryDraft();
        itemId = draft.id;
      } else {
        itemId = runner.ids.nextId();
        this.summaries.set(normalized.itemId, {
          id: itemId,
          draft: new ReasoningSummaryDraft(),
          complete: true,
        });
      }
      kind = { type: 'reasoningSummary', parts: structuredClone(normalized.parts) };
      text = normalized.text;
      providerItemId = normalized.itemId;
    } else if (normalized?.type === 'message') {
      itemId = this.native.get(normalized.itemId) ?? runner.ids.nextId();
      kind = { type: 'assistantMessage' };
      text = normalized.text;
      phase = normalized.phase;
      providerItemId = normalized.itemId;
    } else if (normalized?.type === 'toolCall') {
      if (callId === null)
        throw new RunError('EventSink');
      itemId = runner.ids.nextId();
      kind = {
        type: 'toolCall',
        callId,
        name: normalized.name,
        providerCallId: normalized.callId,
        namespace: normalized.namespace,
      };
      text = normalized.rawArgumentsJson;
      providerItemId = item.native?.item_id ?? null;
    } else {
      if (item.native === null) {
        throw RunError.fromModel(new ModelError('InvalidStream'));
      }
      itemId = runner.ids.nextId();
      kind = { type: 'providerNative', itemType: item.native.item_type };
      text = '';
      providerItemId = item.native.item_id;
    }
    if (providerItemId !== null) {
      if (rustTrim(providerItemId) === '') {
        throw RunError.fromModel(new ModelError('InvalidStream'));
      }
      if ([...providerItemId].length > MAX_EVENT_NAME_CHARS) {
        throw RunError.fromModel(new ModelError('BudgetExceeded'));
      }
    }
    let providerDataJson: string | null = null;
    try {
      if (item.native !== null) {
        providerDataJson = NativeItemData.fromWire(item.native).toJson();
      }
    } catch {
      throw RunError.fromModel(new ModelError('InvalidStream'));
    }
    await runner.sink.emit({
      type: 'itemAccepted',
      turnId,
      itemId,
      kind,
      text,
      phase,
      source: {
        attemptId,
        ordinal: this.ordinal,
        providerItemId,
        providerDataJson,
      },
    });
    if (this.ordinal === 4294967295)
      throw new RunError('Budget');
    this.ordinal++;
    return itemId;
  }
  async completeLegacy(runner: TurnRunner, turnId: string, response: ModelResponse): Promise<void> {
    if (this.legacy === null)
      return;
    await runner.sink.emit({
      type: 'itemPhaseChanged',
      turnId,
      itemId: this.legacy,
      phase: response.toolCalls.length !== 0 || response.endTurn === false ? 'commentary' : 'finalAnswer',
      native: false,
    });
    await runner.sink.emit({
      type: 'itemAccepted',
      turnId,
      itemId: this.legacy,
      kind: { type: 'assistantMessage' },
      text: response.text,
      phase: null,
      source: null,
    });
  }
}

export function appendItem(request: RunRequest, item: CompletedModelItem, id: string): void {
  request.messages.push({ kind: 'canonicalOutput', item: { ...structuredClone(item), canonicalItemId: id } });
}

export function appendLegacy(request: RunRequest, response: ModelResponse, start: number): void {
  if (response.text !== '' && !response.output.some(item => item.type === 'message')) {
    request.messages.splice(start, 0, {
      kind: 'assistant',
      content: [{ kind: 'text', text: response.text }],
      toolCalls: [],
      phase: null,
    });
  }
}
