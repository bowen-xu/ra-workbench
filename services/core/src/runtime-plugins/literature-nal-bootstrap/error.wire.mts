/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/literature_nal_bootstrap/error.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import type {PluginDataError} from "../../data-interface/plugin-resources.wire.mts";
import {PluginDataErrorSerde} from "../../data-interface/plugin-resources.wire.mts";
import type {SafeDatabaseError} from "../native/safe-database-error.wire.mts";
import {SafeDatabaseErrorSerde} from "../native/safe-database-error.wire.mts";

export type CaptureError =
  {readonly "kind": "data"; readonly "diagnostic": PluginDataError}
  | {readonly "kind": "owner"; readonly "diagnostic": SafeDatabaseError}
  | {readonly "kind": "snapshotChanged"; readonly "diagnostic": {readonly "cause": (CaptureError | null)}}
  | {readonly "kind": "shape"; readonly "diagnostic": string};

export const CaptureErrorSerde: Serde<CaptureError> = defineSerde<CaptureError>({kind:'enum',tag:"kind",content:"diagnostic",variants:[
{name:"data",shape:{kind: 'ref', resolve: () => PluginDataErrorSerde.shape}},
{name:"owner",shape:{kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}},
{name:"snapshotChanged",shape:{kind:'struct',denyUnknown:false,fields:{
  "cause": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => CaptureErrorSerde.shape}}}
}}},
{name:"shape",shape:{kind: 'string'}}
]});
