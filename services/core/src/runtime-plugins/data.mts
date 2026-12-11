// Original core/runtime_plugins/data.rs. Accepted text does not grant execution authority.
import {isDeepStrictEqual, inspect} from 'node:util';
import type {DataResourceGrant} from '@research-assistant/workbench-backend-sdk/data';
import {validateDataResourceGrant} from '@research-assistant/workbench-backend-sdk/data';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {RuntimePluginError, type RuntimePluginCatalog, type RuntimePluginPackage} from './index.mts';
import {digest} from './files.mts';
export interface VerifiedPackageLoader {
  loadResource(path: string, grant: DataResourceGrant): Promise<AcceptedDataResource>;
  loadText(path: string, sha256: string): Promise<string>;
}
export class AcceptedDataResource {
  #grant: DataResourceGrant; #sql: string; #packageKey: string; #ownerId: string;
  private constructor(grant: DataResourceGrant, sql: string, packageKey: string, ownerId: string) {this.#grant = grant; this.#sql = sql; this.#packageKey = packageKey; this.#ownerId = ownerId;}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage, ownerId: string | undefined, path: string, grant: DataResourceGrant): Promise<AcceptedDataResource> {
    try {validateDataResourceGrant(grant);} catch (cause) {throw RuntimePluginError.new('runtime_plugin_data_grant_invalid', `SQL资源的Core授权元数据无效：${String(cause)}。`).package(package_.packageKey).resource(path);}
    const owner = ownerId ?? packageOwner(package_);
    return new AcceptedDataResource(structuredClone(grant), await loadText(catalog, package_, owner, path, grant.sha256), package_.packageKey, owner);
  }
  static fromVerifiedText(packageKey: string, owner: string, path: string, grant: DataResourceGrant, sql: string): AcceptedDataResource {
    try {validateDataResourceGrant(grant);} catch (cause) {throw RuntimePluginError.new('runtime_plugin_data_grant_invalid', `SQL资源的Core授权元数据无效：${String(cause)}。`).package(packageKey).resource(path);}
    return new AcceptedDataResource(structuredClone(grant), sql, packageKey, owner);
  }
  grant(): DataResourceGrant {return this.#grant;}
  sql(): string {return this.#sql;}
  packageKey(): string {return this.#packageKey;}
  ownerId(): string {return this.#ownerId;}
  clone(): AcceptedDataResource {return new AcceptedDataResource(structuredClone(this.#grant), this.#sql, this.#packageKey, this.#ownerId);}
  [inspect.custom](): string {return 'AcceptedDataResource';}
}
/** Verifies `manifest.json` once for a package and returns a loader that
 * verifies each individual SQL file's controlled path and SHA-256 without
 * re-reading and re-parsing the entire manifest on every statement. */
export async function openDataResourceLoader(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage, ownerId: string | undefined): Promise<VerifiedPackageLoader> {
  const owner = ownerId ?? packageOwner(package_);
  const error = (code: string, message: string, resourcePath?: string) => {
    const err = RuntimePluginError.new(code, message).package(package_.packageKey);
    return resourcePath === undefined ? err : err.resource(resourcePath);
  };
  if ((package_.manifest as Record<string, unknown>)?.id !== owner) throw error('runtime_plugin_data_owner_mismatch', 'SQL资源的插件包拥有者与Core授权不符。');
  const resource = async (relative: string) => {try {return await catalog.resource(package_.packageKey, relative);} catch (cause) {if (cause instanceof RuntimePluginError) throw cause.package(package_.packageKey).resource(relative); throw cause;}};
  const manifestBytes = (await resource('manifest.json')).bytes; let manifest;
  try {manifest = decodeJsonValue(manifestBytes);} catch {throw RuntimePluginError.new('runtime_plugin_manifest_invalid', 'SQL资源所属插件包的manifest不是有效JSON。').package(package_.packageKey).resource('manifest.json');}
  if (!isDeepStrictEqual(manifest, package_.manifest)) throw error('runtime_plugin_data_manifest_mismatch', 'SQL资源的插件包声明与已发现的内容快照不符。', 'manifest.json');
  const readVerifiedSql = async (path: string, sha256: string): Promise<string> => {
    const bytes = (await resource(path)).bytes;
    if (digest(bytes) !== sha256) throw error('runtime_plugin_data_digest_mismatch', 'SQL资源字节与Core授权的固定摘要不符。', path);
    const invalid = () => error('runtime_plugin_data_sql_invalid', 'SQL资源必须是非空且不含NUL的UTF-8文本。', path); let sql: string;
    try {sql = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);} catch {throw invalid();}
    if (sql.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '') === '' || sql.includes('\0')) throw invalid();
    return sql;
  };
  return {
    loadText: readVerifiedSql,
    async loadResource(path, grant) {
      try {validateDataResourceGrant(grant);} catch (cause) {throw RuntimePluginError.new('runtime_plugin_data_grant_invalid', `SQL资源的Core授权元数据无效：${String(cause)}。`).package(package_.packageKey).resource(path);}
      return AcceptedDataResource.fromVerifiedText(package_.packageKey, owner, path, grant, await readVerifiedSql(path, grant.sha256));
    },
  };
}
export async function loadText(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage, ownerId: string | undefined, path: string, sha256: string): Promise<string> {
  const owner = ownerId ?? packageOwner(package_);
  const error = (code: string, message: string) => RuntimePluginError.new(code, message).package(package_.packageKey).resource(path);
  if ((package_.manifest as Record<string, unknown>)?.id !== owner) throw error('runtime_plugin_data_owner_mismatch', 'SQL资源的插件包拥有者与Core授权不符。');
  const resource = async (relative: string) => {try {return await catalog.resource(package_.packageKey, relative);} catch (cause) {if (cause instanceof RuntimePluginError) throw cause.package(package_.packageKey).resource(relative); throw cause;}};
  const manifestBytes = (await resource('manifest.json')).bytes; let manifest;
  try {manifest = decodeJsonValue(manifestBytes);} catch {throw RuntimePluginError.new('runtime_plugin_manifest_invalid', 'SQL资源所属插件包的manifest不是有效JSON。').package(package_.packageKey).resource('manifest.json');}
  if (!isDeepStrictEqual(manifest, package_.manifest)) throw error('runtime_plugin_data_manifest_mismatch', 'SQL资源的插件包声明与已发现的内容快照不符。');
  const bytes = (await resource(path)).bytes;
  if (digest(bytes) !== sha256) throw error('runtime_plugin_data_digest_mismatch', 'SQL资源字节与Core授权的固定摘要不符。');
  const invalid = () => error('runtime_plugin_data_sql_invalid', 'SQL资源必须是非空且不含NUL的UTF-8文本。'); let sql: string;
  try {sql = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);} catch {throw invalid();}
  if (sql.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '') === '' || sql.includes('\0')) throw invalid(); return sql;
}
function packageOwner(package_: RuntimePluginPackage): string {
  const manifest = package_.manifest as Record<string, unknown>;
  if (typeof manifest.id !== 'string' || manifest.id.length === 0) throw RuntimePluginError.new('runtime_plugin_manifest_invalid', 'SQL资源所属插件包缺少有效身份。').package(package_.packageKey);
  return manifest.id;
}
