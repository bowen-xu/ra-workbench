import {createHash} from 'node:crypto';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {decodeJsonValue, isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {RuntimePluginError, type RuntimePluginCatalog, type RuntimePluginPackage} from '../index.mts';
import {installStagedPackages, isSelected} from '../management.mts';
import * as install from '../management/install.mts';
import * as store from '../management/store.mts';
import {requiredRequirements} from '../requirements.mts';
import {describeMarketDependencies, planMarketDependencies, type LocalPackage, type PlannedDependency} from './dependencies.mts';
import {compareVersions, decodeMarketIndex, marketFile, MAX_ARCHIVE_BYTES, readMarketArchive, scanMarket, validMarketId, validMarketVersion, type MarketIndex} from './archives.mts';

/** The release service listens here unless it is started with another port. */
export const DEFAULT_MARKET_URL = 'http://127.0.0.1:4174/plugins/';
const INDEX_FILE = 'index.json', MAX_INDEX_BYTES = 8 * 1024 * 1024, REQUEST_TIMEOUT_MS = 15_000, DOWNLOAD_TIMEOUT_MS = 120_000;

export type MarketSource = {readonly kind: 'directory'; readonly location: string} | {readonly kind: 'service'; readonly location: string};

/** HTTPS anywhere, plain HTTP only on this machine, like the application feed. */
function serviceLocation(value: string): string {
  let url: URL;
  try {url = new URL(value);} catch {throw RuntimePluginError.new('plugin_market_source_invalid', '插件市场地址无效。');}
  const local = url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !local) || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '')
    throw RuntimePluginError.new('plugin_market_source_invalid', '插件市场地址须使用 HTTPS，或本机 HTTP，且不含凭据与查询参数。');
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url.href;
}
/** A development host passes its market directory. Installed applications use
 * the service next to their update feed. */
export function marketSource(environment: NodeJS.ProcessEnv = process.env): MarketSource {
  const directory = environment.RESEARCH_ASSISTANT_PLUGIN_MARKET_DIRECTORY;
  if (directory !== undefined) {
    if (!path.isAbsolute(directory)) throw RuntimePluginError.new('plugin_market_source_invalid', '插件市场目录必须是绝对路径。');
    return {kind: 'directory', location: path.normalize(directory)};
  }
  const explicit = environment.RESEARCH_ASSISTANT_PLUGIN_MARKET_URL, feed = environment.RESEARCH_ASSISTANT_UPDATE_MANIFEST_URL;
  if (explicit !== undefined) return {kind: 'service', location: serviceLocation(explicit)};
  if (feed !== undefined) {
    let derived: string;
    try {derived = new URL('plugins/', feed).href;} catch {throw RuntimePluginError.new('plugin_market_source_invalid', '更新清单地址无效，无法确定插件市场。');}
    return {kind: 'service', location: serviceLocation(derived)};
  }
  return {kind: 'service', location: DEFAULT_MARKET_URL};
}

function failure(cause: unknown, fallback: string, message: string): RuntimePluginError {
  if (cause instanceof RuntimePluginError) return cause;
  const code = typeof cause === 'object' && cause !== null && 'code' in cause && typeof cause.code === 'string' ? cause.code : undefined;
  if (cause instanceof Error && code !== undefined && /^(?:plugin|runtime_plugin)_[a-z_]+$/u.test(code)) return RuntimePluginError.new(code, cause.message);
  return RuntimePluginError.new(fallback, code === undefined ? message : `${message}（${code}）`);
}
async function fetchBytes(url: string, maximum: number, timeout: number): Promise<Uint8Array> {
  let response: Response;
  try {response = await fetch(url, {redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(timeout)});}
  catch (cause) {
    const inner = cause instanceof Error && typeof cause.cause === 'object' && cause.cause !== null && 'code' in cause.cause ? cause.cause : cause;
    throw failure(typeof inner === 'object' && inner !== null && 'code' in inner && typeof inner.code === 'string' ? {code: inner.code} : undefined,
      'plugin_market_unreachable', '无法连接插件市场服务，请确认服务已启动。');
  }
  if (!response.ok || response.body === null) {
    await response.body?.cancel();
    throw RuntimePluginError.new('plugin_market_http_error', `插件市场返回 HTTP ${response.status}。`);
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for await (const chunk of response.body) {
      length += chunk.length;
      if (length > maximum) throw RuntimePluginError.new('runtime_plugin_package_limit', '插件市场返回的内容超过大小限制。');
      chunks.push(chunk);
    }
  } catch (cause) {throw failure(cause, 'plugin_market_download_failed', '插件市场下载未完成，请重试。');}
  return Buffer.concat(chunks, length);
}
async function readIndex(source: MarketSource): Promise<MarketIndex> {
  try {
    if (source.kind === 'directory') return await scanMarket(source.location);
    const bytes = await fetchBytes(new URL(INDEX_FILE, source.location).href, MAX_INDEX_BYTES, REQUEST_TIMEOUT_MS);
    let value: unknown;
    try {value = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));}
    catch {throw RuntimePluginError.new('plugin_market_response_invalid', '插件市场返回的清单不是有效 JSON。');}
    return decodeMarketIndex(value);
  } catch (cause) {throw failure(cause, 'plugin_market_unavailable', '插件市场无法读取。');}
}
const json = (value: unknown): JsonValue => decodeJsonValue(Buffer.from(JSON.stringify(value)));

