import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../storage/connection.mts';
import type { AppStore } from '../storage/index.mts';

export type ConversationWebAccessMode = 'inherit' | 'allow' | 'deny';

export interface WebAccessPolicy {
  readonly globalEnabled: boolean;
  readonly conversationOverride: ConversationWebAccessMode;
  readonly effectiveEnabled: boolean;
}

export const ConversationWebAccessModeSerde = defineSerde<ConversationWebAccessMode>({
  kind: 'enum',
  variants: [
    { name: 'inherit', unit: true, shape: { kind: 'unit' } },
    { name: 'allow', unit: true, shape: { kind: 'unit' } },
    { name: 'deny', unit: true, shape: { kind: 'unit' } },
  ],
});

export const WebAccessPolicySerde = defineSerde<WebAccessPolicy>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    globalEnabled: { shape: { kind: 'bool' } },
    conversationOverride: { shape: { kind: 'ref', resolve: () => ConversationWebAccessModeSerde.shape } },
    effectiveEnabled: { shape: { kind: 'bool' } },
  },
});

const GLOBAL_WEB_ACCESS_KEY = 'web_access_enabled';
const DEFAULT_GLOBAL_ENABLED = true;

async function tableExists(db: Connection, name: string): Promise<boolean> {
  const row = await db.get<{ readonly present: number | bigint }>(
    'SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = ?1 AND name = ?2) AS present',
    ['table', name],
  );
  if (row === undefined) {
    return false;
  }
  return row.present === 1 || row.present === 1n;
}

function parseGlobalEnabled(valueJson: string | undefined): boolean {
  if (valueJson === undefined) {
    return DEFAULT_GLOBAL_ENABLED;
  }
  try {
    const parsed: unknown = JSON.parse(valueJson);
    return typeof parsed === 'boolean' ? parsed : DEFAULT_GLOBAL_ENABLED;
  } catch {
    return DEFAULT_GLOBAL_ENABLED;
  }
}

function parseConversationOverride(mode: string | undefined): ConversationWebAccessMode {
  if (mode === 'allow' || mode === 'deny') {
    return mode;
  }
  return 'inherit';
}

function resolvePolicy(globalEnabled: boolean, conversationOverride: ConversationWebAccessMode): WebAccessPolicy {
  const effectiveEnabled = conversationOverride === 'allow'
    ? true
    : conversationOverride === 'deny'
      ? false
      : globalEnabled;
  return {
    globalEnabled,
    conversationOverride,
    effectiveEnabled,
  };
}

export async function getWebAccessPolicyIn(db: Connection, conversationId?: string | null): Promise<WebAccessPolicy> {
  const hasPrefs = await tableExists(db, 'agent_runtime_preferences');
  let globalEnabled = DEFAULT_GLOBAL_ENABLED;
  if (hasPrefs) {
    const row = await db.get<{ readonly value_json: string }>(
      'SELECT value_json FROM agent_runtime_preferences WHERE key = ?1',
      [GLOBAL_WEB_ACCESS_KEY],
    );
    globalEnabled = parseGlobalEnabled(row?.value_json);
  }
  let conversationOverride: ConversationWebAccessMode = 'inherit';
  if (conversationId && !isNilUuid(conversationId) && await tableExists(db, 'agent_conversation_web_access')) {
    const row = await db.get<{ readonly mode: string }>(
      'SELECT mode FROM agent_conversation_web_access WHERE conversation_id = ?1',
      [conversationId],
    );
    conversationOverride = parseConversationOverride(row?.mode);
  }
  return resolvePolicy(globalEnabled, conversationOverride);
}

export async function getWebAccessPolicy(store: AppStore, conversationId?: string | null): Promise<WebAccessPolicy> {
  await using guard = await store.connection();
  return getWebAccessPolicyIn(guard.raw, conversationId);
}

export async function setGlobalWebAccess(store: AppStore, enabled: boolean): Promise<WebAccessPolicy> {
  await using guard = await store.connection();
  const db = guard.raw;
  await db.run(
    `INSERT INTO agent_runtime_preferences(key, value_json, updated_at)
     VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    [GLOBAL_WEB_ACCESS_KEY, JSON.stringify(enabled)],
  );
  return resolvePolicy(enabled, 'inherit');
}

export async function setConversationWebAccess(
  store: AppStore,
  conversationId: string,
  mode: ConversationWebAccessMode,
): Promise<WebAccessPolicy> {
  if (!conversationId || isNilUuid(conversationId)) {
    throw '无效的对话标识。';
  }
  await using guard = await store.connection();
  const db = guard.raw;
  if (mode === 'inherit') {
    await db.run('DELETE FROM agent_conversation_web_access WHERE conversation_id = ?1', [conversationId]);
  } else {
    const exists = await db.get<{ readonly present: number | bigint }>(
      'SELECT EXISTS(SELECT 1 FROM agent_conversations WHERE id = ?1) AS present',
      [conversationId],
    );
    if (!exists || (exists.present !== 1 && exists.present !== 1n)) {
      throw '目标对话不存在，无法保存单会话外部网页访问设置。';
    }
    await db.run(
      `INSERT INTO agent_conversation_web_access(conversation_id, mode, updated_at)
       VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       ON CONFLICT(conversation_id) DO UPDATE SET mode = excluded.mode, updated_at = excluded.updated_at`,
      [conversationId, mode],
    );
  }
  const row = await db.get<{ readonly value_json: string }>(
    'SELECT value_json FROM agent_runtime_preferences WHERE key = ?1',
    [GLOBAL_WEB_ACCESS_KEY],
  );
  const globalEnabled = parseGlobalEnabled(row?.value_json);
  return resolvePolicy(globalEnabled, mode);
}

export function agentGetWebAccessPolicy(store: AppStore, conversationId: string | null): Promise<WebAccessPolicy> {
  return getWebAccessPolicy(store, conversationId);
}

export function agentSetGlobalWebAccess(store: AppStore, enabled: boolean): Promise<WebAccessPolicy> {
  return setGlobalWebAccess(store, enabled);
}

export function agentSetConversationWebAccess(
  store: AppStore,
  conversationId: string,
  mode: ConversationWebAccessMode,
): Promise<WebAccessPolicy> {
  return setConversationWebAccess(store, conversationId, mode);
}
