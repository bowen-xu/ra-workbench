import type {LiteratureInteroperability} from "@research-assistant/workbench-sdk/domain-capabilities";
import {getAppRuntime} from "../runtime/appRuntime";
import {getCapabilityService} from "../runtime/plugins/capabilityServices";

/** Optional cross-domain capabilities. Absence is explicit; querying
 * availability neither initializes an owner nor grants tool authority. */
export type {LiteratureInteroperability} from "@research-assistant/workbench-sdk/domain-capabilities";
const CITATIONS = "literature.citations";
/** A port selected by application assembly, such as a preview mock, precedes
 * the activated provider. */
function optionalCapability<T extends object>(id: string, version: number): T | undefined {
  return getAppRuntime().hostPorts?.[id] as T | undefined ?? getCapabilityService<T>(id, version);
}
export function getOptionalCapability<T extends object>(id: string, version: number): T | undefined {
  return optionalCapability(id, version);
}
export function getOptionalLiteratureGateway(): LiteratureInteroperability | undefined {
  return optionalCapability<LiteratureInteroperability>(CITATIONS, 1);
}
