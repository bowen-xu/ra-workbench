// Original context/preparation.rs. Fixed legacy session conversion order and complete owned witnesses.
import type {DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {PaperPreparationInputV1, ReadingSessionRowV1} from '@research-assistant/workbench-backend-sdk/paper-context-prepare';
import {PluginDataError, readOnConnection, readOnConnectionInOrder, field, type ColumnCodec} from '../../data-interface/plugin-resources.mts';
import type {Connection} from '../../storage/connection.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {AcceptedDataResource} from '../data.mts';
import {PaperContextResources, text} from '../literature-context.mts';
import * as failure from './failure.mts';
export type {PreparationDiagnostic} from './preparation.wire.mts';
export interface SessionCapture {readonly input: PaperPreparationInputV1 | null; readonly latest: readonly (readonly DataValue[])[]; readonly summary: readonly (readonly DataValue[])[]}
const SUMMARY_CODECS: readonly ColumnCodec[] = ['String', 'String', 'OptionalString', 'String', 'String', 'String', 'String', 'OptionalString', 'String', 'OptionalString', 'OptionalI64', 'OptionalString', 'Bool', 'String', 'String', 'String', 'String'];
const COLUMN_ORDER = [3, 4, 0, 1, 2, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16] as const;
const SPECS: readonly (readonly [string, string, readonly ColumnCodec[]])[] = [['session-latest', '5151ea26e786d8dd99a815aa4f972cc1bd141fe0a354894098e022e20ca30363', ['String']], ['session-summary', '4ae724e71c272a08a6498fbe75a5e25ff6a02c500d7008107e57f31303518025', SUMMARY_CODECS]];
export class PreparationResources {
  private constructor(readonly context: PaperContextResources, readonly resources: readonly AcceptedDataResource[]) {}
  static async loadContext(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<PreparationResources> {return new PreparationResources(await PaperContextResources.load(catalog, package_), []);}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<PreparationResources> {
    const resources: AcceptedDataResource[] = []; for (const [name, sha256, codecs] of SPECS) resources.push(await AcceptedDataResource.load(catalog, package_, 'literature_library', `data/paper-context-${name}.v1.sql`, {id: `literature.paper-context.${name}`, version: 1, sha256, access: 'read', parameters: [{dataType: 'text', nullable: false}], columns: codecs.map(field)}));
    return new PreparationResources(await PaperContextResources.load(catalog, package_), resources);
  }
  shape(index: number) {const resource = this.resources[index]; if (resource === undefined) throw new Error('fixed session resource index'); const error = new PluginDataError('plugin_data_result_incompatible', '旧阅读会话数据与固定契约不符。', this.context.packageKey(), resource.grant().id, 1, 'read'); error.safeCause = 'reading_session_data_shape'; return failure.data(error);}
  private async read(db: Connection, index: number, argument: string): Promise<readonly (readonly DataValue[])[]> {
    const resource = this.resources[index], source = SPECS[index]; if (resource === undefined || source === undefined) throw new Error('fixed session resource index'); const call = {id: resource.grant().id, version: 1, arguments: [text(argument)]};
    try {return (index === 1 ? await readOnConnectionInOrder(db, resource, call, 'firstOptional', source[2], COLUMN_ORDER) : await readOnConnection(db, resource, call, 'firstOptional', source[2])).rows;} catch (cause) {if (!(cause instanceof PluginDataError)) throw cause; throw failure.data(cause);}
  }
  async captureSession(db: Connection, paper: string): Promise<SessionCapture> {
    const latest = await this.read(db, 0, paper); if (latest.length === 0) return {input: null, latest, summary: []}; const row = latest[0]; if (latest.length !== 1 || row?.length !== 1 || row[0]?.kind !== 'text') throw this.shape(0);
    const summary = await this.read(db, 1, row[0].value); if (summary.length > 1) throw this.shape(1); return {input: {session: {row: summary[0] === undefined ? null : this.decodeSession(summary[0])}}, latest, summary};
  }
  async captureSessionSummary(db: Connection, id: string): Promise<ReadingSessionRowV1 | null> {const rows = await this.read(db, 1, id); if (rows.length === 0) return null; if (rows.length !== 1 || rows[0] === undefined) throw this.shape(1); return this.decodeSession(rows[0]);}
  private decodeSession(row: readonly DataValue[]): ReadingSessionRowV1 {
    if (row.length !== 17 || row[0]?.kind !== 'text' || row[1]?.kind !== 'text' || row[3]?.kind !== 'text' || row[4]?.kind !== 'text' || row[5]?.kind !== 'text' || row[6]?.kind !== 'text' || row[8]?.kind !== 'text' || row[12]?.kind !== 'integer' || row[13]?.kind !== 'text' || row[14]?.kind !== 'text' || row[15]?.kind !== 'text' || row[16]?.kind !== 'text') throw this.shape(1);
    const optional = (value: DataValue | undefined) => value?.kind === 'text' ? value.value : null;
    return {id: row[0].value, paperId: row[1].value, contextSnapshotId: optional(row[2]), attachmentIdsJson: row[3].value, parseRunIdsJson: row[4].value, providerId: row[5].value, modelId: row[6].value, reasoningEffort: optional(row[7]), bootstrapKind: row[8].value, sourceWorkflowId: optional(row[9]), sourceWorkflowRevision: row[10]?.kind === 'integer' ? row[10].value : null, bootstrapHash: optional(row[11]), conceptRetrievalDefault: row[12].value !== 0n, title: row[13].value, status: row[14].value, createdAt: row[15].value, updatedAt: row[16].value};
  }
}
