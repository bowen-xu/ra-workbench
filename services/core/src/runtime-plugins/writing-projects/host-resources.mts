// Original core/runtime_plugins/writing_projects/host_resources.rs, Workbench c54f796.
import {isDeepStrictEqual} from 'node:util';
import type {AppStore} from '../../storage/app-store.mts';
import {PluginDataError} from '../../data-interface/plugin-resources.mts';
import * as catalog from '../../agent/resource-catalog.mts';
import type {Request,Resource} from '../../agent/resource-catalog.mts';
import type {Binding} from './context.mts';
import {RuntimePluginError} from '../index.mts';
import {NativeProfile,NativeHostError} from '../native/index.mts';
import {accept} from '../native/package.mts';
import {loadFileList,readFileList} from './files/resources.mts';
import {failure,dataFailure,decidedFailure} from './index.mts';
async function nativeResult<T>(operation: () => Promise<T>): Promise<T> {
  try {return await operation();}
  catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; throw new catalog.Error('Native', cause);}
}
export async function list(binding: Binding, store: AppStore, inputRequest: Request): Promise<readonly Resource[]> {
  const request = structuredClone(inputRequest);
  await catalog.authorize(store.clone(), request);
  const key = binding.packageKey;
  await using operation = await nativeResult(() => binding.service.projectOperation(key));
  const package_ = await nativeResult(() => accept(binding.catalog, key, NativeProfile.WritingProjects));
  let resource;
  try {resource = await loadFileList(binding.catalog, package_);}
  catch (cause) {if (!(cause instanceof RuntimePluginError)) throw cause; throw new catalog.Error('Native', failure(cause.code, cause.message, key));}
  const captured = await catalog.listWithFiles(store.clone(), request, async (db, id) => {
    let rows;
    try {rows = await readFileList(db, resource, id);}
    catch (cause) {if (!(cause instanceof PluginDataError)) throw cause; throw new catalog.Error('Native', dataFailure(cause));}
    return {kind: 'Need', input: {kind: 'hostFiles', manuscriptId: id, rows}};
  });
  if (captured.kind === 'Ready') return captured.value;
  const input = captured.input;
  const {output, instanceId, requestId} = await nativeResult(() => binding.service.projectDecision(key, structuredClone(input)));
  const mismatch = () => new catalog.Error('Native', decidedFailure('plugin_host_response_mismatch', '写作资料列表结果未保持原读取身份。', key, instanceId, requestId));
  if (!isDeepStrictEqual(output.input, input) || output.decision.kind !== 'hostFiles' || input.kind !== 'hostFiles') throw mismatch();
  const {manuscriptId, rows} = input, items = structuredClone(output.decision.items);
  const finished = await catalog.listWithFiles(store, request, async (db, id) => {
    try {
      let current;
      try {current = await readFileList(db, resource, id);}
      catch (cause) {if (!(cause instanceof PluginDataError)) throw cause; throw dataFailure(cause);}
      if (!isDeepStrictEqual(current, rows) || id !== manuscriptId) {
        const error = failure('plugin_data_snapshot_changed', '写作资料在读取期间已变化，请重新读取。', key);
        const data = new PluginDataError('plugin_data_snapshot_changed', '写作资料在读取期间已变化，请重新读取。', key, resource.grant().id, 1, 'recheck');
        data.safeCause = 'writing_host_files_read_set_changed'; error.dataError = data; throw error;
      }
    } catch (cause) {
      if (!(cause instanceof NativeHostError)) throw cause;
      cause.instanceId = instanceId; cause.requestId = requestId; throw new catalog.Error('Native', cause);
    }
    return {kind: 'Ready', value: items};
  });
  if (finished.kind === 'Ready') return finished.value;
  throw mismatch();
}
