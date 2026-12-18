// Original model/responses_chat_compatibility.rs, c54f796. Unsupported native material remains in history and rejects Chat projection.
import { ModelError, validateCompletedModelItem, type CompletedModelItem } from '@research-assistant/agent-core/model';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import * as native from './responses-native.mts';

const TEMPLATE_FIELDS = ['item', 'text_bindings', 'namespace_from_common'];
const BINDING_FIELDS = ['content_index', 'field', 'start_byte', 'len_byte'];
const MESSAGE_FIELDS = ['type', 'id', 'role', 'phase', 'status', 'content'];
const TEXT_FIELDS = ['type', 'text', 'annotations', 'logprobs'];
const CALL_FIELDS = ['type', 'id', 'status', 'call_id', 'name', 'arguments', 'namespace'];
const object = (value: JsonValue | undefined): value is Record<string, JsonValue> => value !== null && typeof value === 'object' && !Array.isArray(value);
export const onlyFields = (value: JsonValue | undefined, fields: readonly string[]): boolean => object(value) && Object.keys(value).every(key => fields.includes(key));
export const emptyObservation = (value: JsonValue | undefined) => value === undefined || value === null || Array.isArray(value) && value.length === 0;
export const recordMetadata = (item: Record<string, JsonValue>) => ['id', 'status'].every(field => item[field] == null || typeof item[field] === 'string');

export function knownTemplate(data: JsonValue, kind: string): boolean {
  if (!onlyFields(data, TEMPLATE_FIELDS) || !object(data))
    return false;
  const bindings = data.text_bindings, namespace = data.namespace_from_common;
  return (bindings == null || Array.isArray(bindings) && (kind === 'message' || bindings.length === 0) && bindings.every(value => onlyFields(value, BINDING_FIELDS))) && (namespace === undefined || namespace === false || namespace === true && kind === 'function_call');
}

export function rejectNamespace(item: CompletedModelItem): void {
  if (native.hasToolNamespace(item))
    throw new ModelError('UnsupportedCapability');
}

export function plainMessage(item: Record<string, JsonValue>, common: string): boolean {
  let offset = 0;
  const bytes = Buffer.from(common);
  return onlyFields(item, MESSAGE_FIELDS) && recordMetadata(item) && Array.isArray(item.content) && item.content.every(part => {
    if (!object(part) || typeof part.text !== 'string')
      return false;
    const text = Buffer.from(part.text);
    const end = offset + text.length;
    const same = end <= bytes.length && bytes.subarray(offset, end).equals(text);
    offset = end;
    return onlyFields(part, TEXT_FIELDS) && ['input_text', 'output_text'].includes(String(part.type)) && emptyObservation(part.annotations) && emptyObservation(part.logprobs) && same;
  }) && offset === bytes.length;
}

export function chatExtraContent(item: CompletedModelItem): Record<string, JsonValue> | null {
  const source = item.native;
  if (source === null || source.api !== 'chat_completions') {
    return null;
  }
  if (!object(source.data) || !object(source.data.extra_content)) {
    return null;
  }
  return structuredClone(source.data.extra_content);
}

export function validate(item: CompletedModelItem): void {
  validateCompletedModelItem(item);
  if (item.normalized?.type === 'reasoningSummary') {
    throw new ModelError('UnsupportedCapability');
  }
  const source = item.native;
  if (source === null) {
    rejectNamespace(item);
    return;
  }
  if (source.api === 'chat_completions') {
    if (
      item.normalized === null ||
      Object.keys(source.extra).length !== 0 ||
      !object(source.data) ||
      !onlyFields(source.data, ['extra_content']) ||
      !object(source.data.extra_content) ||
      !((source.item_type === 'tool_call' && item.normalized.type === 'toolCall') ||
        (source.item_type === 'message' && item.normalized.type === 'message'))
    ) {
      throw new ModelError('UnsupportedCapability');
    }
    rejectNamespace(item);
    return;
  }
  if (item.normalized === null || source.api !== 'responses' || !['message', 'function_call'].includes(source.item_type)) {
    throw new ModelError('UnsupportedCapability');
  }
  const original = native.render(item);
  if (!object(original))
    throw new ModelError('UnsupportedCapability');
  rejectNamespace(item);
  if (Object.keys(source.extra).length !== 0 || !knownTemplate(source.data, source.item_type)) {
    throw new ModelError('UnsupportedCapability');
  }
  const compatible = item.normalized.type === 'message' ? plainMessage(original, item.normalized.text) : item.normalized.type === 'toolCall' && onlyFields(original, CALL_FIELDS) && recordMetadata(original) && original.namespace == null;
  if (!compatible)
    throw new ModelError('UnsupportedCapability');
}
