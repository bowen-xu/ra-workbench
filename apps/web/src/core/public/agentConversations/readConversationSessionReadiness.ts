import {invoke} from "../../runtime/platformCore";
import type {ConversationBindingProvider} from "./readConversationBindings";

export type ConversationSessionDataReadiness = "ready" | "notPrepared" | "refused" | "identityMismatch";
export type ConversationSessionReadiness = {
  readonly kind: string;
  readonly resourceId: string;
} & ({readonly resolution: "provider"; readonly provider: ConversationBindingProvider; readonly data: ConversationSessionDataReadiness}
  | {readonly resolution: "core" | "missing" | "conflict" | "unknown"; readonly provider: null; readonly data: null});

function object(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function invalid(): never {
  throw Object.assign(new Error("会话准备状态响应无效。"), {code: "conversation_session_readiness_invalid"});
}
function binding(value: unknown): ConversationSessionReadiness {
  if (!object(value) || typeof value.kind !== "string" || typeof value.resourceId !== "string") return invalid();
  const {kind, resourceId, resolution, provider, data} = value;
  if (resolution === "provider") {
    if (!object(provider) || typeof provider.pluginId !== "string" || typeof provider.packageKey !== "string"
      || data !== "ready" && data !== "notPrepared" && data !== "refused" && data !== "identityMismatch") return invalid();
    return {kind, resourceId, resolution, provider: {pluginId: provider.pluginId, packageKey: provider.packageKey}, data};
  }
  if ((resolution !== "core" && resolution !== "missing" && resolution !== "conflict" && resolution !== "unknown")
    || provider !== null || data !== null) return invalid();
  return {kind, resourceId, resolution, provider: null, data: null};
}

/** Desktop `core.agent.conversation-session-readiness` v1 startup/schema facts.
 * Renderer identity and lifecycle still need rechecking before use; this does not
 * confirm domain scope or authorize work. Callers must check host availability. */
export async function readConversationSessionReadiness(conversationId: string): Promise<readonly ConversationSessionReadiness[]> {
  const response = await invoke<unknown>("agent_read_conversation_session_readiness", {conversationId});
  if (!object(response) || !Array.isArray(response.bindings)) return invalid();
  return response.bindings.map(binding);
}
