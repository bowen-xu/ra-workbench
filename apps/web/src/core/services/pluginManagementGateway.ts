import {assertPluginCompatibility, decodePluginManifest, hasPluginFrontend, type RuntimePluginManifest} from "@research-assistant/workbench-sdk";
import {resolveBuiltinPlugins} from "@research-assistant/workbench-sdk/composition";
import {invoke} from "../runtime/platformCore";
import {open, save} from "../runtime/platformDialog";
import {pluginFailureText} from "../runtime/plugins/pluginFailureText";
import type {ManagedPluginView, PluginChangeView, PluginManagementViewGateway, PluginResourceLinkView} from "../features/settings/PluginManagementSettings";
import type {PluginMarketAdditionView, PluginMarketItemView, PluginMarketRelation, PluginMarketVersionView, PluginMarketView} from "../features/settings/PluginMarketSettings";

interface InstalledPlugin {
  readonly packageKey: string;
  readonly manifest: unknown;
  readonly enabled: boolean;
  readonly removed: boolean;
  readonly startupPackageKey: string | null;
  readonly origin: "installed" | "bundled";
  readonly diagnostic: unknown;
  readonly updatedAt?: string;
  readonly sizeBytes?: number;
  readonly readmeMarkdown?: string;
  readonly changelogMarkdown?: string;
}
interface Listing {readonly revision: string; readonly plugins: readonly InstalledPlugin[];}
interface RuntimeStatus {readonly pluginId: string; readonly state: string; readonly error?: Error;}
interface Effects {
  readonly invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
  readonly choosePackage: () => Promise<string | null>;
  readonly chooseExportDestination?: (defaultFileName: string) => Promise<string | null>;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("plugin_management_response_invalid");
  return value as Record<string, unknown>;
}
function contentKey(value: unknown): string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/u.test(value)) throw new Error("plugin_management_response_invalid: packageKey");
  return value;
}
function decodeListing(value: unknown): Listing {
  const raw = record(value);
  const revision = contentKey(raw.revision);
  if (!Array.isArray(raw.plugins) || raw.plugins.length > 192) throw new Error("plugin_management_response_invalid: plugins");
  const plugins = raw.plugins.map((value: unknown): InstalledPlugin => {
    const row = record(value), pkg = record(row.package);
    if (typeof row.enabled !== "boolean" || typeof row.removed !== "boolean"
      || (row.origin !== "bundled" && row.origin !== "installed")) throw new Error("plugin_management_response_invalid: state");
    return {
      packageKey: contentKey(pkg.packageKey),
      manifest: pkg.manifest,
      enabled: row.enabled,
      removed: row.removed,
      startupPackageKey: row.startupPackageKey === null ? null : contentKey(row.startupPackageKey),
      origin: row.origin,
      diagnostic: row.diagnostic,
      ...(typeof row.updatedAt === "string" && row.updatedAt.trim().length > 0 ? {updatedAt: row.updatedAt} : {}),
      ...(typeof row.sizeBytes === "number" && Number.isFinite(row.sizeBytes) && row.sizeBytes >= 0 ? {sizeBytes: row.sizeBytes} : {}),
      ...(typeof row.readmeMarkdown === "string" && row.readmeMarkdown.trim().length > 0 ? {readmeMarkdown: row.readmeMarkdown} : {}),
      ...(typeof row.changelogMarkdown === "string" && row.changelogMarkdown.trim().length > 0 ? {changelogMarkdown: row.changelogMarkdown} : {}),
    };
  });
  return {revision, plugins};
}

type MarketDependencyState = "installed" | "install" | "incompatible" | "unavailable" | "absent";
/** A direct requirement as Core resolves it against this machine. */
interface MarketRequirement {readonly id: string; readonly requirement: string; readonly optional: boolean; readonly state: MarketDependencyState;}
/** The exact archive an installation adds before the chosen plugin. The
 * request repeats it, so the user never receives a build the listing did not show. */
interface MarketAddition {readonly pluginId: string; readonly version: string; readonly sha256: string;}
interface MarketEntry {readonly version: string; readonly sha256: string; readonly bytes: number; readonly relation: PluginMarketRelation; readonly manifest: unknown; readonly diagnostic?: unknown;
  readonly requirements: readonly MarketRequirement[]; readonly additions: readonly MarketAddition[]; readonly dependencyDiagnostic?: unknown;}
