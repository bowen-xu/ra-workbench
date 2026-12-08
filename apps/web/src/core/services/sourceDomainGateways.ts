import type { LiteratureItem } from "@research-assistant/core/literature";
import { getOptionalCapability, getOptionalCapabilityProviders } from "../public/domainCapabilities";
import type {ProjectSourceAccess} from "@research-assistant/workbench-sdk/domain-capabilities";

/** Domain access is supplied by application assembly through the existing runtime.
 * Missing plugins do not prevent unrelated Core documents from opening.
 */
export interface LiteratureSourceAccess {
  get(id: string): Promise<LiteratureItem>;
  list(): Promise<readonly LiteratureItem[]>;
}
const missing = (name: string): Error => Object.assign(new Error(`source_domain_unavailable：${name}尚未接入当前工作台。`), {code:"source_domain_unavailable"});
const duplicateProject = (): Error => Object.assign(new Error("source_project_duplicate：同一个项目由多个来源提供。"), {code:"source_project_duplicate"});
const literature: LiteratureSourceAccess = {
  get: id => getOptionalCapability<LiteratureSourceAccess>("source.citations", 1)?.get(id) ?? Promise.reject(missing("文献能力")),
  list: () => getOptionalCapability<LiteratureSourceAccess>("source.citations", 1)?.list() ?? Promise.resolve([]),
};
/** One inventory for every plugin that owns projects. A project belongs to the
 * provider that lists it; no provider answers for another provider's project. */
export interface ProjectSourceOwner {readonly pluginId: string; readonly access: ProjectSourceAccess}
const providerIds = new WeakMap<ProjectSourceAccess, string>();
/** The plugin behind a project provider's service; empty for an application-selected port. */
export function projectSourceProviderId(access: ProjectSourceAccess): string | undefined { return providerIds.get(access); }
export async function projectSourceOwners(): Promise<readonly ProjectSourceOwner[]> {
  const owners = getOptionalCapabilityProviders<ProjectSourceAccess>("project.sources", 1).map(provider => ({pluginId: provider.pluginId, access: provider.service}));
  for (const owner of owners) providerIds.set(owner.access, owner.pluginId);
  return owners;
}
export async function projectSourceOwner(projectId: string): Promise<ProjectSourceOwner | undefined> {
  const owners = await projectSourceOwners();
  const listed = await Promise.all(owners.map(async owner => (await owner.access.listProjects()).some(project => project.id === projectId) ? owner : undefined));
  const matches = listed.filter((owner): owner is ProjectSourceOwner => owner !== undefined);
  if (matches.length > 1) throw duplicateProject();
  return matches[0];
}
const projects: ProjectSourceAccess = {
  listProjects: async () => {
    const owners = await projectSourceOwners();
    if (!owners.length) return [];
    const seen = new Set<string>();
    // A rejected listing rejects the directory; a partial inventory is never shown as complete.
    return (await Promise.all(owners.map(owner => owner.access.listProjects()))).flat().filter(project => {
      if (seen.has(project.id)) throw duplicateProject();
      seen.add(project.id); return true;
    });
  },
  listFiles: async projectId => {
    const owners = await projectSourceOwners();
    // A single owner answers directly, so reading never costs a second listing.
    const owner = owners.length === 1 ? owners[0] : await projectSourceOwner(projectId);
    return owner ? owner.access.listFiles(projectId) : Promise.reject(missing("项目能力"));
  },
};
export function getLiteratureGateway(): LiteratureSourceAccess { return literature; }
export function getProjectSourceGateway(): ProjectSourceAccess { return projects; }
/** The same inventory for directory resolution, naming the provider behind each project. */
export interface ProjectSourceDirectory extends Pick<ProjectSourceAccess, "listProjects" | "listFiles"> {
  readonly owner: (projectId: string) => Promise<ProjectSourceAccess | undefined>;
}
const projectDirectory: ProjectSourceDirectory = {
  listProjects: projects.listProjects, listFiles: projects.listFiles,
  owner: async projectId => (await projectSourceOwner(projectId))?.access,
};
export function getProjectSourceDirectory(): ProjectSourceDirectory { return projectDirectory; }
