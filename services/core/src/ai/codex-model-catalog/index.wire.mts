/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/ai/codex_model_catalog/mod.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import {type CatalogModel, CatalogModelSerde} from "./model.wire.mts";

export interface WireCatalog {
  readonly "models": readonly (CatalogModel)[];
}

export const WireCatalogSerde = defineSerde<WireCatalog>({kind:'struct',denyUnknown:false,fields:{
  "models": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => CatalogModelSerde.shape}}}
}});
