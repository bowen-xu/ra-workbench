/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/data.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface AcceptedDataResource {
  readonly "grant": DataResourceGrant;
  readonly "sql": string;
  readonly "package_key": string;
  readonly "owner_id": string;
}

export const AcceptedDataResourceSerde = defineSerde<AcceptedDataResource>({kind:'struct',denyUnknown:false,fields:{
  "grant": {shape: {kind: 'ref', resolve: () => DataResourceGrantSerde.shape}},
  "sql": {shape: {kind: 'string'}},
  "package_key": {shape: {kind: 'string'}},
  "owner_id": {shape: {kind: 'string'}}
}});
