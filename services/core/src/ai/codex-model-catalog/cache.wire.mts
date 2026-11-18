/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/ai/codex_model_catalog/cache.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import {type CatalogModel, CatalogModelSerde} from "./model.wire.mts";

export interface CatalogCache {
  readonly "schema_version": number;
  readonly "client_version": string;
  readonly "fetched_at": bigint;
  readonly "etag": (string | null);
  readonly "models": readonly (CatalogModel)[];
}

export const CatalogCacheSerde = defineSerde<CatalogCache>({kind:'struct',denyUnknown:true,fields:{
  "schema_version": {shape: {kind: 'u8'}},
  "client_version": {shape: {kind: 'string'}},
  "fetched_at": {shape: {kind: 'u64'}},
  "etag": {shape: {kind: 'option', item: {kind: 'string'}}},
  "models": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => CatalogModelSerde.shape}}}
}});
