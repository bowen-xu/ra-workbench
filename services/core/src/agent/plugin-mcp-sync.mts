/** The MCP servers installed plugin packages declare for the Agent
 * (`agent.mcp.entry` in the package manifest). At startup Core materializes
 * each entry into a private, digest-bound copy, merges one `[servers.<plugin
 * id>]` section into `agent/mcp.toml` — the same document the MCP settings own
 * — approves it while the plugin is installed and enabled (installing the
 * plugin is the trust grant, the same one that starts its backend process),
 * and rebuilds the runtime through the ordinary install path. Disabling or
 * uninstalling the plugin removes the section and its receipt at the next
 * startup, exactly like the plugin's own restart-to-apply. */
import { createHash } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readFromRoot, readTextFromRoot } from './mcp-config.mts';
import { installMcpRuntimeFromConfig, credentialIsConfigured } from './mcp-commands.mts';
import { McpTools } from './mcp-tools.mts';
import { StdioClient } from './mcp-stdio.mts';
import { rotateMcpRevisions } from './config/mcp-document.mts';
import { saveMcp } from './resource-management.mts';
import * as receiptStore from './repository/mcp-approvals.mts';
import type { AgentSessionService } from './service.mts';
import type { JsonCredentialStore } from '../ai/credential.mts';
import { loadPluginData } from '../plugin-data/declaration.mts';
import type { RuntimePluginCatalog } from '../runtime-plugins/index.mts';
import type { AppStore } from '../storage/index.mts';
/** The environment_id that marks a document entry as plugin-derived; user
 * entries keep their own value and are never touched by the sync. */

const PLUGIN_ENVIRONMENT_ID = 'plugin';
const PROBE_TIMEOUT_MS = 5000;

export interface PluginMcpSyncInput {
  readonly catalog: RuntimePluginCatalog;
  readonly store: AppStore;
  readonly sessions: AgentSessionService;
  readonly credentials: JsonCredentialStore;
  /** The service whose declarations carry `mcpEntry`. */
  readonly pluginData: {
    declaration(packageKey: string, discovered?: import('../runtime-plugins/index.mts').RuntimePluginPackage, options?: {
      readonly lazyResources?: boolean;
    }): Promise<import('../plugin-data/declaration.mts').PluginData | undefined>;
  };
  /** Already-discovered startup packages; when supplied, avoids a redundant
   * full-disk `catalog.discover()` pass during startup. */
  readonly packages?: readonly import('../runtime-plugins/index.mts').RuntimePluginPackage[];
  readonly report?: (message: string) => void;
}

interface Desired {
  readonly pluginId: string;
  readonly packageKey: string;
  readonly directory: string;
  readonly program: string;
}
const bare = (pluginId: string): string => /^[A-Za-z0-9_-]+$/u.test(pluginId) ? pluginId : JSON.stringify(pluginId);
const headerOf = (pluginId: string): string => `[servers.${bare(pluginId)}]`;
/** One document section, revision excluded: the writer rotates it to the
 * canonical content hash. */
function sectionOf(desired: Desired, credentialHandle: string): string {
  return [
    '[servers.' + bare(desired.pluginId) + ']',
    'environment_id = ' + JSON.stringify(PLUGIN_ENVIRONMENT_ID),
    "revision = \"plugin\"",
    'program = ' + JSON.stringify(desired.program),
    "arguments = []",
    'directory = ' + JSON.stringify(desired.directory),
    'credential_handle = ' + JSON.stringify(credentialHandle),
    "enabled = true",
    "",
  ].join('\n');
}
/** Removes the document blocks of `removed` (whole tables, sub-tables
 * included) and appends the desired sections. User sections are untouched. */
