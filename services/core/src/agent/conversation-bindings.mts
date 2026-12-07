import {normalizeUuid} from '@research-assistant/workbench-backend-sdk/serde';
import {rustTrim} from '@research-assistant/agent-core/primitives';
import {isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AppStore} from '../storage/index.mts';
import {BINDING_KIND, coreBindingTargetQuery} from './binding-kinds.mts';
import {CatalogCommandError} from './catalog-commands.mts';

export const READ_CONVERSATION_BINDINGS = 'agent_read_conversation_bindings';
export const READ_CONVERSATION_BINDING_RESOLUTIONS = 'agent_read_conversation_binding_resolutions';

/** This command accepts one existing conversation identity, not a query or arbitrary SQL. */
export function decodeConversationBindingsRequest(value: JsonValue): string {
  if (!isJsonObject(value) || Object.keys(value).length !== 1 || typeof value.conversationId !== 'string')
    throw new TypeError('conversation_bindings_request_invalid');
  const id = normalizeUuid(value.conversationId);
  if (id === '00000000-0000-0000-0000-000000000000') throw new TypeError('conversation_bindings_request_invalid');
  return id;
}

/** Return the persisted identities and this Core snapshot's unique provider, if any.
 * It observes only: it does not confirm scope, start a plugin or change the binding. */
async function readBindings(store: AppStore, conversationId: string, detailed: boolean): Promise<JsonValue> {
  const guard = await store.connection();
  try {
    const rows = await guard.raw.all(`select b.resource_kind, b.resource_id from agent_conversations c
      left join agent_conversation_bindings b on b.conversation_id=c.id where c.id=?1
      order by b.resource_kind, b.resource_id`, [conversationId]);
    if (rows.length === 0) throw new CatalogCommandError('NotFound');
    const providers = store.sessionKinds();
    return {bindings: rows.filter(row => row.resource_kind !== null || row.resource_id !== null).map(row => {
      const kind = row.resource_kind, resourceId = row.resource_id;
      if (typeof kind !== 'string' || !BINDING_KIND.test(kind) || typeof resourceId !== 'string'
        || rustTrim(resourceId) === '' || [...resourceId].length > 256 || resourceId.includes('\0'))
        throw new Error('conversation_bindings_corrupt');
      const core = coreBindingTargetQuery(kind) !== undefined;
      const provider = core ? null : providers?.provider(kind) ?? null;
      const identity = provider === null ? null : {pluginId: provider.pluginId, packageKey: provider.packageKey};
      if (!detailed) return {kind, resourceId, provider:identity};
      const inventory = store.sessionKindInventory();
      const status = core ? 'core' : inventory?.conflicts.includes(kind) ? 'conflict'
        : !inventory?.complete ? 'unknown' : identity === null ? 'missing' : 'provider';
      return {kind, resourceId, status, provider:status === 'provider' ? identity : null};
    })};
  } finally {await guard.close();}
}
export const readConversationBindings = (store: AppStore, id: string): Promise<JsonValue> => readBindings(store, id, false);
export const readConversationBindingResolutions = (store: AppStore, id: string): Promise<JsonValue> => readBindings(store, id, true);
