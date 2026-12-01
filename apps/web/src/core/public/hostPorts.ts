import {getAppRuntime} from "../runtime/appRuntime";

/** One port the application selected under a plugin-owned id. Neither runtime
 * state nor Core gateways are reachable through this lookup. */
export function resolveHostPort<T extends object>(id: string, browserFallback: T): T {
  const runtime = getAppRuntime();
  const selected = runtime.hostPorts && Object.hasOwn(runtime.hostPorts, id) ? runtime.hostPorts[id] : undefined;
  if (selected) return selected as T;
  // Native Agent preview never implicitly grants a plugin's domain ports.
  if (runtime.mode === "preview") throw Object.assign(new Error(`预览未覆盖业务网关：${id}`), {code: "host_port_unavailable", portId: id});
  if (runtime.mode === "desktop") throw Object.assign(new Error(`host_port_unavailable：当前工作台尚未接入 ${id}。`), {code: "host_port_unavailable", portId: id});
  return browserFallback;
}