interface MarketListing {readonly view: Omit<PluginMarketView, "plugins">; readonly plugins: readonly {readonly id: string; readonly versions: readonly MarketEntry[]}[];}
const relations: readonly string[] = ["available", "installed", "update", "rebuilt", "older"] satisfies readonly PluginMarketRelation[];
const dependencyStates: readonly string[] = ["installed", "install", "incompatible", "unavailable", "absent"] satisfies readonly MarketDependencyState[];
function marketText(value: unknown): string {
  if (typeof value !== "string" || value.length > 4096) throw new Error("plugin_market_response_invalid");
  return value;
}
/** The dependency facts of one listed version. A listing without them, from a
 * Core that does not resolve dependencies, offers nothing to add. */
function marketDependencies(version: Record<string, unknown>): Pick<MarketEntry, "requirements" | "additions" | "dependencyDiagnostic"> {
  if (version.dependencies === undefined && version.additions === undefined) return {requirements: [], additions: []};
  if (!Array.isArray(version.dependencies) || !Array.isArray(version.additions)) throw new Error("plugin_market_response_invalid: dependencies");
  return {
    requirements: version.dependencies.map((item: unknown) => {
      const row = record(item);
      if (typeof row.optional !== "boolean" || typeof row.state !== "string" || !dependencyStates.includes(row.state)) throw new Error("plugin_market_response_invalid: dependency");
      return {id: marketText(row.id), requirement: marketText(row.requirement), optional: row.optional, state: row.state as MarketDependencyState};
    }),
    additions: version.additions.map((item: unknown) => {
      const row = record(item);
      return {pluginId: marketText(row.pluginId), version: marketText(row.version), sha256: contentKey(row.sha256)};
    }),
    ...(version.dependencyDiagnostic === undefined ? {} : {dependencyDiagnostic: record(version.dependencyDiagnostic)}),
  };
}
function decodeMarket(value: unknown): MarketListing {
  const raw = record(value);
  if (!Array.isArray(raw.plugins) || !Array.isArray(raw.issues)) throw new Error("plugin_market_response_invalid");
  return {view: {issues: raw.issues.map((entry: unknown) => {const row = record(entry); return {file: marketText(row.file), code: marketText(row.code), message: marketText(row.message)};})},
  plugins: raw.plugins.map((entry: unknown) => {
    const row = record(entry);
    if (!Array.isArray(row.versions) || row.versions.length === 0) throw new Error("plugin_market_response_invalid: versions");
    return {id: marketText(row.id), versions: row.versions.map((item: unknown): MarketEntry => {
      const version = record(item);
      if (typeof version.bytes !== "number" || typeof version.relation !== "string" || !relations.includes(version.relation)) throw new Error("plugin_market_response_invalid: version");
      return {version: marketText(version.version), sha256: contentKey(version.sha256), bytes: version.bytes, relation: version.relation as PluginMarketRelation, manifest: version.manifest,
        ...marketDependencies(version), ...(version.diagnostic === undefined ? {} : {diagnostic: record(version.diagnostic)})};
    })};
  })};
}

function failure(reason: unknown): Error {
  if (reason instanceof Error) return reason;
  if (reason && typeof reason === "object") {
    const value = reason as Record<string, unknown>;
    if (typeof value.code === "string" && typeof value.message === "string") {
      return new Error(`${value.code}：${value.message}${typeof value.packageKey === "string" ? ` / ${value.packageKey}` : ""}`);
    }
  }
  return new Error(typeof reason === "string" ? reason : "plugin_management_failed");
}
/** The plugin a shared composition diagnostic blames. */
function compositionPluginId(reason: unknown): string | undefined {
  return reason && typeof reason === "object" && "diagnostic" in reason && reason.diagnostic && typeof reason.diagnostic === "object"
    && "pluginId" in reason.diagnostic && typeof reason.diagnostic.pluginId === "string" ? reason.diagnostic.pluginId : undefined;
}
/** The plugin identity a package publishes for itself. */
function identity(manifest: unknown): string {
  const id = record(manifest).id;
  if (typeof id !== "string") throw new Error("plugin_management_response_invalid: id");
  return id;
}
/** The plugins a decoded manifest requires: its dependencies, and the
 * plugins its required capabilities name as providers. Core capabilities and
 * unnamed providers are resolved by the workbench and are never installed. */
