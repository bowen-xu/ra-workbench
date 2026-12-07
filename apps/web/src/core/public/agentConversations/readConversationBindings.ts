import {invoke} from "../../runtime/platformCore";

export interface ConversationBindingProvider {readonly pluginId: string; readonly packageKey: string}
export interface ConversationBindingWithProvider {
  readonly kind: string;
  readonly resourceId: string;
  readonly provider: ConversationBindingProvider | null;
}
/** Desktop snapshot only. Callers must revalidate the provider instance before using it. */
export async function readConversationBindings(conversationId: string): Promise<readonly ConversationBindingWithProvider[]> {
  const response = await invoke<{readonly bindings: readonly ConversationBindingWithProvider[]}>("agent_read_conversation_bindings", {conversationId});
  return response.bindings;
}