/** `rebuilt` is other content under the installed version. */
export type MarketRelation = 'available' | 'installed' | 'update' | 'rebuilt' | 'older';
function relation(installed: LocalPackage | undefined, version: string, key: string): MarketRelation {
  if (!installed) return 'available';
  if (installed.packageKey === key) return 'installed';
  if (!validMarketVersion(installed.version)) return 'update';
  const order = compareVersions(version, installed.version);
  return order > 0 ? 'update' : order === 0 ? 'rebuilt' : 'older';
}
/** Lists the packages without installing or executing them. */
export async function listPluginMarket(catalog: RuntimePluginCatalog, environment?: NodeJS.ProcessEnv): Promise<JsonValue> {
  const source = marketSource(environment);
  const [index, installed] = await Promise.all([readIndex(source), readInstalledSummary(catalog)]);
  return json({source, issues: index.issues, plugins: index.plugins.map(({id, versions}) => ({id,
    versions: versions.map(entry => {
      // A required dependency this machine lacks belongs to what the button installs.
      const dependencies = isJsonObject(entry.manifest as JsonValue)
        ? describeMarketDependencies(index, installed, {id, version: entry.version, manifest: entry.manifest}) : undefined;
      return {...entry, relation: relation(installed.get(id), entry.version, entry.packageKey),
        dependencies: dependencies?.dependencies ?? [], additions: (dependencies?.additions ?? []).map(({id: pluginId, version, sha256}) => ({pluginId, version, sha256})),
        ...(dependencies?.diagnostic === undefined ? {} : {dependencyDiagnostic: dependencies.diagnostic}),
        ...(install.nativeSupported(entry.manifest as Record<string, unknown>) ? {} : {diagnostic: {code: 'plugin_native_platform_incompatible', message: install.NATIVE_INCOMPATIBLE}})};
    })}))});
}

/** Reads installed plugin identities from the registry without re-hashing every
 * file inside installed package directories on disk. */
async function readInstalledSummary(catalog: RuntimePluginCatalog): Promise<Map<string, LocalPackage & {readonly manifest: JsonValue}>> {
  const manager = catalog.manager(), guard = await store.registry(manager.root);
  try {
    const installed = new Map<string, LocalPackage & {readonly manifest: JsonValue}>();
    for (const [package_] of await catalog.bundledPackages()) {
      const manifest = package_.manifest;
      if (!isJsonObject(manifest) || typeof manifest.id !== 'string') continue;
      installed.set(manifest.id, {packageKey: package_.packageKey, version: typeof manifest.version === 'string' ? manifest.version : '', manifest});
    }
    for (const [id, row] of guard.state.plugins) {
      if (row.removed) {installed.delete(id); continue;}
      if (row.packageKey !== null) {
        const version = isJsonObject(row.manifest) && typeof row.manifest.version === 'string' ? row.manifest.version : '';
        installed.set(id, {packageKey: row.packageKey, version, manifest: row.manifest ?? {}});
      }
    }
    return installed;
  } finally {await guard[Symbol.asyncDispose]();}
}

