// Original literature_context.rs. Finite literature SQL uses the caller's original Core connection.
import type {DataCall, DataRows, DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {PaperContextBuildInputV1, SnapshotProjectionV1} from '@research-assistant/workbench-backend-sdk/paper-context';
import type {PaperContextSnapshot, SnapshotItemGeometry} from '../ai/paper-reading-contracts.mts';
import type {Connection} from '../storage/connection.mts';
import type {BoundaryFailure} from '../hbs-storage/boundary.mts';
import type {AiError} from '../ai/error.mts';
import {PluginDataError, readOnConnection, type RowPolicy} from '../data-interface/plugin-resources.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from './index.mts';
import type {AcceptedDataResource} from './data.mts';
import {ReadingEvidenceResources} from './reading-evidence.mts';
import {Resource as R, spec, load} from './literature-context/specs.mts';
import * as failure from './literature-context/failure.mts';
import {captureBuild} from './literature-context/build.mts';
import * as snapshot from './literature-context/snapshot.mts';
import * as publication from './literature-context/publication.mts';
export {ai as sourceFailure, sql as sqlFailure} from './literature-context/failure.mts';
export type ContextFailure = BoundaryFailure<AiError>;
export type ContextResult<T> = T;
export interface BuildWitness {readonly resolved: readonly (readonly DataValue[])[]; readonly parseSources: readonly (string | null)[]}
export interface BuildCapture {readonly input: PaperContextBuildInputV1; readonly witness: BuildWitness}
export interface SnapshotWitness {readonly hashRows: readonly (readonly DataValue[])[]; readonly header: readonly (readonly DataValue[])[]; readonly attachments: readonly (readonly DataValue[])[]; readonly items: readonly (readonly DataValue[])[]}
export interface SnapshotCapture {readonly existing: PaperContextSnapshot | null; readonly witness: SnapshotWitness}
export class PaperContextResources {
  private constructor(readonly resources: readonly AcceptedDataResource[], readonly evidence: ReadingEvidenceResources) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<PaperContextResources> {return new PaperContextResources(await load(catalog, package_), await ReadingEvidenceResources.load(catalog, package_));}
  clone(): PaperContextResources {return new PaperContextResources(this.resources.map(resource => resource.clone()), this.evidence);}
  packageKey(): string {return this.evidence.packageKey();}
  resource(id: R): AcceptedDataResource {const resource = this.resources[id]; if (resource === undefined) throw new Error('fixed paper context resource'); return resource;}
  call(id: R, arguments_: DataValue[]): DataCall {return {id: this.resource(id).grant().id, version: 1, arguments: arguments_};}
  async read(db: Connection, id: R, args: DataValue[], policy: RowPolicy): Promise<DataRows> {try {return await readOnConnection(db, this.resource(id), this.call(id, args), policy, spec(id).codecs);} catch (cause) {if (!(cause instanceof PluginDataError)) throw cause; throw failure.data(cause);}}
  shape(id: R): ContextFailure {const error = new PluginDataError('plugin_data_result_incompatible', '论文上下文数据与固定契约不符。', this.packageKey(), this.resource(id).grant().id, 1, 'read'); error.safeCause = 'paper_context_data_shape'; return failure.data(error);}
  async frozenBelongs(db: Connection, snapshotId: string, paper: string): Promise<boolean> {const rows = await this.read(db, R.SnapshotMembership, [text(snapshotId), text(paper)], 'firstRequired'), row = rows.rows[0]; if (rows.rows.length !== 1 || row?.length !== 1 || row[0]?.kind !== 'integer') throw this.shape(R.SnapshotMembership); return row[0].value !== 0n;}
  async itemGeometry(db: Connection, snapshotId: string, item: string): Promise<SnapshotItemGeometry | null> {const rows = await this.read(db, R.SnapshotItemGeometry, [text(snapshotId), text(item)], 'firstOptional'), row = rows.rows[0]; if (row === undefined) return null; if (row.length !== 4 || row[0]?.kind !== 'text' || row[1]?.kind !== 'text' || row[2]?.kind !== 'text' || row[3]?.kind !== 'text') throw this.shape(R.SnapshotItemGeometry); return [row[0].value, row[1].value, row[2].value, row[3].value];}
  snapshotHash(db: Connection, snapshotId: string, paper: string) {return this.evidence.snapshotHash(db, snapshotId, paper);}
  snapshotEvidenceRows(db: Connection, snapshotId: string) {return this.evidence.snapshotEvidenceRows(db, snapshotId);}
  captureBuild(db: Connection, paper: string, attachmentIds: readonly string[]) {return captureBuild(this, db, paper, attachmentIds);}
  captureSnapshot(db: Connection, projection: SnapshotProjectionV1) {return snapshot.captureSnapshot(this, db, projection);}
  loadSnapshot(db: Connection, id: string) {return snapshot.loadSnapshot(this, db, id);}
  readSnapshot(db: Connection, id: string) {return snapshot.readSnapshot(this, db, id);}
  applySnapshot(db: Connection, paper: string, projection: SnapshotProjectionV1, captured: SnapshotCapture, existingDigest: string | null) {return publication.applySnapshot(this, db, paper, projection, captured, existingDigest);}
}
export function text(value: string): DataValue {return {kind: 'text', value};}
