import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {ReadFence} from '@research-assistant/data-runtime';
import type {AppStore} from '../../storage/app-store.mts';
import type {Connection} from '../../storage/connection.mts';
import type {EmbeddingAccess} from '../../ai/embedding.mts';
import type {PreparationObservations} from '../../agent/context-session/label-questions.mts';
import {registerCoreAgentSessionsParticipant} from './core-agent-sessions.mts';
import {registerCoreAiArtifactsParticipant} from './core-ai-artifacts.mts';
import {registerCoreRecordsParticipants} from './core-records.mts';
import {registerCoreContentParticipants} from './core-content.mts';
import {registerCoreIoParticipants} from './core-io.mts';
import {registerCoreProcessParticipants} from './core-process.mts';
import {registerCoreSemanticSearchParticipant} from './core-semantic-search.mts';
import {registerCoreWorkspaceParticipants} from './core-workspace.mts';

/** Declared failure returned to the plugin backend as an `error` frame. */
export class ParticipantError extends Error {
  constructor(readonly code: string, message: string, readonly details?: JsonValue) {
    super(message);
    this.name = 'ParticipantError';
  }
}

/** Wire field carrying a Core-minted single-request token for native binary replies. */
export const CORE_BINARY_RESULT_TOKEN_KEY = '__coreBinaryResultToken';

/** Active transaction context passed to Core participants after Core removes
 * the plugin SQLite authorizer; Core restores the authorizer in `finally`. */
export interface ParticipantContext {
  readonly pluginId: string;
  readonly packageKey: string;
  readonly operationAccess: 'read' | 'write';
  /** The kinds of submission the calling package declares (`agent.submissionKinds`). */
  readonly submissionKinds: readonly string[];
  /** The epoch and materialized position the transaction was admitted at; absent without a managed log. */
  readonly fence?: ReadFence;
  readonly db: Connection;
  readonly store: AppStore;
  readonly embedding?: EmbeddingAccess;
  readonly signal?: AbortSignal;
  readonly preparationObservations?: PreparationObservations;
  readonly revealFiles?: (directory: string, paths: readonly string[]) => Promise<void>;
  readonly invokePluginRead?: (capability: string, operation: string, payload: JsonValue, valueFormat?: 'exact-json') => Promise<JsonValue>;
  readonly probePluginRead?: (capability: string, operation: string, valueFormat?: 'exact-json') => Promise<boolean>;
  /** Registers a Core-owned binary reader scoped to the current top-level read
   * operation so large content objects can return over `{kind: 'bytes'}` IPC
   * without crossing the plugin backend's 16 MiB JSON frame limit. */
  readonly stageBinaryResult?: (reader: () => Promise<Uint8Array>) => string;
}

export interface ParticipantAction {
  readonly access: 'read' | 'write';
  handle(context: ParticipantContext, payload: JsonValue): Promise<JsonValue>;
}

/** Registry of Core-owned participants that plugins may invoke during a
 * backend operation when explicitly listed in manifest `data.participants`. */
export class PluginParticipantRegistry {
  private readonly participants = new Map<string, ReadonlyMap<string, ParticipantAction>>();

  register(name: string, actions: Readonly<Record<string, ParticipantAction>>): void {
    if (this.participants.has(name)) {
      throw new Error(`Duplicate plugin participant registration: ${name}`);
    }
    this.participants.set(name, new Map(Object.entries(actions)));
  }

  has(name: string): boolean {
    return this.participants.has(name);
  }

  async invoke(context: ParticipantContext, participant: string, actionName: string, payload: JsonValue): Promise<JsonValue> {
    const actions = this.participants.get(participant);
    if (actions === undefined) {
      throw new ParticipantError('plugin_participant_unavailable', `Core 参与者不可用：${participant}。`);
    }
    const action = actions.get(actionName);
    if (action === undefined) {
      throw new ParticipantError('plugin_participant_action_unavailable', `Core 参与者 ${participant} 未提供操作 ${actionName}。`);
    }
    if (action.access === 'write' && context.operationAccess !== 'write') {
      throw new ParticipantError('plugin_participant_read_only', '只读操作不能调用写入型 Core 参与者。');
    }
    return action.handle(context, payload);
  }
}

export function createDefaultParticipantRegistry(): PluginParticipantRegistry {
  const registry = new PluginParticipantRegistry();
  registerCoreAgentSessionsParticipant(registry);
  registerCoreAiArtifactsParticipant(registry);
  registerCoreRecordsParticipants(registry);
  registerCoreContentParticipants(registry);
  registerCoreWorkspaceParticipants(registry);
  registerCoreProcessParticipants(registry);
  registerCoreSemanticSearchParticipant(registry);
  registerCoreIoParticipants(registry);
  return registry;
}

export function requirePayloadObject(value: JsonValue, message: string): {readonly [key: string]: JsonValue} {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ParticipantError('invalid_input', message);
  }
  return value as {readonly [key: string]: JsonValue};
}

export function requirePayloadString(record: {readonly [key: string]: JsonValue}, field: string, message: string): string {
  const value = record[field];
  if (typeof value !== 'string') throw new ParticipantError('invalid_input', message);
  return value;
}

export function optionalPayloadString(record: {readonly [key: string]: JsonValue}, field: string, message: string): string | null {
  const value = record[field];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new ParticipantError('invalid_input', message);
  return value;
}
