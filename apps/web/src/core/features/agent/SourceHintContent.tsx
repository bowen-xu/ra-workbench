import { systemDocumentGateway } from "../../services/systemDocumentGateway";
import { getStructuredResourceGateway } from "../../services/structuredResourceGateway";
import { useEffect, useState, useSyncExternalStore } from "react";
import { notePageId } from "@research-assistant/core/notes";
import { parseSourceLink, resolveSourcePath } from "@research-assistant/core/source";
import { getCapabilityServiceRevision, subscribeCapabilityServices } from "../../public/domainCapabilities";
import {
  getAssetDirectoryGateway,
  getProjectSourceDirectory,
  getSourceCatalogGateway,
  projectSourceOwners,
  type ProjectSourceAccessWithNavigation,
} from "../../services/sourceDomainGateways";
import { isDesktopRuntime } from "../../runtime/platformCore";
import { getNotesGateway } from "../notes/gateways";
import { useDeveloperMode } from "../settings/DeveloperMode";
import { sourceDirectory, type SourceObject, type SourceDirectoryGateways } from "./sourceDirectory";
import { useSourceHintGateways } from "./SourceHintGateways";
import { sourceLinkHint } from "./sourceLinkHint";
import type { ProjectSourceFile, ProjectSourceSummary } from "@research-assistant/workbench-sdk/domain-capabilities";
import "./SourceHintContent.css";

export interface SourceLinkInfo {
  readonly object?: SourceObject;
  readonly lines: readonly string[];
}

const SOURCE_HINT_CACHE_TTL_MS = 15_000;
const SOURCE_HINT_MAX_PATH_ENTRIES = 512;

interface CacheEntry<T> {
  readonly value: T;
  readonly expiresAt: number;
}

class SingleFlightTtlCache<T> {
  private readonly entries = new Map<string, CacheEntry<T>>();
  private readonly inFlight = new Map<string, Promise<T>>();
  constructor(private readonly maxEntries: number, private readonly ttlMs: number) {}

  peek(key: string): T | undefined {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    if (Date.now() > hit.expiresAt) {
      this.entries.delete(key);
      return undefined;
    }
    return hit.value;
  }

  getOrLoad(key: string, loader: () => Promise<T>): Promise<T> {
    const cached = this.peek(key);
    if (cached !== undefined) return Promise.resolve(cached);
    const pending = this.inFlight.get(key);
    if (pending !== undefined) return pending;
    const promise = loader().then((value) => {
      this.entries.delete(key);
      this.entries.set(key, { value, expiresAt: Date.now() + this.ttlMs });
      while (this.entries.size > this.maxEntries) {
        const oldest = this.entries.keys().next().value;
        if (oldest === undefined) break;
        this.entries.delete(oldest);
      }
      return value;
    }).finally(() => {
      if (this.inFlight.get(key) === promise) {
        this.inFlight.delete(key);
      }
    });
    this.inFlight.set(key, promise);
    return promise;
  }

  clearValues(): void {
    this.entries.clear();
  }
}

interface ProjectInventorySnapshot {
  readonly projects: readonly ProjectSourceSummary[];
  readonly ownerByProjectId: ReadonlyMap<string, ProjectSourceAccessWithNavigation>;
}

