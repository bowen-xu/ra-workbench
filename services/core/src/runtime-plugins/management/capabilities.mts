import capabilities from '@research-assistant/workbench-capabilities/capabilities.json' with {type:'json'};
import {BuiltinPluginCompositionError, resolveBuiltinPlugins} from '@research-assistant/workbench-sdk/composition';
import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import {RuntimePluginError, type RuntimePluginPackage} from '../index.mts';
import {identity} from './install.mts';

/** Installation preflight: do not resolve plugin dependencies or optional and
 * unqualified capabilities here. Existing installation permits those to be
 * satisfied later. Core is the authority for its own advertised versions. */
export function requireCoreCapabilities(package_: RuntimePluginPackage): void {
  const id = identity(package_), manifest = package_.manifest;
  const consumes = isJsonObject(manifest) && isJsonObject(manifest.consumes) ? manifest.consumes : undefined;
  const required = Array.isArray(consumes?.required) ? consumes.required : [];
  const core = required.filter(item => isJsonObject(item) && item.provider === 'core').map(item => {
    if (!isJsonObject(item)) throw new Error('unreachable');
    const version = typeof item.version === 'bigint' ? Number(item.version) : item.version;
    return {id:item.id, version, provider:'core'} as {id:string;version:number;provider:string};
  });
  if (core.length === 0) return;
  try {
    resolveBuiltinPlugins([{id, apiVersion:1, dependencies:{required:[], optional:[]}, provides:[],
      consumes:{required:core, optional:[]}}], [id], [...capabilities.common, ...capabilities.desktopOnly]);
  } catch (cause) {
    if (!(cause instanceof BuiltinPluginCompositionError)) throw cause;
    throw RuntimePluginError.new(cause.code, `插件 ${id} 需要当前工作台不可用的 Core 能力：${cause.diagnostic.capabilityId ?? '声明无效'}。`).package(package_.packageKey);
  }
}
