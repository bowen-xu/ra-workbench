// Adapted original Codex rust-v0.146.0 metadata policy, Apache-2.0; Workbench c54f796.
import type { ModelCapabilities } from '@research-assistant/agent-core/model';
import type { ToolOutputPolicy } from '@research-assistant/agent-core/model/tool-output';
import type { LlmModelDescriptor } from '../model.mts';
import { AiError } from '../error.mts';
import { readBounded } from './cache.mts';

export interface TruncationPolicy {
  mode: 'bytes' | 'tokens';
  limit: bigint;
}

export function sharedTruncationPolicy(value: TruncationPolicy): ToolOutputPolicy | null {
  return value.limit < 0n || value.limit > 18446744073709551615n ? null : { kind: value.mode, limit: value.limit };
}

export interface ContextOverride {
  contextWindowTokens: bigint | null;
  autoCompactTokenLimit: bigint | null;
}
const MAX_TOKENS = 9007199254740991n;

function safeText(value: string, limit: number) {
  return value.trim().length > 0 && Buffer.byteLength(value) <= limit && !/[\p{Cc}]/u.test(value);
}

export async function readOverrides(path: string): Promise<Map<string, ContextOverride>> {
  let bytes: Buffer;
  try {
    bytes = await readBounded(path);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT')
      return new Map();
    throw new AiError('InvalidInput', '模型窗口覆盖配置无法读取');
  }
  try {
    const value = JSON.parse(bytes.toString('utf8'));
    if (value.schemaVersion !== 1 || Object.keys(value).some(key => !['schemaVersion', 'models'].includes(key)) || !value.models || Array.isArray(value.models) || Object.keys(value.models).length > 512) {
      throw 0;
    }
    const models = new Map<string, ContextOverride>();
    for (const [id, raw] of Object.entries(value.models)) {
      const entry = raw as Record<string, unknown>;
      if (!safeText(id, 240) || !entry || Object.keys(entry).some(key => !['contextWindowTokens', 'autoCompactTokenLimit'].includes(key))) {
        throw 0;
      }
      const window = tokens(entry.contextWindowTokens);
      const compact = tokens(entry.autoCompactTokenLimit);
      if ([window, compact].some(value => value !== null && (value === 0n || value > MAX_TOKENS))) {
        throw 0;
      }
      models.set(id, { contextWindowTokens: window, autoCompactTokenLimit: compact });
    }
    return models;
  } catch {
    throw new AiError('InvalidInput', '模型窗口覆盖配置无效');
  }
}

function tokens(value: unknown): bigint | null {
  if (value == null)
    return null;
  if (typeof value === 'bigint') {
    if (value < 0n)
      throw new Error('invalid integer');
    return value;
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('invalid integer');
  }
  return BigInt(value);
}