const projectInventoryCache = new SingleFlightTtlCache<ProjectInventorySnapshot>(8, SOURCE_HINT_CACHE_TTL_MS);
const projectFilesCache = new SingleFlightTtlCache<readonly ProjectSourceFile[]>(128, SOURCE_HINT_CACHE_TTL_MS);
const catalogItemCache = new SingleFlightTtlCache<Awaited<ReturnType<ReturnType<typeof getSourceCatalogGateway>["get"]>>>(256, SOURCE_HINT_CACHE_TTL_MS);
const noteDocCache = new SingleFlightTtlCache<Awaited<ReturnType<ReturnType<typeof getNotesGateway>["loadDocument"]>>>(256, SOURCE_HINT_CACHE_TTL_MS);
const readingNoteCache = new SingleFlightTtlCache<Awaited<ReturnType<ReturnType<typeof getNotesGateway>["getReadingNote"]>>>(256, SOURCE_HINT_CACHE_TTL_MS);
const structuredCache = new SingleFlightTtlCache<Awaited<ReturnType<ReturnType<typeof getStructuredResourceGateway>["get"]>>>(256, SOURCE_HINT_CACHE_TTL_MS);
const systemDocCache = new SingleFlightTtlCache<Awaited<ReturnType<typeof systemDocumentGateway.read>>>(64, SOURCE_HINT_CACHE_TTL_MS);
const assetKindCache = new SingleFlightTtlCache<Awaited<ReturnType<ReturnType<typeof getAssetDirectoryGateway>["resolveKind"]>>>(32, SOURCE_HINT_CACHE_TTL_MS);
const assetItemCache = new SingleFlightTtlCache<Awaited<ReturnType<ReturnType<typeof getAssetDirectoryGateway>["get"]>>>(256, SOURCE_HINT_CACHE_TTL_MS);
const resolvedPathCache = new SingleFlightTtlCache<SourceLinkInfo>(SOURCE_HINT_MAX_PATH_ENTRIES, SOURCE_HINT_CACHE_TTL_MS);

let invalidationListenersBound = false;
function invalidateSourceHintCaches(): void {
  projectInventoryCache.clearValues();
  projectFilesCache.clearValues();
  catalogItemCache.clearValues();
  noteDocCache.clearValues();
  readingNoteCache.clearValues();
  structuredCache.clearValues();
  assetKindCache.clearValues();
  assetItemCache.clearValues();
  resolvedPathCache.clearValues();
}

function ensureInvalidationListeners(): void {
  if (invalidationListenersBound || typeof window === "undefined") return;
  invalidationListenersBound = true;
  window.addEventListener("focus", invalidateSourceHintCaches);
  window.addEventListener("research-assistant:note-resources-changed", invalidateSourceHintCaches);
  window.addEventListener("research-assistant:workspace-notes-changed", invalidateSourceHintCaches);
}

function loadProjectInventory(revision: number): Promise<ProjectInventorySnapshot> {
  return projectInventoryCache.getOrLoad(`rev:${revision}`, async () => {
    const owners = await projectSourceOwners();
    if (!owners.length) {
      return { projects: [], ownerByProjectId: new Map() };
    }
    const lists = await Promise.all(owners.map(async (owner) => ({
      access: owner.access,
      projects: await owner.access.listProjects(),
    })));
    const projects: ProjectSourceSummary[] = [];
    const ownerByProjectId = new Map<string, ProjectSourceAccessWithNavigation>();
    for (const entry of lists) {
      for (const project of entry.projects) {
        if (ownerByProjectId.has(project.id)) {
          throw Object.assign(new Error("source_project_duplicate：同一个项目由多个来源提供。"), { code: "source_project_duplicate" });
        }
        ownerByProjectId.set(project.id, entry.access);
        projects.push(project);
      }
    }
    return { projects, ownerByProjectId };
  });
}

