import { getOptionalCapability, getOptionalCapabilityProviders } from "../public/domainCapabilities";
import type {NoteEmbedProvider, ProjectSourceAccess} from "@research-assistant/workbench-sdk/domain-capabilities";

export interface SourceCatalogAttachment {
  readonly id: string;
  readonly displayName: string;
  readonly mimeType?: string;
  readonly kind?: string;
  readonly contentSha256: string;
  readonly pageCount?: number;
}
export interface SourceCatalogItem {
  readonly id: string;
  readonly title: string;
  readonly authors?: readonly string[];
  readonly creators?: readonly { readonly name: string; readonly role?: string }[];
  readonly year?: number;
  readonly journal?: string;
  readonly venue?: string;
  readonly externalId?: string;
  readonly attachments: readonly SourceCatalogAttachment[];
  readonly trashedAt?: string;
}

/** Domain access is supplied by application assembly through the existing runtime.
 * Missing plugins do not prevent unrelated Core documents from opening.
 */
export interface SourceCatalogAccess {
  get(id: string): Promise<SourceCatalogItem>;
  list(): Promise<readonly SourceCatalogItem[]>;
}
const missing = (name: string): Error => Object.assign(new Error(`source_domain_unavailable：${name}尚未接入当前工作台。`), {code:"source_domain_unavailable"});
const duplicateProject = (): Error => Object.assign(new Error("source_project_duplicate：同一个项目由多个来源提供。"), {code:"source_project_duplicate"});
const catalog: SourceCatalogAccess = {
  get: id => getOptionalCapability<SourceCatalogAccess>("source.citations", 1)?.get(id) ?? Promise.reject(missing("来源目录能力")),
  list: () => getOptionalCapability<SourceCatalogAccess>("source.citations", 1)?.list() ?? Promise.resolve([]),
};
/** One inventory for every plugin that owns projects. A project belongs to the
 * provider that lists it; no provider answers for another provider's project. */
export interface ProjectSourceResourceTarget {
  readonly projectId: string;
  readonly relativePath: string;
}
export type ProjectSourceAccessWithNavigation = ProjectSourceAccess & {
  readonly openResource?: (file: ProjectSourceResourceTarget) => boolean | Promise<boolean>;
};
export interface ProjectSourceOwner {readonly pluginId: string; readonly access: ProjectSourceAccessWithNavigation}
const providerIds = new WeakMap<ProjectSourceAccess, string>();
/** The plugin behind a project provider's service; empty for an application-selected port. */
export function projectSourceProviderId(access: ProjectSourceAccess): string | undefined { return providerIds.get(access); }
export async function projectSourceOwners(): Promise<readonly ProjectSourceOwner[]> {
  const owners = getOptionalCapabilityProviders<ProjectSourceAccessWithNavigation>("project.sources", 1).map(provider => ({pluginId: provider.pluginId, access: provider.service}));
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
export function getSourceCatalogGateway(): SourceCatalogAccess { return catalog; }
export function getProjectSourceGateway(): ProjectSourceAccess { return projects; }
/** The same inventory for directory resolution, naming the provider behind each project. */
export interface ProjectSourceDirectory extends Pick<ProjectSourceAccess, "listProjects" | "listFiles"> {
  readonly owner: (projectId: string) => Promise<ProjectSourceAccessWithNavigation | undefined>;
}
const projectDirectory: ProjectSourceDirectory = {
  listProjects: projects.listProjects, listFiles: projects.listFiles,
  owner: async projectId => (await projectSourceOwner(projectId))?.access,
};
export function getProjectSourceDirectory(): ProjectSourceDirectory { return projectDirectory; }

export interface AssetDirectoryKind {
  readonly kind: string;
  readonly title: string;
}

export interface AssetDirectoryObject {
  readonly assetKind: string;
  readonly assetTitle: string;
  readonly id: string;
  readonly title: string;
  readonly detail?: string;
  readonly open: () => Promise<void>;
}

/** Generic plugin-owned asset directory under `source://assets/<kind>/<id>`,
 * resolved neutrally through active `note.embeds` v1 capability providers. */
export interface AssetDirectoryAccess {
  readonly resolveKind: (kind: string) => Promise<AssetDirectoryKind | undefined>;
  readonly get: (kind: string, id: string) => Promise<AssetDirectoryObject | undefined>;
}

async function findAssetProvider(kind: string): Promise<{readonly title: string; readonly provider: NoteEmbedProvider} | undefined> {
  for (const {service} of getOptionalCapabilityProviders<NoteEmbedProvider>("note.embeds", 1)) {
    let kinds;
    try {
      kinds = await service.kinds();
    } catch {
      continue;
    }
    const matched = kinds.find(entry => entry.kind === kind && entry.title.trim().length > 0);
    if (matched) return {title: matched.title, provider: service};
  }
  return undefined;
}

const assets: AssetDirectoryAccess = {
  resolveKind: async kind => {
    const found = await findAssetProvider(kind);
    return found ? {kind, title: found.title} : undefined;
  },
  get: async (kind, id) => {
    const found = await findAssetProvider(kind);
    if (!found) return undefined;
    const descriptions = await found.provider.describe(kind, [id]).catch(() => []);
    const item = descriptions.find(entry => entry.targetId === id);
    if (!item || item.state !== "available") return undefined;
    return {
      assetKind: kind,
      assetTitle: found.title,
      id,
      title: item.title?.trim() || id,
      ...(item.detail ? {detail: item.detail} : {}),
      open: () => found.provider.open({kind, targetId: id}),
    };
  },
};

export function getAssetDirectoryGateway(): AssetDirectoryAccess { return assets; }
