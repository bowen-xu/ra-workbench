import {isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AppStore} from '../storage/index.mts';
import {readConversationBindingResolutions} from './conversation-bindings.mts';

export const READ_CONVERSATION_SESSION_READINESS = 'agent_read_conversation_session_readiness';

type DataReadiness = 'ready' | 'notPrepared' | 'refused' | 'identityMismatch';

/** These facts belong to the immutable startup data selection, not a renderer
 * instance. A declared provider alone does not prove that its schema was prepared. */
function dataReadiness(store: AppStore, pluginId: string, packageKey: string): DataReadiness {
  const schema = store.pluginSchema(pluginId);
  if (schema === undefined) return 'notPrepared';
  if (schema.kind === 'refused') return 'refused';
  return store.pluginDataPackageKey(pluginId) === packageKey ? 'ready' : 'identityMismatch';
}

/** An independent wire contract: the two existing binding responses stay unchanged.
 * Reuses their fixed SQL and validation, then observes startup-owned schema/key maps.
 * It never starts a backend, confirms a domain scope, or authorizes later execution. */
export async function readConversationSessionReadiness(store: AppStore, conversationId: string): Promise<JsonValue> {
  const response = await readConversationBindingResolutions(store, conversationId);
  if (!isJsonObject(response) || !Array.isArray(response.bindings)) throw new Error('conversation_bindings_corrupt');
  return {bindings: response.bindings.map(binding => {
    if (!isJsonObject(binding) || typeof binding.kind !== 'string' || typeof binding.resourceId !== 'string')
      throw new Error('conversation_bindings_corrupt');
    const {kind, resourceId, status: resolution, provider} = binding;
    if (resolution === 'provider') {
      if (!isJsonObject(provider) || typeof provider.pluginId !== 'string' || typeof provider.packageKey !== 'string')
        throw new Error('conversation_bindings_corrupt');
      return {kind, resourceId, resolution, provider: {pluginId: provider.pluginId, packageKey: provider.packageKey},
        data: dataReadiness(store, provider.pluginId, provider.packageKey)};
    }
    if (resolution !== 'core' && resolution !== 'missing' && resolution !== 'conflict' && resolution !== 'unknown')
      throw new Error('conversation_bindings_corrupt');
    return {kind, resourceId, resolution, provider: null, data: null};
  })};
}
