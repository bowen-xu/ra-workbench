// Port of protocol/projection_reasoning.rs at Workbench c54f796.
import type {ItemProjection, TurnProjection} from './projection-types.mts';
import {invalidTransition} from './projection-types.mts';
import {MAX_NATIVE_ITEM_BYTES} from './native-item.mts';
import {saturatingUsizeAdd, utf8Length} from '../primitives.mts';

export function activeAttempt(turn: TurnProjection): string | null {
  const id = turn.attemptOrder.at(-1);
  return id !== undefined && turn.attempts.get(id)?.outcome === null ? id : null;
}
export function reasoningProgress(item: ItemProjection, active: string | null, index: string, text: string | null): void {
  if (item.completed || item.interrupted || item.kind.type !== 'reasoningSummary' || active === null
    || item.modelAttemptId !== active) invalidTransition();
  const draft = item.reasoningDraft;
  if (draft === null) invalidTransition();
  if (saturatingUsizeAdd(draft.metadataBytes(), draft.metadataGrowth(index)) > BigInt(MAX_NATIVE_ITEM_BYTES)
    || saturatingUsizeAdd(utf8Length(item.text), text === null ? 0n : utf8Length(text)) > BigInt(MAX_NATIVE_ITEM_BYTES)) invalidTransition();
  if (text === null) draft.addPart(index);
  else {
    draft.append(index, text);
    if (draft.isLast(index)) item.text += text;
    else item.text = [...draft.parts()].map(([, body]) => body).join('');
  }
}
