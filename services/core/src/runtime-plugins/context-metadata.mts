// Original core/runtime_plugins/context_metadata.rs; raw witnesses retain stored JSON bytes.
import type {ContextMetadataInputV1} from '@research-assistant/workbench-backend-sdk/context-metadata';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {PaperMetadataError} from '../agent/paper-metadata.mts';
import {Failure, FailureCause} from '../ai/structured-resource-validation/flow.mts';
import {readOnConnection, PluginDataError} from '../data-interface/plugin-resources.mts';
import type {Connection} from '../storage/connection.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from './index.mts';
import {AcceptedDataResource} from './data.mts';
const TEXT = {dataType: 'text', nullable: false} as const;
export interface ContextMetadataWitness {readonly header: string; readonly creators: readonly (readonly [string, string])[]; readonly identifiers: readonly (readonly [string, string])[]}
export interface ContextMetadataCapture {readonly input: ContextMetadataInputV1; readonly witness: ContextMetadataWitness}
export class ContextMetadataResources {
  private constructor(private readonly header: AcceptedDataResource, private readonly creators: AcceptedDataResource, private readonly identifiers: AcceptedDataResource) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<ContextMetadataResources> {
    const load = (name: string, sha256: string, count: number) => AcceptedDataResource.load(catalog, package_, 'literature_library', `data/context-metadata-${name}.v1.sql`, {id: `literature.context-metadata.${name}`, version: 1, sha256, access: 'read', parameters: [TEXT], columns: Array.from({length: count}, () => TEXT)});
    return new ContextMetadataResources(await load('header', 'b34406f491c6bbf0dc5da5a9eb31f6b37409b8de8caaa0f9319bf125ecb1a784', 1), await load('creators', '9ac0b30cc86ae93f1e42f82b9e123e122cac5fce8c4fd972c4d0244f999c9294', 2), await load('identifiers', 'aa4dd69c737cf0b24ef022da422207c9782301b06afb1f8349758c9a66171ed1', 2));
  }
  clone(): ContextMetadataResources {return new ContextMetadataResources(this.header.clone(), this.creators.clone(), this.identifiers.clone());}
  packageKey(): string {return this.header.packageKey();}
  async capture(db: Connection, paper: string): Promise<ContextMetadataCapture> {
    let rows;
    try {rows = await readOnConnection(db, this.header, call(this.header, paper), 'firstRequired', ['String']);}
    catch (cause) {throw dataFailure(new PaperMetadataError('SourceUnavailable'), cause as PluginDataError);}
    const row = rows.rows[0]; if (row?.length !== 1 || row[0]?.kind !== 'text') throw shape(this.header, new PaperMetadataError('SourceUnavailable'));
    const header = row[0].value; let base;
    try {base = decodeJsonValue(new TextEncoder().encode(header));} catch {throw Failure.original(new PaperMetadataError('Unavailable'));}
    const creators = await pairs(this.creators, db, paper), identifiers = await pairs(this.identifiers, db, paper);
    return {input: {paperId: paper, base, creators: structuredClone(creators), identifiers: structuredClone(identifiers)}, witness: {header, creators, identifiers}};
  }
}
const call = (resource: AcceptedDataResource, paper: string) => ({id: resource.grant().id, version: 1, arguments: [{kind: 'text' as const, value: paper}]});
async function pairs(resource: AcceptedDataResource, db: Connection, paper: string): Promise<readonly (readonly [string, string])[]> {
  let rows; try {rows = await readOnConnection(db, resource, call(resource, paper), 'all', ['String', 'String']);} catch (cause) {throw dataFailure(new PaperMetadataError('Unavailable'), cause as PluginDataError);}
  return rows.rows.map(row => {if (row.length === 2 && row[0]?.kind === 'text' && row[1]?.kind === 'text') return [row[0].value, row[1].value] as const; throw shape(resource, new PaperMetadataError('Unavailable'));});
}
const dataFailure = (error: PaperMetadataError, cause: PluginDataError) => new Failure(error, FailureCause.SourceData(cause));
function shape(resource: AcceptedDataResource, error: PaperMetadataError): Failure<PaperMetadataError> {
  const cause = new PluginDataError('plugin_data_result_incompatible', '文献上下文元数据与固定契约不符。', resource.packageKey(), resource.grant().id, 1, 'read');
  cause.safeCause = 'context_metadata_data_shape'; return dataFailure(error, cause);
}
