import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
// Original responses_native.rs, c54f796. Reversible Responses projection; canonical bodies are held once and native byte bindings retain provider facts.
import { ModelError, validateCompletedModelItem, type CompletedModelItem, type ModelOutputItem, type ModelRequest } from '@research-assistant/agent-core/model';
import { NativeItemData } from '@research-assistant/agent-core/protocol';
import { isNilUuid, ownedValueEqual, utf8Length } from '@research-assistant/agent-core/primitives';
import { defineSerde, readShape, writeShape, type Shape } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, encodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { nativePhase } from './responses-decoder.mts';
import type { CapturedResponsesInput, CapturedInputItem } from './responses-metadata.mts';
import * as reasoning from './responses-native/reasoning.mts';

export interface NativeScope {
  readonly model: ModelIdentity;
  readonly account_scope: string;
}

export interface TextBinding {
  content_index: bigint;
  field: string;
  start_byte: bigint;
  len_byte: bigint;
}

export interface Template {
  item: JsonValue;
  text_bindings: TextBinding[];
  namespace_from_common: boolean;
  summary_from_common: boolean;
}
const templateShape: Shape = {
  kind: 'struct',
  denyUnknown: false,
  fields: {
    item: { shape: { kind: 'json' } },
    text_bindings: {
      shape: {
        kind: 'array',
        item: {
          kind: 'struct',
          denyUnknown: false,
          fields: {
            content_index: { shape: { kind: 'usize' } },
            field: { shape: { kind: 'string' } },
            start_byte: { shape: { kind: 'usize' } },
            len_byte: { shape: { kind: 'usize' } },
          },
        },
      },
      default: [],
    },
    namespace_from_common: { shape: { kind: 'bool' }, default: false },
    summary_from_common: { shape: { kind: 'bool' }, default: false },
  },
};
export const TemplateSerde = defineSerde<Template>({
  kind: 'custom',
  read(value) {
    return readShape(templateShape, value);
  },
  write(value) {
    const v = value as Template;
    const out = writeShape(templateShape, v) as Record<string, JsonValue>;
    if (!v.namespace_from_common)
      delete out.namespace_from_common;
    if (!v.summary_from_common)
      delete out.summary_from_common;
    return out;
  },
});
export const object = (value: JsonValue | undefined): value is Record<string, JsonValue> => value !== null && typeof value === 'object' && !Array.isArray(value);

export function record(value: JsonValue): Record<string, JsonValue> {
  if (!object(value))
    throw new ModelError('InvalidStream');
  return value;
}

export function string(value: JsonValue, key: string): string {
  const field = object(value) ? value[key] : undefined;
  if (typeof field !== 'string' || field === '')
    throw new ModelError('InvalidStream');
  return field;
}

export function sliceUtf8(text: string, start: bigint, end: bigint): string {
  const bytes = Buffer.from(text);
  if (start < 0n || end < start || end > BigInt(bytes.length)) {
    throw new ModelError('InvalidStream');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(Number(start), Number(end)));
  } catch {
    throw new ModelError('InvalidStream');
  }
}

export function contentTextField(part: JsonValue): string | null {
  const value = record(part);
  switch (string(value, 'type')) {
    case 'input_text':
    case 'output_text': return 'text';
    case 'refusal': return 'refusal';
    case 'input_image':
      if (typeof value.image_url === 'string')
        return null;
      throw new ModelError('InvalidStream');
    case 'input_audio':
      if (typeof value.audio_url === 'string')
        return null;
      throw new ModelError('InvalidStream');
    default: throw new ModelError('UnsupportedResponseType');
  }
}

