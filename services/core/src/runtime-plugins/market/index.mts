import {createHash} from 'node:crypto';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {decodeJsonValue, isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {RuntimePluginError, type RuntimePluginCatalog, type RuntimePluginPackage} from '../index.mts';
import * as install from '../management/install.mts';
import * as store from '../management/store.mts';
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
interface Installed {readonly packageKey: string; readonly version: string}
function relation(installed: Installed | undefined, version: string, key: string): MarketRelation {
  if (!installed) return 'available';
  if (installed.packageKey === key) return 'installed';
  if (!validMarketVersion(installed.version)) return 'update';
  const order = compareVersions(version, installed.version);
  return order > 0 ? 'update' : order === 0 ? 'rebuilt' : 'older';
}
/** Lists the packages without installing or executing them. */
export async function listPluginMarket(catalog: RuntimePluginCatalog, environment?: NodeJS.ProcessEnv): Promise<JsonValue> {
  const source = marketSource(environment), index = await readIndex(source), installed = new Map<string, Installed>();
  for (const row of (await catalog.managedPlugins()).plugins) {
    const manifest = row.package.manifest;
    if (row.removed || !isJsonObject(manifest) || typeof manifest.id !== 'string') continue;
    installed.set(manifest.id, {packageKey: row.package.packageKey, version: typeof manifest.version === 'string' ? manifest.version : ''});
  }
  return json({source, issues: index.issues, plugins: index.plugins.map(({id, versions}) => ({id,
    versions: versions.map(entry => ({...entry, relation: relation(installed.get(id), entry.version, entry.packageKey),
      ...(install.nativeSupported(entry.manifest as Record<string, unknown>) ? {} : {diagnostic: {code: 'plugin_native_platform_incompatible', message: install.NATIVE_INCOMPATIBLE}})}))}))});
}

export interface MarketInstallation {
  readonly pluginId: string; readonly version: string;
  /** Digest of the archive the user chose. Changed bytes are refused. */
  readonly sha256: string;
  readonly expectedRevision: string;
}
export function decodeMarketInstallation(value: JsonValue): MarketInstallation {
  const invalid = (): never => {throw RuntimePluginError.new('plugin_market_request_invalid', '插件市场安装请求无效。');};
  if (!isJsonObject(value) || Object.keys(value).some(key => !['pluginId', 'version', 'sha256', 'expectedRevision'].includes(key))) return invalid();
  const {pluginId, version, sha256, expectedRevision} = value;
  if (!validMarketId(pluginId) || !validMarketVersion(version) || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(sha256) || typeof expectedRevision !== 'string') return invalid();
  return {pluginId, version, sha256, expectedRevision};
}
/** Verifies the chosen bytes, then uses the existing managed installation. */
export async function installMarketPlugin(catalog: RuntimePluginCatalog, request: MarketInstallation, environment?: NodeJS.ProcessEnv): Promise<RuntimePluginPackage> {
  const source = marketSource(environment);
  let bytes: Uint8Array;
  try {
    bytes = source.kind === 'directory' ? await readMarketArchive(source.location, request.pluginId, request.version)
      : await fetchBytes(new URL(marketFile(request.pluginId, request.version), source.location).href, MAX_ARCHIVE_BYTES, DOWNLOAD_TIMEOUT_MS);
  } catch (cause) {throw failure(cause, 'plugin_market_unavailable', '插件包无法读取。');}
  if (createHash('sha256').update(bytes).digest('hex') !== request.sha256)
    throw RuntimePluginError.new('plugin_market_package_changed', '插件包内容已变化，请刷新插件市场后重试。');
  const staging = await store.directory(path.join(catalog.manager().root, 'staging'));
  const temporary = await mkdtemp(path.join(staging, 'market-'));
  try {
    const archive = path.join(temporary, 'package.rax');
    await writeFile(archive, bytes, {mode: 0o600, flag: 'wx'});
    return await catalog.installManagedPlugin(archive, request.expectedRevision, package_ => {
      const id = install.identity(package_), version = isJsonObject(package_.manifest) ? package_.manifest.version : undefined;
      if (id !== request.pluginId || version !== request.version) throw RuntimePluginError.new('plugin_market_identity_mismatch', '插件包声明的 ID 或版本与所选条目不一致。');
    });
  } finally {await rm(temporary, {recursive: true, force: true});}
}
