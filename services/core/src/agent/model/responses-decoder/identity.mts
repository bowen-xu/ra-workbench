// Original responses_decoder/identity.rs, c54f796; fixed Codex header identity observation, Apache-2.0, Copyright 2025 OpenAI.
import { ModelError, type ModelStreamEvent } from '@research-assistant/agent-core/model';
import { compareRustStrings } from '@research-assistant/agent-core/primitives';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { field, type ResponsesDecoder } from '../responses-decoder.mts';

export function optionalString(value: JsonValue, key: string): string | null {
  const item = field(value, key);
  if (item === null)
    return null;
  if (typeof item === 'string' && item !== '')
    return item;
  throw new ModelError('InvalidStream');
}

export function headerString(value: JsonValue): string | null {
  return typeof value === 'string' ? value : Array.isArray(value) && value.length !== 0 ? headerString(value[0]) : null;
}

export function headerModel(value: JsonValue): string | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return null;
  for (const [name, item] of Object.entries(value).sort(([a], [b]) => compareRustStrings(a, b))) {
    if (['openai-model', 'x-openai-model'].includes(name.toLowerCase())) {
      const model = headerString(item);
      if (model !== null && model !== '')
        return model;
    }
  }
  return null;
}

export function observeIdentity(decoder: ResponsesDecoder, event: JsonValue): ModelStreamEvent[] {
  const response = field(event, 'response');
  for (const id of [optionalString(response, 'id'), optionalString(event, 'response_id')]) {
    if (id !== null) {
      if (decoder.response_id !== null && decoder.response_id !== id) {
        throw new ModelError('InvalidStream');
      }
      decoder.response_id = id;
    }
  }
  const observed = headerModel(field(response, 'headers')) ?? headerModel(field(event, 'headers'));
  const newModel = observed !== null && decoder.actual_model !== observed;
  if (observed !== null)
    decoder.actual_model = observed;
  if (!decoder.started) {
    if (decoder.response_id === null)
      return [];
    decoder.started = true;
    return [decoder.actual_model === null ? { kind: 'startedWithoutModel', responseId: decoder.response_id } : {
        kind: 'started',
        responseId: decoder.response_id,
        actualModel: decoder.modelIdentity(decoder.actual_model),
      }];
  }
  if (newModel) {
    if (decoder.actual_model === null)
      throw new ModelError('InvalidStream');
    return [{ kind: 'modelIdentityObserved', model: decoder.modelIdentity(decoder.actual_model) }];
  }
  return [];
}