export class CatalogModel {
  constructor(readonly slug: string, readonly display_name: string, readonly description: string, readonly visibility: string, readonly priority: bigint, readonly default_reasoning_level: string | null, readonly supported_reasoning_levels: readonly {
    effort: string;
  }[], readonly service_tiers: readonly {
    id: string;
  }[], readonly input_modalities: readonly string[], readonly context_window: bigint | null, readonly max_context_window: bigint | null, readonly auto_compact_token_limit: bigint | null, readonly truncation_policy: TruncationPolicy | null, readonly effective_context_window_percent: number) { }
  static from(value: any): CatalogModel {
    let truncation: TruncationPolicy | null = null;
    const raw = value.truncation_policy;
    if (raw && ['bytes', 'tokens'].includes(raw.mode) && (typeof raw.limit === 'bigint' || Number.isSafeInteger(raw.limit))) {
      truncation = { mode: raw.mode, limit: BigInt(raw.limit) };
    }
    return new CatalogModel(value.slug, value.display_name, value.description ?? '', value.visibility, BigInt(value.priority ?? 0), value.default_reasoning_level ?? null, value.supported_reasoning_levels ?? [], value.service_tiers ?? [], value.input_modalities ?? [], tokens(value.context_window), tokens(value.max_context_window), tokens(value.auto_compact_token_limit), truncation, typeof value.effective_context_window_percent === 'bigint' ? Number(value.effective_context_window_percent) : value.effective_context_window_percent ?? 95);
  }
  toJSON() {
    return {
      ...this,
      priority: Number(this.priority),
      context_window: this.context_window === null ? null : Number(this.context_window),
      max_context_window: this.max_context_window === null ? null : Number(this.max_context_window),
      auto_compact_token_limit: this.auto_compact_token_limit === null ? null : Number(this.auto_compact_token_limit),
      truncation_policy: this.truncation_policy === null ? undefined : { ...this.truncation_policy, limit: Number(this.truncation_policy.limit) },
    };
  }
  capabilities(): ModelCapabilities {
    return {
      vision: this.input_modalities.some(value => value === 'image'),
      tools: true,
      parallelTools: false,
      reasoningEfforts: this.descriptor(false).supportedReasoningEfforts,
    };
  }
  withOverride(value: ContextOverride | undefined): CatalogModel {
    let window = this.context_window, compact = this.auto_compact_token_limit;
    if (value) {
      if (value.contextWindowTokens !== null) {
        const max = this.max_context_window ?? this.context_window;
        window = max === null ? null : value.contextWindowTokens < max ? value.contextWindowTokens : max;
      }
      if (value.autoCompactTokenLimit !== null)
        compact = value.autoCompactTokenLimit;
    }
    return new CatalogModel(this.slug, this.display_name, this.description, this.visibility, this.priority, this.default_reasoning_level, this.supported_reasoning_levels, this.service_tiers, this.input_modalities, window, this.max_context_window, compact, this.truncation_policy, this.effective_context_window_percent);
  }
  window(): bigint | null {
    return this.context_window;
  }
  descriptor(isDefault: boolean): LlmModelDescriptor {
    const supported = this.supported_reasoning_levels.filter(value => ['none', 'low', 'medium', 'high', 'xhigh', 'max'].includes(value.effort)).map(value => value.effort);
    return {
      id: this.slug,
      displayName: this.display_name,
      description: this.description,
      isDefault,
      defaultReasoningEffort: this.default_reasoning_level !== null && supported.includes(this.default_reasoning_level) ? this.default_reasoning_level : supported[0] ?? null,
      supportedReasoningEfforts: supported,
      supportsFastMode: this.service_tiers.some(value => value.id === 'priority'),
      contextWindowTokens: this.context_window === null ? null : this.context_window * BigInt(this.effective_context_window_percent) / 100n,
      contextWindowSource: this.context_window === null ? null : 'provider_catalog',
    };
  }
}

export function validate(models: readonly CatalogModel[]): void {
  try {
    if (models.length > 512 || new Set(models.map(value => value.slug)).size !== models.length || models.some(model => !safeText(model.slug, 240) || !safeText(model.display_name, 512) || Buffer.byteLength(model.description) > 4096 || !Number.isInteger(model.effective_context_window_percent) || model.effective_context_window_percent < 1 || model.effective_context_window_percent > 100 || [model.context_window, model.max_context_window, model.auto_compact_token_limit].some(value => value !== null && (value === 0n || value > MAX_TOKENS)) || (model.context_window !== null && model.max_context_window !== null && model.context_window > model.max_context_window) || model.supported_reasoning_levels.length > 32 || model.service_tiers.length > 32 || model.input_modalities.length > 16 || model.input_modalities.some(value => !safeText(value, 64)) || model.supported_reasoning_levels.some(value => !safeText(value.effort, 64)) || model.service_tiers.some(value => !safeText(value.id, 64)))) {
      throw 0;
    }
  } catch {
    throw new AiError('Provider', 'invalid_response');
  }
}
