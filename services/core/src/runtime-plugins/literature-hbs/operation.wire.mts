/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/literature_hbs/operation.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import {type NativeFailure, NativeFailureSerde} from "./failure.wire.mts";

export interface ResourceOperationError {
  readonly "code": string;
  readonly "message": string;
  readonly "requestId": (string | null);
  readonly "nativeFailure": (NativeFailure | null);
}

export const ResourceOperationErrorSerde = defineSerde<ResourceOperationError>({kind:'struct',denyUnknown:false,fields:{
  "code": {shape: {kind: 'string'}},
  "message": {shape: {kind: 'string'}},
  "requestId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "nativeFailure": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => NativeFailureSerde.shape}}, skipNone: true}
}});