function requires(manifest: RuntimePluginManifest): readonly string[] {
  return [...manifest.dependencies.required.map(dependency => dependency.id),
    ...manifest.consumes.required.flatMap(contract => contract.provider === undefined || contract.provider === "core" ? [] : [contract.provider])];
}
/** A plugin's declared plugin dependencies, each with what this machine has
 * of it. A plugin that is enabled itself also names a dependency that is
 * disabled; for a disabled plugin that is the ordinary state of things. */
function declared(manifest: RuntimePluginManifest, rows: readonly InstalledPlugin[], enabled: boolean): readonly string[] {
  const shown = (id: string, apiVersion: number, optional: boolean): string => {
    const dependency = rows.find(item => record(item.manifest).id === id);
    const state = dependency === undefined ? "未安装" : dependency.removed ? "已安排卸载" : enabled && !dependency.enabled ? "未启用" : "";
    const name = `${id} · API ${apiVersion}`;
    return optional ? `${name}（可选${state === "" ? "" : `，${state}`}）` : state === "" ? name : `${name}（${state}）`;
  };
  return [...manifest.dependencies.required.map(dependency => shown(dependency.id, dependency.apiVersion, false)),
    ...manifest.dependencies.optional.map(dependency => shown(dependency.id, dependency.apiVersion, true))];
}
/** What a plugin requires, directly or through the plugins it requires, that
 * is not selected for the next start: never installed, scheduled for removal,
 * or disabled. An unreadable package requires nothing here; it is diagnosed
 * on its own row. */
function unselectedFrom(row: InstalledPlugin, rows: readonly InstalledPlugin[]): readonly string[] {
  const unselected: string[] = [], visited = new Set<string>();
  const visit = (item: InstalledPlugin): void => {
    let required: readonly string[] = [];
    try {required = requires(decodePluginManifest(item.manifest));} catch {return;}
    for (const id of required) {
      if (visited.has(id)) continue;
      visited.add(id);
      const dependency = rows.find(candidate => record(candidate.manifest).id === id);
      if (dependency === undefined || dependency.removed) {unselected.push(id); continue;}
      if (!dependency.enabled) unselected.push(id);
      visit(dependency);
    }
  };
  visit(row);
  return unselected;
}
/** The required plugins that have to be installed: not here, or scheduled for removal. */
function missingAmong(rows: readonly InstalledPlugin[], unselected: readonly string[]): readonly string[] {
  return unselected.filter(id => !rows.some(item => record(item.manifest).id === id && !item.removed));
}
/** Whether a plugin the row requires, through the plugins it requires, is
 * selected for the next start differently from how it runs now. */
function requiresChange(row: InstalledPlugin, rows: readonly InstalledPlugin[]): boolean {
  const visited = new Set<string>();
  const visit = (item: InstalledPlugin): boolean => {
    let required: readonly string[] = [];
    try {required = requires(decodePluginManifest(item.manifest));} catch {return false;}
    return required.some(id => {
      if (visited.has(id)) return false;
      visited.add(id);
      const dependency = rows.find(candidate => record(candidate.manifest).id === id && !candidate.removed);
      if (dependency === undefined) return false;
      return dependency.startupPackageKey !== (dependency.enabled ? dependency.packageKey : null) || visit(dependency);
    });
  };
  return visit(row);
}
/** The wording for a plugin left without one it requires, as a refused change
 * or as the diagnostic of its row. The stable code stays first; the two plugins
 * are then named with the API version the consumer asks for, and the state of
 * the dependency. `enabling` tells which side has to act. */
