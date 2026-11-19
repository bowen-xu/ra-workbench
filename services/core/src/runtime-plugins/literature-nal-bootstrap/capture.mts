// Original nal_bootstrap/capture.rs. R0 is owned planning input, never a revision token.
import {isDeepStrictEqual as equal} from 'node:util';
import type {DataRows, DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {SourceProbe, BootstrapPhaseV1, BootstrapSourceV1, LegacyCollectionV1, LegacyRelationTypeV1, RepairRecordV1} from '@research-assistant/workbench-backend-sdk/nal-bootstrap';
import type {ColumnCodec, RowPolicy} from '../../data-interface/plugin-resources.mts';
import type {Connection} from '../../storage/connection.mts';
import type {AcceptedDataResource} from '../data.mts';
import type {BootstrapResources} from './resources.mts';
import {ReadSet} from './readset.mts';
import {CaptureError} from './error.mts';
import {Row} from './rows.mts';
import * as state from './capture/state.mts';
export class PreparedBootstrapSource {
  constructor(readonly source: BootstrapSourceV1, readonly reads: ReadSet) {}
  sameCapture(other: PreparedBootstrapSource): void {this.reads.sameCapture(other.reads); if (!equal(this.source, other.source)) throw CaptureError.changed(null);}
}
export class Context {
  constructor(readonly db: Connection, readonly reads: ReadSet) {}
  async read<T>(phase: BootstrapPhaseV1, resource: AcceptedDataResource, arguments_: readonly DataValue[], policy: RowPolicy, codecs: readonly ColumnCodec[], decode: (rows: DataRows) => T): Promise<T> {
    const rows = await this.reads.observe(this.db, phase, resource, arguments_, policy, codecs); try {return decode(rows);} catch (cause) {if (cause instanceof CaptureError) this.reads.failLast(cause); throw cause;}
  }
  probe<T>(phase: BootstrapPhaseV1, resource: AcceptedDataResource, arguments_: readonly DataValue[], policy: RowPolicy, codecs: readonly ColumnCodec[], decode: (rows: DataRows) => T): Promise<SourceProbe<T>> {return probe(() => this.read(phase, resource, arguments_, policy, codecs, decode));}
}
export async function probe<T>(read: () => Promise<T>): Promise<SourceProbe<T>> {try {return {state: 'available', value: await read()};} catch (cause) {if (!(cause instanceof CaptureError)) throw cause; return {state: 'deferred'};}}
export function skipped<T>(): SourceProbe<T> {return {state: 'skipped'};}
export function first(rows: DataRows): Row {const value = rows.rows[0]; if (value === undefined) throw new CaptureError('shape', 'required-row'); return new Row(value);}
export function texts(rows: DataRows): string[] {return rows.rows.map(row => new Row(row).text());}
export async function captureSource(resources: BootstrapResources, db: Connection): Promise<PreparedBootstrapSource> {
  const reads = new ReadSet(), c = new Context(db, reads);
  const legacyImported = await c.probe('legacyHeader', resources.legacy_header, [], 'firstRequired', ['Bool'], rows => first(rows).boolean());
  const collections: SourceProbe<LegacyCollectionV1[]> = legacyImported.state === 'available' && !legacyImported.value ? await c.probe('collections', resources.legacy_collections, [], 'all', ['String', 'String', 'String', 'OptionalString'], rows => rows.rows.map(row => {const r = new Row(row); return {id: r.text(), name: r.text(), description: r.text(), conceptId: r.optionalText()};})) : skipped();
  const children = collections.state === 'available' && collections.value.length > 0;
  const relationTypes: SourceProbe<LegacyRelationTypeV1[]> = children ? await c.probe('relationTypes', resources.legacy_types, [], 'all', ['String', 'String', 'String', 'Bool'], rows => rows.rows.map(row => {const r = new Row(row); return {id: r.text(), name: r.text(), inverseName: r.text(), directed: r.boolean()};})) : skipped();
  const relatedFieldUsed = relationTypes.state === 'available' && relationTypes.value.some(row => row.id === 'related-field') ? await c.probe('relatedFieldExistence', resources.legacy_related_used, [{kind: 'text', value: 'related-field'}], 'firstRequired', ['Bool'], rows => first(rows).boolean()) : skipped<boolean>();
  const relations: BootstrapSourceV1['relations'] = children ? await c.probe('relations', resources.legacy_relations, [], 'all', ['String', 'String', 'String', 'String'], rows => rows.rows.map(row => {const r = new Row(row); return {id: r.text(), sourceId: r.text(), targetId: r.text(), typeId: r.text()};})) : skipped();
  const memberships: BootstrapSourceV1['memberships'] = children ? await c.probe('memberships', resources.legacy_memberships, [], 'all', ['String', 'String'], rows => rows.rows.map(row => {const r = new Row(row); return {itemId: r.text(), collectionId: r.text()};})) : skipped();
  const assignments: BootstrapSourceV1['assignments'] = children ? await c.probe('assignments', resources.legacy_assignments, [], 'all', ['String', 'String'], rows => rows.rows.map(row => {const r = new Row(row); return {itemId: r.text(), relationId: r.text()};})) : skipped();
  const repairVersion = await c.probe('repairVersion', resources.repair_version, [], 'firstRequired', ['I64'], rows => first(rows).integer());
  const repairRecords: SourceProbe<RepairRecordV1[]> = repairVersion.state === 'available' && repairVersion.value !== 1n ? await c.probe('repairRecords', resources.repair_records, [], 'all', ['String', 'String', 'String'], rows => rows.rows.map(row => {const r = new Row(row); return {id: r.text(), subjectJson: r.text(), predicateJson: r.text()};})) : skipped();
  const cleanupExists = await c.probe('cleanupExistence', resources.cleanup_exists, [], 'firstRequired', ['Bool'], rows => first(rows).boolean());
  const rawState = await probe(() => state.capture(resources, c));
  const needsConcepts = children || repairRecords.state === 'available' && repairRecords.value.length > 0;
  const occupiedNameKeys: BootstrapSourceV1['occupiedNameKeys'] = needsConcepts ? await c.probe('conceptNameCollision', resources.active_name_keys, [], 'all', ['String'], texts) : skipped();
  const configuredEmbedding: BootstrapSourceV1['configuredEmbedding'] = needsConcepts ? await probe(() => reads.configured(db)) : skipped();
  return new PreparedBootstrapSource({legacyImported, collections, relationTypes, relatedFieldUsed, relations, memberships, assignments, repairVersion, repairRecords, cleanupExists, rawState, occupiedNameKeys, configuredEmbedding}, reads);
}
