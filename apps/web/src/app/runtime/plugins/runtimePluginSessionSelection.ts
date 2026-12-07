import type {PluginSessionContribution} from "@research-assistant/workbench-sdk/activation";
import type {ConversationBindingWithProvider} from "../../../core/public/agentConversations/readConversationBindings";
import type {RegisteredPluginView} from "../../../core/runtime/plugins/viewRegistry";
import type {RuntimePluginStatus} from "./runtimePluginWorkbench";

export type RuntimePluginSessionSelection =
  | {readonly state: "unbound"}
  | {readonly state: "ambiguous"; readonly reason: "multiple_bindings" | "multiple_instances" | "multiple_sessions"}
  | {readonly state: "unavailable"; readonly reason:
      "provider_unavailable" | "instance_missing" | "package_key_missing" | "package_key_invalid"
      | "package_key_mismatch" | "plugin_not_ready" | "session_missing"}
  | {readonly state: "ready"; readonly binding: ConversationBindingWithProvider;
      readonly registration: RegisteredPluginView; readonly session: PluginSessionContribution};

/** Resolve initial admission from current Core and workbench snapshots only.
 * The caller owns asynchronous freshness and rechecks before mounting. This
 * neither mounts a component nor releases a retained session during shutdown. */
export function selectRuntimePluginSession(
  bindings: readonly ConversationBindingWithProvider[],
  registrations: readonly RegisteredPluginView[],
  instances: readonly RuntimePluginStatus[],
): RuntimePluginSessionSelection {
  if (bindings.length === 0) return {state: "unbound"};
  if (bindings.length > 1) return {state: "ambiguous", reason: "multiple_bindings"};
  const binding = bindings[0]!;
  const provider = binding.provider;
  if (provider === null) return {state: "unavailable", reason: "provider_unavailable"};

  const providers = instances.filter(instance => instance.pluginId === provider.pluginId);
  if (providers.length === 0) return {state: "unavailable", reason: "instance_missing"};
  if (providers.length > 1) return {state: "ambiguous", reason: "multiple_instances"};
  const instance = providers[0]!;
  if (instance.packageKey === undefined) return {state: "unavailable", reason: "package_key_missing"};
  const contentKey = /^[a-f0-9]{64}$/u;
  if (!contentKey.test(instance.packageKey) || !contentKey.test(provider.packageKey))
    return {state: "unavailable", reason: "package_key_invalid"};
  if (instance.packageKey !== provider.packageKey) return {state: "unavailable", reason: "package_key_mismatch"};
  if (instance.state !== "ready") return {state: "unavailable", reason: "plugin_not_ready"};

  const candidates = registrations.filter(registration => registration.pluginId === provider.pluginId)
    .flatMap(registration => (registration.sessions ?? []).filter(session => session.kind === binding.kind)
      .map(session => ({registration, session})));
  if (candidates.length === 0) return {state: "unavailable", reason: "session_missing"};
  if (candidates.length > 1) return {state: "ambiguous", reason: "multiple_sessions"};
  return {state: "ready", binding, ...candidates[0]!};
}
