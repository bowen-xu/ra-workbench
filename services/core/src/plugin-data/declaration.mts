import {decodePluginData, pluginTablePrefix, type PluginDataAccess, type PluginDataDeleteHandler, type PluginDataOperation, type PluginFileResultDeclaration} from '@research-assistant/workbench-backend-sdk/plugin-data';
import type {DataResourceGrant} from '@research-assistant/workbench-backend-sdk/data';
import {isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {AcceptedDataResource, openDataResourceLoader} from '../runtime-plugins/data.mts';
import {RuntimePluginError, type RuntimePluginCatalog, type RuntimePluginPackage} from '../runtime-plugins/index.mts';
import {digest} from '../runtime-plugins/files.mts';
import {decodeAgentTools, type PluginAgentTool} from './agent-tools.mts';
import {decodeContextSources, type PluginContextSource} from './context-sources.mts';
import {decodeSubmissionKinds, type PluginSubmissionKind} from './submission-kinds.mts';
import {decodeAiTasks, type PluginAiTask} from './ai-tasks.mts';
import {decodeSystemDocuments, type PluginSystemDocument} from './system-documents.mts';
import {decodeTextResources, type PluginTextResource} from './text-resources.mts';

/** A migration whose bytes match the digest the package declares. */
export interface PluginMigration {readonly version: number; readonly sql: string; readonly sha256: string}
/** Manifest-declared migration reference (available without reading SQL files from disk). */
export interface PluginMigrationSummary {readonly version: number; readonly sha256: string}
/** A package's data, read from the package and checked against its declaration
 * before any of it is executed. */
export interface PluginData {
  readonly pluginId: string;
  readonly packageKey: string;
  readonly prefix: string;
  /** Existing tables the plugin takes over; granted at startup. */
  readonly adopts: readonly string[];
  /** Core tables the plugin's tables may reference by foreign key. */
  readonly foreignKeyTargets: readonly string[];
  /** Triggers on adopted tables whose statements are the plugin's own. */
  readonly triggers: readonly string[];
  /** Views the plugin owns. */
  readonly views: readonly string[];
  /** Core views the plugin's statements may select from. */
  readonly reads: readonly string[];
  readonly migrations: readonly PluginMigration[];
  /** Lightweight manifest migration versions/digests usable before reading `.sql` files. */
  readonly declaredMigrations?: readonly PluginMigrationSummary[];
  readonly statements: ReadonlyMap<string, AcceptedDataResource>;
  /** Loads and SHA-256-verifies declared statements on first use when opened lazily. */
  readonly ensureStatements?: () => Promise<ReadonlyMap<string, AcceptedDataResource>>;
  /** Loads and SHA-256-verifies declared migration SQL texts on first pending migration. */
  readonly ensureMigrations?: () => Promise<readonly PluginMigration[]>;
  readonly operations: ReadonlyMap<string, PluginDataOperation>;
  readonly backgroundWork?: readonly {readonly name:string; readonly capability:string; readonly start:string; readonly advance:string; readonly inspect:string}[];
  readonly modelTransforms?: readonly {readonly name:string; readonly capability:string; readonly prepare:string; readonly parse:string}[];
  readonly fileResults?: readonly PluginFileResultDeclaration[];
  readonly onDelete: readonly PluginDataDeleteHandler[];
  readonly participants: readonly string[];
  readonly backend: string | undefined;
  /** Explicit protocol selected by the verified package manifest. */
  readonly backendProtocol: 1 | 2 | undefined;
  /** Agent tools over the package's own read operations (manifest `agent.tools`). */
  readonly agentTools: readonly PluginAgentTool[];
  /** The package's stdio MCP server entry (manifest `agent.mcp.entry`), which
   * Core registers for the Agent while the package is installed and enabled. */
  readonly mcpEntry: string | undefined;
  /** Kinds of context source the package reads on demand (manifest `agent.contextSources`). */
  readonly contextSources: readonly PluginContextSource[];
  /** Kinds of submission the package provides sessions of, with their instructions and scope checks (manifest `agent.submissionKinds`). */
  readonly submissionKinds: readonly PluginSubmissionKind[];
  /** AI task kinds the package provides for Core's execution ledger (manifest `agent.aiTasks`). */
  readonly aiTasks?: readonly PluginAiTask[];
  /** System documents and bundled skills the package provides (manifest `agent.systemDocuments`). */
  readonly systemDocuments?: readonly PluginSystemDocument[];
  /** Editable text resources the package provides (manifest `agent.textResources`). */
  readonly textResources?: readonly PluginTextResource[];
}

/** Manifest integers arrive as bigint; the declaration uses numbers. */
function plain(value: JsonValue): unknown {
  if (typeof value === 'bigint') return Number.isSafeInteger(Number(value)) ? Number(value) : value;
  if (Array.isArray(value)) return value.map(plain);
  if (isJsonObject(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)]));
  return value;
}
function relativePath(value: unknown, fail: (field: string) => never, field: string): string {
  if (typeof value !== 'string' || value === '' || /[:\\%?#\u0000-\u001f\u007f]/u.test(value) || value.startsWith('/')
    || value.split('/').some(part => part === '' || part === '.' || part === '..')) return fail(field);
  return value;
}
function invalid(package_: RuntimePluginPackage, field: string): never {
  throw RuntimePluginError.new('plugin_data_declaration_invalid', `插件数据声明无效：${field}。`).package(package_.packageKey);
}

/** The manifest's `agent.mcp.entry`: the package's stdio MCP server. It runs
 * from the package like the backend does, so it requires one. */
function decodeMcpEntry(agent: unknown, hasBackend: boolean, fail: (field: string) => never): string | undefined {
  if (agent === undefined) return undefined;
  if (typeof agent !== 'object' || agent === null || Array.isArray(agent)) return fail('agent');
  const section = (agent as Readonly<Record<string, unknown>>).mcp;
  if (section === undefined) return undefined;
  if (typeof section !== 'object' || section === null || Array.isArray(section)
    || Object.keys(section).some(key => key !== 'entry')) return fail('agent.mcp');
  if (!hasBackend) return fail('agent.mcp');
  return relativePath((section as Readonly<Record<string, unknown>>).entry, fail, 'agent.mcp.entry');
}

/** Undefined for a package without data. */
export function declaresPluginData(package_: RuntimePluginPackage): boolean {
  const manifest = package_.manifest;
  return isJsonObject(manifest) && manifest.formatVersion === 3n && (manifest.data !== undefined || manifest.backend !== undefined);
}

export interface LoadPluginDataOptions {
  /** When true, skips reading migration SQL files and `statements.bundle.json`
   * during startup discovery and loads/verifies them on first execution via
   * `ensureMigrations()` / `ensureStatements()`. */
  readonly lazyResources?: boolean;
}

export async function loadPluginData(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage, options: LoadPluginDataOptions = {}): Promise<PluginData | undefined> {
  if (!declaresPluginData(package_)) return undefined;
  const manifest = plain(package_.manifest) as Record<string, unknown>, fail = (field: string): never => invalid(package_, field);
  const pluginId = typeof manifest.id === 'string' && /^[a-z][a-z0-9_-]*$/u.test(manifest.id) ? manifest.id : fail('id');
  const provides = Array.isArray(manifest.provides) ? manifest.provides.map(item => isJsonObject(item as JsonValue) ? (item as Record<string, unknown>).id : undefined)
    .filter((id): id is string => typeof id === 'string') : [];
  const backendValue = manifest.backend as Record<string, unknown> | undefined;
  const backend = backendValue === undefined ? undefined : relativePath(backendValue.entry, fail, 'backend.entry');
  const backendProtocol = backendValue === undefined ? undefined
    : backendValue.protocolVersion === 1 || backendValue.protocolVersion === 2 ? backendValue.protocolVersion : fail('backend.protocolVersion');
  const declaration = manifest.data === undefined
    ? {adopts: [], foreignKeyTargets: [], triggers: [], views: [], reads: [], migrations: [], statements: [], operations: [], onDelete: [], participants: []}
    : decodePluginData(manifest.data, fail, (value, field) => relativePath(value, fail, field), provides, backend !== undefined);
  // Core also admits packages without a renderer; do not rely on the web
  // manifest decoder to enforce the versioned background-work capability.
  if ('backgroundWork' in declaration && Array.isArray(declaration.backgroundWork) && declaration.backgroundWork.length > 0) {
    for (const work of declaration.backgroundWork) for (const name of [work.start, work.advance, work.inspect]) {
      if (declaration.operations.some(operation => operation.name === name && operation.encoding !== undefined))
        fail('data.backgroundWork');
    }
    const consumes = manifest.consumes;
    const required = typeof consumes === 'object' && consumes !== null && !Array.isArray(consumes)
      ? (consumes as Record<string, unknown>).required : undefined;
    if (!Array.isArray(required) || !required.some(item => typeof item === 'object' && item !== null && !Array.isArray(item)
      && (item as Record<string, unknown>).id === 'core.plugin-background-work'
      && (item as Record<string, unknown>).version === 1 && (item as Record<string, unknown>).provider === 'core'))
      fail('consumes.required');
  }
  for (const [index, operation] of declaration.operations.entries()) {
    if (operation.encoding === 'exact-json' && backendProtocol !== 2) fail(`data.operations[${index}].encoding`);
  }
  if ('modelTransforms' in declaration && Array.isArray(declaration.modelTransforms) && declaration.modelTransforms.length > 0) {
    const consumes = manifest.consumes;
    const required = typeof consumes === 'object' && consumes !== null && !Array.isArray(consumes)
      ? (consumes as Record<string, unknown>).required : undefined;
    if (!Array.isArray(required) || !required.some(item => typeof item === 'object' && item !== null && !Array.isArray(item)
      && (item as Record<string, unknown>).id === 'core.plugin-model-transforms'
      && (item as Record<string, unknown>).version === 1 && (item as Record<string, unknown>).provider === 'core'))
      fail('consumes.required');
  }
  // File-result declarations require backend protocol v2 and `core.plugin-file-results` v1.
  if ('fileResults' in declaration && Array.isArray(declaration.fileResults) && declaration.fileResults.length > 0) {
    if (backendProtocol !== 2) fail('backend.protocolVersion');
    const consumes = manifest.consumes;
    const required = typeof consumes === 'object' && consumes !== null && !Array.isArray(consumes)
      ? (consumes as Record<string, unknown>).required : undefined;
    if (!Array.isArray(required) || !required.some(item => typeof item === 'object' && item !== null && !Array.isArray(item)
      && (item as Record<string, unknown>).id === 'core.plugin-file-results'
      && (item as Record<string, unknown>).version === 1 && (item as Record<string, unknown>).provider === 'core'))
      fail('consumes.required');
  }
  const migrations: PluginMigration[] = [];
  const declaredMigrations: readonly PluginMigrationSummary[] = declaration.migrations.map(migration => ({version: migration.version, sha256: migration.sha256}));
  const statements = new Map<string, AcceptedDataResource>();
  const SQL_READ_CONCURRENCY = 16;
  let loaderPromise: Promise<Awaited<ReturnType<typeof openDataResourceLoader>>> | undefined;
  const getLoader = () => {
    if (loaderPromise === undefined) {
      loaderPromise = openDataResourceLoader(catalog, package_, pluginId).catch(cause => {
        loaderPromise = undefined;
        throw cause;
      });
    }
    return loaderPromise;
  };
  let migrationsPromise: Promise<readonly PluginMigration[]> | undefined;
  const ensureMigrations = (): Promise<readonly PluginMigration[]> => {
    if (declaration.migrations.length === 0) return Promise.resolve(migrations);
    if (migrationsPromise === undefined) {
      migrationsPromise = (async () => {
        const loader = await getLoader();
        const loaded: PluginMigration[] = [];
        for (let index = 0; index < declaration.migrations.length; index += SQL_READ_CONCURRENCY) {
          const batch = declaration.migrations.slice(index, index + SQL_READ_CONCURRENCY);
          const loadedBatch = await Promise.all(batch.map(async migration => {
            const sql = await loader.loadText(migration.path, migration.sha256);
            return {version: migration.version, sql, sha256: digest(new TextEncoder().encode(sql))};
          }));
          loaded.push(...loadedBatch);
        }
        migrations.length = 0;
        migrations.push(...loaded);
        return migrations;
      })().catch(cause => {
        migrationsPromise = undefined;
        throw cause;
      });
    }
    return migrationsPromise;
  };
  let statementsPromise: Promise<ReadonlyMap<string, AcceptedDataResource>> | undefined;
  const ensureStatements = (): Promise<ReadonlyMap<string, AcceptedDataResource>> => {
    if (declaration.statements.length === 0) return Promise.resolve(statements);
    if (statementsPromise === undefined) {
      statementsPromise = (async () => {
        const loader = await getLoader();
        const loaded = new Map<string, AcceptedDataResource>();
        const statementsBundle = 'statementsBundle' in declaration ? declaration.statementsBundle : undefined;
        if (statementsBundle !== undefined && declaration.statements.length > 0) {
          const bundleText = await loader.loadText(statementsBundle.path, statementsBundle.sha256);
          let parsed: unknown;
          try {parsed = JSON.parse(bundleText);} catch {
            throw RuntimePluginError.new('runtime_plugin_data_bundle_invalid', 'SQL 语句打包文件不是有效 JSON。').package(package_.packageKey).resource(statementsBundle.path);
          }
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            throw RuntimePluginError.new('runtime_plugin_data_bundle_invalid', 'SQL 语句打包文件必须是对象。').package(package_.packageKey).resource(statementsBundle.path);
          }
          const record = parsed as Record<string, unknown>;
          if (Object.keys(record).some(key => key !== 'formatVersion' && key !== 'statements')
            || record.formatVersion !== 1
            || typeof record.statements !== 'object' || record.statements === null || Array.isArray(record.statements)) {
            throw RuntimePluginError.new('runtime_plugin_data_bundle_invalid', 'SQL 语句打包文件格式或版本无效。').package(package_.packageKey).resource(statementsBundle.path);
          }
          const bundleMap = record.statements as Record<string, unknown>;
          const encoder = new TextEncoder();
          for (const statement of declaration.statements) {
            const sql = Object.prototype.hasOwnProperty.call(bundleMap, statement.id) ? bundleMap[statement.id] : undefined;
            if (typeof sql !== 'string') {
              throw RuntimePluginError.new('runtime_plugin_data_statement_missing', `SQL 语句打包文件缺少已声明语句「${statement.id}」。`).package(package_.packageKey).resource(statementsBundle.path);
            }
            if (sql.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '') === '' || sql.includes('\0')) {
              throw RuntimePluginError.new('runtime_plugin_data_sql_invalid', 'SQL资源必须是非空且不含NUL的UTF-8文本。').package(package_.packageKey).resource(statementsBundle.path);
            }
            if (digest(encoder.encode(sql)) !== statement.sha256) {
              throw RuntimePluginError.new('runtime_plugin_data_digest_mismatch', `SQL语句「${statement.id}」的摘要与Core授权的固定摘要不符。`).package(package_.packageKey).resource(statementsBundle.path);
            }
            const grant: DataResourceGrant = {id: statement.id, version: 1, sha256: statement.sha256, access: statement.access as PluginDataAccess,
              parameters: statement.parameters, columns: statement.columns};
            loaded.set(statement.id, AcceptedDataResource.fromVerifiedText(package_.packageKey, pluginId, statement.path ?? statementsBundle.path, grant, sql));
          }
        } else {
          for (let index = 0; index < declaration.statements.length; index += SQL_READ_CONCURRENCY) {
            const batch = declaration.statements.slice(index, index + SQL_READ_CONCURRENCY);
            const loadedBatch = await Promise.all(batch.map(async statement => {
              const statementPath = statement.path;
              if (statementPath === undefined) return fail(`data.statements[${index}].path`);
              const grant: DataResourceGrant = {id: statement.id, version: 1, sha256: statement.sha256, access: statement.access as PluginDataAccess,
                parameters: statement.parameters, columns: statement.columns};
              return [statement.id, await loader.loadResource(statementPath, grant)] as const;
            }));
            for (const [id, resource] of loadedBatch) loaded.set(id, resource);
          }
        }
        statements.clear();
        for (const [id, resource] of loaded) statements.set(id, resource);
        return statements;
      })().catch(cause => {
        statementsPromise = undefined;
        throw cause;
      });
    }
    return statementsPromise;
  };
  if (options.lazyResources !== true && (declaration.migrations.length > 0 || declaration.statements.length > 0)) {
    await ensureMigrations();
    await ensureStatements();
  }
  const reserved = new Set(('modelTransforms' in declaration ? declaration.modelTransforms ?? [] : []).flatMap(value => [value.prepare, value.parse]));
  for (const item of 'fileResults' in declaration ? declaration.fileResults ?? [] : []) reserved.add(item.operation);
  const agentOperations = declaration.operations.filter(operation => !reserved.has(operation.name));
  const agentTools = decodeAgentTools(manifest.agent, agentOperations, backend !== undefined, fail);
  const mcpEntry = decodeMcpEntry(manifest.agent, backend !== undefined, fail);
  const contextSources = decodeContextSources(manifest.agent === undefined ? undefined : (manifest.agent as Record<string, unknown>).contextSources,
    agentOperations, backend !== undefined, fail);
  const submissionKinds = decodeSubmissionKinds(manifest.agent === undefined ? undefined : (manifest.agent as Record<string, unknown>).submissionKinds,
    agentOperations, backend !== undefined, fail, declaration.statements);
  const aiTasks = decodeAiTasks(manifest.agent === undefined ? undefined : (manifest.agent as Record<string, unknown>).aiTasks,
    agentOperations, backend !== undefined, fail);
  const systemDocuments = decodeSystemDocuments(manifest.agent === undefined ? undefined : (manifest.agent as Record<string, unknown>).systemDocuments, fail);
  const textResources = decodeTextResources(manifest.agent === undefined ? undefined : (manifest.agent as Record<string, unknown>).textResources,
    agentOperations, backend !== undefined, fail);
  return {pluginId, packageKey: package_.packageKey, prefix: pluginTablePrefix(pluginId), ...declaration, migrations, declaredMigrations, statements,
    ensureStatements, ensureMigrations,
    operations: new Map(declaration.operations.map(operation => [operation.name, operation])), backend, backendProtocol, agentTools, mcpEntry, contextSources, submissionKinds, aiTasks, systemDocuments, textResources};
}
