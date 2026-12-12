// Original explicit user-approved runtime installation/revocation and live configuration invalidation.
import { McpConfigError, readFromRoot, type ConfiguredServer } from './mcp-config.mts';
import { McpRuntime, JsonMcpCredentialResolver } from './mcp-runtime.mts';
import type { Approval } from './repository/mcp-approvals.mts';
import * as approvals from './repository/mcp-approvals.mts';
import type { AgentSessionService } from './service.mts';
import type { JsonCredentialStore } from '../ai/credential.mts';
import type { AppStore } from '../storage/index.mts';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';

export interface InstallRequest {
  approvedServerIds: readonly string[];
}

export interface InstallResponse {
  schemaVersion: number;
  serverIds: string[];
  toolNames: string[];
}

export interface ServerSummary {
  serverId: string;
  environmentId: string;
  revision: string;
  enabled: boolean;
  credentialConfigured: boolean;
  approved: boolean;
}
export const InstallRequestSerde = defineSerde<InstallRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: { approvedServerIds: { shape: { kind: 'array', item: { kind: 'string' } } } },
});

export class McpCommandError extends Error {
  constructor(readonly kind: 'InvalidInput' | 'ConfigurationUnavailable' | 'ConfigurationInvalid' | 'RuntimeUnavailable' | 'StorageUnavailable') {
    super(kind);
    this.name = 'McpCommandError';
  }
  toJSON() {
    return this.kind[0]!.toLowerCase() + this.kind.slice(1);
  }
}
export { McpCommandError as Error };

export function approvalMatchesServer(server: ConfiguredServer, receipt: Approval | null) {
  return server.enabled && receipt !== null && receipt.environment_id === server.environmentId && receipt.revision === server.revision;
}

export function runtimeIsStale(runtime: readonly (readonly [string, string, string])[] | null, active: readonly (readonly [string, string, string])[]) {
  return runtime !== null && (runtime.length !== active.length || runtime.some((identity, index) => identity.some((value, field) => value !== active[index]?.[field])));
}

export function selectApprovedServers(configured: readonly ConfiguredServer[], approved: ReadonlySet<string>) {
  const selected = configured.filter(server => approved.has(server.serverId));
  if (selected.length !== approved.size || selected.some(server => !server.enabled)) {
    throw new McpCommandError('ConfigurationInvalid');
  }
  return selected.sort((a, b) => Buffer.compare(Buffer.from(a.serverId), Buffer.from(b.serverId)));
}

async function configured(store: AppStore) {
  try {
    return await readFromRoot(store.agentConfigurationDirectory()) ?? [];
  } catch (cause) {
    throw new McpCommandError(cause instanceof McpConfigError && cause.kind === 'Unavailable' ? 'ConfigurationUnavailable' : 'ConfigurationInvalid');
  }
}

export async function agentListMcpServers(store: AppStore, credentials: JsonCredentialStore, sessions: AgentSessionService) {
  const servers = await configured(store);
  await using runtime = await sessions.mcpRuntime();
  let guard;
  let stale: boolean;
  try {
    guard = await store.connection();
    const active: [string, string, string][] = [];
    for (const server of servers.filter(server => server.enabled)) {
      const receipt = await approvals.read(guard.raw, server.serverId);
      if (approvalMatchesServer(server, receipt)) {
        active.push([server.serverId, server.environmentId, server.revision]);
      }
    }
    active.sort((a, b) => Buffer.compare(Buffer.from(a.join('\0')), Buffer.from(b.join('\0'))));
    stale = runtimeIsStale(runtime?.identities() ?? null, active);
  } catch {
    throw new McpCommandError('StorageUnavailable');
  } finally {
    await guard?.close();
  }
  if (stale)
    await sessions.clearMcpRuntime();
  const result: ServerSummary[] = [];
  try {
    guard = await store.connection();
    for (const server of servers) {
      const receipt = await approvals.read(guard.raw, server.serverId);
      result.push({
        serverId: server.serverId,
        environmentId: server.environmentId,
        revision: server.revision,
        enabled: server.enabled,
        credentialConfigured: await credentialIsConfigured(credentials, server.credentialHandle),
        approved: approvalMatchesServer(server, receipt),
      });
    }
    return result;
  } catch {
    throw new McpCommandError('StorageUnavailable');
  } finally {
    await guard?.close();
  }
}

export async function credentialIsConfigured(credentials: JsonCredentialStore, handle: string | null) {
  if (handle === null)
    return true;
  try {
    await credentials.resolveMcp(handle);
    return true;
  } catch {
    return false;
  }
}

export async function agentRevokeMcpServer(store: AppStore, sessions: AgentSessionService, serverId: string) {
  if (!/[^\p{White_Space}]/u.test(serverId) || Buffer.byteLength(serverId) > 256 || /\p{Cc}/u.test(serverId)) {
    throw new McpCommandError('InvalidInput');
  }
  let db;
  try {
    db = await store.connection();
    await approvals.revoke(db.raw, serverId);
  } catch {
    throw new McpCommandError('StorageUnavailable');
  } finally {
    await db?.close();
  }
  await sessions.clearMcpRuntime();
}

export function agentInstallMcpRuntime(store: AppStore, credentials: JsonCredentialStore, sessions: AgentSessionService, request: InstallRequest) {
  return installMcpRuntimeFromConfig(store, credentials, sessions, request);
}

export async function installMcpRuntimeFromConfig(store: AppStore, credentials: JsonCredentialStore, sessions: AgentSessionService, request: InstallRequest): Promise<InstallResponse> {
  if (request.approvedServerIds.length > 64 || request.approvedServerIds.some(id => !/[^\p{White_Space}]/u.test(id) || Buffer.byteLength(id) > 256 || /\p{Cc}/u.test(id))) {
    throw new McpCommandError('InvalidInput');
  }
  const approved = new Set(request.approvedServerIds);
  const servers = await configured(store);
  const configuredServerIds = servers.filter(server => server.enabled).map(server => server.serverId);
  const selected = selectApprovedServers(servers, approved);
  const serverIds = selected.map(server => server.serverId);
  let runtime: McpRuntime;
  try {
    runtime = await McpRuntime.buildWithCredentials(selected, approved, 10000, new JsonMcpCredentialResolver(credentials));
  } catch {
    throw new McpCommandError('RuntimeUnavailable');
  }
  await using ownedRuntime = runtime;
  const toolNames = runtime.definitions().map(definition => definition.name);
  let db;
  try {
    db = await store.connection();
    await approvals.reconcile(db.raw, configuredServerIds, selected.map(server => ({
      server_id: server.serverId,
      environment_id: server.environmentId,
      revision: server.revision,
    })));
  } catch {
    throw new McpCommandError('StorageUnavailable');
  } finally {
    await db?.close();
  }
  await sessions.installMcpRuntime(runtime);
  return {
    schemaVersion: 1,
    serverIds,
    toolNames,
  };
}
export const InstallResponseSerde = defineSerde<InstallResponse>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    serverIds: { shape: { kind: 'array', item: { kind: 'string' } } },
    toolNames: { shape: { kind: 'array', item: { kind: 'string' } } },
  },
});
export const ServerSummarySerde = defineSerde<ServerSummary>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    serverId: { shape: { kind: 'string' } },
    environmentId: { shape: { kind: 'string' } },
    revision: { shape: { kind: 'string' } },
    enabled: { shape: { kind: 'bool' } },
    credentialConfigured: { shape: { kind: 'bool' } },
    approved: { shape: { kind: 'bool' } },
  },
});