export function capture(original: JsonValue, scope: NativeScope, responseId: string | null, actualModel: ModelIdentity | null): CompletedModelItem {
  if (isNilUuid(scope.account_scope))
    throw new ModelError('Authentication');
  const kind = string(original, 'type');
  const itemId = string(original, 'id');
  const template: Template = {
    item: structuredClone(original),
    text_bindings: [],
    namespace_from_common: false,
    summary_from_common: false,
  };
  const item = record(template.item);
  let normalized: ModelOutputItem | null;
  if (kind === 'message') {
    if (record(original).role !== 'assistant' || !Array.isArray(item.content)) {
      throw new ModelError('InvalidStream');
    }
    let text = '';
    for (const [index, part] of item.content.entries()) {
      const field = contentTextField(part);
      if (field === null)
        continue;
      const value = record(part), body = value[field];
      if (typeof body !== 'string')
        throw new ModelError('InvalidStream');
      delete value[field];
      template.text_bindings.push({
        content_index: BigInt(index),
        field,
        start_byte: utf8Length(text),
        len_byte: utf8Length(body),
      });
      text += body;
    }
    normalized = {
      type: 'message',
      itemId,
      text,
      phase: nativePhase(original),
    };
  } else if (kind === 'function_call') {
    const callId = string(original, 'call_id');
    const name = string(original, 'name');
    const source = record(original);
    const namespace = source.namespace == null ? null : typeof source.namespace === 'string' ? source.namespace : (() => {
      throw new ModelError('InvalidStream');
    })();
    const raw = source.arguments;
    if (typeof raw !== 'string')
      throw new ModelError('InvalidStream');
    delete item.arguments;
    delete item.name;
    delete item.call_id;
    if (namespace !== null) {
      delete item.namespace;
      template.namespace_from_common = true;
    }
    normalized = {
      type: 'toolCall',
      callId,
      name,
      rawArgumentsJson: raw,
      namespace,
    };
  } else if (kind === 'reasoning') {
    normalized = { type: 'reasoningSummary', ...reasoning.capture(template, itemId) };
  } else if (kind === 'web_search_call') {
    normalized = null;
  } else {
    throw new ModelError('UnsupportedResponseType');
  }
  let data;
  try {
    data = decodeJsonValue(TemplateSerde.encode(template));
  } catch {
    throw new ModelError('InvalidStream');
  }
  const native = {
    ...NativeItemData.new('responses', structuredClone(scope.model), kind, data).toWire(),
    account_scope: scope.account_scope,
    actual_model: structuredClone(actualModel),
    response_id: responseId,
    item_id: itemId,
  };
  const result: CompletedModelItem = {
    canonicalItemId: null,
    normalized,
    native,
  };
  validateCompletedModelItem(result);
  if (!ownedValueEqual(render(result), original)) {
    throw new ModelError('InvalidStream');
  }
  Object.defineProperty(native, Symbol.for('nodejs.util.inspect.custom'), { value: () => NativeItemData.fromWire(native).debug() });
  return result;
}

export function render(item: CompletedModelItem): JsonValue {
  const native = item.native;
  if (native === null || native.api !== 'responses') {
    throw new ModelError('InvalidStream');
  }
  let template: Template;
  try {
    template = TemplateSerde.decode(encodeJsonValue(native.data));
  } catch {
    throw new ModelError('InvalidStream');
  }
  const value = record(template.item);
  if (value.type !== native.item_type || (typeof value.id === 'string' ? value.id : null) !== native.item_id) {
    throw new ModelError('InvalidStream');
  }
  const common = item.normalized;
  if (common?.type === 'message' && native.item_type === 'message') {
    if (template.summary_from_common || template.namespace_from_common || value.role !== 'assistant' || nativePhase(value) !== common.phase || !Array.isArray(value.content)) {
      throw new ModelError('InvalidStream');
    }
    let cursor = 0n, bindingIndex = 0;
    for (const [index, part] of value.content.entries()) {
      const expected = contentTextField(part);
      if (expected === null)
        continue;
      const binding = template.text_bindings[bindingIndex++];
      if (binding === undefined)
        throw new ModelError('InvalidStream');
      const end = binding.start_byte + binding.len_byte;
      const body = record(part);
      if (end > (1n << 64n) - 1n || binding.content_index !== BigInt(index) || binding.field !== expected || binding.start_byte !== cursor || body[expected] != null) {
        throw new ModelError('InvalidStream');
      }
      body[expected] = sliceUtf8(common.text, cursor, end);
      cursor = end;
    }
    if (bindingIndex !== template.text_bindings.length || cursor !== utf8Length(common.text)) {
      throw new ModelError('InvalidStream');
    }
  } else if (common?.type === 'toolCall' && native.item_type === 'function_call') {
    if (template.summary_from_common || template.text_bindings.length !== 0 || value.arguments != null || value.name != null || value.call_id != null) {
      throw new ModelError('InvalidStream');
    }
    value.arguments = common.rawArgumentsJson;
    value.name = common.name;
    value.call_id = common.callId;
    if (template.namespace_from_common) {
      if (Object.hasOwn(value, 'namespace') || common.namespace === null) {
        throw new ModelError('InvalidStream');
      }
      value.namespace = common.namespace;
    } else if (common.namespace !== null)
      throw new ModelError('InvalidStream');
  } else if (common?.type === 'reasoningSummary' && native.item_type === 'reasoning') {
    reasoning.render(template, common);
  } else if (common === null && (native.item_type === 'reasoning' || native.item_type === 'web_search_call') && template.text_bindings.length === 0 && !template.namespace_from_common && !template.summary_from_common) { }
  else {
    throw new ModelError('InvalidStream');
  }
  return template.item;
}

