// Original runner/text.rs, c54f796. Event chunks contain at most 65,536 Unicode scalars.
import type { TurnRunner } from './turn-runner.mts';
import type { ReasoningSummaryIndex } from '../protocol/index.mts';

function* chunks(text: string): IterableIterator<string> {
  let start = 0;
  let offset = 0;
  let count = 0;
  for (const character of text) {
    if (count > 0 && count % 65536 === 0) {
      yield text.slice(start, offset);
      start = offset;
    }
    offset += character.length;
    count++;
  }
  if (start < text.length)
    yield text.slice(start);
}

export async function emitText(runner: TurnRunner, turnId: string, itemId: string, text: string): Promise<void> {
  for (const part of chunks(text)) {
    await runner.sink.emit({
      type: 'textDelta',
      turnId,
      itemId,
      text: part,
    });
  }
}

export async function emitReasoningSummaryDelta(runner: TurnRunner, turnId: string, itemId: string, summaryIndex: ReasoningSummaryIndex, text: string): Promise<void> {
  for (const part of chunks(text)) {
    await runner.sink.emit({
      type: 'reasoningSummaryDelta',
      turnId,
      itemId,
      summaryIndex,
      text: part,
    });
  }
}
