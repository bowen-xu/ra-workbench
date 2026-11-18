// Original context/preview.rs. Ordered Core-local observations and witnesses precede pure Native decisions.
import type {DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {PaperContextError, PaperContextPreviewInputV1, PaperContextRequest} from '@research-assistant/workbench-backend-sdk/paper-context-preview';
import {Failure, FailureCause} from '../../ai/structured-resource-validation/flow.mts';
import type {Connection} from '../../storage/connection.mts';
import {BoundaryFailure} from '../../hbs-storage/boundary.mts';
import {PluginDataError, readOnConnection, field, type ColumnCodec, type RowPolicy} from '../../data-interface/plugin-resources.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {AcceptedDataResource} from '../data.mts';
import {PaperContextResources, text, type SnapshotWitness} from '../literature-context.mts';
export type PreviewReadFailure = Failure<PaperContextError>;
export interface PreviewCapture {readonly input: PaperContextPreviewInputV1; readonly witness: SnapshotWitness | null}
const SPECS: readonly (readonly [string, string, readonly ColumnCodec[]])[] = [['preview-header', '8593ed6b370bef89103628a517a1ea58dfd0f0632e4fcb6d5c50161a7a94c68c', ['String', 'String', 'I64']], ['preview-items-budget', '1db71f102eb62bb47f1703116b1fef25de31184eac8475dd8eec0dd16ceb4d72', ['Usize', 'Usize', 'Usize']], ['preview-attachments-budget', '6234a0c4d6bbbf4b226e23bf80eb063dc209f8487de3d2f01da3c88f79be753d', ['Usize', 'Usize']]];
export class PreviewResources {
  private constructor(readonly context: PaperContextResources, readonly resources: readonly AcceptedDataResource[]) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<PreviewResources> {const resources: AcceptedDataResource[] = []; for (const [name, sha256, codecs] of SPECS) resources.push(await AcceptedDataResource.load(catalog, package_, 'literature_library', `data/paper-context-${name}.v1.sql`, {id: `literature.paper-context.${name}`, version: 1, sha256, access: 'read', parameters: [{dataType: 'text', nullable: false}], columns: codecs.map(field)})); return new PreviewResources(await PaperContextResources.load(catalog, package_), resources);}
  private async read(db: Connection, index: number, snapshot: string, policy: RowPolicy, error: PaperContextError): Promise<readonly (readonly DataValue[])[]> {
    const resource = this.resources[index], spec = SPECS[index]; if (resource === undefined || spec === undefined) throw new Error('fixed preview resource index');
    try {return (await readOnConnection(db, resource, {id: resource.grant().id, version: 1, arguments: [text(snapshot)]}, policy, spec[2])).rows;} catch (cause) {if (!(cause instanceof PluginDataError)) throw cause; throw new Failure(error, FailureCause.SourceData(cause));}
  }
  async header(db: Connection, request: PaperContextRequest): Promise<PreviewCapture> {
    const rows = await this.read(db, 0, request.snapshotId, 'firstOptional', 'unavailable'); let header: readonly [string, string, bigint] | null;
    if (rows.length === 0) header = null; else {const row = rows[0]; if (rows.length !== 1 || row?.length !== 3 || row[0]?.kind !== 'text' || row[1]?.kind !== 'text' || row[2]?.kind !== 'integer') throw Failure.original('unavailable'); header = [row[0].value, row[1].value, row[2].value];}
    return {input: {header: {request, header}}, witness: null};
  }
  async preflight(db: Connection, request: PaperContextRequest): Promise<PreviewCapture> {
    const items = await this.read(db, 1, request.snapshotId, 'firstRequired', 'corrupt'), attachments = await this.read(db, 2, request.snapshotId, 'firstRequired', 'corrupt'), item = items[0], attachment = attachments[0];
    if (items.length !== 1 || item?.length !== 3 || item[0]?.kind !== 'integer' || item[1]?.kind !== 'integer' || item[2]?.kind !== 'integer' || attachments.length !== 1 || attachment?.length !== 2 || attachment[0]?.kind !== 'integer' || attachment[1]?.kind !== 'integer') throw Failure.original('corrupt');
    return {input: {preflight: {itemCount: item[0].value, itemBytes: item[1].value, invalidPageCount: item[2].value, attachmentCount: attachment[0].value, attachmentBytes: attachment[1].value}}, witness: null};
  }
  async snapshot(db: Connection, request: PaperContextRequest): Promise<PreviewCapture> {
    let captured; try {captured = await this.context.readSnapshot(db, request.snapshotId);} catch (cause) {if (!(cause instanceof BoundaryFailure)) throw cause; throw cause.failure.mapError(() => 'corrupt' as PaperContextError);}
    const [snapshot, witness] = captured; return {input: {snapshot: {request, snapshot: {contextSchemaVersion: snapshot.contextSchemaVersion, paperId: snapshot.paperId, attachments: snapshot.attachments, items: snapshot.items}}}, witness};
  }
}
