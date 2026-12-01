import type {WritingNoteCatalogGateway} from "@research-assistant/data/notes";
import type {LiteratureInteroperability} from "@research-assistant/workbench-sdk/domain-capabilities";
import {getAppRuntime} from "../runtime/appRuntime";
import {getCapabilityService} from "../runtime/plugins/capabilityServices";

/** Optional cross-domain capabilities. Absence is explicit; querying
 * availability neither initializes an owner nor grants tool authority. */
export type {LiteratureInteroperability} from "@research-assistant/workbench-sdk/domain-capabilities";
const CITATIONS = "literature.citations";
/** A port selected by application assembly, such as a preview mock, precedes
 * the activated provider. */
export function getOptionalLiteratureGateway(): LiteratureInteroperability | undefined {
  return getAppRuntime().hostPorts?.[CITATIONS] as LiteratureInteroperability | undefined
    ?? getCapabilityService<LiteratureInteroperability>(CITATIONS, 1);
}
export function getOptionalWritingNoteCatalog(): WritingNoteCatalogGateway | undefined {
  return getAppRuntime().gateways.getWritingGateway?.noteCatalog;
}
