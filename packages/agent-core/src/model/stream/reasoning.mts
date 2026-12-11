// Port of model/stream/reasoning.rs at Workbench c54f796.
import { ReasoningSummaryDraft } from '../../protocol/reasoning.mts';
import type { ReasoningSummaryIndex } from '../../protocol/reasoning.mts';
import type { ReasoningSummary } from '../reasoning.wire.mts';
import { MAX_NATIVE_ITEM_BYTES } from '../../protocol/native-item.mts';
import { ModelError } from '../types.mts';
import { utf8Length, saturatingUsizeAdd } from '../../primitives.mts';
import type { AssemblerState } from './state.mts';
import { checkedAdd, checkedReplace, recordNormalized } from './state.mts';

export function startSummary(state: AssemblerState, id: string): void {
  if (state.messages.has(id))
    throw new ModelError('InvalidStream');
  if (state.summaries.has(id))
    return;
  if (id === '')
    throw new ModelError('InvalidStream');
  state.messageIdBytes = checkedAdd(state.messageIdBytes, saturatingUsizeAdd(utf8Length(id), 1n));
  if (state.messageIdBytes > state.limits.textBytes) {
    throw new ModelError('BudgetExceeded');
  }
  state.outputOrder.push({ kind: 'reasoningSummary', id });
  state.summaryMetadataBytes = checkedAdd(state.summaryMetadataBytes, 2n);
  if (saturatingUsizeAdd(state.summaryMetadataBytes, state.nativeBytes) > BigInt(MAX_NATIVE_ITEM_BYTES)) {
    throw new ModelError('BudgetExceeded');
  }
  state.summaries.set(id, { draft: new ReasoningSummaryDraft(), complete: null });
}

export function summaryProgress(state: AssemblerState, id: string, index: ReasoningSummaryIndex, text: string | null): void {
  const pending = state.summaries.get(id);
  if (pending === undefined || pending.complete !== null)
    return;
  const metadata = pending.draft.metadataGrowth(index);
  state.summaryMetadataBytes = checkedAdd(state.summaryMetadataBytes, metadata);
  state.summaryTextBytes = checkedAdd(state.summaryTextBytes, text === null ? 0n : utf8Length(text));
  if (saturatingUsizeAdd(state.summaryMetadataBytes, state.nativeBytes) > BigInt(MAX_NATIVE_ITEM_BYTES) || saturatingUsizeAdd(utf8Length(state.text), state.summaryTextBytes) > state.limits.textBytes) {
    throw new ModelError('BudgetExceeded');
  }
  if (text === null) {
    pending.draft.addPart(index);
  } else {
    pending.draft.append(index, text);
  }
}

export function acceptSummary(state: AssemblerState, summary: ReasoningSummary): void {
  const id = summary.itemId;
  startSummary(state, id);
  const pending = state.summaries.get(id);
  if (pending === undefined || pending.complete !== null) {
    throw new ModelError('InvalidStream');
  }
  state.summaryTextBytes = checkedReplace(state.summaryTextBytes, pending.draft.textBytes(), utf8Length(summary.text));
  if (state.summaryMetadataBytes < pending.draft.metadataBytes()) {
    throw new ModelError('InvalidStream');
  }
  state.summaryMetadataBytes -= pending.draft.metadataBytes();
  if (saturatingUsizeAdd(utf8Length(state.text), state.summaryTextBytes) > state.limits.textBytes || saturatingUsizeAdd(state.nativeBytes, state.summaryMetadataBytes) > BigInt(MAX_NATIVE_ITEM_BYTES)) {
    throw new ModelError('BudgetExceeded');
  }
  pending.draft = new ReasoningSummaryDraft();
  pending.complete = structuredClone(summary);
  state.completedOrder.push({ kind: 'reasoningSummary', id });
  recordNormalized(state, { kind: 'reasoningSummary', id });
}
