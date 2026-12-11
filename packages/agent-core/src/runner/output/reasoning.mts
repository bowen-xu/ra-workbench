// Original runner/output/reasoning.rs. Sparse done items close the streamed identity.
import type { OutputItems } from '../output.mts';
import type { TurnRunner } from '../turn-runner.mts';
import type { ModelStreamEvent } from '../../model/types.mts';
import { ReasoningSummaryDraft } from '../../protocol/reasoning.mts';

export interface SummaryOutput {
  readonly id: string;
  draft: ReasoningSummaryDraft;
  complete: boolean;
}

export async function observeSummary(output: OutputItems, runner: TurnRunner, turnId: string, event: ModelStreamEvent): Promise<void> {
  if (event.kind === 'reasoningSummaryStarted') {
    if (output.summaries.has(event.itemId))
      return;
    const id = runner.ids.nextId();
    await runner.sink.emit({
      type: 'itemStarted',
      turnId,
      itemId: id,
      kind: { type: 'reasoningSummary', parts: [] },
    });
    output.summaries.set(event.itemId, {
      id,
      draft: new ReasoningSummaryDraft(),
      complete: false,
    });
    return;
  }
  if (event.kind !== 'reasoningSummaryDelta' && event.kind !== 'reasoningSummaryPartAdded') {
    return;
  }
  const item = output.summaries.get(event.itemId);
  if (item === undefined || item.complete)
    return;
  if (event.kind === 'reasoningSummaryDelta' && event.text !== '') {
    await runner.emitReasoningSummaryDelta(turnId, item.id, event.summaryIndex, event.text);
    item.draft.append(event.summaryIndex, event.text);
  } else if (!item.draft.contains(event.summaryIndex)) {
    await runner.sink.emit({
      type: 'reasoningSummaryPartAdded',
      turnId,
      itemId: item.id,
      summaryIndex: event.summaryIndex,
    });
    item.draft.addPart(event.summaryIndex);
  }
}
