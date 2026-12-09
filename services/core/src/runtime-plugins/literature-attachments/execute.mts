// Minimal attachment content-path resolution retained for Docling PDF input lookup.
import type {DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {Connection} from '../../storage/connection.mts';
import {StoredObjectRead} from '../../content/stored-read.mts';
import {AttachmentProgress} from './failure.mts';
import {AttachmentResources} from './resources.mts';
const text = (value: string): DataValue => ({kind: 'text', value});
export async function contentPath(db: Connection, contentDirectory: string, resources: AttachmentResources, attachmentId: string): Promise<string> {
  const progress = new AttachmentProgress('attachment-path');
  let rows; try {rows = await resources.read(db, 'content-path', [text(attachmentId)]);} catch (cause) {throw progress.data(cause);}
  const row = rows.rows[0]; if (row === undefined) throw progress.missing();
  if (row.length !== 1 || row[0]?.kind !== 'text') throw progress.data(resources.shapeError('content-path'));
  try {return (await StoredObjectRead.resolve(contentDirectory, row[0].value)).intoLegacyPath();} catch (cause) {throw progress.stored(cause);}
}
