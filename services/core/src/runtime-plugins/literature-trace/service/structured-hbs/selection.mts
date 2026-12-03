import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import {traceRuntimeError} from '../../service-error.mts';
// Original literature_trace/service/structured_hbs/selection.rs.
import {traceError} from '../../service-error.mts';
import type {RuntimePluginCatalog} from '../../../index.mts';
import type {LiteratureTraceService} from '../../service.mts';
import * as package_ from '../../../native/package.mts';
import {HbsReadingEvidenceResources} from '../../../literature-hbs/resources.mts';
export async function select(catalog: RuntimePluginCatalog, explicit: string | null): Promise<HbsReadingEvidenceResources> {
  const key = await selectedKey(catalog, explicit), package_accepted = await package_.acceptHbsValidation(catalog, key);
  try {return await HbsReadingEvidenceResources.load(catalog, package_accepted);} catch (cause) {throw traceRuntimeError(cause).package(key);}
}
export async function selectUnreviewed(catalog: RuntimePluginCatalog, explicit: string | null): Promise<string> {const key = await selectedKey(catalog, explicit); await package_.acceptUnreviewedSelection(catalog, key); return key;}
export async function selectEditableTemplate(catalog: RuntimePluginCatalog, explicit: string | null): Promise<string> {const key = await selectedKey(catalog, explicit); await package_.acceptEditableTemplate(catalog, key); return key;}
async function selectedKey(catalog: RuntimePluginCatalog, explicit: string | null): Promise<string> {
  if (explicit !== null) return explicit;
  let listing; try {listing = await catalog.discover();} catch (cause) {throw traceRuntimeError(cause);}
  const providers = listing.packages.filter(package_ => isJsonObject(package_.manifest) && isJsonObject(package_.manifest.native) && package_.manifest.native.role === 'source');
  if (providers.length === 1) return providers[0]!.packageKey;
  if (providers.length === 0) throw traceError('plugin_host_capability_unavailable', '结构化校验的文献提供者不可用。');
  throw traceError('plugin_host_package_ambiguous', '受控目录存在多个文献包，结构化校验未选择提供者。');
}
