// Original core/notes/position_note.rs, Workbench c54f796.
import type {Connection} from '../storage/connection.mts';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {ReadingNoteBlock, SourceRect} from './model.mts';
import {SourceSelectorV2Serde, SourceRectSerde} from './model.mts';
import {NotesError} from './error.mts';
const RectsSerde = defineSerde<readonly SourceRect[]>({kind: 'array', item: {kind: 'ref', resolve: () => SourceRectSerde.shape}});

/** Move only an unquoted positional annotation on its original, current PDF page. */
export async function moveIn(transaction: Connection, current: ReadingNoteBlock, position: SourceRect): Promise<void> {
  if (current.noteType !== 'annotation' || current.source.quoteExact !== '' || !Array.isArray(current.source.rects) || current.source.rects.length !== 1
    || current.source.state !== 'exact' || ![position.x, position.y, position.width, position.height].every(Number.isFinite)
    || position.x < 0 || position.y < 0 || position.width <= 0 || position.height <= 0 || position.x + position.width > 1 || position.y + position.height > 1) {
    throw new NotesError('InvalidInput', '只能移动当前附件中有效的位置笔记');
  }
  let rects: string, selectorJson: string | null;
  try {
    rects = new TextDecoder().decode(RectsSerde.encode([position]));
    const selector = current.source.selector === null ? null : {...current.source.selector, segments: current.source.selector.segments.map(segment =>
      segment.pageIndex === current.source.pageIndex ? {...segment, rects: [{...position}]} : segment)};
    selectorJson = selector === null ? null : new TextDecoder().decode(SourceSelectorV2Serde.encode(selector));
  } catch (cause) {throw new NotesError('InvalidInput', cause instanceof Error ? cause.message : String(cause));}
  const changed = await transaction.run('update source_anchors set rects_json=?2, selector_json=?3 where id=?1 and attachment_id=?4 and content_sha256=?5 and page_index=?6',
    [current.source.anchorId, rects, selectorJson, current.source.attachmentId, current.source.contentSha256, current.source.pageIndex]);
  if (BigInt(changed.changes) !== 1n) throw new NotesError('InvalidInput', '位置笔记的来源锚点已失效');
  await transaction.run('update reading_note_sources set rects_json=?2, selector_json=?3 where page_id=?1', [current.pageId, rects, selectorJson]);
}
