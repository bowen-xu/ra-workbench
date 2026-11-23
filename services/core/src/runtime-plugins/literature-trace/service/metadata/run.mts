// Original metadata/run.rs. No guard crosses a Native wait; accepted recheck/write/capture cannot be selected away.
import type {CatalogInput, CatalogOutput, CatalogItem, CatalogProjectionInput} from '@research-assistant/workbench-backend-sdk/catalog';
import type {MetadataRequestV1, MetadataResultV1} from '@research-assistant/workbench-backend-sdk/metadata';
import {apply, MetadataFailure, capture} from '../../../literature-metadata/index.mts';
import * as binding from '../../../literature-metadata/binding.mts';
import type {NativeHost} from '../../../native/transport.mts';
import {NativeHostError} from '../../../native/diagnostics.mts';
import type {LiteratureTraceService} from '../../service.mts';
import {metadataBlock, type MetadataStorage} from '../metadata.mts';
import * as errors from './errors.mts';
export async function runMetadata(owner: LiteratureTraceService, host: NativeHost, storage: MetadataStorage, request: MetadataRequestV1): Promise<MetadataResultV1> {
  let observed;
  try {observed = await metadataBlock(async () => {let guard; try {guard = await storage.database.lock();} catch (cause) {throw errors.owner(cause);} try {try {return await capture.capture(guard.raw, storage.metadata, storage.catalog, request);} catch (cause) {if (!(cause instanceof MetadataFailure)) throw cause; throw cause.native();}} finally {await guard.close();}}, () => errors.unknown('capture', 'METADATA_CAPTURE_UNSETTLED'));} catch (cause) {throw errors.bind(host, cause);}
  const projection = observed.projection(), current = projection === null ? null : await metadataProject(owner, host, projection); let input;
  try {input = observed.input(current);} catch (cause) {if (!(cause instanceof MetadataFailure)) throw cause; throw errors.bind(host, cause.native());}
  const output = await metadataCall(owner, host, {kind: 'prepareMetadata', input}); if (output.kind !== 'metadataPreparation') throw host.error('plugin_host_response_mismatch', '元数据准备回复种类不匹配。'); const prepared = output.outcome;
  try {binding.check(input, prepared);} catch (cause) {if (!(cause instanceof MetadataFailure)) throw cause; throw errors.bind(host, cause.native());}
  try {owner.available();} catch (cause) {throw errors.bind(host, cause);} const full = prepared.kind === 'fullApply'; let result;
  try {result = await metadataBlock(async () => {
    let guard; try {guard = await storage.database.lock();} catch (cause) {throw errors.owner(cause);}
    try {try {await capture.recheck(guard.raw, storage.metadata, storage.catalog, observed); return await apply(guard, storage.metadata, storage.catalog, storage.save, prepared);} catch (cause) {if (cause instanceof MetadataFailure) throw cause.native(); guard.requireRecovery(); throw cause;}} finally {await guard.close();}
  }, () => errors.bind(host, errors.unknown('execution', 'METADATA_WRITER_UNSETTLED')));} catch (cause) {throw errors.bind(host, cause);}
  if (result.kind === 'done') return {kind: 'done'};
  const {itemId, items} = result.value;
  try {return {kind: 'item', item: await metadataProject(owner, host, {request: {kind: 'get', id: itemId}, items})};} catch (cause) {throw errors.committed(cause, itemId, full);}
}
async function metadataProject(owner: LiteratureTraceService, host: NativeHost, input: CatalogProjectionInput): Promise<CatalogItem> {
  if (input.request.kind !== 'get') throw host.error('plugin_host_response_mismatch', '元数据结果只接受原单项投影。'); const id = input.request.id, output = await metadataCall(owner, host, {kind: 'project', input});
  if (output.kind === 'projection' && output.outcome.kind === 'success' && output.outcome.items.length === 1 && output.outcome.items[0]?.id === id) return output.outcome.items[0];
  if (output.kind === 'projection' && output.outcome.kind === 'notFound') {const failure = new MetadataFailure('projection', {kind: 'domain', diagnostic: {kind: 'notFound'}}, {state: 'notStarted'}); failure.itemId = id; throw errors.bind(host, failure.native());}
  throw host.error('plugin_host_response_mismatch', '元数据单项投影与本次读取不匹配。');
}
async function metadataCall(owner: LiteratureTraceService, host: NativeHost, input: CatalogInput): Promise<CatalogOutput> {
  try {owner.available();} catch (cause) {throw errors.bind(host, cause);}
  try {return await host.catalogCall(input, 60_000, owner.stopped.signal);} catch (cause) {if (owner.stopped.signal.aborted) throw host.error('plugin_host_stopping', '应用正在关闭文献元数据准备。'); throw cause;}
}
