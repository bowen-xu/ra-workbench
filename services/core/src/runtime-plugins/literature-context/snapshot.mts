// Original context/snapshot.rs. Raw typed-row witnesses accompany decoded snapshots, including SQL NULL versus JSON null.
import type {DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {SnapshotProjectionV1, PaperContextItem, PaperContextAttachment, PaperAiReadingRegion} from '@research-assistant/workbench-backend-sdk/paper-context';
import {PaperAiReadingRegionSerde} from '@research-assistant/workbench-backend-sdk/paper-context';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {AiError} from '../../ai/error.mts';
import {PaperContextSnapshot} from '../../ai/paper-reading-contracts.mts';
import type {Connection} from '../../storage/connection.mts';
import {MappedReadError, readOnConnectionMapped} from '../../data-interface/plugin-resources.mts';
import {PaperContextResources, text, type SnapshotCapture, type SnapshotWitness} from '../literature-context.mts';
import {Resource as R, spec} from './specs.mts';
import * as failure from './failure.mts';
export const RegionsSerde = defineSerde<readonly PaperAiReadingRegion[]>({kind: 'array', item: PaperAiReadingRegionSerde.shape});
export const CharspanSerde = defineSerde<readonly [number, number]>({kind: 'tuple', items: [{kind: 'u32'}, {kind: 'u32'}]});
export async function captureSnapshot(owner: PaperContextResources, db: Connection, projection: SnapshotProjectionV1): Promise<SnapshotCapture> {
  const hashRows = (await owner.read(db, R.SnapshotPersistFindHash, [text(projection.contextHash)], 'firstOptional')).rows, row = hashRows[0]; if (row === undefined) return {existing: null, witness: {hashRows, header: [], attachments: [], items: []}};
  if (row.length !== 1 || row[0]?.kind !== 'text') throw owner.shape(R.SnapshotPersistFindHash); const [snapshot, witness] = await readSnapshot(owner, db, row[0].value); return {existing: snapshot, witness: {...witness, hashRows}};
}
export async function loadSnapshot(owner: PaperContextResources, db: Connection, id: string): Promise<PaperContextSnapshot> {return (await readSnapshot(owner, db, id))[0];}
export async function readSnapshot(owner: PaperContextResources, db: Connection, id: string): Promise<readonly [PaperContextSnapshot, SnapshotWitness]> {
  const header = (await owner.read(db, R.SnapshotLoadHeader, [text(id)], 'firstOptional')).rows, row = header[0]; if (row === undefined) throw failure.invalid('找不到论文上下文快照');
  if (row.length !== 5 || row[0]?.kind !== 'text' || row[1]?.kind !== 'text' || row[2]?.kind !== 'text' || row[3]?.kind !== 'integer' || row[4]?.kind !== 'text') throw owner.shape(R.SnapshotLoadHeader);
  const snapshotId = row[0].value, paper = row[1].value, hash = row[2].value, schema = row[3].value, created = row[4].value;
  const attachments = (await owner.read(db, R.SnapshotLoadAttachments, [text(snapshotId)], 'all')).rows, decodedAttachments: PaperContextAttachment[] = attachments.map(row => {
    if (row.length !== 4 || row[0]?.kind !== 'text' || row[1]?.kind !== 'text' || row[2]?.kind !== 'text' || row[3]?.kind !== 'integer') throw owner.shape(R.SnapshotLoadAttachments); return {attachmentId: row[0].value, contentSha256: row[1].value, parseRunId: row[2].value, ordinal: row[3].value};
  });
  const resource = owner.resource(R.SnapshotLoadItems), items: DataValue[][] = []; let decoded;
  try {decoded = await readOnConnectionMapped(db, resource, owner.call(R.SnapshotLoadItems, [text(snapshotId)]), 'all', spec(R.SnapshotLoadItems).codecs, row => {const item = decodeItem(owner, row); items.push([...row]); return item;});}
  catch (cause) {if (!(cause instanceof MappedReadError)) throw cause; throw cause.kind === 'Data' ? failure.data(cause.original) : cause.original;}
  return [new PaperContextSnapshot(snapshotId, paper, hash, schema, decodedAttachments, decoded, created), {hashRows: [], header, attachments, items}];
}
function decodeItem(owner: PaperContextResources, row: readonly DataValue[]): PaperContextItem {
  if (row.length !== 14 || row[0]?.kind !== 'text' || row[1]?.kind !== 'text' || row[2]?.kind !== 'text' || row[3]?.kind !== 'text' || row[4]?.kind !== 'text' || row[5]?.kind !== 'text' || row[8]?.kind !== 'text') throw owner.shape(R.SnapshotLoadItems);
  const id = row[0].value, attachmentId = row[1].value, contentSha256 = row[2].value, parseRunId = row[3].value, rawRef = row[4].value, kind = row[5].value, label = row[6], page = row[7], regionsRaw = row[8].value, charspanRaw = optionalText(row[9]), sourceTextHash = optionalText(row[10]), body = optionalText(row[11]), tableRaw = optionalText(row[12]), imageContentSha256 = optionalText(row[13]);
  // Decode the same original typed JSON fields in their original evaluation order.
  let regions, charspan, tableJson; try {regions = RegionsSerde.decode(Buffer.from(regionsRaw));} catch {throw failure.original(new AiError('TemporaryUnavailable'));}
  try {charspan = charspanRaw === null ? null : CharspanSerde.decode(Buffer.from(charspanRaw));} catch {throw failure.original(new AiError('TemporaryUnavailable'));}
  try {tableJson = tableRaw === null ? null : {some: decodeJsonValue(Buffer.from(tableRaw))};} catch {throw failure.original(new AiError('TemporaryUnavailable'));}
  return {id, attachmentId, contentSha256, parseRunId, rawRef, kind, label: optionalText(label), pageIndex: page?.kind === 'integer' && page.value >= 0n && page.value <= 4294967295n ? Number(page.value) : null, regions, charspan, sourceTextHash, text: body, tableJson, imageContentSha256};
}
function optionalText(value: DataValue | undefined): string | null {return value?.kind === 'text' ? value.value : null;}
