import {getAppRuntime} from "../appRuntime";

/** Services that activated plugins offer under a declared capability. Consumers
 * name the capability and never the plugin behind it. */
interface Provider {
  readonly runtime: ReturnType<typeof getAppRuntime>;
  readonly service: object;
  readonly available: () => boolean;
}
export interface CapabilityServiceProvision {
  readonly id: string;
  readonly version: number;
  readonly pluginId: string;
  readonly packageKey: string | undefined;
  readonly service: object;
  readonly available: () => boolean;
}
export class CapabilityServiceError extends Error {
  constructor(readonly code: "plugin_capability_conflict" | "plugin_capability_invalid" | "plugin_capability_ended",
    readonly capability: string, readonly pluginId: string, readonly packageKey?: string) {
    super(`${code}: ${capability} / ${pluginId}`); this.name = "CapabilityServiceError";
  }
}
const providers = new Map<string, Provider>();
const address = (id: string, version: number): string => `${id}@${version}`;

/** Binds the finite function members once. A member captured by a consumer
 * rejects after its provider ends, and a later provider never receives it. */
export function provideCapabilityService({id, version, pluginId, packageKey, service, available}: CapabilityServiceProvision): () => void {
  const key = address(id, version), runtime = getAppRuntime(), existing = providers.get(key);
  if (existing && existing.runtime === runtime) throw new CapabilityServiceError("plugin_capability_conflict", id, pluginId, packageKey);
  const methods = Object.entries(service).filter((entry): entry is [string, (...args: unknown[]) => unknown] => typeof entry[1] === "function");
  if (methods.length === 0) throw new CapabilityServiceError("plugin_capability_invalid", id, pluginId, packageKey);
  const isCurrent = () => providers.get(key) === provider && getAppRuntime() === runtime && available();
  const bound = Object.freeze(Object.fromEntries(methods.map(([name, method]) => [name, async (...args: unknown[]) => {
    if (!isCurrent()) throw new CapabilityServiceError("plugin_capability_ended", id, pluginId, packageKey);
    return await Reflect.apply(method, service, args);
  }])));
  const provider: Provider = {runtime, service: bound, available};
  providers.set(key, provider);
  return () => {if (providers.get(key) === provider) providers.delete(key);};
}
export function getCapabilityService<T extends object>(id: string, version: number): T | undefined {
  const provider = providers.get(address(id, version));
  return provider && provider.runtime === getAppRuntime() && provider.available() ? provider.service as T : undefined;
}
