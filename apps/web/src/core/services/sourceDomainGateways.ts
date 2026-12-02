import type { LiteratureItem } from "@research-assistant/core/literature";
import { getOptionalCapability, getOptionalLiteratureGateway } from "../public/domainCapabilities";
import type {ProjectSourceAccess} from "@research-assistant/workbench-sdk/domain-capabilities";

/** Domain access is supplied by application assembly through the existing runtime.
 * Missing plugins do not prevent unrelated Core documents from opening.
 */
export interface LiteratureSourceAccess {
  get(id: string): Promise<LiteratureItem>;
  list(): Promise<readonly LiteratureItem[]>;
}
const missing = (name: string): Error => Object.assign(new Error(`source_domain_unavailable：${name}尚未接入当前工作台。`), {code:"source_domain_unavailable"});
const literature: LiteratureSourceAccess = {
  get: id => getOptionalLiteratureGateway()?.get(id) ?? Promise.reject(missing("文献能力")),
  list: () => getOptionalLiteratureGateway()?.list() ?? Promise.resolve([]),
};
const projects: ProjectSourceAccess = {
  listProjects: () => getOptionalCapability<ProjectSourceAccess>("project.sources", 1)?.listProjects() ?? Promise.resolve([]),
  listFiles: id => getOptionalCapability<ProjectSourceAccess>("project.sources", 1)?.listFiles(id) ?? Promise.reject(missing("项目能力")),
};
export function getLiteratureGateway(): LiteratureSourceAccess { return literature; }
export function getProjectSourceGateway(): ProjectSourceAccess { return projects; }
