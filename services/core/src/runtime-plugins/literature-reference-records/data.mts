// Original reference_records/data.rs. Complete IDs first, then each record and JSON codec in original order.
import type {DataValue} from '@research-assistant/workbench-backend-sdk/data';
import {ReferenceMetadataFieldSerde, type ReferenceMetadataField, type ReferenceRecord} from '@research-assistant/workbench-backend-sdk/reference-records';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {Connection} from '../../storage/connection.mts';
import {ReferenceProgress} from './outcome.mts';
import type {ReferenceResources} from './resources.mts';
const FieldsSerde = defineSerde<readonly ReferenceMetadataField[]>({kind: 'array', item: ReferenceMetadataFieldSerde.shape});
export function text(value: string): DataValue {return {kind: 'text', value};}
export function optionalText(value: string | null): DataValue {return value === null ? {kind: 'null', value: null} : text(value);}
export async function list(db: Connection, resources: ReferenceResources, paperId: string): Promise<ReferenceRecord[]> {
  const progress = new ReferenceProgress('list-ids'); let rows; try {rows = await resources.read(db, 'ids', [text(paperId)], 'all', ['String']);} catch (cause) {throw progress.data(cause);}
  const ids = rows.rows.map(row => {if (row.length !== 1 || row[0]?.kind !== 'text') throw progress.data(resources.shapeError('ids')); return row[0].value;}), records: ReferenceRecord[] = [];
  for (const id of ids) records.push(await record(db, resources, id, progress.at('list-record'))); return records;
}
export async function record(db: Connection, resources: ReferenceResources, id: string, p: ReferenceProgress): Promise<ReferenceRecord> {
  const progress = p.clone(); progress.recordId = id; let result; try {result = await resources.record(db, id);} catch (cause) {throw progress.data(cause);} const row = result.rows[0]; if (row === undefined) throw progress.failure({kind: 'missing'});
  const string = (index: number) => {const value = row[index]; if (value?.kind !== 'text') throw progress.data(resources.shapeError('record')); return value.value;}, optional = (index: number) => {const value = row[index]; if (value?.kind === 'null') return null; if (value?.kind === 'text') return value.value; throw progress.data(resources.shapeError('record'));};
  const revision = row[13]; if (revision?.kind !== 'integer') throw progress.data(resources.shapeError('record'));
  const value: ReferenceRecord = {id: string(0), citingPaperId: string(1), sourceAnchorId: string(2), rawText: string(3), fields: [], parseState: string(5), identityState: string(6), matchedItemId: optional(7), semanticState: string(8), usageKind: optional(9), usageSummary: string(10), usageAnchorId: optional(11), provenanceKind: string(12), revision: revision.value, createdAt: string(14), updatedAt: string(15)};
  const fieldsText = string(4); let fields; try {fields = FieldsSerde.decode(Buffer.from(fieldsText));} catch {throw progress.at('fields-codec').failure({kind: 'domain', diagnostic: 'storedFieldsEncoding'});} return {...value, fields};
}
export function belongs(db: Connection, resources: ReferenceResources, anchorId: string, paperId: string, progress: ReferenceProgress): Promise<boolean> {return scalarBool(db, resources, 'anchor-belongs', [text(anchorId), text(paperId)], progress);}
export function matchedExists(db: Connection, resources: ReferenceResources, itemId: string, progress: ReferenceProgress): Promise<boolean> {return scalarBool(db, resources, 'matched-exists', [text(itemId)], progress);}
async function scalarBool(db: Connection, resources: ReferenceResources, key: string, args: DataValue[], progress: ReferenceProgress): Promise<boolean> {let rows; try {rows = await resources.read(db, key, args, 'firstRequired', ['Bool']);} catch (cause) {throw progress.data(cause);} const row = rows.rows[0]; if (row?.length !== 1 || row[0]?.kind !== 'integer') throw progress.data(resources.shapeError(key)); return row[0].value !== 0n;}