/** One package an installation adds before the chosen plugin. */
export interface MarketAddition {
  readonly pluginId: string; readonly version: string;
  /** Digest of the archive the listing showed. Changed bytes are refused. */
  readonly sha256: string;
}
export interface MarketInstallation extends MarketAddition {
  readonly expectedRevision: string;
  /** The dependencies the listing said this installation adds. A request
   * without them installs what the market resolves at that moment. */
  readonly dependencies?: readonly MarketAddition[];
}
export function decodeMarketInstallation(value: JsonValue): MarketInstallation {
  const invalid = (): never => {throw RuntimePluginError.new('plugin_market_request_invalid', '插件市场安装请求无效。');};
  const addition = ['pluginId', 'version', 'sha256'];
  if (!isJsonObject(value)) return invalid();
  const archive = (item: JsonValue | undefined, keys: readonly string[]): MarketAddition => {
    if (!isJsonObject(item) || Object.keys(item).some(key => !keys.includes(key))) return invalid();
    const {pluginId, version, sha256} = item;
    if (!validMarketId(pluginId) || !validMarketVersion(version) || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(sha256)) return invalid();
    return {pluginId, version, sha256};
  };
  const root = archive(value, [...addition, 'expectedRevision', 'dependencies']);
  if (typeof value.expectedRevision !== 'string' || value.dependencies !== undefined && !Array.isArray(value.dependencies)) return invalid();
  const dependencies = value.dependencies ?? [];
  if (dependencies.length > 64) return invalid();
  return {...root, expectedRevision: value.expectedRevision,
    ...(value.dependencies === undefined ? {} : {dependencies: dependencies.map(item => archive(item, addition))})};
}
/** A market installation adds the chosen package and, before it, every
 * required dependency this application lacks. */
export interface MarketInstallationResult {
  readonly package: RuntimePluginPackage;
  readonly dependencies: readonly RuntimePluginPackage[];
}
/** Verifies one listed archive and stages it like a local import. */
async function stageMarketVersion(catalog: RuntimePluginCatalog, source: MarketSource, pluginId: string, version: string, sha256: string): Promise<install.StagedPackage> {
  let bytes: Uint8Array;
  try {
    bytes = source.kind === 'directory' ? await readMarketArchive(source.location, pluginId, version)
      : await fetchBytes(new URL(marketFile(pluginId, version), source.location).href, MAX_ARCHIVE_BYTES, DOWNLOAD_TIMEOUT_MS);
  } catch (cause) {throw failure(cause, 'plugin_market_unavailable', '插件包无法读取。');}
  if (createHash('sha256').update(bytes).digest('hex') !== sha256)
    throw RuntimePluginError.new('plugin_market_package_changed', '插件包内容已变化，请刷新插件市场后重试。');
  const staging = await store.directory(path.join(catalog.manager().root, 'staging'));
  const temporary = await mkdtemp(path.join(staging, 'market-'));
  try {
    const archive = path.join(temporary, 'package.rax');
    await writeFile(archive, bytes, {mode: 0o600, flag: 'wx'});
    const staged = await install.stage(archive, catalog.manager().root);
    const manifest = isJsonObject(staged.package_.manifest) ? staged.package_.manifest : {};
    if (install.identity(staged.package_) !== pluginId || manifest.version !== version) {
      await staged[Symbol.asyncDispose]();
      throw RuntimePluginError.new('plugin_market_identity_mismatch', '插件包声明的 ID 或版本与所选条目不一致。');
    }
    return staged;
  } finally {await rm(temporary, {recursive: true, force: true});}
}
/** Places verified packages under one revision, dependencies first, and
 * releases the staged copies afterwards. */
async function placeStaged(catalog: RuntimePluginCatalog, staged: readonly install.StagedPackage[], expectedRevision: string): Promise<readonly RuntimePluginPackage[]> {
  try {return await installStagedPackages(catalog, staged, expectedRevision);}
  finally {for (const item of staged) await item[Symbol.asyncDispose]();}
}
const release = async (staged: readonly install.StagedPackage[]): Promise<void> => {for (const item of staged) await item[Symbol.asyncDispose]();};
/** The additions the listing showed are what the market must resolve now. */
function listedAdditions(expected: readonly MarketAddition[] | undefined, planned: readonly PlannedDependency[]): void {
  const changed = (): RuntimePluginError => RuntimePluginError.new('plugin_market_package_changed', '插件市场中的依赖与列表不一致，请刷新插件市场后重试。');
  if (expected === undefined) return;
  if (expected.length !== planned.length || expected.some((item, index) => {
    const match = planned[index]!;
    return item.pluginId !== match.id || item.version !== match.version || item.sha256 !== match.sha256;
  })) throw changed();
}
/** Stages and places what a plan names, dependencies first, and releases the
 * staged copies afterwards. Nothing placed leaves the registry as it is. */
