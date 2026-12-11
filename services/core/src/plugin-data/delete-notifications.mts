import {executeOnConnection, PluginDataError as StatementError} from '../data-interface/plugin-resources.mts';
import type {Connection} from '../storage/connection.mts';
import type {PluginDataPolicy} from '../storage/plugin-data-policy.mts';
import type {PluginData} from './declaration.mts';
import type {PluginSchemaStatus} from './migrations.mts';
import {PluginDataError} from './errors.mts';

interface DeleteListener {
  readonly plugin: PluginData;
  readonly policy: PluginDataPolicy;
  readonly statements: readonly string[];
}
const listeners = new WeakMap<Connection, ReadonlyMap<string, readonly DeleteListener[]>>();

/** Binds ready plugins' declared `onDelete` handlers to the open connection,
 * ordered deterministically by plugin id. Refused plugins never register. */
export function registerDeleteListeners(connection: Connection, plugins: readonly PluginData[], statuses: ReadonlyMap<string, PluginSchemaStatus>): void {
  const byEntity = new Map<string, DeleteListener[]>();
  const sorted = [...plugins].sort((left, right) => left.pluginId < right.pluginId ? -1 : left.pluginId > right.pluginId ? 1 : 0);
  for (const plugin of sorted) {
    const status = statuses.get(plugin.pluginId);
    if (status?.kind !== 'ready' || plugin.onDelete.length === 0) continue;
    const policy: PluginDataPolicy = {prefix: plugin.prefix, mode: 'operation', access: 'write',
      objects: status.objects, hostTriggers: [...status.hostTriggers, ...(status.hostCtes ?? [])], reads: plugin.reads, references: status.references,
      ...(status.hostFtsShadows === undefined ? {} : {hostFtsShadows: status.hostFtsShadows})};
    for (const handler of plugin.onDelete) {
      let list = byEntity.get(handler.entity);
      if (list === undefined) {list = []; byEntity.set(handler.entity, list);}
      list.push({plugin, policy, statements: handler.statements});
    }
  }
  if (byEntity.size > 0) listeners.set(connection, byEntity);
  else listeners.delete(connection);
}

/** Runs every ready plugin's declared `onDelete` write statements for `entity`
 * inside the caller's active transaction, each under its own write policy.
 * Always restores `restorePolicy` before returning or throwing. */
export async function notifyDeleteListeners(db: Connection, entity: string, recordId: string, restorePolicy: PluginDataPolicy | null = null): Promise<bigint> {
  const registered = listeners.get(db)?.get(entity);
  if (registered === undefined || registered.length === 0) return 0n;
  if (!db.inTransaction) throw new PluginDataError('plugin_data_transaction_required', '删除通知必须在活动事务内执行。', 'notStarted', {entity});
  if (db.pluginPolicy === undefined) throw new PluginDataError('plugin_data_policy_unavailable', '当前数据库连接不能限制插件语句。', 'rolledBack', {entity});
  let affected = 0n;
  try {
    for (const listener of registered) {
      await listener.plugin.ensureStatements?.();
      await db.pluginPolicy(listener.policy);
      for (const statementId of listener.statements) {
        const statement = listener.plugin.statements.get(statementId);
        if (statement === undefined) {
          throw new PluginDataError('plugin_data_statement_unavailable', '插件声明的删除清理语句不可用。', 'rolledBack',
            {entity, pluginId: listener.plugin.pluginId, statement: statementId});
        }
        try {
          const result = await executeOnConnection(db, statement, {id: statement.grant().id, version: statement.grant().version,
            arguments: [{kind: 'text', value: recordId}]}, 'write', true);
          if (result.kind !== 'affected') {
            throw new PluginDataError('plugin_data_delete_notification_failed', '插件删除清理语句返回了意外结果。', 'rolledBack',
              {entity, pluginId: listener.plugin.pluginId, statement: statementId});
          }
          affected += result.value;
        } catch (cause) {
          if (cause instanceof PluginDataError) throw cause;
          if (cause instanceof StatementError) {
            const denied = cause.sqliteExtendedCode !== undefined && (cause.sqliteExtendedCode & 0xff) === 23;
            throw new PluginDataError(denied ? 'plugin_data_denied' : 'plugin_data_delete_notification_failed',
              denied ? '插件删除清理只能访问自己的数据。' : '插件删除清理执行失败。', 'rolledBack',
              {entity, pluginId: listener.plugin.pluginId, statement: statementId,
                ...(cause.sqliteExtendedCode === undefined ? {} : {sqliteExtendedCode: cause.sqliteExtendedCode})}, {cause});
          }
          throw new PluginDataError('plugin_data_delete_notification_failed', '插件删除清理执行失败。', 'rolledBack',
            {entity, pluginId: listener.plugin.pluginId, statement: statementId}, {cause});
        }
      }
    }
    return affected;
  } finally {
    await db.pluginPolicy(restorePolicy);
  }
}
