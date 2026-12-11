// Port of protocol/native_item.rs at Workbench c54f796. Debug output redacts opaque provider material.
import { decodeJsonValue, encodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { ModelIdentity } from './event.wire.mts';
import { NativeItemDataSerde } from './native-item.wire.mts';
import type { NativeItemData as NativeWire } from './native-item.wire.mts';
import { isNilUuid, rustTrim, utf8Length } from '../primitives.mts';

export const NATIVE_ITEM_SCHEMA_VERSION = 1;
export const MAX_NATIVE_ITEM_BYTES = 16 * 1024 * 1024;
const MESSAGES = {
  UnsupportedVersion: 'native_item_unsupported_version',
  InvalidIdentity: 'native_item_invalid_identity',
  InvalidJson: 'native_item_invalid_json',
  ByteLimit: 'native_item_byte_limit',
} as const;

export class NativeItemError extends Error {
  readonly code: keyof typeof MESSAGES;
  constructor(code: NativeItemError['code']) {
    super(MESSAGES[code]);
    this.name = 'NativeItemError';
    this.code = code;
  }
}

function name(value: string): boolean {
  return rustTrim(value) !== '' && utf8Length(value) <= 1024n && !value.includes('\0');
}

function model(value: ModelIdentity): boolean {
  return name(value.providerId) && name(value.modelId) && (value.revision === null || name(value.revision));
}

export class NativeItemData {
  readonly #wire: NativeWire;
  private constructor(wire: NativeWire) {
    this.#wire = structuredClone(wire);
  }
  static new(api: string, model: ModelIdentity, item_type: string, data: JsonValue): NativeItemData {
    return new NativeItemData({
      schema_version: NATIVE_ITEM_SCHEMA_VERSION,
      api,
      model,
      item_type,
      data,
      actual_model: null,
      account_scope: null,
      response_id: null,
      item_id: null,
      extra: {},
    });
  }
  static fromWire(wire: NativeWire): NativeItemData {
    return new NativeItemData(wire);
  }
  static fromJson(json: string): NativeItemData {
    if (utf8Length(json) > BigInt(MAX_NATIVE_ITEM_BYTES)) {
      throw new NativeItemError('ByteLimit');
    }
    let wire: NativeWire;
    try {
      wire = NativeItemDataSerde.decode(new TextEncoder().encode(json));
    } catch {
      throw new NativeItemError('InvalidJson');
    }
    const value = new NativeItemData(wire);
    value.validate();
    return value;
  }
  clone(): NativeItemData {
    return new NativeItemData(this.#wire);
  }
  toWire(): NativeWire {
    return structuredClone(this.#wire);
  }
  get itemType(): string {
    return this.#wire.item_type;
  }
  validate(): void {
    const value = this.#wire;
    if (value.schema_version !== NATIVE_ITEM_SCHEMA_VERSION) {
      throw new NativeItemError('UnsupportedVersion');
    }
    const reserved = [
      "schema_version",
      "api",
      "model",
      "actual_model",
      "account_scope",
      "response_id",
      "item_id",
      "item_type",
      "data",
    ];
    if (!name(value.api) || !name(value.item_type) || !model(value.model)
      || value.actual_model !== null && !model(value.actual_model)
      || value.response_id !== null && !name(value.response_id) || value.item_id !== null && !name(value.item_id)
      || value.account_scope !== null && isNilUuid(value.account_scope)
      || value.data === null || typeof value.data !== 'object' || Array.isArray(value.data)
      || Object.keys(value.extra).some(key => reserved.includes(key))) {
      throw new NativeItemError('InvalidIdentity');
    }
    let bytes: Uint8Array;
    try {
      bytes = NativeItemDataSerde.encode(value);
    } catch {
      throw new NativeItemError('InvalidJson');
    }
    if (bytes.length > MAX_NATIVE_ITEM_BYTES) {
      throw new NativeItemError('ByteLimit');
    }
  }
  toJson(): string {
    this.validate();
    try {
      return new TextDecoder().decode(NativeItemDataSerde.encode(this.#wire));
    } catch {
      throw new NativeItemError('InvalidJson');
    }
  }
  debug(): object {
    const value = this.#wire;
    return {
      schema_version: value.schema_version,
      api: value.api,
      model: value.model,
      actual_model: value.actual_model,
      account_scope: value.account_scope,
      response_id: value.response_id,
      item_id: value.item_id,
      item_type: value.item_type,
      data: '[redacted]',
      extra: '[redacted]',
    };
  }
}