async function addDependencies(catalog: RuntimePluginCatalog, source: MarketSource, plan: readonly PlannedDependency[], expectedRevision: string | undefined, enableNew: boolean): Promise<readonly RuntimePluginPackage[]> {
  if (plan.length === 0) return [];
  const staged: install.StagedPackage[] = [];
  try {
    for (const dependency of plan) staged.push(await stageMarketVersion(catalog, source, dependency.id, dependency.version, dependency.sha256));
  } catch (cause) {await release(staged); throw cause;}
  // A caller without a revision adds what it can under the current one.
  let current = expectedRevision;
  if (current === undefined) {
    const guard = await store.registry(catalog.manager().root);
    current = guard.revision; await guard[Symbol.asyncDispose]();
  }
  try {return await installStagedPackages(catalog, staged, current!, enableNew);}
  finally {for (const item of staged) await item[Symbol.asyncDispose]();}
}
/** Verifies the chosen bytes and everything it requires before the first
 * package is placed. One unmet dependency, or a dependency other than the one
 * the listing showed, leaves the registry untouched. */
export async function installMarketPlugin(catalog: RuntimePluginCatalog, request: MarketInstallation, environment?: NodeJS.ProcessEnv): Promise<MarketInstallationResult> {
  const source = marketSource(environment);
  const local = await readInstalledSummary(catalog);
  let index: MarketIndex | undefined;
  // A version this machine already has is neither downloaded nor registered
  // again: only the dependencies it still lacks are added, and they follow
  // its startup selection.
  const present = local.get(request.pluginId);
  if (present !== undefined) {
    index = await readIndex(source);
    const listed = index.plugins.find(plugin => plugin.id === request.pluginId)?.versions.find(entry => entry.version === request.version);
    if (listed?.packageKey === present.packageKey) {
      const plan = planMarketDependencies(index, local, {id: request.pluginId, version: request.version, manifest: present.manifest});
      listedAdditions(request.dependencies, plan);
      return {package: {packageKey: present.packageKey, manifest: present.manifest},
        dependencies: await addDependencies(catalog, source, plan, request.expectedRevision, await isSelected(catalog, request.pluginId))};
    }
  }
  // The chosen bytes are verified before anything else. What they require
  // decides the plan, which the request must repeat.
  const root = await stageMarketVersion(catalog, source, request.pluginId, request.version, request.sha256);
  const staged: install.StagedPackage[] = [root];
  try {
    if (requiredRequirements(root.package_.manifest).length > 0) {
      index ??= await readIndex(source);
      const plan = planMarketDependencies(index, local, {id: request.pluginId, version: request.version, manifest: root.package_.manifest});
      listedAdditions(request.dependencies, plan);
      for (const dependency of plan) staged.push(await stageMarketVersion(catalog, source, dependency.id, dependency.version, dependency.sha256));
    } else listedAdditions(request.dependencies, []);
  } catch (cause) {await release(staged); throw cause;}
  const [package_, ...dependencies] = await placeStaged(catalog, staged, request.expectedRevision);
  return {package: package_!, dependencies};
}
/** A request to add what an installed plugin still requires. The revision is
 * the one the caller read the plugin under. */
export interface DependencyInstallation {readonly pluginId: string; readonly expectedRevision: string;}
export function decodeDependencyInstallation(value: JsonValue): DependencyInstallation {
  if (!isJsonObject(value) || Object.keys(value).some(key => key !== 'pluginId' && key !== 'expectedRevision')
    || !validMarketId(value.pluginId) || typeof value.expectedRevision !== 'string' || !/^[a-f0-9]{64}$/u.test(value.expectedRevision))
    throw RuntimePluginError.new('plugin_market_request_invalid', '插件依赖安装请求无效。');
  return {pluginId: value.pluginId, expectedRevision: value.expectedRevision};
}
/** Adds the required dependencies an already installed package still lacks,
 * from the plugin market. They start disabled: the caller owns the policy. A
 * local import only reports that it could not add them. `under` names the
 * registry revision the plugin was read under, as Settings has it. */
export async function installMissingDependencies(catalog: RuntimePluginCatalog, pluginId: string, environment?: NodeJS.ProcessEnv, under?: string): Promise<readonly RuntimePluginPackage[]> {
  const local = await readInstalledSummary(catalog), root = local.get(pluginId);
  if (root === undefined) {
    if (under === undefined) return [];
    throw RuntimePluginError.new('plugin_not_installed', '插件尚未安装或已安排卸载，请刷新列表。');
  }
  if (requiredRequirements(root.manifest).length === 0) return [];
  const source = marketSource(environment);
  const plan = planMarketDependencies(await readIndex(source), local, {id: pluginId, version: root.version, manifest: root.manifest});
  return await addDependencies(catalog, source, plan, under, false);
}
