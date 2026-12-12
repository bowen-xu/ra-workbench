import { isJsonObject } from '@research-assistant/agent-core/primitives';
// Original note_submission/source/text_view.rs, c54f796: project new disclosure; saved legacy bodies stay intact.
import { decodeJsonValue, encodeCanonicalJsonValue, encodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { address } from '@research-assistant/agent-api/text-patch';
import type { ContextText } from '@research-assistant/agent-core/submission';
import type { Connection } from '../../../storage/connection.mts';
import { NoteContextError } from '../../../notes/agent-context.mts';
import { NoteDocumentSerde } from '../../../notes/model.mts';
import * as textView from '../../../notes/text-view/index.mts';

export async function project(db: Connection, source: ContextText): Promise<ContextText> {
  let enabled;
  try {
    const row = await db.get("select exists(select 1 from sqlite_master where type='table' and name='agent_text_tool_contracts')", []);
    enabled = Boolean(row === undefined ? undefined : Object.values(row)[0]);
  } catch {
    throw new NoteContextError('Unavailable');
  }
  if (!enabled)
    return source;
  try {
    const parsed = decodeJsonValue(Buffer.from(source.text));
    const value = isJsonObject(parsed) ? parsed : {};
    const body = value.content !== undefined && isJsonObject(value.content) ? value.content : value;
    const page = body.pageId, title = body.title;
    if (typeof page !== 'string' || typeof title !== 'string') {
      throw new NoteContextError('Unavailable');
    }
    const document = NoteDocumentSerde.decode(encodeJsonValue({
      schemaVersion: 1n,
      pageId: page,
      blocks: body.blocks ?? null,
    }));
    if (source.anchor === null)
      throw new NoteContextError('Unavailable');
    const decodedAnchor = decodeJsonValue(Buffer.from(source.anchor));
    const parsedAnchor = decodedAnchor === null ? {} : decodedAnchor;
    if (!isJsonObject(parsedAnchor))
      throw new NoteContextError('Unavailable');
    const anchor = { ...parsedAnchor };
    anchor.pageId = page;
    anchor.label = title;
    anchor.sourceUrl = address.object('notes', [page]);
    anchor.textViewVersion = BigInt(textView.version());
    anchor.textFileScope = anchor.blockId === null || anchor.blockId === undefined ? 'full' : 'selection';
    if (value.source !== undefined && isJsonObject(value.source)) {
      anchor.readOnlySource = {
        sourceId: value.source.sourceId ?? null,
        attachmentId: value.source.attachmentId ?? null,
        pageIndex: value.source.pageIndex ?? null,
        quoteExact: value.source.quoteExact ?? null,
      };
    }
    return {
      ...source,
      anchor: Buffer.from(encodeCanonicalJsonValue(anchor)).toString('utf8'),
      text: textView.render(document, title),
    };
  } catch {
    throw new NoteContextError('Unavailable');
  }
}
