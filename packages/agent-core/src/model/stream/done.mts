// Port of model/stream/done.rs at Workbench c54f796.
import type { CompletedModelItem } from '../types.wire.mts';
import type { ModelStreamEvent } from '../types.mts';
import { ModelError } from '../types.mts';
import { completedMetadataBytes, validateCompletedModelItem } from '../completed.mts';
import { MAX_NATIVE_ITEM_BYTES } from '../../protocol/native-item.mts';
import { utf8Length, saturatingUsizeAdd } from '../../primitives.mts';
import type { AssemblerState } from './state.mts';
import { checkedAdd, checkedReplace } from './state.mts';
import { acceptSummary } from './reasoning.mts';

export function acceptDone(state: AssemblerState, source: CompletedModelItem, apply: (event: ModelStreamEvent) => void): void {
  let item = structuredClone(source);
  validateCompletedModelItem(item);
  if (item.canonicalItemId !== null)
    throw new ModelError('InvalidStream');
  state.nativeBytes = checkedAdd(state.nativeBytes, completedMetadataBytes(item));
  if (state.nativeBytes > BigInt(MAX_NATIVE_ITEM_BYTES)) {
    throw new ModelError('BudgetExceeded');
  }
  const nativeId = item.native?.item_id;
  if (nativeId != null && state.doneItems.some(old => old.native?.item_id === nativeId)) {
    throw new ModelError('InvalidStream');
  }
  const normalized = item.normalized;
  if (normalized?.type === 'reasoningSummary') {
    const { type: _, ...summary } = normalized;
    acceptSummary(state, summary);
    replaceLast(state, item);
    return;
  }
  if (normalized?.type === 'message') {
    const message = normalized;
    const old = state.messages.get(message.itemId);
    if (old !== undefined) {
      if (old.complete)
        throw new ModelError('InvalidStream');
      const nextBytes = checkedReplace(utf8Length(state.text), utf8Length(old.message.text), utf8Length(message.text));
      if (saturatingUsizeAdd(nextBytes, state.summaryTextBytes) > state.limits.textBytes) {
        throw new ModelError('BudgetExceeded');
      }
      old.message = { ...old.message, text: message.text };
      state.text = state.outputOrder.flatMap(id => id.kind === 'message' ? [state.messages.get(id.id)?.message.text ?? ''] : []).join('');
    } else {
      apply({
        kind: 'assistantMessageStarted',
        itemId: message.itemId,
        phase: message.phase,
      });
      if (message.text !== '') {
        apply({
          kind: 'assistantTextDelta',
          itemId: message.itemId,
          text: message.text,
        });
      }
    }
    apply({
      kind: 'assistantMessageCompleted',
      itemId: message.itemId,
      phase: message.phase,
    });
    const completed = state.messages.get(message.itemId);
    if (completed === undefined)
      throw new ModelError('InvalidStream');
    item = { ...item, normalized: { ...message, phase: completed.message.phase } };
    replaceLast(state, item);
    return;
  }
  if (normalized?.type === 'toolCall') {
    const call = normalized;
    const raw = call.rawArgumentsJson;
    const old = state.calls.get(call.callId);
    if (old !== undefined) {
      if (old.complete)
        throw new ModelError('InvalidStream');
      state.argumentBytes = checkedReplace(state.argumentBytes, utf8Length(old.json), utf8Length(raw));
      if (state.argumentBytes > state.limits.argumentBytes) {
        throw new ModelError('BudgetExceeded');
      }
    } else {
      apply({
        kind: 'toolCallStarted',
        callId: call.callId,
        name: call.name,
      });
      apply({
        kind: 'toolArgumentsDelta',
        callId: call.callId,
        delta: raw,
      });
    }
    const pending = state.calls.get(call.callId);
    if (pending === undefined)
      throw new ModelError('InvalidStream');
    pending.name = call.name;
    pending.json = raw;
    pending.namespace = call.namespace;
    apply({ kind: 'toolCallCompleted', callId: call.callId });
    replaceLast(state, item);
    return;
  }
  state.doneItems.push(item);
}

function replaceLast(state: AssemblerState, item: CompletedModelItem): void {
  if (state.doneItems.length === 0)
    throw new ModelError('InvalidStream');
  state.doneItems[state.doneItems.length - 1] = item;
}
