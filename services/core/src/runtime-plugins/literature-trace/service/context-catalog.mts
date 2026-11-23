import {NativeHostError} from '../../native/diagnostics.mts';
// Original service/context_catalog.rs. Resource acceptance never holds a DB guard or opens a host exchange.
import {ContextCatalogReadError} from '../../../agent/context-catalog.mts';
import {ContextCatalogResources, admissionFailure} from '../../context-catalog.mts';
import {OwnedTask} from '../../native/owned-task.mts';
import * as package_ from '../../native/package.mts';
import type {LiteratureTraceService} from '../service.mts';
export async function contextCatalogResources(owner: LiteratureTraceService, key: string): Promise<ContextCatalogResources> {
  try {owner.available();} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; throw admissionFailure(cause.code, key);}
  let result;
  try {result = await new OwnedTask(async () => {
    try {let accepted; try {accepted = await package_.acceptCatalog(owner.catalog, key);} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; throw admissionFailure(cause.code, key);} return {Ok: await ContextCatalogResources.load(owner.catalog, accepted)};}
    catch (cause) {if (cause instanceof ContextCatalogReadError) return {Err: cause}; throw cause;}
  }).take();} catch {throw admissionFailure('plugin_host_accept_failed', key);}
  if ('Err' in result) throw result.Err;
  try {owner.available();} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; throw admissionFailure(cause.code, key);}
  return result.Ok!;
}