function mergePluginServers(source: string, removed: ReadonlySet<string>, desired: readonly {
  readonly id: string;
  readonly block: string;
}[]): string {
  const header = /^\s*\[servers\.(?:"((?:[^"\\]|\\.)*)"|([^.\]]+))((?:\.[^\]]+)?)\]\s*$/;
  const kept: string[] = [];
  let skipping = false;
  for (const line of source.split('\n')) {
    const match = line.match(header);
    if (match !== null) {
      const id = match[1] !== undefined ? match[1].replace(/\\(.)/gu, '$1') : match[2]!;
      const sub = match[3] ?? '';
      if (removed.has(id) && (sub === '' || skipping)) {
        skipping = true;
        continue;
      }
      skipping = false;
    } else if (skipping && /^\s*\[/.test(line))
      skipping = false;
    if (!skipping)
      kept.push(line);
  }
  let output = kept.join('\n');
  if (desired.length > 0) {
    if (!output.endsWith('\n') && output.length > 0)
      output += '\n';
    output += desired.map(entry => entry.block).join('\n') + '\n';
  }
  return output;
}
/** Copies the package's entry into a private, digest-bound directory and adds
 * a wrapper that runs it with Core's own Node runtime (also under Electron,
 * via `ELECTRON_RUN_AS_NODE`), so nothing depends on PATH or node_modules. */
async function materialize(catalog: PluginMcpSyncInput['catalog'], store: AppStore, packageKey: string, pluginId: string, entry: string): Promise<Desired> {
  const bytes = (await catalog.resource(packageKey, entry)).bytes;
  const directory = join(store.dataDirectory(), 'plugin-mcp', pluginId, packageKey);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const program = join(directory, 'main.mjs');
  const written = await readFile(program).then(existing => existing.equals(bytes) ? existing : undefined).catch(() => undefined);
  if (written === undefined) {
    const file = await (await import('node:fs/promises')).open(program, 'w');
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
    if ((await readFile(program)).equals(bytes) === false) {
      throw new Error(`plugin_mcp_entry_changed: ${pluginId}`);
    }
  }
  await chmod(program, 0o500);
  const wrapper = join(directory, 'run');
  const run = `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${JSON.stringify(process.execPath)} ${JSON.stringify(program)} "$@"\n`;
  const existingRun = await readFile(wrapper, 'utf8').catch(() => undefined);
  if (existingRun !== run) {
    await writeFile(wrapper, run, { mode: 0o500 });
    await chmod(wrapper, 0o500);
  }
  // Older digests of the same plugin are stale copies.
  for (const name of await readdir(join(store.dataDirectory(), 'plugin-mcp', pluginId)).catch(() => [])) {
    if (name !== packageKey) {
      await rm(join(store.dataDirectory(), 'plugin-mcp', pluginId, name), { recursive: true, force: true }).catch(() => undefined);
    }
  }
  return {
    pluginId,
    packageKey,
    directory,
    program: wrapper,
  };
}
/** Whether the entry actually starts and answers discovery; a broken one is
 * left out instead of blocking every other server's runtime rebuild. */
async function usable(server: {
  program: string;
  arguments: readonly string[];
  directory: string;
  environment: ReadonlyMap<string, string>;
}): Promise<boolean> {
  let client: StdioClient;
  try {
    client = StdioClient.spawn({
      program: server.program,
      arguments: server.arguments.map(String),
      directory: server.directory,
      environment: new Map(server.environment),
    });
  } catch {
    return false;
  }
  try {
    await McpTools.discover('plugin-mcp-probe', 'probe', client, false, PROBE_TIMEOUT_MS);
    return true;
  } catch {
    return false;
  } finally {
    await client[Symbol.asyncDispose]().catch(() => undefined);
  }
}
/** The desired set changes the document, the receipts and the installed
 * runtime in one pass; failures are reported, never thrown past the caller. */
