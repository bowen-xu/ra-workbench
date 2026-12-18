// Original core/ai/settings_repository.rs, Workbench c54f796.
import type { Connection } from '../storage/connection.mts';
import type { JsonCredentialStore } from './credential.mts';
import { AiError } from './error.mts';
import type { AiProviderOverview, AiProviderSettings, AiProviderSettingsDraft } from './model.mts';
import { capabilitiesFor } from './provider/index.mts';
import { text, integer, boolean, type SqlRow } from './sql-values.mts';

const trim = (value: string): string => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');

export async function listProviderOverviews(connection: Connection, credentials: JsonCredentialStore): Promise<AiProviderOverview[]> {
  const rows = await connection.all(`select provider_id, provider_kind, enabled, base_url, region, model_id,
                thinking_mode, timeout_ms, updated_at
         from ai_provider_settings
         where provider_id not in ('openai', 'gemini')
         order by
             case provider_id when 'fixture-generation' then 0 when 'deepseek' then 1 else 2 end`, []) as SqlRow[];
  const output: AiProviderOverview[] = [];
  for (const row of rows) {
    const settings = settingsFromRow(row);
    const capabilities = capabilitiesFor(settings.providerId);
    if (capabilities == null) {
      throw new AiError('InvalidInput', '未知 AI provider 设置');
    }
    const summary = capabilities.isCloud ? await credentials.summary(settings.providerId) : null;
    output.push({
      settings: {
        ...settings,
        isCloud: capabilities.isCloud,
        credentialConfigured: summary?.configured ?? true,
        credentialMask: summary?.maskedValue ?? null,
      },
      capabilities,
    });
  }
  return output;
}

export async function getProviderSettings(connection: Connection, credentials: JsonCredentialStore, providerId: string): Promise<AiProviderSettings> {
  const value = (await listProviderOverviews(connection, credentials)).find(overview => overview.settings.providerId === providerId)?.settings;
  if (value === undefined)
    throw new AiError('InvalidInput', '未知 AI provider');
  return value;
}

export async function saveProviderSettings(connection: Connection, credentials: JsonCredentialStore, draft: AiProviderSettingsDraft): Promise<AiProviderSettings> {
  validateSettings(draft);
  const row = await connection.get('select provider_kind from ai_provider_settings where provider_id = ?1', [draft.providerId]) as SqlRow | undefined;
  if (row === undefined)
    throw new AiError('InvalidInput', '未知 AI provider');
  const existingKind = text(row, 'provider_kind');
  if (draft.enabled && draft.providerId !== 'fixture-generation' && !(await credentials.summary(draft.providerId)).configured) {
    throw new AiError('CredentialMissing');
  }
  await connection.run(`update ai_provider_settings
         set enabled = ?2, base_url = ?3, region = ?4, model_id = ?5,
             thinking_mode = ?6, timeout_ms = ?7,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         where provider_id = ?1`, [
    draft.providerId,
    draft.enabled,
    trim(draft.baseUrl),
    trim(draft.region),
    trim(draft.modelId),
    draft.thinkingMode,
    draft.timeoutMs,
  ]);
  const settings = await getProviderSettings(connection, credentials, draft.providerId);
  if (settings.providerKind !== existingKind) {
    throw new AiError('InvalidInput', 'provider 类型不能通过设置修改');
  }
  return settings;
}

function settingsFromRow(row: SqlRow): AiProviderSettings {
  return {
    providerId: text(row, 'provider_id'),
    providerKind: text(row, 'provider_kind'),
    enabled: boolean(row, 'enabled'),
    baseUrl: text(row, 'base_url'),
    region: text(row, 'region'),
    modelId: text(row, 'model_id'),
    thinkingMode: text(row, 'thinking_mode'),
    timeoutMs: integer(row, 'timeout_ms'),
    isCloud: false,
    credentialConfigured: false,
    credentialMask: null,
    updatedAt: text(row, 'updated_at'),
  };
}

function validateSettings(draft: AiProviderSettingsDraft): void {
  if (draft.timeoutMs < 1000n || draft.timeoutMs > 300000n) {
    throw new AiError('InvalidInput', 'provider timeout 必须在 1–300 秒之间');
  }
  if (!['disabled', 'enabled'].includes(draft.thinkingMode)) {
    throw new AiError('InvalidInput', '无效的 thinking mode');
  }
  if (Buffer.byteLength(trim(draft.modelId)) > 200 || Buffer.byteLength(trim(draft.region)) > 100) {
    throw new AiError('InvalidInput', 'provider 设置字段过长');
  }
  switch (draft.providerId) {
    case 'fixture-generation':
      if (trim(draft.baseUrl) !== '' || trim(draft.region) !== 'local' || trim(draft.modelId) !== 'fixture-v1' || draft.thinkingMode !== 'disabled') {
        throw new AiError('InvalidInput', 'fixture provider 的固定身份不能修改');
      }
      return;
    case 'deepseek':
      if (!['https://api.deepseek.com', 'https://api.deepseek.com/v1'].includes(draft.baseUrl.replace(/\/+$/, ''))) {
        throw new AiError('InvalidInput', 'DeepSeek base URL 必须使用受支持的官方 HTTPS 地址');
      }
      if (['deepseek-chat', 'deepseek-reasoner'].includes(trim(draft.modelId))) {
        throw new AiError('InvalidInput', '该 DeepSeek 模型别名已停用；请从官方模型列表选择当前模型 ID');
      }
      requireModelWhenEnabled(draft);
      return;
    case 'qwen-embedding':
      validateQwenUrl(draft.baseUrl);
      if (draft.enabled && trim(draft.baseUrl) === '') {
        throw new AiError('InvalidInput', '启用 QWen 前必须填写受支持的阿里云 endpoint');
      }
      if (draft.thinkingMode !== 'disabled') {
        throw new AiError('InvalidInput', 'embedding provider 不支持 thinking mode');
      }
      requireModelWhenEnabled(draft);
      return;
    default: throw new AiError('InvalidInput', '未知 AI provider');
  }
}

function requireModelWhenEnabled(draft: AiProviderSettingsDraft): void {
  if (draft.enabled && trim(draft.modelId) === '') {
    throw new AiError('InvalidInput', '启用 provider 前必须选择明确模型');
  }
}

function validateQwenUrl(value: string): void {
  if (trim(value) === '')
    return;
  let parsed: URL;
  try {
    parsed = new URL(trim(value));
  } catch {
    throw new AiError('InvalidInput', 'QWen base URL 无效');
  }
  if (parsed.protocol !== 'https:' || !parsed.hostname.endsWith('.aliyuncs.com') || parsed.username !== '' || parsed.password !== '' || parsed.search !== '' || parsed.hash !== '') {
    throw new AiError('InvalidInput', 'QWen base URL 必须是无凭据、查询或片段的阿里云 HTTPS 地址');
  }
}