export function hasToolNamespace(item: CompletedModelItem): boolean {
  if (item.normalized?.type !== 'toolCall')
    return false;
  if (item.normalized.namespace !== null)
    return true;
  const source = item.native, data = source === null ? null : source.data;
  return source?.api === 'responses' && object(data) && (data.namespace_from_common === true || object(data.item) && data.item.namespace != null);
}

export function validateScope(request: ModelRequest, account: string) {
  return validateScopeInner(request, account, false);
}

export function validateChatgptScope(request: ModelRequest, account: string) {
  return validateScopeInner(request, account, true);
}

export function validateScopeInner(request: ModelRequest, account: string, chatgpt: boolean): void {
  for (const message of request.messages) {
    if (message.kind === 'canonicalOutput' && message.item.native !== null) {
      const native = message.item.native;
      try {
        NativeItemData.fromWire(native).validate();
      } catch {
        throw new ModelError('InvalidStream');
      }
      const sameProvider = chatgpt && native.model.providerId === 'openai' && request.model.providerId === 'openai';
      if (native.api !== 'responses' || !ownedValueEqual(native.model, request.model) && !sameProvider) {
        throw new ModelError('UnsupportedCapability');
      }
      if (native.account_scope !== account)
        throw new ModelError('Authentication');
    }
  }
}

export function captureRequest(request: ModelRequest, inputLen: bigint, textCompaction: boolean, sampling: boolean): CapturedResponsesInput {
  let authority = 0n;
  for (const message of request.messages) {
    if (message.kind !== 'system')
      break;
    authority++;
  }
  const items: CapturedInputItem[] = [];
  const users: CapturedInputItem[] = [];
  let index = 0n;
  for (const message of request.messages) {
    let slots: bigint;
    if (message.kind === 'canonicalOutput') {
      slots = message.item.native !== null || !(message.item.normalized?.type === 'message' && message.item.normalized.text === '') ? 1n : 0n;
      if (message.item.canonicalItemId !== null && slots !== 0n) {
        items.push({
          item_id: message.item.canonicalItemId,
          input_index: index,
          native: message.item.native !== null,
        });
      }
    } else if (message.kind === 'user') {
      if (message.sourceItemId !== null) {
        users.push({
          item_id: message.sourceItemId,
          input_index: index,
          native: false,
        });
      }
      slots = 1n;
    } else if (message.kind === 'assistant') {
      slots = (message.content.length !== 0 ? 1n : 0n) + BigInt(message.toolCalls.length);
    } else {
      slots = 1n;
    }
    index += slots;
    if (index > (1n << 64n) - 1n)
      throw new ModelError('BudgetExceeded');
  }
  if (index !== inputLen)
    throw new ModelError('InvalidRequest');
  return {
    request_id: request.requestId,
    sampling,
    authority_items: authority,
    text_compaction: textCompaction,
    history: structuredClone(request.capturedHistory),
    items,
    users,
  };
}
