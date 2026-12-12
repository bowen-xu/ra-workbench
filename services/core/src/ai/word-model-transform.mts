/** Only the legacy word bridge understands these payloads. The transform host stays generic. */
import { encodeJsonValue, isJsonObject, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { ExplanationTextSerde, ReplyTextSerde } from './word-explanation.wire.mts';
import type { ExplanationText, ReplyText } from './word-explanation.wire.mts';
import type { ProviderInput, ProviderMessage } from './generation-contracts.mts';
import { ModelTransformError, type ModelTransformBinding, type ModelTransformSource } from '../plugin-data/model-transforms.mts';
import { AiError } from './error.mts';

export interface SelectedWordTransform {
  readonly source: ModelTransformSource;
  readonly binding: ModelTransformBinding;
}
/** Original input/output condition retained once on the legacy compatibility bridge. */
export function validWordText(text: unknown, limit: number): text is string {
  return typeof text === 'string' && text.trim().length > 0 && Array.from(text).length <= limit;
}

function invalid(selected: SelectedWordTransform, phase: 'prepare' | 'parse'): never {
  throw new ModelTransformError('plugin_model_transform_response_invalid', '插件模型变换的回复不符合本次调用。', {
    packageKey: selected.binding.packageKey,
    name: selected.binding.name,
    phase,
    modelCompleted: phase === 'parse',
  });
}

export function wordPrompt(value: JsonValue, selected: SelectedWordTransform): ProviderInput {
  if (!isJsonObject(value) || Object.keys(value).some(key => !['auditText', 'systemText', 'messages'].includes(key))
    || typeof value.auditText !== 'string' || typeof value.systemText !== 'string' || !Array.isArray(value.messages)) {
    return invalid(selected, 'prepare');
  }
  const messages: ProviderMessage[] = [];
  for (const message of value.messages) {
    if (!isJsonObject(message) || Object.keys(message).some(key => !['role', 'text', 'images'].includes(key))
      || (message.role !== 'user' && message.role !== 'assistant') || typeof message.text !== 'string'
      || !Array.isArray(message.images) || message.images.length !== 0) {
      return invalid(selected, 'prepare');
    }
    messages.push({
      role: message.role,
      text: message.text,
      images: [],
    });
  }
  return {
    auditText: value.auditText,
    systemText: value.systemText,
    messages,
  };
}

export async function parseWordTransform(selected: SelectedWordTransform, content: string, followUp: false): Promise<ExplanationText>;

export async function parseWordTransform(selected: SelectedWordTransform, content: string, followUp: true): Promise<ReplyText>;

export async function parseWordTransform(selected: SelectedWordTransform, content: string, followUp: boolean): Promise<ExplanationText | ReplyText> {
  // generate has already released the manager owner. Its signal is aborted even on success.
  const value = await selected.source.run(selected.binding, 'parse', { content });
  if (!isJsonObject(value))
    return invalid(selected, 'parse');
  if (value.kind === 'rejected' && value.code === 'invalid_response' && Object.keys(value).every(key => ['kind', 'code'].includes(key))) {
    throw new AiError('Provider', 'invalid_response');
  }
  if (value.kind !== 'parsed' || Object.keys(value).some(key => !['kind', 'value'].includes(key))) {
    return invalid(selected, 'parse');
  }
  if (followUp) {
    let decoded: ReplyText;
    try {
      decoded = ReplyTextSerde.decode(encodeJsonValue(value.value ?? null));
    } catch {
      return invalid(selected, 'parse');
    }
    if (!validWordText(decoded.text, 2000)) {
      throw new AiError('Provider', 'invalid_response');
    }
    return decoded;
  }
  let decoded: ExplanationText;
  try {
    decoded = ExplanationTextSerde.decode(encodeJsonValue(value.value ?? null));
  } catch {
    return invalid(selected, 'parse');
  }
  if (!validWordText(decoded.translation, 120) || !validWordText(decoded.explanation, 1000)) {
    throw new AiError('Provider', 'invalid_response');
  }
  return decoded;
}
