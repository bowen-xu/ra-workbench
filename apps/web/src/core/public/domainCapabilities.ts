import type {LiteratureInteroperability} from "@research-assistant/workbench-sdk/domain-capabilities";
import {getAppRuntime} from "../runtime/appRuntime";
import {getCapabilityProviders, getCapabilityService, type CapabilityProvider} from "../runtime/plugins/capabilityServices";

/** Optional cross-domain capabilities. Absence is explicit; querying
 * availability neither initializes an owner nor grants tool authority. */
export type {LiteratureInteroperability} from "@research-assistant/workbench-sdk/domain-capabilities";
const CITATIONS = "source.citations";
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
export function getOptionalLiteratureGateway(): LiteratureInteroperability | undefined {
  return optionalCapability<LiteratureInteroperability>(CITATIONS, 1);
}
