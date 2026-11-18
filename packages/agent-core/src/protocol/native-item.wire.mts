/** One-time generated Serde boundary from packages/agent-core/src/protocol/native_item.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import {type ModelIdentity, ModelIdentitySerde} from "./event.wire.mts";

export const NATIVE_ITEM_SCHEMA_VERSION = 1;

export const MAX_NATIVE_ITEM_BYTES = 16 * 1024 * 1024;

export interface NativeItemData {
  readonly "schema_version": number;
  readonly "api": string;
  readonly "model": ModelIdentity;
  readonly "actual_model": (ModelIdentity | null);
  readonly "account_scope": (string | null);
  readonly "response_id": (string | null);
  readonly "item_id": (string | null);
  readonly "item_type": string;
  readonly "data": JsonValue;
  readonly "extra": Readonly<Record<string, JsonValue>>;
}

export const NativeItemDataSerde = defineSerde<NativeItemData>({kind:'struct',denyUnknown:false,fields:{
  "schema_version": {shape: {kind: 'u32'}},
  "api": {shape: {kind: 'string'}},
  "model": {shape: {kind: 'ref', resolve: () => ModelIdentitySerde.shape}},
  "actual_model": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => ModelIdentitySerde.shape}}, skipNone: true, default: null},
  "account_scope": {shape: {kind: 'option', item: {kind:'uuid'}}, skipNone: true, default: null},
  "response_id": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true, default: null},
  "item_id": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true, default: null},
  "item_type": {shape: {kind: 'string'}},
  "data": {shape: {kind: 'json'}},
  "extra": {shape: {kind: 'map', item: {kind: 'json'}}, default: 0}
}});