function createCachedDefaultGateways(revision: number): SourceDirectoryGateways {
  ensureInvalidationListeners();
  const baseCatalog = getSourceCatalogGateway();
  const baseNotes = getNotesGateway();
  const baseProjects = getProjectSourceDirectory();
  const baseAssets = getAssetDirectoryGateway();
  const baseStructured = getStructuredResourceGateway();

  const cachedListFiles = (projectId: string, access?: ProjectSourceAccessWithNavigation): Promise<readonly ProjectSourceFile[]> =>
    projectFilesCache.getOrLoad(`rev:${revision}:${projectId}`, () =>
      access ? access.listFiles(projectId) : baseProjects.listFiles(projectId),
    );

  const wrapProjectAccess = (access: ProjectSourceAccessWithNavigation): ProjectSourceAccessWithNavigation => ({
    ...access,
    listProjects: async () => (await loadProjectInventory(revision)).projects,
    listFiles: (projectId) => cachedListFiles(projectId, access),
  });

  return {
    catalog: {
      get: (id) => catalogItemCache.getOrLoad(`rev:${revision}:${id}`, () => baseCatalog.get(id)),
    },
    notes: {
      loadDocument: (id) => noteDocCache.getOrLoad(`rev:${revision}:${id}`, () => baseNotes.loadDocument(id)),
      listPages: () => baseNotes.listPages(),
      listReadingNotes: () => baseNotes.listReadingNotes(),
      getReadingNote: (id) => readingNoteCache.getOrLoad(`rev:${revision}:${id}`, () => baseNotes.getReadingNote(id)),
    },
    projects: {
      listProjects: async () => (await loadProjectInventory(revision)).projects,
      listFiles: (projectId) => cachedListFiles(projectId),
      owner: async (projectId) => {
        const access = (await loadProjectInventory(revision)).ownerByProjectId.get(projectId);
        return access ? wrapProjectAccess(access) : undefined;
      },
    },
    assets: {
      resolveKind: (kind) => assetKindCache.getOrLoad(`rev:${revision}:${kind}`, () => baseAssets.resolveKind(kind)),
      get: (kind, id) => assetItemCache.getOrLoad(`rev:${revision}:${kind}:${id}`, () => baseAssets.get(kind, id)),
    },
    documents: {
      read: (id) => systemDocCache.getOrLoad(`doc:${id}`, () => systemDocumentGateway.read(id)),
    },
    structured: {
      get: (id) => structuredCache.getOrLoad(`rev:${revision}:${id}`, () => baseStructured.get(id)),
      list: () => baseStructured.list(),
    },
  };
}

function pathCacheKey(revision: number, path: string): string {
  return `rev:${revision}:${path}`;
}

async function resolveSourceLinkInfo(path: string, supplied?: SourceDirectoryGateways, revision = getCapabilityServiceRevision()): Promise<SourceLinkInfo> {
  const resolveUncached = async (): Promise<SourceLinkInfo> => {
    const link = parseSourceLink(path);
    const gateways = supplied ?? createCachedDefaultGateways(revision);
    const notes = gateways.notes;
    const node = await resolveSourcePath(sourceDirectory(gateways), link);
    const title = node.value.kind === "highlight" && link.locator?.kind === "block" && node.value.note.pageId
      ? (await notes.loadDocument(notePageId(node.value.note.pageId))).page.title : undefined;
    return { object: node.value, lines: sourceLinkHint(node.value, link.locator, title) };
  };
  if (supplied !== undefined || !isDesktopRuntime()) {
    return resolveUncached();
  }
  ensureInvalidationListeners();
  return resolvedPathCache.getOrLoad(pathCacheKey(revision, path), resolveUncached);
}

function peekCachedSourceLinkInfo(path: string, supplied: SourceDirectoryGateways | undefined, revision: number): SourceLinkInfo | undefined {
  if (supplied !== undefined || !isDesktopRuntime()) return undefined;
  return resolvedPathCache.peek(pathCacheKey(revision, path));
}