function refusal(reason: unknown, rows: readonly InstalledPlugin[], enabling: boolean): Error {
  const error = failure(reason), pluginId = compositionPluginId(reason);
  const dependencyId = reason && typeof reason === "object" && "diagnostic" in reason && reason.diagnostic && typeof reason.diagnostic === "object"
    && "dependencyId" in reason.diagnostic && typeof reason.diagnostic.dependencyId === "string" ? reason.diagnostic.dependencyId : undefined;
  // The workbench reports a dependency of another API version as missing: such
  // a package cannot be loaded here. The row still tells the two apart.
  if (error.message.split(":")[0] !== "plugin_dependency_missing" || pluginId === undefined || dependencyId === undefined) return error;
  const name = (id: string): string => {const row = rows.find(item => record(item.manifest).id === id); return row ? display(record(row.manifest), id).name : id;};
  const required = record(record(rows.find(item => record(item.manifest).id === pluginId)?.manifest ?? {}).dependencies).required;
  const apiVersion = Array.isArray(required) ? required.map((item: unknown) => record(item)).find(item => item.id === dependencyId)?.apiVersion : undefined;
  const need = `${name(pluginId)} 需要插件 ${name(dependencyId)}${typeof apiVersion === "number" ? `（API ${apiVersion}）` : ""}`;
  if (!enabling) return new Error(`plugin_dependency_missing：${need}。请先禁用或卸载 ${name(pluginId)}。`);
  const dependency = rows.find(item => record(item.manifest).id === dependencyId);
  const actual = record(dependency?.manifest ?? {}).apiVersion;
  const state = dependency === undefined ? `${name(dependencyId)} 尚未安装，请先在插件市场安装或本地导入。`
    : dependency.removed ? `${name(dependencyId)} 已安排卸载。`
    : typeof actual === "number" && typeof apiVersion === "number" && actual !== apiVersion ? `本机的 ${name(dependencyId)} 为 API ${actual}，不满足该要求。`
    : !dependency.enabled ? `${name(dependencyId)} 未启用。` : "";
  return new Error(`plugin_dependency_missing：${need}。${state}`);
}
const RESOURCE_KINDS = new Set<PluginResourceLinkView["kind"]>(["repository", "issues", "license", "website", "documentation", "link"]);

function safeExternalUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) return undefined;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}

function extractUrlField(value: unknown): string | undefined {
  if (typeof value === "string") return safeExternalUrl(value);
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return safeExternalUrl((value as Record<string, unknown>).url);
  }
  return undefined;
}

function extractManifestResources(raw: Record<string, unknown>): readonly PluginResourceLinkView[] {
  const results: PluginResourceLinkView[] = [];
  if (Array.isArray(raw.resources)) {
    for (const item of raw.resources) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const entry = item as Record<string, unknown>;
      const url = safeExternalUrl(entry.url);
      if (!url) continue;
      const kind: NonNullable<PluginResourceLinkView["kind"]> =
        typeof entry.kind === "string" && RESOURCE_KINDS.has(entry.kind as PluginResourceLinkView["kind"])
          ? entry.kind as NonNullable<PluginResourceLinkView["kind"]>
          : "link";
      const label = typeof entry.label === "string" && entry.label.trim().length > 0
        ? entry.label.trim().slice(0, 64)
        : kind;
      results.push({kind, label, url});
    }
    if (results.length > 0) return results;
  }
  const repoUrl = extractUrlField(raw.repository);
  if (repoUrl) results.push({kind: "repository", label: "Repository", url: repoUrl});
  const issuesUrl = extractUrlField(raw.issues ?? raw.bugs);
  if (issuesUrl) results.push({kind: "issues", label: "Issues", url: issuesUrl});
  const docsUrl = extractUrlField(raw.documentation);
  if (docsUrl) results.push({kind: "documentation", label: "文档", url: docsUrl});
  const websiteUrl = extractUrlField(raw.homepage ?? raw.website);
  if (websiteUrl) results.push({kind: "website", label: "Website", url: websiteUrl});
  const licenseUrl = extractUrlField(raw.licenseUrl);
  if (licenseUrl) {
    const licenseName = typeof raw.license === "string" && raw.license.trim().length > 0 ? raw.license.trim() : "License";
    results.push({kind: "license", label: licenseName, url: licenseUrl});
  }
  return results;
}

/** Display metadata a package publishes for itself. Core never names a plugin:
 * a package without it is listed under its id and a generic description. */
function display(raw: Record<string, unknown>, id: string): {name: string; description: string} {
  const text = (value: unknown, maximum: number): string | undefined =>
    typeof value === "string" && value.trim().length > 0 && value.length <= maximum ? value : undefined;
  return {name: text(raw.displayName, 64) ?? id, description: text(raw.description, 256) ?? "独立安装的本地工作台插件。"};
}

/** Settings administration is Core-owned. SDK preflight is reused without
 * importing any plugin module. Native authority remains in its existing host. */
