// Original literature_lifecycle/resources.rs; the caller retains the same original connection.
import type {DataValue, DataField, DataCall} from '@research-assistant/workbench-backend-sdk/data';
import {PluginDataError, readOnConnection, writeOnConnection} from '../../data-interface/plugin-resources.mts';
import type {Connection} from '../../storage/connection.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {AcceptedDataResource} from '../data.mts';
const TEXT: DataField = {dataType: 'text', nullable: false}, OPTIONAL_TEXT: DataField = {dataType: 'text', nullable: true}, INTEGER: DataField = {dataType: 'integer', nullable: false};
interface Resources {archive: AcceptedDataResource; restore: AcceptedDataResource; trash: AcceptedDataResource; restoreTrash: AcceptedDataResource; projectDelete: AcceptedDataResource; projectInsert: AcceptedDataResource; resultPolicy: AcceptedDataResource}
export interface LifecycleResources extends Resources {}
export class LifecycleResources {
  private constructor(resources: Resources) {Object.assign(this, resources);}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<LifecycleResources> {
    const load = (suffix: string, sha256: string, access: 'read' | 'write', parameters: DataField[], columns: DataField[]) => AcceptedDataResource.load(catalog, package_, 'literature_library', `data/literature-lifecycle-${suffix}.v1.sql`, {id: `literature.lifecycle.${suffix}`, version: 1, sha256, access, parameters, columns});
    return new LifecycleResources({
      archive: await load('archive', '40f558f5b4fb07b5497f97439d75425f2a2fbbf08afd198409f4c7ac05014ec7', 'write', [TEXT], []),
      restore: await load('restore', 'e7c249b4d9b7fcaa4aa5ec9c6ff43f956ccadf2f6305051f66b488af59026a58', 'write', [TEXT], []),
      trash: await load('trash', '14c71ff9028ca5b0bcf8e7566688c2a4b1b34f5ed1b20ba43413cfdaf4337329', 'write', [TEXT], []),
      restoreTrash: await load('restore-trash', '683036a783f7ff8d9f8d62a865215ea08f786fa73d06ae201ee5df5fb0a61184', 'write', [TEXT], []),
      projectDelete: await load('project-delete', 'e37b667a1d9b05842794fceb36240d32b108309a9032684143d616a191e04e97', 'write', [TEXT], []),
      projectInsert: await load('project-insert', 'a634c3359f19a3e74fba9d780e89a4c6a6382e8c559cb974de0efdaa875dd882', 'write', [TEXT, TEXT], []),
      resultPolicy: await load('affected-policy', 'a358b77dafd61e71bcf7b98f24b7a32f9f65952216c6eac02f70bdd42945cf52', 'read', [INTEGER], [OPTIONAL_TEXT]),
    });
  }
  packageKey(): string {return this.archive.packageKey();}
  write(db: Connection, resource: AcceptedDataResource, arguments_: DataValue[]): Promise<bigint> {return writeOnConnection(db, resource, call(resource, arguments_));}
  async missing(db: Connection, affected: bigint): Promise<string | null> {
    if (affected > 9223372036854775807n) throw this.policyError('parameters', 'lifecycle_affected_rows_out_of_range');
    const rows = await readOnConnection(db, this.resultPolicy, call(this.resultPolicy, [{kind: 'integer', value: affected}]), 'firstRequired', ['OptionalString']);
    const row = rows.rows[0]; if (row?.length === 1 && row[0]?.kind === 'null') return null; if (row?.length === 1 && row[0]?.kind === 'text') return row[0].value;
    throw this.policyError('decode', 'lifecycle_affected_policy_shape');
  }
  private policyError(phase: string, safeCause: string): PluginDataError {const resource = this.resultPolicy, error = new PluginDataError('plugin_data_result_incompatible', '文献生命周期数据与固定契约不符。', resource.packageKey(), resource.grant().id, resource.grant().version, phase); error.safeCause = safeCause; return error;}
}
function call(resource: AcceptedDataResource, arguments_: DataValue[]): DataCall {return {id: resource.grant().id, version: resource.grant().version, arguments: arguments_};}
