// Original metadata/capture.rs; owned exact rows span the pure host wait, never a SQL guard.
import {isDeepStrictEqual} from 'node:util';
import type {CatalogItem, CatalogItemRows, CatalogProjectionInput} from '@research-assistant/workbench-backend-sdk/catalog';
import {CatalogDraftSerde, type CatalogDraft} from '@research-assistant/workbench-backend-sdk/catalog-save';
import type {DataRows, DataValue} from '@research-assistant/workbench-backend-sdk/data';
import {jsonErrorDiagnostic} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {MetadataCandidateHeaderV1, MetadataRequestV1} from '@research-assistant/workbench-backend-sdk/metadata';
import type {Connection} from '../../storage/connection.mts';
import {PluginDataError} from '../../data-interface/plugin-resources.mts';
import {captureItems, type CatalogResources} from '../literature-catalog/data.mts';
import {MetadataFailure} from './outcome.mts';
import type {MetadataResources} from './resources.mts';
import {prepare} from './capture/inputs.mts';
export class MetadataCapture {
  headerRows: DataRows | null = null; candidate: CatalogDraft | null = null; header: MetadataCandidateHeaderV1 | null = null; currentRows: CatalogItemRows[] | null = null;
  constructor(readonly request: MetadataRequestV1) {}
  projection(): CatalogProjectionInput | null {return this.header?.itemId == null || this.currentRows === null ? null : {request: {kind: 'get', id: this.header.itemId}, items: this.currentRows};}
  input(current: CatalogItem | null) {return prepare(this, current);}
}
export async function capture(db: Connection, resources: MetadataResources, catalog: CatalogResources, request: MetadataRequestV1): Promise<MetadataCapture> {
  const observed = new MetadataCapture(request);
  switch (request.kind) {
    case 'fullApply': case 'fieldsApply': {
      const rows = await readHeader(db, resources, request.candidateId), row = rows.rows[0]; if (row === undefined) throw missing();
      const header: MetadataCandidateHeaderV1 = {itemId: optionalText(row[1]), sourceKind: text(row[2]), sourceReference: optionalText(row[3]), importResultId: optionalText(row[4])};
      if (request.kind === 'fieldsApply' && header.itemId === null) throw domain({kind: 'invalidFields', reason: '候选未关联已有文献'});
      let candidate; try {candidate = CatalogDraftSerde.decode(Buffer.from(text(row[0])));} catch (cause) {const d = jsonErrorDiagnostic(cause), category = {io: 'Io', syntax: 'Syntax', data: 'Data', eof: 'Eof'}[d.category]; throw new MetadataFailure('candidate-codec', {kind: 'connector', diagnostic: `metadata_candidate_json_${category}: line ${d.line}, column ${d.column}`}, {state: 'notStarted'});}
      if (request.kind === 'fieldsApply') {if (header.itemId === null) throw binding(); try {observed.currentRows = await captureItems(db, catalog, [header.itemId]);} catch (cause) {throw data(cause);}}
      observed.headerRows = rows; observed.header = header; observed.candidate = candidate; break;
    }
    case 'reject': observed.headerRows = await readReject(db, resources, request.candidateId); break;
    case 'update': case 'confirm': break;
  } return observed;
}
export async function recheck(db: Connection, resources: MetadataResources, catalog: CatalogResources, observed: MetadataCapture): Promise<void> {
  let current: DataRows | null;
  switch (observed.request.kind) {case 'fullApply': case 'fieldsApply': current = await readHeader(db, resources, observed.request.candidateId); break; case 'reject': current = await readReject(db, resources, observed.request.candidateId); break; default: current = null;}
  if (!isDeepStrictEqual(current, observed.headerRows)) throw changed(resources, observed.request.kind === 'reject' ? 'literature.metadata.reject-import-result' : 'literature.metadata.candidate-header');
  if (observed.currentRows !== null) {const id = observed.header?.itemId; if (id == null) throw binding(); let current; try {current = await captureItems(db, catalog, [id]);} catch (cause) {throw data(cause);} if (!isDeepStrictEqual(current, observed.currentRows)) throw changed(resources, catalogDifference(observed.currentRows, current));}
}
async function readHeader(db: Connection, resources: MetadataResources, id: string): Promise<DataRows> {try {return await resources.read(db, 'candidate-header', [{kind: 'text', value: id}], 'firstOptional', ['String', 'OptionalString', 'String', 'OptionalString', 'OptionalString']);} catch (cause) {throw data(cause);}}
async function readReject(db: Connection, resources: MetadataResources, id: string): Promise<DataRows> {try {return await resources.read(db, 'reject-import-result', [{kind: 'text', value: id}], 'firstOptional', ['OptionalString']);} catch (cause) {throw data(cause);}}
function text(value: DataValue | undefined): string {if (value?.kind !== 'text') throw new Error('fixed String codec validates every row before returning it'); return value.value;}
export function optionalText(value: DataValue | undefined): string | null {return value === undefined || value.kind === 'null' ? null : text(value);}
function domain(error: import('@research-assistant/workbench-backend-sdk/metadata').MetadataRejectionV1): MetadataFailure {return new MetadataFailure('capture', {kind: 'domain', diagnostic: error}, {state: 'notStarted'});}
export function missing(): MetadataFailure {return domain({kind: 'notFound'});}
export function binding(): MetadataFailure {return new MetadataFailure('capture', {kind: 'binding'}, {state: 'notStarted'});}
function data(cause: unknown): MetadataFailure {if (!(cause instanceof PluginDataError)) throw cause; return new MetadataFailure('capture', {kind: 'data', diagnostic: cause}, {state: 'notStarted'});}
function catalogDifference(previous: readonly CatalogItemRows[], current: readonly CatalogItemRows[]): string {
  const left = previous[0], right = current[0];
  if (left !== undefined && right !== undefined && isDeepStrictEqual(left.main, right.main) && left.related !== null && right.related !== null) for (const [field, resource] of [['creators', 'item-creators'], ['tags', 'item-tags'], ['attachments', 'item-attachments'], ['projectIds', 'item-project-ids'], ['metadataSources', 'item-metadata-sources']] as const) if (!isDeepStrictEqual(left.related[field], right.related[field])) return 'native.source.catalog.' + resource;
  return 'native.source.catalog.item-main';
}
function changed(resources: MetadataResources, resource: string): MetadataFailure {const error = new PluginDataError('plugin_data_snapshot_changed', '元数据审阅所依据的候选或文献已变化；本次未写入。', resources.packageKey(), resource, 1, 'recheck'); error.safeCause = 'metadata_observations_changed'; return new MetadataFailure('recheck', {kind: 'data', diagnostic: error}, {state: 'notStarted'});}
