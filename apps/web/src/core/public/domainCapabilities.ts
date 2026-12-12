import {getAppRuntime} from "../runtime/appRuntime";
import {
  getCapabilityProviders,
  getCapabilityService,
  getCapabilityServiceRevision,
  subscribeCapabilityServices,
  type CapabilityProvider,
} from "../runtime/plugins/capabilityServices";

export {getCapabilityServiceRevision, subscribeCapabilityServices, type CapabilityProvider};

/** Optional cross-domain capabilities. Absence is explicit; querying
 * availability neither initializes an owner nor grants tool authority. */
/** A port selected by application assembly, such as a preview mock, precedes
 * the activated provider. */
function optionalCapability<T extends object>(id: string, version: number): T | undefined {
  return getAppRuntime().hostPorts?.[id] as T | undefined ?? getCapabilityService<T>(id, version);
}
export function getOptionalCapability<T extends object>(id: string, version: number): T | undefined {
  return optionalCapability(id, version);
}
/** Every provider of a merged capability under the same precedence: an
 * application-selected port, when present, is the only provider. */
export function getOptionalCapabilityProviders<T extends object>(id: string, version: number): readonly CapabilityProvider<T>[] {
  const port = getAppRuntime().hostPorts?.[id] as T | undefined;
  return port ? [{pluginId: "", service: port}] : getCapabilityProviders<T>(id, version);
}