/** Resolve a list together so its text-file numbering uses actual source types. */
export function useSourceLinkInfos(paths: readonly string[]): ReadonlyMap<string, SourceLinkInfo> {
  const gateways = useSourceHintGateways();
  const capabilityRevision = useSyncExternalStore(subscribeCapabilityServices, getCapabilityServiceRevision, getCapabilityServiceRevision);
  const key = JSON.stringify([...new Set(paths)]);
  const [resolved, setResolved] = useState<{
    key: string;
    revision: number;
    values: ReadonlyMap<string, SourceLinkInfo>;
  }>(() => {
    const requested = JSON.parse(key) as string[];
    if (requested.length === 0) return { key, revision: capabilityRevision, values: new Map() };
    const hits = new Map<string, SourceLinkInfo>();
    for (const path of requested) {
      const cached = peekCachedSourceLinkInfo(path, gateways, capabilityRevision);
      if (cached) hits.set(path, cached);
    }
    return hits.size === requested.length
      ? { key, revision: capabilityRevision, values: hits }
      : { key: "", revision: -1, values: new Map() };
  });
  useEffect(() => {
    const requested = JSON.parse(key) as string[];
    if (requested.length === 0) {
      setResolved({ key, revision: capabilityRevision, values: new Map() });
      return;
    }
    const immediate = new Map<string, SourceLinkInfo>();
    let allCached = true;
    for (const path of requested) {
      const cached = peekCachedSourceLinkInfo(path, gateways, capabilityRevision);
      if (cached) {
        immediate.set(path, cached);
      } else {
        allCached = false;
      }
    }
    if (allCached) {
      setResolved((prev) => prev.key === key && prev.revision === capabilityRevision ? prev : { key, revision: capabilityRevision, values: immediate });
      return;
    }
    let active = true;
    void Promise.all(requested.map(async (path) => {
      try {
        return [path, await resolveSourceLinkInfo(path, gateways, capabilityRevision)] as const;
      } catch {
        return [path, { lines: ["来源不可用"] }] as const;
      }
    })).then(values => {
      if (active)
        setResolved({ key, revision: capabilityRevision, values: new Map(values) });
    });
    return () => {
      active = false;
    };
  }, [key, gateways, capabilityRevision]);
  return resolved.key === key && resolved.revision === capabilityRevision ? resolved.values : new Map();
}

/** Resolves display metadata without granting access or changing navigation. */
export function useSourceLinkInfo(path: string | undefined, fallbackTitle?: string): SourceLinkInfo {
  const gateways = useSourceHintGateways();
  const capabilityRevision = useSyncExternalStore(subscribeCapabilityServices, getCapabilityServiceRevision, getCapabilityServiceRevision);
  const syncCached = path ? peekCachedSourceLinkInfo(path, gateways, capabilityRevision) : undefined;
  const [resolved, setResolved] = useState<{
    path: string;
    revision: number;
    object: SourceObject;
    lines: readonly string[];
  }>(() => syncCached?.object && path ? { path, revision: capabilityRevision, object: syncCached.object, lines: syncCached.lines } : undefined as never);
  const [unavailable, setUnavailable] = useState<string>();
  useEffect(() => {
    if (!path)
      return;
    const cached = peekCachedSourceLinkInfo(path, gateways, capabilityRevision);
    if (cached?.object) {
      setUnavailable(current => current === path ? undefined : current);
      setResolved((prev) => prev && prev.path === path && prev.revision === capabilityRevision ? prev : {
        path,
        revision: capabilityRevision,
        object: cached.object!,
        lines: cached.lines,
      });
      return;
    }
    let active = true;
    void Promise.resolve().then(async () => {
      const info = await resolveSourceLinkInfo(path, gateways, capabilityRevision);
      if (active && info.object) {
        setUnavailable(current => current === path ? undefined : current);
        setResolved({
          path,
          revision: capabilityRevision,
          object: info.object,
          lines: info.lines,
        });
      }
    }).catch(() => {
      if (active)
        setUnavailable(path);
    });
    return () => {
      active = false;
    };
  }, [path, gateways, capabilityRevision]);
  if (syncCached?.object) {
    return syncCached;
  }
  return resolved && resolved.path === path && resolved.revision === capabilityRevision ? { object: resolved.object, lines: resolved.lines }
    : { lines: [...(fallbackTitle ? [fallbackTitle] : []), unavailable === path ? "来源不可用" : "正在读取来源…"] };
}

export function SourceHintContent({ path, lines, includeDeveloperPath = true }: {
  readonly path: string;
  readonly lines: readonly string[];
  readonly includeDeveloperPath?: boolean;
}) {
  const { enabled: developerMode } = useDeveloperMode();
  return <span className="control-hint-lines agent-source-hint">{lines.map((line, index) => <span className={index === 1 ? "agent-source-hint-location" : undefined} key={index}>{line}</span>)}
  {developerMode && includeDeveloperPath && <span className="agent-source-hint-path">{path}</span>}
  </span>;
}
