// Original metadata/execute/derivation.rs; complete candidate selectors and original trigger-sensitive title/year read.
import type {DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {MetadataDerivationPolicyV1, MetadataProvenanceV1} from '@research-assistant/workbench-backend-sdk/metadata';
import type {Connection} from '../../../storage/connection.mts';
import {PluginDataError} from '../../../data-interface/plugin-resources.mts';
import type {MetadataResources} from '../resources.mts';
import {StepFailure, write, text, optionalText, uuid} from '../execute.mts';
export async function provenance(tx: Connection, resources: MetadataResources, itemId: string, fieldName: string, value: MetadataProvenanceV1): Promise<void> {await write(tx, resources, 'provenance-upsert', [text(itemId), text(fieldName), text(value.sourceKind), optionalText(value.sourceReference), {kind: 'integer', value: value.confirmedByUser ? 1n : 0n}]);}
export async function refresh(tx: Connection, resources: MetadataResources, itemId: string, policy: MetadataDerivationPolicyV1): Promise<void> {
  await write(tx, resources, 'search-delete', [text(itemId)]); await write(tx, resources, 'search-insert', [text(itemId)]);
  let rows; try {rows = await resources.read(tx, 'derivation-title-year', [text(itemId)], 'firstRequired', ['String', 'OptionalI32']);} catch (cause) {if (!(cause instanceof PluginDataError)) throw cause; throw new StepFailure('derivation-title-year', {kind: 'data', diagnostic: cause});}
  const row = rows.rows[0]; if (rows.rows.length !== 1 || row?.length !== 2 || row[0]?.kind !== 'text' || row[1] === undefined || !['null', 'integer'].includes(row[1].kind)) throw new StepFailure('derivation-title-year', {kind: 'binding'}); const title = row[0].value, year = row[1];
  const doi = await ids(tx, resources, 'duplicate-doi-ids', [text(itemId)]); for (const candidate of doi) await insert(tx, resources, itemId, candidate, policy.doiReason, policy.doiConfidence);
  let normalized: string; switch (policy.titleRule) {case 'unicodeLowercase': normalized = title.toLowerCase(); break;}
  const candidates = await ids(tx, resources, 'duplicate-title-ids', [text(itemId), text(normalized), year]); for (const candidate of candidates) await insert(tx, resources, itemId, candidate, policy.titleReason, policy.titleConfidence);
}
async function ids(tx: Connection, resources: MetadataResources, key: string, args: DataValue[]): Promise<string[]> {
  let rows; try {rows = await resources.read(tx, key, args, 'all', ['String']);} catch (cause) {if (!(cause instanceof PluginDataError)) throw cause; throw new StepFailure(key, {kind: 'data', diagnostic: cause});}
  return rows.rows.map(row => {if (row.length !== 1 || row[0]?.kind !== 'text') throw new StepFailure(key, {kind: 'binding'}); return row[0].value;});
}
async function insert(tx: Connection, resources: MetadataResources, itemId: string, candidate: string, reason: string, confidence: number): Promise<void> {await write(tx, resources, 'duplicate-insert', [uuid(), text(itemId), text(candidate), text(reason), {kind: 'real', value: confidence}]);}