export function createPluginManagementGateway(options: {
  readonly coreCapabilities: readonly {readonly id: string; readonly version: number}[];
  readonly readRuntime: () => readonly RuntimeStatus[];
  readonly isInitialLoadComplete: () => boolean;
  readonly subscribe?: (listener: () => void) => () => void;
}, effects: Effects = {
  invoke,
  choosePackage: async () => {
    const path = await open({multiple: false, title: "选择插件包 .rax 或 manifest.json", filters: [{name: "Research Assistant 插件", extensions: ["rax", "zip", "json"]}]});
    return typeof path === "string" ? path : null;
  },
  chooseExportDestination: async (defaultFileName: string) => {
    const path = await save({title: "导出插件包", defaultPath: defaultFileName, filters: [{name: "Research Assistant 插件包", extensions: ["rax"]}]});
    return typeof path === "string" ? path : null;
  },
}): PluginManagementViewGateway {
  let listing: Listing | undefined;
  let market: MarketListing | undefined;
  async function call(command: string, args?: Record<string, unknown>): Promise<unknown> {
    try {return await effects.invoke(command, args);}
    catch (reason) {throw failure(reason);}
  }
  /** `rows` are the installed plugins to judge the row against: the listing,
   * or the rows a change leaves behind. */
  function view(row: InstalledPlugin, rows: readonly InstalledPlugin[] = listing?.plugins ?? []): ManagedPluginView {
    const raw = record(row.manifest);
    const id = typeof raw.id === "string" ? raw.id : row.packageKey;
    let manifest: RuntimePluginManifest | undefined;
    let diagnostic: string | undefined;
    try {
      manifest = decodePluginManifest(raw);
      assertPluginCompatibility(manifest);
      if (row.enabled && !row.removed) preflightSingle(id, rows);
    } catch (reason) {diagnostic = refusal(reason, rows, true).message;}
    if (row.diagnostic) diagnostic = failure(row.diagnostic).message;
    const status = options.readRuntime().find(status => status.pluginId === id);
    // What failed in this run is superseded once a plugin the row requires is
    // waiting for the next start: that is when the row is evaluated again.
    const settling = !row.removed && requiresChange(row, rows);
    if (!diagnostic && status?.error && !settling) diagnostic = pluginFailureText(status.error);
    const pending = row.removed || settling || row.startupPackageKey !== (row.enabled ? row.packageKey : null);
    if (!pending && !diagnostic && row.enabled && manifest && hasPluginFrontend(manifest)
      && status?.state !== "ready" && status?.state !== "deferred" && options.isInitialLoadComplete()) {
      diagnostic = "plugin_not_active：插件未在本次运行中激活，请核对启动诊断后重启工作台。";
    }
    // A diagnosed package is blocked, not waiting for a restart that cannot
    // repair it. Only a scheduled removal or a changed selection applies later.
    const runtime: ManagedPluginView["runtime"] = row.removed ? "restart" : diagnostic ? "blocked" : pending ? "restart"
      : !row.enabled ? "disabled" : status?.state === "ready" || (manifest && !hasPluginFrontend(manifest)) ? "active"
      : status?.state === "deferred" ? "standby" : "loading";
    const shown = display(raw, id);
    // What the plugin still lacks is offered to be installed or enabled, not only diagnosed.
    const unselected = row.removed ? [] : unselectedFrom(row, rows);
    const missing = missingAmong(rows, unselected);
    const disabled = unselected.filter(id => !missing.includes(id));
    const resources = extractManifestResources(raw);
    return {
      id, ...shown,
      version: typeof raw.version === "string" ? raw.version : "未知",
      enabled: row.enabled, runtime, pendingRemoval: row.removed, origin: row.origin,
      dependencies: manifest ? declared(manifest, rows, row.enabled && !row.removed) : [],
      capabilities: manifest?.provides.map(capability => `${capability.id} · v${capability.version}`) ?? [],
      ...(row.updatedAt ? {updatedAt: row.updatedAt} : {}),
      ...(row.sizeBytes !== undefined ? {sizeBytes: row.sizeBytes} : {}),
      ...(resources.length > 0 ? {resources} : {}),
      ...(row.readmeMarkdown ? {readmeMarkdown: row.readmeMarkdown} : {}),
      ...(row.changelogMarkdown ? {changelogMarkdown: row.changelogMarkdown} : {}),
      ...(missing.length > 0 ? {missingDependencies: missing} : {}),
      ...(disabled.length > 0 ? {disabledDependencies: disabled} : {}),
      ...(diagnostic ? {diagnostic} : {}),
    };
  }
  function compatible(item: InstalledPlugin): RuntimePluginManifest {
    const manifest = decodePluginManifest(item.manifest);
    assertPluginCompatibility(manifest);
    return manifest;
  }
  function composable(item: InstalledPlugin): RuntimePluginManifest | undefined {
    if (!item.enabled || item.removed || item.diagnostic) return undefined;
    try {return compatible(item);} catch {/* Other broken plugins are diagnosed on their own rows. */}
    return undefined;
  }
  /** Removes composition-failing plugins one at a time until the rest
   * composes, and reports each failure to `keep`; `keep` rejects to surface a
   * failure that must not be hidden. */
  function prune(manifests: readonly RuntimePluginManifest[], keep: (offendingId: string) => boolean): readonly string[] {
    const removed: string[] = [];
    let remaining = [...manifests];
    const maxPasses = manifests.length;
    for (let pass = 0; pass <= maxPasses; pass++) {
      try {
        resolveBuiltinPlugins(remaining, remaining.map(manifest => manifest.id), options.coreCapabilities);
        return removed;
      } catch (reason) {
        const offendingId = compositionPluginId(reason);
        if (offendingId === undefined || !remaining.some(manifest => manifest.id === offendingId) || !keep(offendingId)) throw reason;
        removed.push(offendingId);
        remaining = remaining.filter(manifest => manifest.id !== offendingId);
      }
    }
    throw new Error("plugin composition pruning did not converge");
  }
  /** Checks composition diagnostics that affect `targetId` without letting an
   * unrelated broken plugin mark healthy plugins as blocked. */
  function preflightSingle(targetId: string, rows: readonly InstalledPlugin[]): void {
    prune(rows.flatMap(item => composable(item) ?? []), offendingId => offendingId !== targetId);
  }
  /** A plugin that is already broken stays broken by itself and never blocks
   * disabling or uninstalling another plugin. The change itself must still
   * compose: enabling validates the target, and nothing healthy may break. */
  function preflightMutation(targetId: string, enabled: boolean, before: readonly InstalledPlugin[], after: readonly InstalledPlugin[]): void {
    // A consumer that already failed in this run, itself or through a
    // dependency, loses nothing further when that dependency is removed.
    const alreadyBroken = new Set<string>([...options.readRuntime().filter(status => status.state === "failed").map(status => status.pluginId),
      ...prune(before.flatMap(item => composable(item) ?? []), () => true)]);
    const proposed: RuntimePluginManifest[] = [];
    for (const item of after) {
      if (!item.enabled || item.removed) continue;
      const manifest = composable(item);
      if (!manifest) {
        // A rejected enable names its own package instead of silently passing.
        if (enabled && record(item.manifest).id === targetId) compatible(item);
        continue;
      }
      proposed.push(manifest);
    }
    prune(proposed, offendingId => offendingId !== targetId && alreadyBroken.has(offendingId));
  }
  /** The plugins Core enables with `row`: the installed plugins it requires
   * that are disabled, and theirs. Core turns them on in the same registry
   * write, so the change must be judged with them enabled. */
  function enabledWith(row: InstalledPlugin, rows: readonly InstalledPlugin[]): readonly InstalledPlugin[] {
    const along: InstalledPlugin[] = [], visited = new Set<string>();
    const visit = (item: InstalledPlugin): void => {
      let required: readonly string[] = [];
      try {required = requires(decodePluginManifest(item.manifest));} catch {/* An unreadable package is diagnosed on its own row and enables nothing further. */}
      for (const id of required) {
        if (visited.has(id)) continue;
        visited.add(id);
        const dependency = rows.find(candidate => record(candidate.manifest).id === id && !candidate.removed);
        if (!dependency) continue;
        if (!dependency.enabled) along.push(dependency);
        visit(dependency);
      }
    };
    visit(row);
    return along;
  }
  function current(): Listing {
    if (!listing) throw new Error("plugin_management_refresh_required：请先刷新插件列表。");
    return listing;
  }
  async function list(): Promise<readonly ManagedPluginView[]> {
    listing = decodeListing(await call("list_managed_plugins"));
    return listing.plugins.map(row => view(row));
  }
  /** Installs from the plugin market what an installed plugin requires and
   * this machine lacks. The packages start disabled: the enabling that asked
   * for them turns them on. */
  async function bring(row: InstalledPlugin, snapshot: Listing): Promise<readonly ManagedPluginView[]> {
    const reply = record(await call("install_plugin_dependencies", {pluginId: identity(row.manifest), expectedRevision: snapshot.revision}));
    const brought = Array.isArray(reply.dependencies) ? reply.dependencies.map((item: unknown) => identity(record(item).manifest)) : [];
    const rows = await list();
    return brought.map(pluginId => {
      const found = rows.find(item => item.id === pluginId);
      if (!found) throw new Error(`plugin_install_receipt_missing: ${pluginId}`);
      return found;
    });
  }
  async function mutate(id: string, enabled: boolean, removed: boolean): Promise<PluginChangeView | undefined> {
    const snapshot = current();
    const row = snapshot.plugins.find(row => record(row.manifest).id === id);
    if (!row || row.removed) throw new Error("plugin_not_installed：插件尚未安装或已安排卸载。");
    if (enabled && row.diagnostic) throw failure(row.diagnostic);
    // Enabling brings what the plugin requires and this machine lacks before
    // the change is judged: from then on the brought packages are part of it.
    // Only what is missing is installed; a disabled dependency is turned on with the plugin.
    const installed = enabled && !removed && missingAmong(snapshot.plugins, unselectedFrom(row, snapshot.plugins)).length > 0 ? await bring(row, snapshot) : [];
    const settled = installed.length > 0 ? current() : snapshot;
    const target = settled.plugins.find(item => record(item.manifest).id === id);
    if (!target) throw new Error(`plugin_install_receipt_missing: ${row.packageKey}`);
    const along = enabled && !removed ? enabledWith(target, settled.plugins) : [];
    const turned = new Set([target, ...along]);
    const proposed = settled.plugins.map(item => turned.has(item) ? {...item, enabled, removed} : item);
    try {preflightMutation(id, enabled && !removed, settled.plugins, proposed);}
    catch (reason) {throw refusal(reason, settled.plugins, enabled && !removed);}
    await call(removed ? "uninstall_managed_plugin" : "set_managed_plugin_enabled", {
      pluginId: id, ...(removed ? {} : {enabled}), expectedRevision: settled.revision,
    });
    // The change is reported as Core was asked to write it, judged against the rows that write leaves.
    const [plugin, ...rest] = [...turned].map(item => view({...item, enabled, removed}, proposed));
    const brought = new Set(installed.map(item => item.id)), views = new Map(rest.map(item => [item.id, item]));
    return removed ? undefined : {plugin: plugin!, enabled: rest.filter(item => !brought.has(item.id)),
      installed: installed.map(item => views.get(item.id) ?? item)};
  }
  const requirements = (manifest: RuntimePluginManifest) => [...manifest.dependencies.required.map(dep => `${dep.id} · API ${dep.apiVersion}`),
    ...manifest.dependencies.optional.map(dep => `${dep.id} · API ${dep.apiVersion}（可选）`)];
  /** Each requirement with what this machine makes of it. */
  function dependencyText(requirement: MarketRequirement, additions: readonly MarketAddition[]): string {
    const added = additions.find(item => item.pluginId === requirement.id)?.version;
    const state = {installed: "已安装", install: `将安装 ${added ?? "市场版本"}`, incompatible: "本机版本不兼容", unavailable: "市场未提供", absent: "未安装"}[requirement.state];
    return `${requirement.id} · ${requirement.requirement}（${requirement.optional ? `可选，${state}` : state}）`;
  }
  function marketVersion({manifest: raw, diagnostic, dependencyDiagnostic, requirements: declared, additions, ...entry}: MarketEntry, name: (id: string) => string): PluginMarketVersionView {
    const shown = declared.map(requirement => dependencyText(requirement, additions));
    // A version that cannot be installed adds nothing.
    const offered = diagnostic === undefined && dependencyDiagnostic === undefined
      ? additions.map(({pluginId, version}): PluginMarketAdditionView => ({id: pluginId, name: name(pluginId), version})) : [];
    const view = {additions: offered, dependencies: shown};
    try {
      if (diagnostic !== undefined) throw failure(diagnostic);
      const manifest = decodePluginManifest(record(raw));
      assertPluginCompatibility(manifest);
      if (dependencyDiagnostic !== undefined) throw failure(dependencyDiagnostic);
      return {...entry, ...view, dependencies: shown.length > 0 ? shown : requirements(manifest), capabilities: manifest.provides.map(capability => `${capability.id} · v${capability.version}`)};
    } catch (reason) {return {...entry, ...view, capabilities: [], diagnostic: failure(reason).message};}
  }
  async function listMarket(): Promise<PluginMarketView> {
    market = decodeMarket(await call("list_plugin_market"));
    const installed = await list();
    // A dependency is named as the market lists its own newest version.
    const name = (id: string): string => {
      const plugin = market?.plugins.find(plugin => plugin.id === id);
      return plugin ? display(record(plugin.versions[0]?.manifest ?? {}), id).name : id;
    };
    return {...market.view, plugins: market.plugins.map(({id, versions}): PluginMarketItemView => {
      const current = installed.find(row => row.id === id && !row.pendingRemoval);
      const shown = display(record(versions[0]?.manifest ?? {}), id);
      return {id, ...shown,
        versions: versions.map(entry => marketVersion(entry, name)), ...(current ? {installedVersion: current.version} : {})};
    })};
  }
  /** Installs exactly the archives that were listed: each required dependency
   * this machine lacks, then the chosen plugin. An enabled plugin stays
   * enabled; a new one is enabled separately, like every other import. */
  async function installFromMarket(id: string, version: string): Promise<PluginChangeView> {
    const entry = market?.plugins.find(plugin => plugin.id === id)?.versions.find(item => item.version === version);
    if (!entry) throw new Error("plugin_market_refresh_required：请先刷新插件市场。");
    const previous = (await list()).find(row => row.id === id && !row.pendingRemoval);
    const reply = record(await call("install_market_plugin", {pluginId: id, version, sha256: entry.sha256,
      ...(entry.additions.length > 0 ? {dependencies: entry.additions} : {}), expectedRevision: current().revision}));
    const key = contentKey(reply.packageKey), pluginId = identity(reply.manifest);
    const added = Array.isArray(reply.dependencies) ? reply.dependencies.map((item: unknown) => identity(record(item).manifest)) : [];
    await list();
    if (previous?.enabled && current().plugins.some(row => row.packageKey === key && !row.enabled)) {
      try {await mutate(id, true, false);}
      catch (reason) {throw new Error(`新版本已安装，但未能启用，请在“已安装”中处理。${failure(reason).message}`, {cause: reason});}
    }
    const rows = await list();
    const settled = (pluginId: string): ManagedPluginView => {
      const found = rows.find(row => row.id === pluginId);
      if (!found) throw new Error(`plugin_install_receipt_missing: ${key}`);
      return found;
    };
    return {plugin: settled(pluginId), installed: added.map(settled), enabled: []};
  }
  return {
    list,
    market: {list: listMarket, install: installFromMarket},
    ...(options.subscribe ? {subscribe: options.subscribe} : {}),
    async importPackage() {
      const path = await effects.choosePackage();
      if (path === null) return null;
      // Core brings the required dependencies the market has; they appear with the import.
      const known = new Set(current().plugins.map(row => record(row.manifest).id));
      const installed = record(await call("install_managed_plugin", {source: path, expectedRevision: current().revision}));
      const key = contentKey(installed.packageKey);
      const rows = await list();
      const id = record(installed.manifest).id;
      const result = rows.find(row => row.id === id);
      if (!result) throw new Error(`plugin_install_receipt_missing: ${key}`);
      return {plugin: result, installed: rows.filter(row => row.id !== id && !known.has(row.id)), enabled: []};
    },
    setEnabled: async (id, enabled) => (await mutate(id, enabled, false))!,
    /** Brings what an enabled plugin still requires and turns it on with the plugin. */
    installDependencies: async id => (await mutate(id, true, false))!,
    uninstall: async id => {await mutate(id, false, true);},
    async exportPackage(id) {
      const row = listing?.plugins.find(item => record(item.manifest).id === id);
      const version = row && typeof record(row.manifest).version === "string" ? record(row.manifest).version as string : undefined;
      const defaultFileName = version ? `${id}-${version}.rax` : `${id}.rax`;
      const pick = effects.chooseExportDestination ?? (async (name: string) => {
        const path = await save({title: "导出插件包", defaultPath: name, filters: [{name: "Research Assistant 插件包", extensions: ["rax"]}]});
        return typeof path === "string" ? path : null;
      });
      const destination = await pick(defaultFileName);
      if (destination === null) return null;
      const reply = record(await call("export_managed_plugin", {pluginId: id, destination}));
      return typeof reply.destination === "string" ? reply.destination : destination;
    },
  };
}