export async function syncPluginMcpServers(input: PluginMcpSyncInput): Promise<void> {
  const { catalog, store, sessions, credentials, pluginData, packages: prediscovered, report = () => undefined } = input;
  let desired: Desired[] = [];
  try {
    const packages = prediscovered ?? (await catalog.discover()).packages;
    for (const package_ of packages) {
      const data = await pluginData.declaration(package_.packageKey, package_, { lazyResources: true });
      if (data?.mcpEntry === undefined)
        continue;
      if (desired.some(existing => existing.pluginId === data.pluginId)) {
        report(`插件 MCP 服务器 id 冲突，跳过：${data.pluginId}`);
        continue;
      }
      try {
        desired.push(await materialize(catalog, store, package_.packageKey, data.pluginId, data.mcpEntry));
      } catch (cause) {
        report(`插件 MCP 入口无法物化 [${data.pluginId}]：${cause instanceof Error ? cause.message : String(cause)}`);
      }
    }
  } catch (cause) {
    report(`插件 MCP 服务器同步跳过：${cause instanceof Error ? cause.message : String(cause)}`);
    return;
  }
  const configuration = store.agentConfigurationDirectory();
  const current = await readTextFromRoot(configuration).then(text => text ?? 'schema_version = 1\n');
  const parsedBefore = await readFromRoot(configuration).catch(() => null);
  const previousPluginIds = new Set((parsedBefore ?? []).filter(server => server.environmentId === PLUGIN_ENVIRONMENT_ID).map(server => server.serverId));
  const desiredIds = new Set(desired.map(entry => entry.pluginId));
  let document = current;
  if (desiredIds.size > 0 || previousPluginIds.size > 0) {
    const credentialHandle = (pluginId: string): string => `mcp:plugin-backend/${pluginId}`;
    const sections = desired.map(entry => ({ id: entry.pluginId, block: sectionOf(entry, credentialHandle(entry.pluginId)) }));
    const merged = mergePluginServers(current, previousPluginIds, sections);
    document = rotateMcpRevisions(merged);
    if (document !== current) {
      let expected = current;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          await saveMcp(configuration, document, expected);
          break;
        } catch (cause) {
          const conflict = cause instanceof Error && cause.message.includes('Conflict');
          if (!conflict || attempt === 2) {
            report(`插件 MCP 条目写入失败：${cause instanceof Error ? cause.message : String(cause)}`);
            return;
          }
          expected = await readTextFromRoot(configuration).then(text => text ?? 'schema_version = 1\n');
          document = rotateMcpRevisions(mergePluginServers(expected, previousPluginIds, sections));
        }
      }
    }
  }
  // A profile that has no configuration document yet has no server to configure.
  // Only a document that exists and cannot be read is a skip worth reporting.
  const existing = await readTextFromRoot(configuration);
  const configured = existing === null ? null : await readFromRoot(configuration).catch(() => null);
  if (configured === null) {
    if (existing !== null)
      report('插件 MCP 服务器同步跳过：配置文档无法读取。');
    return;
  }
  const retired = [...previousPluginIds].filter(id => !desiredIds.has(id));
  const guard = await store.connection();
  try {
    for (const id of retired) {
      await receiptStore.revoke(guard.raw, id).catch(() => undefined);
    }
    for (const server of configured.filter(server => server.environmentId === PLUGIN_ENVIRONMENT_ID)) {
      const current_ = await receiptStore.read(guard.raw, server.serverId);
      if (current_ === null || current_.revision !== server.revision || current_.environment_id !== server.environmentId) {
        await receiptStore.upsert(guard.raw, {
          server_id: server.serverId,
          environment_id: server.environmentId,
          revision: server.revision,
        }).catch(() => undefined);
      }
    }
  } finally {
    await guard.close();
  }
  // Which servers run: everything already approved and enabled, plus plugin
  // entries (installing the plugin approved them) whose credential and entry
  // check out.
  const approved = new Set<string>();
  // User servers keep the approvals they already have; plugin ones are decided
  // by the credential and the entry check below (installing is the approval).
  const withReceipts = await store.connection().then(async (guard) => {
    try {
      const ids: string[] = [];
      for (const server of configured.filter(server => server.enabled && server.environmentId !== PLUGIN_ENVIRONMENT_ID)) {
        if (await receiptStore.read(guard.raw, server.serverId).then((receipt: {
          server_id: string;
        } | null) => receipt !== null)) {
          ids.push(server.serverId);
        }
      }
      return ids;
    } finally {
      await guard.close();
    }
  }).catch(() => [] as string[]);
  for (const id of withReceipts)
    approved.add(id);
  for (const server of configured.filter(server => server.enabled && server.environmentId === PLUGIN_ENVIRONMENT_ID)) {
    const spec = server.processSpec()!;
    const ready = await credentialIsConfigured(credentials, server.credentialHandle)
      && await usable({ ...spec, arguments: spec.arguments.map(String) });
    if (ready) {
      approved.add(server.serverId);
    } else {
      report(`插件 MCP 服务器暂不可用，未加入 Agent：${server.serverId}。`);
    }
  }
  try {
    await installMcpRuntimeFromConfig(store, credentials, sessions, { approvedServerIds: [...approved] });
  } catch (cause) {
    await sessions.clearMcpRuntime();
    report(`插件 MCP 服务器运行时重建失败：${cause instanceof Error ? cause.message : String(cause)}`);
  }
}
